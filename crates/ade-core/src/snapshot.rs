use crate::{Mode, files, git, sha};
use anyhow::{Context, Result, bail, ensure};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{
    collections::{BTreeMap, BTreeSet},
    fs,
    path::{Path, PathBuf},
};

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Snapshot {
    pub head: Option<String>,
    pub worktree: bool,
    pub files: BTreeMap<String, String>,
    #[serde(default)]
    pub excluded: Vec<String>,
    #[serde(default)]
    pub modes: BTreeMap<String, u32>,
}

impl Snapshot {
    pub fn revision(&self) -> Result<String> {
        Ok(sha(&serde_json::to_vec(&(
            &self.head,
            &self.files,
            &self.modes,
        ))?))
    }
}

pub fn load(dir: &Path) -> Result<Snapshot> {
    Ok(serde_json::from_slice(
        &fs::read(dir.join("base.json")).context("Esta execução ainda não tem uma base")?,
    )?)
}

fn paths(dir: &Path) -> Result<BTreeSet<String>> {
    if git::is_root(dir) {
        return Ok(git::run(
            dir,
            &[
                "ls-files",
                "--cached",
                "--others",
                "--exclude-standard",
                "-z",
            ],
        )?
        .split('\0')
        .filter(|p| !p.is_empty())
        .map(String::from)
        .collect());
    }
    files::walk(dir).map(|p| files::relative(dir, &p)).collect()
}
fn content(root: &Path, rel: &str) -> Result<Option<Vec<u8>>> {
    let file = files::resolve(root, rel)?;
    if !file.try_exists()? || !file.is_file() {
        return Ok(None);
    }
    ensure!(
        file.metadata()?.len() <= 64 * 1024 * 1024,
        "Arquivo acima do limite de 64 MiB: {rel}"
    );
    Ok(Some(fs::read(file)?))
}
fn link(root: &Path, rel: &str) -> bool {
    let mut current = root.to_path_buf();
    for part in Path::new(rel).components() {
        let std::path::Component::Normal(name) = part else {
            return true;
        };
        current.push(name);
        if current.is_symlink() {
            return true;
        }
    }
    false
}
pub fn fingerprint(root: &Path) -> Result<String> {
    inventory(root)?.revision()
}
pub fn manifest(root: &Path) -> Result<Value> {
    let state = inventory(root)?;
    Ok(json!({"files":state.files,"head":state.head}))
}
fn inventory(root: &Path) -> Result<Snapshot> {
    let mut state = Snapshot {
        head: git::is_root(root).then(|| git::head(root)).flatten(),
        worktree: false,
        files: BTreeMap::new(),
        excluded: vec![],
        modes: BTreeMap::new(),
    };
    let mut size = 0;
    for rel in paths(root)? {
        if link(root, &rel) {
            continue;
        }
        if let Some(bytes) = content(root, &rel)? {
            size += bytes.len();
            ensure!(
                state.files.len() < 100000 && size <= 1024 * 1024 * 1024,
                "Projeto muito grande para comparação"
            );
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                state.modes.insert(
                    rel.clone(),
                    root.join(&rel).metadata()?.permissions().mode() & 0o777,
                );
            }
            state.files.insert(rel, sha(&bytes));
        }
    }
    Ok(state)
}
pub(crate) fn delivery_version(base: &str, work: &str) -> String {
    sha(format!("{base}:{work}").as_bytes())
}

pub(crate) fn same_delivery_files(root: &Path, expected: &Snapshot) -> Result<bool> {
    for (path, hash) in &expected.files {
        if content(root, path)?.is_none_or(|bytes| sha(&bytes) != *hash) {
            return Ok(false);
        }
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            if Some(&(root.join(path).metadata()?.permissions().mode() & 0o777))
                != expected.modes.get(path)
            {
                return Ok(false);
            }
        }
    }
    Ok(true)
}

pub(crate) fn compatible_delivery_checkout(root: &Path, dir: &Path, work: &Path) -> Result<()> {
    let base = load(dir)?;
    let checkout = inventory(root)?;
    let delivery = inventory(work)?;
    ensure!(
        checkout.head == base.head,
        "O commit-base do checkout mudou"
    );
    let paths = base
        .files
        .keys()
        .chain(checkout.files.keys())
        .chain(delivery.files.keys());
    for path in paths {
        let actual = checkout.files.get(path);
        let before = base.files.get(path);
        let after = delivery.files.get(path);
        let mode = checkout.modes.get(path);
        ensure!(
            actual == before && mode == base.modes.get(path)
                || actual == after && mode == delivery.modes.get(path),
            "O checkout contém mudanças fora da entrega em {path}"
        );
    }
    Ok(())
}

pub fn prepare(root: &Path, dir: &Path, mode: &Mode) -> Result<Snapshot> {
    prepare_at(root, dir, &dir.join("work"), mode)
}
pub fn prepare_at(root: &Path, dir: &Path, work: &Path, mode: &Mode) -> Result<Snapshot> {
    ensure!(
        !dir.starts_with(root),
        "Abra uma pasta de projeto que não contenha os dados da ADE"
    );
    fs::create_dir_all(dir.join("blobs"))?;
    let head = if git::is_root(root) {
        git::head(root)
    } else {
        None
    };
    let worktree = mode == &Mode::Isolated && head.is_some();
    let files = paths(root)?;
    ensure!(
        files.len() <= 100000,
        "Projeto acima do limite de 100 mil arquivos"
    );
    if worktree {
        git::run(
            root,
            &[
                "worktree",
                "add",
                "--detach",
                "--no-checkout",
                work.to_str().context("Caminho UTF-8 necessário")?,
                head.as_ref().unwrap(),
            ],
        )?;
        git::run(work, &["read-tree", "HEAD"])?;
    } else if mode != &Mode::Direct {
        fs::create_dir(work)?;
    }
    let mut base = Snapshot {
        head,
        worktree,
        files: BTreeMap::new(),
        excluded: vec![],
        modes: BTreeMap::new(),
    };
    let mut size = 0usize;
    for rel in files {
        if link(root, &rel) {
            base.excluded.push(rel);
            continue;
        }
        let Some(data) = content(root, &rel)? else {
            continue;
        };
        size += data.len();
        ensure!(
            size <= 1024 * 1024 * 1024,
            "Snapshot acima de 1 GiB. Selecione uma raiz menor ou ajuste os arquivos ignorados."
        );
        let hash = sha(&data);
        let blob = dir.join("blobs").join(&hash);
        if !blob.exists() {
            fs::write(blob, &data)?;
        }
        if mode != &Mode::Direct {
            let target = files::resolve(work, &rel)?;
            fs::create_dir_all(target.parent().unwrap())?;
            fs::write(&target, &data)?;
            fs::set_permissions(&target, root.join(&rel).metadata()?.permissions())?;
        }
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            base.modes.insert(
                rel.clone(),
                root.join(&rel).metadata()?.permissions().mode() & 0o777,
            );
        }
        base.files.insert(rel, hash);
    }
    fs::write(dir.join("base.json"), serde_json::to_vec(&base)?)?;
    Ok(base)
}
fn blob_path(dir: &Path, hash: &str) -> Result<PathBuf> {
    ensure!(
        hash.len() == 64 && hash.bytes().all(|b| b.is_ascii_hexdigit()),
        "Referência inválida na base"
    );
    files::resolve(dir, &format!("blobs/{hash}"))
}
pub fn restore(root: &Path, dir: &Path, source: &Path, mode: &Mode) -> Result<Snapshot> {
    ensure!(
        *mode != Mode::Direct && !dir.starts_with(root),
        "Reprodução exige uma cópia independente"
    );
    let work = dir.join("work");
    let base = load(source)?;
    fs::create_dir_all(dir.join("blobs"))?;
    if base.worktree {
        let head = base.head.as_deref().context("Commit da base ausente")?;
        ensure!(
            matches!(head.len(), 40 | 64) && head.bytes().all(|b| b.is_ascii_hexdigit()),
            "Commit da base inválido"
        );
        git::run(
            root,
            &[
                "worktree",
                "add",
                "--detach",
                "--no-checkout",
                work.to_str().context("Caminho UTF-8 necessário")?,
                head,
            ],
        )?;
        git::run(&work, &["read-tree", "HEAD"])?;
    } else {
        fs::create_dir(&work)?;
    }
    for (rel, hash) in &base.files {
        let bytes = fs::read(blob_path(source, hash)?)?;
        ensure!(&sha(&bytes) == hash, "A base original mudou em {rel}");
        let blob = blob_path(dir, hash)?;
        if !blob.exists() {
            fs::write(blob, &bytes)?;
        }
        let file = files::resolve(&work, rel)?;
        fs::create_dir_all(file.parent().context("Caminho inválido")?)?;
        fs::write(&file, &bytes)?;
        #[cfg(unix)]
        if let Some(m) = base.modes.get(rel) {
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(file, fs::Permissions::from_mode(m & 0o777))?;
        }
    }
    fs::write(dir.join("base.json"), serde_json::to_vec(&base)?)?;
    Ok(base)
}

pub fn work(root: &Path, dir: &Path, mode: &Mode) -> PathBuf {
    if mode == &Mode::Direct {
        root.to_path_buf()
    } else {
        dir.join("work")
    }
}
pub fn changes(dir: &Path, work: &Path) -> Result<Vec<Value>> {
    let base = load(dir)?;
    let mut names = paths(work)?;
    names.extend(base.files.keys().cloned());
    let mut changes = vec![];
    for path in names {
        if base.excluded.contains(&path) && link(work, &path) {
            continue;
        }
        let before = base.files.get(&path);
        let Some(bytes) = content(work, &path)? else {
            if let Some(hash) = before {
                changes.push(json!({"path":path,"kind":"deleted","before":hash,"after":null}));
            }
            continue;
        };
        let after = sha(&bytes);
        if before != Some(&after) {
            changes.push(json!({"path":path,"kind":if before.is_some(){"modified"}else{"added"},"before":before,"after":after}));
        }
    }
    Ok(changes)
}
pub fn base_text(dir: &Path, path: &str) -> Result<Option<String>> {
    let base = load(dir)?;
    original(dir, &base, path)
}
pub fn original(dir: &Path, base: &Snapshot, path: &str) -> Result<Option<String>> {
    let Some(hash) = base.files.get(path) else {
        return Ok(None);
    };
    let value = files::text(&blob_path(dir, hash)?)?;
    ensure!(&sha(value.as_bytes()) == hash, "A base foi alterada");
    Ok(Some(value))
}
pub fn version(before: Option<&str>, after: Option<&str>) -> String {
    sha(&serde_json::to_vec(&(before, after)).expect("texto serializável"))
}
pub fn current_text(work: &Path, path: &str) -> Result<Option<String>> {
    let p = files::resolve(work, path)?;
    if p.try_exists()? {
        Ok(Some(files::text(&p)?))
    } else {
        Ok(None)
    }
}

#[derive(Deserialize, Serialize, Debug, Clone)]
#[serde(rename_all = "camelCase")]
pub struct Selection {
    pub id: String,
    pub path: String,
    pub version: String,
    pub hunks: Vec<usize>,
    pub buffer: Option<String>,
    pub buffer_hash: Option<String>,
    pub resolution: Option<String>,
}

fn diff_parts(a: &str, b: &str, selected: Option<&[usize]>) -> Result<(Vec<Value>, String)> {
    let diff = similar::TextDiff::configure()
        .timeout(std::time::Duration::from_secs(2))
        .diff_lines(a, b);
    let groups = diff.grouped_ops(3);
    let mut output = String::new();
    let mut last = 0;
    let old: Vec<_> = a.split_inclusive('\n').collect();
    let mut hunks = Vec::new();
    if let Some(choices) = selected {
        ensure!(
            (groups.is_empty() || !choices.is_empty()) && choices.iter().all(|&i| i < groups.len()),
            "Escolha um trecho válido"
        );
    }
    for (id, ops) in groups.iter().enumerate() {
        let start = ops[0].old_range().start;
        let end = ops.last().unwrap().old_range().end;
        let mut lines = vec![];
        let keep = selected.is_none_or(|s| s.contains(&id));
        output.push_str(&old[last..start].concat());
        for op in ops {
            for change in diff.iter_changes(op) {
                let tag = change.tag().to_string();
                if (keep && tag != "-") || (!keep && tag != "+") {
                    output.push_str(change.value());
                }
                if selected.is_none() {
                    lines.push(json!({"kind":tag,"old":change.old_index().map(|i|i+1),"new":change.new_index().map(|i|i+1),"text":change.value().trim_end_matches(['\n','\r'])}));
                }
            }
        }
        hunks.push(json!({"id":id,"start":start+1,"lines":lines}));
        last = end;
    }
    output.push_str(&old[last..].concat());
    Ok((hunks, output))
}

pub fn diff(dir: &Path, work: &Path, path: &str) -> Result<Value> {
    let before = base_text(dir, path)?;
    let after = current_text(work, path)?;
    let (hunks, _) = diff_parts(
        before.as_deref().unwrap_or(""),
        after.as_deref().unwrap_or(""),
        None,
    )?;
    Ok(
        json!({"path":path,"version":version(before.as_deref(),after.as_deref()),"before":before,"after":after,"hunks":hunks}),
    )
}

pub fn merge(base: &str, current: &str, proposed: &str) -> (String, bool) {
    match diffy::merge(base, current, proposed) {
        Ok(s) => (s, false),
        Err(s) => (s, true),
    }
}

pub fn review(
    dir: &Path,
    work: &Path,
    root: &Path,
    s: &Selection,
    approval: Option<&str>,
    epoch: u64,
) -> Result<Value> {
    review_delivery(dir, work, root, s, approval, epoch, None)
}

pub(crate) fn review_delivery(
    dir: &Path,
    work: &Path,
    root: &Path,
    s: &Selection,
    approval: Option<&str>,
    epoch: u64,
    delivery: Option<&str>,
) -> Result<Value> {
    let base = base_text(dir, &s.path)?;
    let after = current_text(work, &s.path)?;
    ensure!(base != after, "Sem mudanças para aplicar neste arquivo");
    ensure!(
        s.version == version(base.as_deref(), after.as_deref()),
        "O patch mudou. Atualize a revisão."
    );
    let old = base.as_deref().unwrap_or_default();
    let (_, proposal) = diff_parts(old, after.as_deref().unwrap_or_default(), Some(&s.hunks))?;
    let disk = current_text(root, &s.path)?;
    let disk_hash = disk.as_deref().map(|v| sha(v.as_bytes()));
    if s.buffer.is_some() {
        ensure!(
            s.buffer_hash == disk_hash,
            "O disco mudou com o editor aberto. Concilie o arquivo antes de aplicar."
        );
    }
    let current = s.buffer.as_deref().or(disk.as_deref());
    let (mut merged, mut conflict) = merge(old, current.unwrap_or_default(), &proposal);
    if (base.is_some() && current.is_none() && after.is_some())
        || (base.is_none() && current.is_some() && current != Some(proposal.as_str()))
        || (after.is_none() && current != base.as_deref() && current.is_some())
    {
        conflict = true;
    }
    if let Some(resolved) = &s.resolution {
        merged = resolved.clone();
        conflict = false;
    }
    let delete = after.is_none() && merged.is_empty() && s.resolution.is_none();
    if delivery.is_some() {
        ensure!(
            s.buffer.is_none()
                && s.resolution.is_none()
                && after.as_deref().unwrap_or_default() == proposal
                && after.as_deref().unwrap_or_default() == merged,
            "A aprovação exige a alteração completa da versão verificada. Salve ou feche o editor."
        );
    }
    let token = sha(&if let Some(delivery) = delivery {
        serde_json::to_vec(&(epoch, s, &disk_hash, &merged, delete, delivery))?
    } else {
        serde_json::to_vec(&(epoch, s, &disk_hash, &merged, delete))?
    });
    let mut hash = disk_hash.clone();
    if let Some(approved) = approval {
        ensure!(
            !conflict && approved == token,
            "O conteúdo mudou ou há conflitos. Revise e aprove novamente."
        );
        if s.buffer.is_none() {
            if delete {
                let target = files::resolve(root, &s.path)?;
                ensure!(
                    files::current_hash(&target)? == disk_hash,
                    "O arquivo mudou antes da exclusão"
                );
                if disk.is_some() {
                    fs::remove_file(target)?;
                }
                hash = None;
            } else {
                let permissions = if delivery.is_some() {
                    Some(files::resolve(work, &s.path)?.metadata()?.permissions())
                } else {
                    None
                };
                files::write_with_permissions(
                    root,
                    &s.path,
                    &merged,
                    disk_hash.as_deref(),
                    permissions,
                )?;
                hash = Some(sha(merged.as_bytes()));
            }
        } else if delete {
            bail!("Salve ou feche o editor antes de aprovar uma exclusão.");
        }
    }
    Ok(
        json!({"token":token,"merged":merged,"conflict":conflict,"delete":delete,"current":current,"base":base,"proposed":proposal,"hash":hash,"bufferOnly":s.buffer.is_some()}),
    )
}

pub fn remove(root: &Path, dir: &Path, work: &Path) -> Result<()> {
    if work == root {
        // A direct run owns only its private snapshot, even when the user's
        // checkout is itself a linked Git worktree.
        if dir.exists() {
            fs::remove_dir_all(dir)?;
        }
        return Ok(());
    }
    let home = dir
        .parent()
        .and_then(Path::parent)
        .context("Área de dados inválida")?;
    ensure!(
        work == dir.join("work") || work.starts_with(home.join("integrations")),
        "Cópia fora da área de dados"
    );
    ensure!(!root.starts_with(work), "A cópia contém uma raiz ativa");
    if work.join(".git").is_file() && git::is_root(root) {
        let path = work.to_str().context("Caminho inválido")?;
        let list = git::run(root, &["worktree", "list", "--porcelain", "-z"])?;
        if list
            .split('\0')
            .any(|line| line.strip_prefix("worktree ") == Some(path))
        {
            git::run(root, &["worktree", "remove", "--force", path])?;
        }
    }
    if dir.exists() {
        fs::remove_dir_all(dir)?;
    }
    if work.exists() {
        fs::remove_dir_all(work)?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn selective_patch_preserves_unselected_hunks() -> Result<()> {
        let a = "um\n2\n3\n4\n5\n6\n7\n8\n9\ndez";
        let b = "A\n2\n3\n4\n5\n6\n7\n8\n9\nZ";
        let (h, result) = diff_parts(a, b, Some(&[1]))?;
        assert_eq!(h.len(), 2);
        assert_eq!(result, "um\n2\n3\n4\n5\n6\n7\n8\n9\nZ");
        assert_eq!(diff_parts(a, b, None)?.1, b);
        assert_eq!(diff_parts("", "nova", Some(&[0]))?.1, "nova");
        assert_eq!(diff_parts("abc", "", Some(&[0]))?.1, "");
        Ok(())
    }
    #[test]
    fn conflicts_are_explicit() {
        assert!(merge("a", "b", "c").1);
    }
}
