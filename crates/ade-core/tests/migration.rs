use ade_core::Core;
use anyhow::Result;
use rusqlite::Connection;
use std::fs;

#[test]
fn migration_preserves_a_readable_backup_on_all_platforms() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let home = dir.path().join("ADE instalação");
    fs::create_dir(&home)?;
    let database = home.join("ade.sqlite3");
    Connection::open(&database)?.execute_batch(
        "PRAGMA user_version=1;
         CREATE TABLE comments(run TEXT, path TEXT, version TEXT, line INTEGER, text TEXT, ts INTEGER);
         INSERT INTO comments VALUES('run', 'main.rs', 'v1', 5, 'Revisão anterior', 1);",
    )?;
    for _ in 0..2 {
        drop(Core::silent(&home)?);
        let snapshots = fs::read_dir(&home)?
            .collect::<std::io::Result<Vec<_>>>()?
            .into_iter()
            .filter(|e| e.file_name().to_string_lossy().starts_with("ade-schema-1-"))
            .collect::<Vec<_>>();
        assert_eq!(snapshots.len(), 1);
        let backup = Connection::open(snapshots[0].path())?;
        let version: i64 = backup.pragma_query_value(None, "user_version", |row| row.get(0))?;
        assert_eq!(version, 1);
        for db in [backup, Connection::open(&database)?] {
            let text: String =
                db.query_row("SELECT text FROM comments WHERE line=5", [], |row| {
                    row.get(0)
                })?;
            assert_eq!(text, "Revisão anterior");
        }
    }
    Ok(())
}
