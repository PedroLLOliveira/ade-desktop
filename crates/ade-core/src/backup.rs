use crate::store::{schema_version, snapshot};
use anyhow::{Context, Result, ensure};
use rusqlite::{Connection, OpenFlags};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    collections::BTreeMap,
    fs::{self, File},
    io,
    path::Path,
    time::Duration,
};

const DATABASE: &str = "ade.sqlite3";
const MANIFEST: &str = "manifest.json";

#[derive(Serialize, Deserialize)]
struct Manifest {
    format: u32,
    schema: i64,
    files: BTreeMap<String, String>,
}

pub(crate) fn lock_file(home: &Path, name: &str) -> Result<File> {
    let locks = home.join("locks");
    fs::create_dir_all(&locks)?;
    Ok(File::options()
        .create(true)
        .truncate(false)
        .read(true)
        .write(true)
        .open(locks.join(name))?)
}

pub(crate) fn sync_directory(path: &Path) -> Result<()> {
    #[cfg(unix)]
    File::open(path)?.sync_all()?;
    #[cfg(not(unix))]
    let _ = path;
    Ok(())
}

fn database(path: &Path) -> Result<Connection> {
    ensure!(
        fs::symlink_metadata(path)?.file_type().is_file(),
        "Banco inválido"
    );
    let db = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_ONLY)?;
    db.busy_timeout(Duration::from_secs(5))?;
    Ok(db)
}

fn verify_database(path: &Path) -> Result<i64> {
    let db = database(path)?;
    let status: String = db.pragma_query_value(None, "quick_check", |row| row.get(0))?;
    ensure!(status == "ok", "Banco danificado: {status}");
    schema_version(&db)
}

fn file_hash(path: &Path) -> Result<String> {
    let mut digest = Sha256::new();
    io::copy(&mut File::open(path)?, &mut digest)?;
    Ok(format!("{:x}", digest.finalize()))
}

fn copy_file(source: &Path, target: &Path) -> Result<String> {
    ensure!(
        fs::symlink_metadata(source)?.file_type().is_file(),
        "Arquivo inválido: {}",
        source.display()
    );
    let mut output = File::create_new(target)?;
    io::copy(&mut File::open(source)?, &mut output)?;
    output.sync_all()?;
    file_hash(target)
}

fn copy_tree(
    source: &Path,
    target: &Path,
    relative: &Path,
    files: &mut BTreeMap<String, String>,
) -> Result<()> {
    let metadata = match fs::symlink_metadata(source) {
        Ok(metadata) => metadata,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(()),
        Err(error) => return Err(error.into()),
    };
    ensure!(
        metadata.file_type().is_dir(),
        "Diretório inválido: {}",
        source.display()
    );
    fs::create_dir(target)?;
    for entry in fs::read_dir(source)? {
        let entry = entry?;
        let name = entry.file_name();
        let relative = relative.join(&name);
        let target = target.join(&name);
        let kind = entry.file_type()?;
        if matches!(name.to_str(), Some("work" | "owner.lock")) {
            continue;
        }
        if kind.is_dir() {
            copy_tree(&entry.path(), &target, &relative, files)?;
        } else {
            let name = relative.to_str().context("Caminho do artefato inválido")?;
            files.insert(
                name.replace(std::path::MAIN_SEPARATOR, "/"),
                copy_file(&entry.path(), &target)?,
            );
        }
    }
    sync_directory(target)
}

fn copy_artifacts(
    source: &Path,
    target: &Path,
    files: &mut BTreeMap<String, String>,
) -> Result<()> {
    copy_tree(
        &source.join("runs"),
        &target.join("runs"),
        Path::new("runs"),
        files,
    )
}

fn stage(target: &Path, source: &Path) -> Result<(tempfile::TempDir, std::path::PathBuf)> {
    let name = target
        .file_name()
        .context("Informe um novo diretório de destino")?;
    let parent = target
        .parent()
        .filter(|path| !path.as_os_str().is_empty())
        .unwrap_or(Path::new("."));
    let parent = parent.canonicalize()?;
    ensure!(
        !parent.starts_with(source),
        "Escolha um destino fora do diretório de origem"
    );
    let target = parent.join(name);
    ensure!(
        matches!(fs::symlink_metadata(&target), Err(error) if error.kind() == io::ErrorKind::NotFound),
        "O destino já existe ou está inacessível"
    );
    let staging = tempfile::Builder::new()
        .prefix(".ade-backup-")
        .tempdir_in(parent)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(staging.path(), fs::Permissions::from_mode(0o700))?;
    }
    Ok((staging, target))
}

fn publish(staging: tempfile::TempDir, target: &Path) -> Result<()> {
    sync_directory(staging.path())?;
    ensure!(
        matches!(fs::symlink_metadata(target), Err(error) if error.kind() == io::ErrorKind::NotFound),
        "O destino já existe ou está inacessível"
    );
    fs::rename(staging.path(), target).context("Não foi possível publicar a cópia no destino")?;
    sync_directory(target.parent().context("Destino inválido")?)
}

pub fn create(home: &Path, target: &Path) -> Result<()> {
    let home = home.canonicalize()?;
    let lock = lock_file(&home, "backup")?;
    lock.try_lock()
        .context("Feche a ADE e a CLI neste diretório antes do backup")?;
    let db = database(&home.join(DATABASE))?;
    schema_version(&db)?;
    let (staging, target) = stage(target, &home)?;
    let staged_db = staging.path().join(DATABASE);
    snapshot(&db, &staged_db)?;
    let schema = verify_database(&staged_db)?;
    let mut files = BTreeMap::from([(DATABASE.to_owned(), file_hash(&staged_db)?)]);
    copy_artifacts(&home, staging.path(), &mut files)?;
    let manifest = File::create_new(staging.path().join(MANIFEST))?;
    serde_json::to_writer_pretty(
        &manifest,
        &Manifest {
            format: 1,
            schema,
            files,
        },
    )?;
    manifest.sync_all()?;
    // On Windows an open file can prevent renaming the staging directory.
    drop(manifest);
    publish(staging, &target)
}

pub fn restore(source: &Path, target: &Path) -> Result<()> {
    let source = source.canonicalize()?;
    let manifest_path = source.join(MANIFEST);
    ensure!(
        fs::symlink_metadata(&manifest_path)?.file_type().is_file(),
        "Manifesto inválido"
    );
    let manifest: Manifest = serde_json::from_reader(File::open(manifest_path)?)?;
    ensure!(manifest.format == 1, "Formato do backup incompatível");
    let (staging, target) = stage(target, &source)?;
    let staged_db = staging.path().join(DATABASE);
    let mut files = BTreeMap::from([(
        DATABASE.to_owned(),
        copy_file(&source.join(DATABASE), &staged_db)?,
    )]);
    copy_artifacts(&source, staging.path(), &mut files)?;
    ensure!(
        files == manifest.files,
        "O backup está incompleto ou foi alterado"
    );
    ensure!(
        verify_database(&staged_db)? == manifest.schema,
        "A versão do banco diverge do manifesto"
    );
    publish(staging, &target)
}
