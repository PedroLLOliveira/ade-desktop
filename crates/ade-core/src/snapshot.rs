use crate::{Mode, ProposalConflictPolicy, files, git, sha};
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

// Rust canonicalizes Windows paths with a verbatim prefix. Pass ordinary
// drive paths to Git where possible, retaining paths that require that prefix.
fn worktree_path(path: &Path) -> Result<&str> {
    #[cfg(windows)]
    let path = dunce::simplified(path);
    path.to_str().context("Caminho UTF-8 necessário")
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
                worktree_path(work)?,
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
                worktree_path(&work)?,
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
pub fn changes_between(work_a: &Path, work_b: &Path) -> Result<Vec<Value>> {
    let mut names = paths(work_a)?;
    names.extend(paths(work_b)?);
    let mut changes = vec![];
    for path in names {
        if link(work_a, &path) || link(work_b, &path) {
            continue;
        }
        let before = content(work_a, &path)?.as_deref().map(sha);
        let after = content(work_b, &path)?.as_deref().map(sha);
        if before != after {
            let kind = match (&before, &after) {
                (None, Some(_)) => "added",
                (Some(_), None) => "deleted",
                _ => "modified",
            };
            changes.push(json!({"path":path,"kind":kind,"before":before,"after":after}));
        }
    }
    Ok(changes)
}
pub fn diff_between(work_a: &Path, work_b: &Path, path: &str) -> Result<Value> {
    let before = current_text(work_a, path)?;
    let after = current_text(work_b, path)?;
    let (hunks, _) = diff_parts(
        before.as_deref().unwrap_or(""),
        after.as_deref().unwrap_or(""),
        None,
    )?;
    Ok(json!({
        "path": path,
        "version": version(before.as_deref(), after.as_deref()),
        "before": before,
        "after": after,
        "hunks": hunks,
    }))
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

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProposalConflict {
    pub path: String,
    pub kind: String,
    pub reason: String,
    pub base: Option<String>,
    pub original: Option<String>,
    pub proposal: Option<String>,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProposalInspection {
    pub available: bool,
    pub expired: bool,
    pub reason: Option<String>,
    pub version: String,
    pub base_head: Option<String>,
    pub current_head: Option<String>,
    pub changes: Vec<Value>,
    pub conflicts: Vec<ProposalConflict>,
    pub auto_merged: Vec<String>,
    pub already_applied: Vec<String>,
    #[serde(skip)]
    pub merged_texts: BTreeMap<String, String>,
}

fn compute_proposal_version(base: &Snapshot, list: &[Value]) -> Result<String> {
    Ok(sha(&serde_json::to_vec(&json!({
        "head": base.head,
        "baseFiles": base.files,
        "changes": list,
    }))?))
}

fn decode_utf8_text(bytes: &[u8]) -> Option<String> {
    if bytes.len() as u64 > files::MAX_FILE || bytes.contains(&0) {
        return None;
    }
    std::str::from_utf8(bytes).ok().map(str::to_string)
}

pub fn inspect_proposal(
    root: &Path,
    src_dir: &Path,
    src_work: &Path,
) -> Result<ProposalInspection> {
    if !src_dir.join("base.json").is_file() || !src_work.is_dir() {
        return Ok(ProposalInspection {
            available: false,
            expired: true,
            reason: Some("A cópia isolada da tentativa anterior expirou ou foi removida.".into()),
            ..ProposalInspection::default()
        });
    }
    let Ok(src_base) = load(src_dir) else {
        return Ok(ProposalInspection {
            available: false,
            expired: true,
            reason: Some("A base da proposta anterior expirou ou está inválida.".into()),
            ..ProposalInspection::default()
        });
    };
    for hash in src_base.files.values() {
        let Ok(blob) = blob_path(src_dir, hash) else {
            return Ok(ProposalInspection {
                available: false,
                expired: true,
                reason: Some("A base da proposta anterior expirou ou está corrompida.".into()),
                ..ProposalInspection::default()
            });
        };
        if !blob.is_file() {
            return Ok(ProposalInspection {
                available: false,
                expired: true,
                reason: Some("Os arquivos de base da proposta anterior expiraram.".into()),
                ..ProposalInspection::default()
            });
        }
    }
    let list = changes(src_dir, src_work)?;
    let ver = compute_proposal_version(&src_base, &list)?;
    let current_head = if git::is_root(root) {
        git::head(root)
    } else {
        None
    };
    let mut conflicts = Vec::new();
    let mut auto_merged = Vec::new();
    let mut already_applied = Vec::new();
    let mut merged_texts = BTreeMap::new();

    for c in &list {
        let path = c["path"].as_str().context("Caminho ausente na proposta")?;
        let kind = c["kind"].as_str().context("Tipo ausente na proposta")?;
        let before = c["before"].as_str().map(str::to_string);
        let after = c["after"].as_str().map(str::to_string);
        ensure!(
            !link(src_work, path),
            "Link simbólico não permitido na proposta: {path}"
        );
        if kind != "deleted" {
            files::resolve(src_work, path)?;
        }
        let disk_bytes = content(root, path)?;
        let disk_hash = disk_bytes.as_deref().map(sha);
        if let Some(hash) = &before {
            let blob = blob_path(src_dir, hash)?;
            let raw = fs::read(&blob)?;
            if &sha(&raw) != hash {
                return Ok(ProposalInspection {
                    available: false,
                    expired: true,
                    reason: Some(format!(
                        "A base da proposta anterior foi corrompida em {path}."
                    )),
                    ..ProposalInspection::default()
                });
            }
        }
        if disk_hash.as_deref() == before.as_deref() {
            continue;
        }
        if disk_hash.as_deref() == after.as_deref() {
            already_applied.push(path.to_string());
            continue;
        }
        match kind {
            "modified" => {
                if disk_bytes.is_none() {
                    conflicts.push(ProposalConflict {
                        path: path.to_string(),
                        kind: "deleteModifyConflict".into(),
                        reason: "O arquivo original foi excluído após a proposta anterior.".into(),
                        base: before,
                        original: None,
                        proposal: after,
                    });
                } else {
                    let base_text = original(src_dir, &src_base, path).ok().flatten();
                    let disk_text = disk_bytes.as_deref().and_then(decode_utf8_text);
                    let prop_text = content(src_work, path)?
                        .as_deref()
                        .and_then(decode_utf8_text);
                    if let (Some(base_t), Some(disk_t), Some(prop_t)) =
                        (base_text, disk_text, prop_text)
                    {
                        let (merged, conflict) = merge(&base_t, &disk_t, &prop_t);
                        if conflict {
                            conflicts.push(ProposalConflict {
                                path: path.to_string(),
                                kind: "editConflict".into(),
                                reason: "O arquivo original e a proposta editaram o mesmo trecho."
                                    .into(),
                                base: before,
                                original: disk_hash,
                                proposal: after,
                            });
                        } else {
                            auto_merged.push(path.to_string());
                            merged_texts.insert(path.to_string(), merged);
                        }
                    } else {
                        conflicts.push(ProposalConflict {
                            path: path.to_string(),
                            kind: "binaryConflict".into(),
                            reason:
                                "O arquivo não textual mudou no projeto original após a proposta."
                                    .into(),
                            base: before,
                            original: disk_hash,
                            proposal: after,
                        });
                    }
                }
            }
            "added" => {
                conflicts.push(ProposalConflict {
                    path: path.to_string(),
                    kind: "addConflict".into(),
                    reason:
                        "O arquivo foi criado no projeto original com conteúdo diferente da proposta."
                            .into(),
                    base: None,
                    original: disk_hash,
                    proposal: after,
                });
            }
            "deleted" => {
                conflicts.push(ProposalConflict {
                    path: path.to_string(),
                    kind: "modifyDeleteConflict".into(),
                    reason:
                        "O arquivo foi alterado no projeto original após a proposta propor sua exclusão."
                            .into(),
                    base: before,
                    original: disk_hash,
                    proposal: None,
                });
            }
            _ => bail!("Tipo de mudança desconhecido na proposta: {kind}"),
        }
    }

    Ok(ProposalInspection {
        available: true,
        expired: false,
        reason: None,
        version: ver,
        base_head: src_base.head,
        current_head,
        changes: list,
        conflicts,
        auto_merged,
        already_applied,
        merged_texts,
    })
}

pub fn prepare_from_proposal(
    root: &Path,
    dir: &Path,
    src_dir: &Path,
    src_work: &Path,
    mode: &Mode,
    expected_version: Option<&str>,
    policy: ProposalConflictPolicy,
) -> Result<(Snapshot, Value)> {
    ensure!(
        *mode != Mode::Direct && !dir.starts_with(root),
        "Continuar a partir da proposta exige uma cópia independente"
    );
    ensure!(
        src_work != root && !src_work.starts_with(dir),
        "Cópia de origem inválida para continuação"
    );
    let inspect = inspect_proposal(root, src_dir, src_work)?;
    if inspect.expired || !inspect.available {
        bail!(
            "{}",
            inspect
                .reason
                .unwrap_or_else(|| "A cópia isolada da tentativa anterior expirou.".into())
        );
    }
    if let Some(expected) = expected_version {
        ensure!(
            expected == inspect.version,
            "A versão da proposta mudou. Atualize a revisão antes de continuar."
        );
    }
    if !inspect.conflicts.is_empty() && policy == ProposalConflictPolicy::Fail {
        let paths = inspect
            .conflicts
            .iter()
            .map(|c| c.path.as_str())
            .collect::<Vec<_>>()
            .join(", ");
        bail!(
            "CONFLITO_PROPOSTA: o projeto original divergiu da proposta em {paths}. Escolha como prosseguir."
        );
    }

    let work = dir.join("work");
    let base = if policy == ProposalConflictPolicy::KeepProposal {
        restore(root, dir, src_dir, mode)?
    } else {
        prepare_at(root, dir, &work, mode)?
    };

    let conflict_paths: BTreeSet<&str> =
        inspect.conflicts.iter().map(|c| c.path.as_str()).collect();
    let mut kept_original = Vec::new();
    let mut applied_count = 0usize;
    let mut total_size = 0usize;
    let mut extra_files = 0usize;

    for c in &inspect.changes {
        let path = c["path"].as_str().context("Caminho ausente na proposta")?;
        let kind = c["kind"].as_str().context("Tipo ausente na proposta")?;
        if policy == ProposalConflictPolicy::PreferOriginal && conflict_paths.contains(path) {
            kept_original.push(path.to_string());
            continue;
        }
        if policy != ProposalConflictPolicy::KeepProposal
            && inspect.already_applied.iter().any(|p| p == path)
        {
            continue;
        }
        let target = files::resolve(&work, path)?;
        if kind == "deleted" {
            if target.try_exists()? {
                ensure!(
                    !target.symlink_metadata()?.is_symlink() && target.is_file(),
                    "Destino inválido para exclusão na proposta: {path}"
                );
                fs::remove_file(&target)?;
            }
            applied_count += 1;
            continue;
        }

        ensure!(
            !link(src_work, path),
            "Link simbólico não permitido na proposta: {path}"
        );
        let bytes = if policy != ProposalConflictPolicy::KeepProposal
            && let Some(merged) = inspect.merged_texts.get(path)
        {
            merged.as_bytes().to_vec()
        } else {
            let raw =
                content(src_work, path)?.context("Arquivo proposto ausente na cópia anterior")?;
            if let Some(expected_hash) = c["after"].as_str() {
                ensure!(
                    sha(&raw) == expected_hash,
                    "O arquivo proposto mudou durante a cópia em {path}"
                );
            }
            raw
        };
        total_size += bytes.len();
        extra_files += 1;
        ensure!(
            base.files.len() + extra_files <= 100000 && total_size <= 1024 * 1024 * 1024,
            "Proposta acima do limite de tamanho ou quantidade de arquivos."
        );
        let parent = target.parent().context("Caminho inválido")?;
        fs::create_dir_all(parent)?;
        fs::write(&target, &bytes)?;
        #[cfg(unix)]
        {
            let src_file = files::resolve(src_work, path)?;
            if let Ok(meta) = src_file.symlink_metadata() {
                use std::os::unix::fs::PermissionsExt;
                fs::set_permissions(
                    &target,
                    fs::Permissions::from_mode(meta.permissions().mode() & 0o777),
                )?;
            }
        }
        applied_count += 1;
    }

    let summary = json!({
        "sourceVersion": inspect.version,
        "conflictPolicy": policy,
        "appliedCount": applied_count,
        "autoMerged": inspect.auto_merged,
        "alreadyApplied": inspect.already_applied,
        "keptOriginal": kept_original,
        "conflicts": inspect.conflicts,
        "parentBaseHead": inspect.base_head,
        "currentHead": inspect.current_head,
    });
    fs::write(
        dir.join("proposal.json"),
        serde_json::to_vec_pretty(&summary)?,
    )?;
    Ok((base, summary))
}

pub fn remove_work(root: &Path, dir: &Path, work: &Path) -> Result<()> {
    if work == root {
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
        let path = worktree_path(work)?;
        let list = git::run(root, &["worktree", "list", "--porcelain", "-z"])?;
        if list
            .split('\0')
            .filter_map(|line| line.strip_prefix("worktree "))
            .any(|listed| Path::new(listed) == Path::new(path))
        {
            git::run(root, &["worktree", "remove", "--force", path])?;
        }
    }
    if work.exists() {
        fs::remove_dir_all(work)?;
    }
    Ok(())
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
    remove_work(root, dir, work)?;
    if dir.exists() {
        fs::remove_dir_all(dir)?;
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
    #[test]
    fn proposal_continuation_handles_add_edit_delete_permissions_and_conflicts() -> Result<()> {
        let tmp = tempfile::tempdir()?;
        let root = tmp.path().join("repo");
        let run1 = tmp.path().join("runs/r1");
        let run2 = tmp.path().join("runs/r2");
        let run3 = tmp.path().join("runs/r3");
        let run4 = tmp.path().join("runs/r4");
        fs::create_dir_all(&root)?;
        fs::write(root.join("edit.txt"), "linha 1\nlinha 2\nlinha 3\n")?;
        fs::write(root.join("remove.txt"), "obsoleto\n")?;

        let work1 = run1.join("work");
        prepare_at(&root, &run1, &work1, &Mode::Isolated)?;
        fs::create_dir_all(work1.join("src"))?;
        fs::write(work1.join("src/limite.mjs"), "export const x = 1;\n")?;
        fs::write(
            work1.join("edit.txt"),
            "linha 1\nlinha 2 editada\nlinha 3\n",
        )?;
        fs::remove_file(work1.join("remove.txt"))?;
        fs::create_dir_all(work1.join("bin"))?;
        fs::write(work1.join("bin/check.sh"), "#!/bin/sh\nexit 0\n")?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(
                work1.join("bin/check.sh"),
                fs::Permissions::from_mode(0o755),
            )?;
        }

        let clean = inspect_proposal(&root, &run1, &work1)?;
        assert!(clean.available && !clean.expired && clean.conflicts.is_empty());
        assert_eq!(clean.changes.len(), 4);

        let (_base2, summary2) = prepare_from_proposal(
            &root,
            &run2,
            &run1,
            &work1,
            &Mode::Isolated,
            Some(&clean.version),
            ProposalConflictPolicy::Fail,
        )?;
        assert_eq!(summary2["appliedCount"], 4);
        let work2 = run2.join("work");
        assert_eq!(
            fs::read_to_string(work2.join("src/limite.mjs"))?,
            "export const x = 1;\n"
        );
        assert_eq!(
            fs::read_to_string(work2.join("edit.txt"))?,
            "linha 1\nlinha 2 editada\nlinha 3\n"
        );
        assert!(!work2.join("remove.txt").exists());
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = fs::metadata(work2.join("bin/check.sh"))?
                .permissions()
                .mode()
                & 0o777;
            assert_eq!(mode, 0o755);
        }
        // Original untouched
        assert!(!root.join("src/limite.mjs").exists());
        assert!(root.join("remove.txt").exists());

        // Version mismatch fails
        assert!(
            prepare_from_proposal(
                &root,
                &tmp.path().join("runs/badver"),
                &run1,
                &work1,
                &Mode::Isolated,
                Some("versao-errada"),
                ProposalConflictPolicy::Fail,
            )
            .is_err()
        );

        // Diverge original on edit.txt causing conflict
        fs::write(
            root.join("edit.txt"),
            "linha 1\nlinha 2 conflitante\nlinha 3\n",
        )?;
        let conflicted = inspect_proposal(&root, &run1, &work1)?;
        assert_eq!(conflicted.conflicts.len(), 1);
        assert_eq!(conflicted.conflicts[0].path, "edit.txt");
        assert!(
            prepare_from_proposal(
                &root,
                &tmp.path().join("runs/fail"),
                &run1,
                &work1,
                &Mode::Isolated,
                None,
                ProposalConflictPolicy::Fail,
            )
            .is_err()
        );

        // KeepProposal preserves parent base & work
        prepare_from_proposal(
            &root,
            &run3,
            &run1,
            &work1,
            &Mode::Isolated,
            None,
            ProposalConflictPolicy::KeepProposal,
        )?;
        assert_eq!(
            fs::read_to_string(run3.join("work/edit.txt"))?,
            "linha 1\nlinha 2 editada\nlinha 3\n"
        );

        // PreferOriginal keeps original edit.txt while preserving addition & deletion
        prepare_from_proposal(
            &root,
            &run4,
            &run1,
            &work1,
            &Mode::Isolated,
            None,
            ProposalConflictPolicy::PreferOriginal,
        )?;
        assert_eq!(
            fs::read_to_string(run4.join("work/edit.txt"))?,
            "linha 1\nlinha 2 conflitante\nlinha 3\n"
        );
        assert!(run4.join("work/src/limite.mjs").exists());
        assert!(!run4.join("work/remove.txt").exists());

        // Expired copy when work dir is missing
        fs::remove_dir_all(&work1)?;
        let expired = inspect_proposal(&root, &run1, &work1)?;
        assert!(!expired.available && expired.expired);
        Ok(())
    }
}
