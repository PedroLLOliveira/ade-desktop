use crate::{Workspace, clip, sha};
use anyhow::{Context, Result, bail, ensure};
use serde_json::{Value, json};
use std::{
    fs,
    io::{self, Write},
    path::{Component, Path, PathBuf},
};

pub const MAX_FILE: u64 = 4 * 1024 * 1024;

/// Every component, including the destination, must stay in the selected root.
/// Never follow workspace symlinks or expose Git's administrative files.
pub fn resolve(root: &Path, rel: &str) -> Result<PathBuf> {
    ensure!(
        root.is_absolute() && root.is_dir() && !root.symlink_metadata()?.is_symlink(),
        "Raiz inválida"
    );
    ensure!(
        !rel.contains('\0') && !rel.contains('\\') && !rel.contains(':'),
        "Caminho inválido"
    );
    let mut current = root.to_path_buf();
    for c in Path::new(rel).components() {
        let Component::Normal(name) = c else {
            bail!("Use caminhos relativos à raiz")
        };
        ensure!(
            !name.eq_ignore_ascii_case(".git"),
            "Metadados Git protegidos"
        );
        current.push(name);
        match current.symlink_metadata() {
            Ok(m) => ensure!(
                !m.is_symlink() && (m.is_file() || m.is_dir()),
                "Link ou arquivo especial não permitido: {rel}"
            ),
            Err(e) if e.kind() == io::ErrorKind::NotFound => (),
            Err(e) => return Err(e.into()),
        }
    }
    Ok(current)
}

pub fn relative(root: &Path, p: &Path) -> Result<String> {
    Ok(p.strip_prefix(root)?
        .to_str()
        .context("Nome de arquivo sem UTF-8")?
        .replace('\\', "/"))
}

pub fn text(path: &Path) -> Result<String> {
    let m = path
        .symlink_metadata()
        .with_context(|| format!("Não foi possível abrir {}", path.display()))?;
    ensure!(
        m.is_file() && m.len() <= MAX_FILE,
        "Use um arquivo de texto de até 4 MiB"
    );
    let s = fs::read_to_string(path).context("Use um arquivo UTF-8")?;
    ensure!(!s.contains('\0'), "Arquivo binário");
    Ok(s)
}

pub fn read(root: &Path, rel: &str) -> Result<Value> {
    let content = text(&resolve(root, rel)?)?;
    Ok(json!({"path":rel,"hash":sha(content.as_bytes()),"content":content}))
}

pub fn current_hash(path: &Path) -> Result<Option<String>> {
    if !path.try_exists()? {
        return Ok(None);
    }
    ensure!(
        path.symlink_metadata()?.is_file() && path.metadata()?.len() <= MAX_FILE,
        "Destino inválido ou muito grande"
    );
    Ok(Some(sha(&fs::read(path)?)))
}

/// Atomic replacement in the same directory. Missing expected hash means create only.
pub fn write(root: &Path, rel: &str, content: &str, expected: Option<&str>) -> Result<Value> {
    write_with_permissions(root, rel, content, expected, None)
}

pub(crate) fn write_with_permissions(
    root: &Path,
    rel: &str,
    content: &str,
    expected: Option<&str>,
    permissions: Option<fs::Permissions>,
) -> Result<Value> {
    ensure!(
        content.len() as u64 <= MAX_FILE && !rel.is_empty() && !content.contains('\0'),
        "Conteúdo inválido ou maior que 4 MiB"
    );
    let path = resolve(root, rel)?;
    let parent = path.parent().context("Diretório ausente")?;
    fs::create_dir_all(parent)?;
    let mut tmp = tempfile::NamedTempFile::new_in(parent)?;
    if let Some(permissions) =
        permissions.or_else(|| path.symlink_metadata().ok().map(|meta| meta.permissions()))
    {
        tmp.as_file().set_permissions(permissions)?;
    }
    tmp.write_all(content.as_bytes())?;
    tmp.as_file().sync_all()?;
    ensure!(
        current_hash(&resolve(root, rel)?)?.as_deref() == expected,
        "CONFLITO: o arquivo mudou no disco. Revise as três versões antes de salvar."
    );
    if expected.is_some() {
        tmp.persist(&path)?;
    } else {
        tmp.persist_noclobber(&path)?;
    }
    Ok(json!({"path":rel,"hash":sha(content.as_bytes())}))
}

pub fn entries(root: &Path, rel: &str) -> Result<Vec<Value>> {
    let path = resolve(root, rel)?;
    let mut items = vec![];
    for it in fs::read_dir(path)? {
        let item = it?;
        let kind = item.file_type()?;
        let Ok(name) = item.file_name().into_string() else {
            continue;
        };
        if name.eq_ignore_ascii_case(".git") || (!kind.is_dir() && !kind.is_file()) {
            continue;
        }
        let p = relative(root, &item.path())?;
        items.push((
            !kind.is_dir(),
            name.to_lowercase(),
            json!({"name":name,"path":p,"dir":kind.is_dir()}),
        ));
    }
    items.sort_by(|a, b| (&a.0, &a.1).cmp(&(&b.0, &b.1)));
    Ok(items.into_iter().map(|(_, _, v)| v).collect())
}

pub(crate) fn skip(name: &str) -> bool {
    name.eq_ignore_ascii_case(".git")
        || matches!(
            name,
            ".hg"
                | ".svn"
                | "node_modules"
                | "vendor"
                | "target"
                | "dist"
                | "artifacts"
                | ".next"
                | ".venv"
                | "__pycache__"
                | ".cache"
                | ".local"
                | ".idea"
                | "build"
        )
}
pub fn walk(root: &Path) -> impl Iterator<Item = PathBuf> {
    ignore::WalkBuilder::new(root)
        .hidden(false)
        .follow_links(false)
        .require_git(false)
        .git_global(false)
        .filter_entry(|d| d.depth() == 0 || !skip(&d.file_name().to_string_lossy()))
        .build()
        .filter_map(Result::ok)
        .filter(|d| d.file_type().is_some_and(|k| k.is_file()))
        .map(|e| e.into_path())
}
pub fn expression(query: &str, regex: bool, sensitive: bool) -> Result<regex::Regex> {
    ensure!(query.len() <= 500, "Busca muito longa");
    let pattern = if regex {
        query.into()
    } else {
        regex::escape(query)
    };
    Ok(regex::RegexBuilder::new(&pattern)
        .case_insensitive(!sensitive)
        .size_limit(1_000_000)
        .build()?)
}
pub fn search(
    ws: &Workspace,
    query: &str,
    by_name: bool,
    regex: bool,
    sensitive: bool,
    limit: usize,
) -> Result<Value> {
    let re = expression(query, regex, sensitive)?;
    let mut rows = vec![];
    let max = limit.clamp(1, 2000);
    for (root, dir) in ws.roots.iter().enumerate() {
        ws.root(root)?;
        for file in walk(dir) {
            let Ok(path) = relative(dir, &file) else {
                continue;
            };
            if by_name {
                if re.is_match(&path) {
                    rows.push(json!({"root":root,"path":path,"line":1,"column":1}));
                }
            } else if let Ok(s) = text(&file) {
                for (i, line) in s.lines().enumerate() {
                    if let Some(m) = re.find(line) {
                        let column = line[..m.start()].encode_utf16().count() + 1;
                        rows.push(json!({"root":root,"path":path,"line":i+1,"column":column,"text":clip(line.trim(),300)}));
                        if rows.len() >= max {
                            break;
                        }
                    }
                }
            }
            if rows.len() >= max {
                return Ok(json!({"results":rows,"truncated":true}));
            }
        }
    }
    Ok(json!({"results":rows,"truncated":false}))
}

const SAMPLE_CONFIG: &str = include_str!("../../../examples/orbita/.ade/config.json");
pub const SAMPLE_FLOW: &str = include_str!("../../../examples/orbita/.ade/flows/canteiro.json");

pub fn tutorial_config() -> String {
    SAMPLE_CONFIG.replace(".ade/demo.mjs", ".ade/tutorial.mjs")
}

pub fn sample(home: &Path) -> Result<PathBuf> {
    let dir = home.join("exemplo").join("orbita");
    fs::create_dir_all(&dir)?;
    // Give existing samples the extended exercise without replacing their local files.
    let tutorial = tutorial_config();
    for (name, text) in [
        (
            "README.md",
            include_str!("../../../examples/orbita/README.md"),
        ),
        (
            "src/orbita.mjs",
            include_str!("../../../examples/orbita/src/orbita.mjs"),
        ),
        (
            "tests/orbita.test.mjs",
            include_str!("../../../examples/orbita/tests/orbita.test.mjs"),
        ),
        (
            "package.json",
            include_str!("../../../examples/orbita/package.json"),
        ),
        (
            "docs/contrato.md",
            include_str!("../../../examples/orbita/docs/contrato.md"),
        ),
        (".ade/config.json", SAMPLE_CONFIG),
        (".ade/tutorial.json", tutorial.as_str()),
        (
            ".ade/tutorial.mjs",
            include_str!("../../../examples/orbita/.ade/tutorial.mjs"),
        ),
        (
            ".ade/demo.mjs",
            include_str!("../../../examples/orbita/.ade/demo.mjs"),
        ),
        (
            ".ade/canteiro.mjs",
            include_str!("../../../examples/orbita/.ade/canteiro.mjs"),
        ),
        (".ade/flows/canteiro.json", SAMPLE_FLOW),
        (
            ".ade/skills/revisao/SKILL.md",
            include_str!("../../../examples/orbita/.ade/skills/revisao/SKILL.md"),
        ),
    ] {
        if !resolve(&dir, name)?.exists() {
            write(&dir, name, text, None)?;
        }
    }
    Ok(dir)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn sample_adds_tutorial_to_an_existing_project() -> Result<()> {
        let home = tempfile::tempdir()?;
        let root = home.path().join("exemplo/orbita");
        fs::create_dir_all(root.join(".ade"))?;
        fs::write(root.join(".ade/demo.mjs"), "roteiro existente")?;
        assert_eq!(sample(home.path())?, root);
        assert_eq!(
            fs::read_to_string(root.join(".ade/demo.mjs"))?,
            "roteiro existente"
        );
        let config: crate::Config =
            serde_json::from_str(&fs::read_to_string(root.join(".ade/tutorial.json"))?)?;
        config.validate()?;
        assert_eq!(config.adapters[0].command, ["node", ".ade/tutorial.mjs"]);
        assert!(root.join(".ade/tutorial.mjs").is_file());
        assert!(!root.join("tests/limites.test.mjs").exists());
        Ok(())
    }

    #[test]
    fn save_checks_hash_and_blocks_escape() -> Result<()> {
        let root = tempfile::tempdir()?;
        let path = root.path();
        for bad in [
            "../fora",
            ".git/config",
            "a/../../.git",
            "/etc/passwd",
            "C:\\arquivo",
        ] {
            assert!(resolve(path, bad).is_err());
        }
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink("/tmp", path.join("link"))?;
            assert!(write(path, "link/out", "", None).is_err());
        }
        write(path, "src/a", "um", None)?;
        assert!(write(path, "src/a", "dois", None).is_err());
        assert!(write(path, "src/a", "dois", Some("hash errado")).is_err());
        write(path, "src/a", "dois", Some(&sha(b"um")))?;
        assert_eq!(read(path, "src/a")?["content"], "dois");
        Ok(())
    }
}
