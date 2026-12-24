use crate::{Config, ReviewCommentReplyInput, Run, Workspace, now, uid};
use anyhow::{Context, Result, ensure};
use rusqlite::{Connection, OptionalExtension, TransactionBehavior, params};
use serde::{Serialize, de::DeserializeOwned};
use serde_json::{Value, json};
use std::{
    collections::{BTreeMap, HashMap, HashSet},
    path::Path,
    sync::{Mutex, MutexGuard},
    time::Duration,
};

const MAX_COMMENT_TEXT: usize = 8192;
const MAX_COMMENT_AUTHOR: usize = 80;
const MAX_COMMENT_PATH: usize = 1024;
const MAX_COMMENT_VERSION: usize = 128;
const MAX_COMMENT_SNIPPET: usize = 1024;
const MAX_COMMENT_LINE: i64 = 1_000_000;
const MAX_COMMENT_RANGE_SPAN: i64 = 10_000;
const MAX_COMMENTS_PER_FILE: i64 = 500;
const MAX_REPLIES_PER_COMMENT: i64 = 200;

#[derive(Clone, Debug)]
pub(crate) struct StoredComment {
    pub id: String,
    pub run_id: String,
    pub path: String,
    pub version: String,
    pub scope: String,
    pub side: Option<String>,
    pub line: Option<i64>,
    pub end_line: Option<i64>,
    pub author: String,
    pub author_kind: String,
    pub text: String,
    pub snippet: Option<String>,
    pub delivery: String,
    pub sent_at: Option<i64>,
    pub sent_run_id: Option<String>,
    pub resolution: String,
    pub resolved_at: Option<i64>,
    pub resolved_by: Option<String>,
    pub ts: i64,
    pub updated_at: Option<i64>,
    pub legacy: bool,
    pub visibility: Option<String>,
    pub replies: Vec<ReviewCommentReplyInput>,
}

impl StoredComment {
    pub fn to_json(&self, current_version: Option<&str>, in_flight_run_id: Option<&str>) -> Value {
        let status = if self.resolution == "resolved" {
            "resolved"
        } else if self.delivery == "sent" {
            "sent"
        } else {
            "pending"
        };
        let replies: Vec<Value> = self
            .replies
            .iter()
            .map(|r| {
                json!({
                    "id": r.id,
                    "author": r.author,
                    "authorKind": r.author_kind,
                    "text": r.text,
                    "ts": r.ts,
                })
            })
            .collect();
        let mut obj = json!({
            "id": self.id,
            "runId": self.run_id,
            "path": self.path,
            "version": self.version,
            "scope": self.scope,
            "side": self.side,
            "line": self.line,
            "endLine": self.end_line,
            "author": self.author,
            "authorKind": self.author_kind,
            "text": self.text,
            "snippet": self.snippet,
            "delivery": self.delivery,
            "sentAt": self.sent_at,
            "sentRunId": self.sent_run_id,
            "resolution": self.resolution,
            "resolvedAt": self.resolved_at,
            "resolvedBy": self.resolved_by,
            "status": status,
            "ts": self.ts,
            "updatedAt": self.updated_at,
            "legacy": self.legacy,
            "visibility": self.visibility,
            "replies": replies,
        });
        if let Some(ver) = current_version {
            obj["currentVersion"] = json!(ver);
            obj["outdated"] = json!(self.version != ver);
        }
        if let Some(active_id) = in_flight_run_id {
            obj["inFlightRunId"] = json!(active_id);
        }
        obj
    }
}

pub struct NewComment<'a> {
    pub run: &'a str,
    pub path: &'a str,
    pub version: &'a str,
    pub scope: Option<&'a str>,
    pub side: Option<&'a str>,
    pub line: Option<i64>,
    pub end_line: Option<i64>,
    pub author: Option<&'a str>,
    pub author_kind: Option<&'a str>,
    pub snippet: Option<&'a str>,
    pub visibility: Option<&'a str>,
    pub text: &'a str,
}

fn validate_comment_text(text: &str) -> Result<()> {
    ensure!(
        !text.trim().is_empty() && text.len() <= MAX_COMMENT_TEXT,
        "Comentário inválido"
    );
    Ok(())
}

fn normalize_comment_author(
    author: Option<&str>,
    author_kind: Option<&str>,
) -> Result<(String, String)> {
    let clean_author = match author.map(str::trim).filter(|s| !s.is_empty()) {
        Some(value) => {
            ensure!(
                value.chars().count() <= MAX_COMMENT_AUTHOR && !value.chars().any(char::is_control),
                "Autor inválido"
            );
            value.to_string()
        }
        None => "Você".to_string(),
    };
    let clean_kind = match author_kind.map(str::trim).filter(|s| !s.is_empty()) {
        Some("user") | None => "user".to_string(),
        Some("agent") => "agent".to_string(),
        Some("system") => "system".to_string(),
        Some(_) => anyhow::bail!("Tipo de autor inválido"),
    };
    Ok((clean_author, clean_kind))
}

fn normalize_comment_side(side: Option<&str>) -> Result<Option<String>> {
    match side.map(str::trim).filter(|s| !s.is_empty()) {
        None => Ok(None),
        Some("old") => Ok(Some("old".to_string())),
        Some("new") => Ok(Some("new".to_string())),
        Some(_) => anyhow::bail!("Lado do comentário inválido"),
    }
}

fn decode_run(data: &str, task_id: Option<String>) -> Result<Run> {
    let mut run: Run = serde_json::from_str(data)?;
    if run.task_id.as_deref().is_none_or(str::is_empty) {
        run.task_id = task_id
            .filter(|s| !s.is_empty())
            .or_else(|| Some(run.session.clone()));
    }
    Ok(run)
}

pub(crate) struct Store(Mutex<Connection>);

pub(crate) const SCHEMA_VERSION: i64 = 3;

pub(crate) fn schema_version(db: &Connection) -> Result<i64> {
    let version = db.pragma_query_value(None, "user_version", |row| row.get(0))?;
    ensure!(
        (0..=SCHEMA_VERSION).contains(&version),
        "Formato do banco incompatível (versão {version}, máximo {SCHEMA_VERSION})"
    );
    Ok(version)
}

pub(crate) fn snapshot(db: &Connection, target: &Path) -> Result<()> {
    let target = target.to_str().context("Caminho do backup inválido")?;
    db.execute("VACUUM INTO ?1", [target])?;
    // Windows exige acesso de escrita para FlushFileBuffers, sem truncar o snapshot.
    std::fs::File::options()
        .write(true)
        .open(target)?
        .sync_all()?;
    Ok(())
}

impl Store {
    pub fn new(home: &Path) -> Result<Self> {
        let _migration = crate::backup::lock_file(home, "migration")?;
        _migration.lock()?;
        let mut db = Connection::open(home.join("ade.sqlite3"))?;
        db.busy_timeout(Duration::from_secs(5))?;
        let version = schema_version(&db)?;
        if version < SCHEMA_VERSION {
            let existing: bool = db.query_row(
                "SELECT EXISTS(SELECT 1 FROM sqlite_schema WHERE name NOT LIKE 'sqlite_%')",
                [],
                |row| row.get(0),
            )?;
            if existing {
                let backup = tempfile::NamedTempFile::new_in(home)?;
                snapshot(&db, backup.path())
                    .context("Falha ao copiar o banco antes da migração")?;
                let path = home.join(format!("ade-schema-{version}-{}.sqlite3", uid()));
                backup.persist_noclobber(path)?;
                crate::backup::sync_directory(home)?;
            }
            let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
            tx.execute_batch(include_str!("schema.sql"))?;
            tx.commit()?;
        }
        db.execute_batch(
            "PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL; PRAGMA foreign_keys=ON;",
        )?;
        // SQLite's default lower() only handles ASCII.
        use rusqlite::functions::FunctionFlags;
        db.create_scalar_function(
            "ade_lower",
            1,
            FunctionFlags::SQLITE_UTF8 | FunctionFlags::SQLITE_DETERMINISTIC,
            |ctx| Ok(ctx.get::<String>(0)?.to_lowercase()),
        )?;
        Self::migrate(&mut db)?;
        Ok(Self(Mutex::new(db)))
    }
    fn migrate(db: &mut Connection) -> Result<()> {
        let version: u32 = db.query_row("PRAGMA user_version", [], |r| r.get(0))?;
        let has_task_id = {
            let mut stmt = db.prepare("PRAGMA table_info(runs)")?;
            let cols = stmt
                .query_map([], |r| r.get::<_, String>(1))?
                .collect::<rusqlite::Result<Vec<_>>>()?;
            cols.iter().any(|c| c == "task_id")
        };
        if !has_task_id {
            db.execute(
                "ALTER TABLE runs ADD COLUMN task_id TEXT NOT NULL DEFAULT ''",
                [],
            )?;
        }
        db.execute(
            "CREATE INDEX IF NOT EXISTS run_task ON runs(workspace, task_id, created DESC)",
            [],
        )?;
        if version < 2 {
            db.execute_batch(
                "DROP TRIGGER IF EXISTS session_reopen;
                 CREATE TRIGGER session_reopen AFTER INSERT ON runs
                 BEGIN
                     UPDATE session_labels SET archived=0
                     WHERE workspace=NEW.workspace AND (session=NEW.session OR session=NEW.task_id) AND archived=1;
                 END;",
            )?;
        }
        let needs_backfill: bool = db.query_row(
            "SELECT EXISTS(SELECT 1 FROM runs WHERE task_id='')",
            [],
            |r| r.get(0),
        )?;
        if version < 2 || needs_backfill {
            let tx = db.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
            let mut flow_state_task = HashMap::<(String, String), String>::new();
            let mut flow_state_source = HashMap::<(String, String), String>::new();
            {
                let mut fq = tx.prepare(
                    "SELECT workspace, substr(key,6), data FROM state WHERE key LIKE 'flow:%'",
                )?;
                let mut rows = fq.query([])?;
                while let Some(row) = rows.next()? {
                    let ws: String = row.get(0)?;
                    let flow_id: String = row.get(1)?;
                    let raw: String = row.get(2)?;
                    if let Ok(val) = serde_json::from_str::<Value>(&raw) {
                        if let Some(tid) = val["taskId"].as_str().filter(|s| !s.is_empty()) {
                            flow_state_task.insert((ws.clone(), flow_id.clone()), tid.to_string());
                        }
                        if let Some(sr) = val["sourceRun"].as_str().filter(|s| !s.is_empty()) {
                            flow_state_source.insert((ws, flow_id), sr.to_string());
                        }
                    }
                }
            }
            let raw_runs: Vec<(String, String, String, String, String)> = {
                let mut rq = tx.prepare(
                    "SELECT id, workspace, session, data, task_id FROM runs ORDER BY created ASC, rowid ASC",
                )?;
                rq.query_map([], |r| {
                    Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?))
                })?
                .collect::<rusqlite::Result<Vec<_>>>()?
            };
            let mut run_to_task = HashMap::<(String, String), String>::new();
            let mut session_to_task = HashMap::<(String, String), String>::new();
            let mut flow_to_task = HashMap::<(String, String), String>::new();
            let mut label_migrations = Vec::<(String, String, String)>::new();
            for (id, workspace, session, data, existing_task_id) in raw_runs {
                let parsed = serde_json::from_str::<Run>(&data).ok();
                let resolved = if !existing_task_id.is_empty() {
                    existing_task_id
                } else if let Some(tid) = parsed
                    .as_ref()
                    .and_then(|r| r.task_id.as_deref())
                    .filter(|s| !s.is_empty())
                {
                    tid.to_string()
                } else if let Some(tid) = parsed
                    .as_ref()
                    .and_then(|r| r.previous.as_ref())
                    .and_then(|p| run_to_task.get(&(workspace.clone(), p.clone())))
                {
                    tid.clone()
                } else if let Some(tid) = parsed
                    .as_ref()
                    .and_then(|r| r.replayed_from.as_ref())
                    .and_then(|p| run_to_task.get(&(workspace.clone(), p.clone())))
                {
                    tid.clone()
                } else if let Some(tid) = parsed
                    .as_ref()
                    .and_then(|r| r.parent.as_ref())
                    .and_then(|p| run_to_task.get(&(workspace.clone(), p.clone())))
                {
                    tid.clone()
                } else if let Some(flow_id) = parsed.as_ref().and_then(|r| r.flow.as_ref()) {
                    flow_state_task
                        .get(&(workspace.clone(), flow_id.clone()))
                        .cloned()
                        .or_else(|| {
                            flow_state_source
                                .get(&(workspace.clone(), flow_id.clone()))
                                .and_then(|sr| run_to_task.get(&(workspace.clone(), sr.clone())))
                                .cloned()
                        })
                        .or_else(|| {
                            flow_to_task
                                .get(&(workspace.clone(), flow_id.clone()))
                                .cloned()
                        })
                        .unwrap_or_else(|| flow_id.clone())
                } else if let Some(tid) = session_to_task.get(&(workspace.clone(), session.clone()))
                {
                    tid.clone()
                } else {
                    session.clone()
                };
                tx.execute(
                    "UPDATE runs SET task_id=?1 WHERE id=?2",
                    params![resolved, id],
                )?;
                run_to_task.insert((workspace.clone(), id), resolved.clone());
                session_to_task
                    .entry((workspace.clone(), session.clone()))
                    .or_insert_with(|| resolved.clone());
                if let Some(flow_id) = parsed.as_ref().and_then(|r| r.flow.as_ref()) {
                    flow_to_task
                        .entry((workspace.clone(), flow_id.clone()))
                        .or_insert_with(|| resolved.clone());
                }
                if session != resolved {
                    label_migrations.push((workspace, session, resolved));
                }
            }
            for (ws, old_session, task_id) in label_migrations {
                tx.execute(
                    "INSERT OR IGNORE INTO session_labels(workspace, session, title, pinned, archived)
                     SELECT workspace, ?3, title, pinned, archived
                     FROM session_labels
                     WHERE workspace=?1 AND session=?2",
                    params![ws, old_session, task_id],
                )?;
            }
            tx.pragma_update(None, "user_version", 2)?;
            tx.commit()?;
        }
        Self::migrate_v3(db)?;
        db.execute_batch(
            "CREATE TABLE IF NOT EXISTS comment_visibility (
                comment_id TEXT PRIMARY KEY REFERENCES comments(id) ON DELETE CASCADE,
                value TEXT NOT NULL CHECK(value IN ('batch','private'))
            );",
        )?;
        Ok(())
    }
    fn migrate_v3(db: &mut Connection) -> Result<()> {
        let version: u32 = db.query_row("PRAGMA user_version", [], |r| r.get(0))?;
        let has_comment_id = {
            let mut stmt = db.prepare("PRAGMA table_info(comments)")?;
            let cols = stmt
                .query_map([], |r| r.get::<_, String>(1))?
                .collect::<rusqlite::Result<Vec<_>>>()?;
            cols.iter().any(|c| c == "id")
        };
        if version < 3 || !has_comment_id {
            let tx = db.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
            if !has_comment_id {
                tx.execute_batch(
                    "CREATE TABLE comments_v3 (
                         id TEXT PRIMARY KEY,
                         run TEXT NOT NULL,
                         path TEXT NOT NULL,
                         version TEXT NOT NULL,
                         scope TEXT NOT NULL,
                         side TEXT,
                         line INTEGER,
                         end_line INTEGER,
                         author TEXT NOT NULL DEFAULT 'Você',
                         author_kind TEXT NOT NULL DEFAULT 'user',
                         text TEXT NOT NULL,
                         snippet TEXT,
                         delivery TEXT NOT NULL DEFAULT 'pending',
                         sent_at INTEGER,
                         sent_run_id TEXT,
                         resolution TEXT NOT NULL DEFAULT 'open',
                         resolved_at INTEGER,
                         resolved_by TEXT,
                         ts INTEGER NOT NULL,
                         updated_at INTEGER,
                         legacy INTEGER NOT NULL DEFAULT 0
                     );",
                )?;
                let legacy_rows: Vec<(String, String, String, i64, String, i64)> = {
                    let mut q = tx.prepare(
                        "SELECT run, path, version, line, text, ts FROM comments ORDER BY rowid ASC",
                    )?;
                    q.query_map([], |r| {
                        Ok((
                            r.get(0)?,
                            r.get(1)?,
                            r.get(2)?,
                            r.get(3)?,
                            r.get(4)?,
                            r.get(5)?,
                        ))
                    })?
                    .collect::<rusqlite::Result<Vec<_>>>()?
                };
                for (run, path, ver, line, text, ts) in legacy_rows {
                    let id = uid();
                    let (scope, start_line): (&str, Option<i64>) = if line <= 0 {
                        ("file", None)
                    } else {
                        ("line", Some(line))
                    };
                    tx.execute(
                        "INSERT INTO comments_v3(
                             id, run, path, version, scope, side, line, end_line,
                             author, author_kind, text, snippet,
                             delivery, sent_at, sent_run_id,
                             resolution, resolved_at, resolved_by,
                             ts, updated_at, legacy
                         ) VALUES(?1,?2,?3,?4,?5,NULL,?6,NULL,'Você','user',?7,NULL,'pending',NULL,NULL,'open',NULL,NULL,?8,NULL,1)",
                        params![id, run, path, ver, scope, start_line, text, ts],
                    )?;
                }
                tx.execute_batch(
                    "DROP TABLE comments; ALTER TABLE comments_v3 RENAME TO comments;",
                )?;
            }
            tx.execute_batch(
                "CREATE TABLE IF NOT EXISTS comment_replies (
                     id TEXT PRIMARY KEY,
                     comment_id TEXT NOT NULL REFERENCES comments(id) ON DELETE CASCADE,
                     author TEXT NOT NULL DEFAULT 'Você',
                     author_kind TEXT NOT NULL DEFAULT 'user',
                     text TEXT NOT NULL,
                     ts INTEGER NOT NULL
                 );
                 CREATE INDEX IF NOT EXISTS comment_run_path ON comments(run, path, ts ASC);
                 CREATE INDEX IF NOT EXISTS comment_run ON comments(run, ts ASC);
                 CREATE INDEX IF NOT EXISTS comment_reply_parent ON comment_replies(comment_id, ts ASC);",
            )?;
            tx.pragma_update(None, "user_version", 3)?;
            tx.commit()?;
        }
        Ok(())
    }
    fn db(&self) -> MutexGuard<'_, Connection> {
        self.0.lock().unwrap_or_else(|e| e.into_inner())
    }
    pub fn save_ws(&self, ws: &Workspace) -> Result<()> {
        self.db().execute(
            "INSERT OR REPLACE INTO workspaces VALUES(?1,?2,?3)",
            params![ws.id, ws.updated, serde_json::to_string(ws)?],
        )?;
        Ok(())
    }
    pub fn workspace(&self, id: &str) -> Result<Workspace> {
        let s: String = self
            .db()
            .query_row("SELECT data FROM workspaces WHERE id=?1", [id], |r| {
                r.get(0)
            })
            .context("Workspace não encontrado")?;
        Ok(serde_json::from_str(&s)?)
    }
    pub fn recent(&self) -> Result<Vec<Workspace>> {
        let db = self.db();
        let mut q = db.prepare("SELECT data FROM workspaces ORDER BY updated DESC")?;
        q.query_map([], |r| r.get::<_, String>(0))?
            .map(|row| Ok(serde_json::from_str(&row?)?))
            .collect()
    }
    pub fn open(&self, roots: Vec<std::path::PathBuf>, name: Option<String>) -> Result<Workspace> {
        self.open_workspace(roots, name, false)
    }
    pub fn open_sample(&self, root: std::path::PathBuf) -> Result<Workspace> {
        self.open_workspace(vec![root], Some("Órbita".into()), true)
    }
    fn open_workspace(
        &self,
        mut roots: Vec<std::path::PathBuf>,
        name: Option<String>,
        sample: bool,
    ) -> Result<Workspace> {
        ensure!(
            !roots.is_empty() && roots.len() <= 32,
            "Escolha de 1 a 32 pastas"
        );
        let mut unique = std::collections::HashSet::new();
        for p in &mut roots {
            *p = p
                .canonicalize()
                .with_context(|| format!("Pasta não encontrada: {}", p.display()))?;
            ensure!(p.is_dir() && p.to_str().is_some(), "Pasta inválida");
            ensure!(unique.insert(p.clone()), "Raiz duplicada");
        }
        let existing = self.recent()?.into_iter().find(|w| w.roots == roots);
        let seed_sample = sample && existing.is_none();
        let mut ws = existing.unwrap_or_else(|| Workspace {
            id: uid(),
            name: roots
                .iter()
                .map(|p| p.file_name().unwrap_or(p.as_os_str()).to_string_lossy())
                .collect::<Vec<_>>()
                .join(" + "),
            roots,
            updated: now(),
            trusted: false,
            trust_epoch: 0,
        });
        if let Some(n) = name.filter(|n| !n.trim().is_empty()) {
            ws.name = n;
        }
        ws.updated = now();
        let mut db = self.db();
        let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
        tx.execute(
            "INSERT OR REPLACE INTO workspaces VALUES(?1,?2,?3)",
            params![ws.id, ws.updated, serde_json::to_string(&ws)?],
        )?;
        if seed_sample {
            let config: Config = serde_json::from_str(&crate::files::tutorial_config())?;
            config.validate()?;
            let flow: Value = serde_json::from_str(crate::files::SAMPLE_FLOW)?;
            for (key, data) in [
                ("config", serde_json::to_string(&config)?),
                ("flows", serde_json::to_string(&[flow])?),
            ] {
                tx.execute(
                    "INSERT INTO state VALUES(?1,?2,?3)",
                    params![ws.id, key, data],
                )?;
            }
        }
        tx.execute(
            "INSERT OR REPLACE INTO state VALUES('', 'active', ?1)",
            [serde_json::to_string(&ws.id)?],
        )?;
        tx.commit()?;
        Ok(ws)
    }
    pub fn get<T: DeserializeOwned + Default>(&self, ws: &str, key: &str) -> Result<T> {
        let data: Option<String> = self
            .db()
            .query_row(
                "SELECT data FROM state WHERE workspace=?1 AND key=?2",
                [ws, key],
                |r| r.get(0),
            )
            .optional()?;
        match data {
            Some(s) => Ok(serde_json::from_str(&s)?),
            None => Ok(T::default()),
        }
    }
    pub fn put<T: Serialize>(&self, ws: &str, key: &str, data: &T) -> Result<()> {
        let s = serde_json::to_string(data)?;
        ensure!(s.len() < 16 * 1024 * 1024, "Estado muito grande");
        self.db().execute(
            "INSERT OR REPLACE INTO state VALUES(?1,?2,?3)",
            params![ws, key, s],
        )?;
        Ok(())
    }
    pub(crate) fn install_harness(
        &self,
        ws: &str,
        root: usize,
        change: crate::harness::Change,
    ) -> Result<Value> {
        let mut db = self.db();
        let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
        fn read<T: DeserializeOwned + Default>(
            tx: &rusqlite::Transaction<'_>,
            workspace: &str,
            key: &str,
        ) -> Result<T> {
            let raw: Option<String> = tx
                .query_row(
                    "SELECT data FROM state WHERE workspace=?1 AND key=?2",
                    [workspace, key],
                    |row| row.get(0),
                )
                .optional()?;
            Ok(match raw {
                Some(raw) => serde_json::from_str(&raw)?,
                None => T::default(),
            })
        }
        fn replace(current: &mut Vec<Value>, previous: &[Value], incoming: &[Value]) -> Result<()> {
            current.retain(|item| !previous.contains(item));
            for item in incoming {
                ensure!(
                    !current.iter().any(|saved| saved["id"] == item["id"]),
                    "O item {} foi editado localmente ou já existe. Preserve-o com outro ID antes de atualizar o harness.",
                    item["id"].as_str().unwrap_or_default()
                );
                current.push(item.clone());
            }
            Ok(())
        }
        let mut installed: BTreeMap<usize, crate::harness::Installed> = read(&tx, ws, "harness")?;
        let mut config: Config = read(&tx, ws, "config")?;
        let mut profiles: Vec<Value> = serde_json::from_value(json!(config.profiles))?;
        let mut flows: Vec<Value> =
            read::<Option<Vec<Value>>>(&tx, ws, "flows")?.unwrap_or_default();
        use crate::harness::{Change, Installed, previous_key, restore_token};
        let current = installed.remove(&root);
        let key = previous_key(root);
        let install = match change {
            Change::Apply(next) => Some(*next),
            Change::Remove => None,
            Change::Restore(token) => {
                let active = current.as_ref().context("Harness ativo não encontrado.")?;
                let saved: Installed = read::<Option<Installed>>(&tx, ws, &key)?
                    .context("A revisão anterior do harness não está disponível.")?;
                ensure!(
                    restore_token(active, &saved)? == token,
                    "O histórico do harness mudou. Abra a prévia novamente."
                );
                Some(saved)
            }
        };
        if let Some(next) = &install {
            next.binding.validate(&config)?;
        }
        replace(
            &mut profiles,
            current
                .as_ref()
                .map_or(&[], |item| item.profiles.as_slice()),
            install
                .as_ref()
                .map_or(&[], |item| item.profiles.as_slice()),
        )?;
        replace(
            &mut flows,
            current.as_ref().map_or(&[], |item| item.flows.as_slice()),
            install.as_ref().map_or(&[], |item| item.flows.as_slice()),
        )?;
        if let Some(next) = install {
            if let Some(old) = current.filter(|old| old != &next) {
                let raw = serde_json::to_string(&old)?;
                ensure!(
                    raw.len() < 16 * 1024 * 1024,
                    "Revisão do harness muito grande"
                );
                tx.execute(
                    "INSERT OR REPLACE INTO state VALUES(?1,?2,?3)",
                    params![ws, key, raw],
                )?;
            }
            installed.insert(root, next);
        } else {
            tx.execute(
                "DELETE FROM state WHERE workspace=?1 AND key=?2",
                [ws, &key],
            )?;
        }
        config.profiles = serde_json::from_value(json!(profiles))?;
        config.validate()?;
        for (key, data) in [
            ("config", json!(config)),
            ("flows", json!(flows)),
            ("harness", json!(installed)),
        ] {
            let raw = serde_json::to_string(&data)?;
            ensure!(raw.len() < 16 * 1024 * 1024, "Estado muito grande");
            tx.execute(
                "INSERT OR REPLACE INTO state VALUES(?1,?2,?3)",
                params![ws, key, raw],
            )?;
        }
        tx.commit()?;
        Ok(
            json!({"config": config, "flows": flows, "harnessBindings": crate::harness::bindings(&installed)}),
        )
    }

    pub fn config(&self, id: &str) -> Result<Config> {
        self.get(id, "config")
    }
    pub fn save(&self, r: &Run) -> Result<()> {
        let db = self.db();
        let task_id = r.effective_task_id();
        db.execute(
            "INSERT INTO runs(id,workspace,session,status,created,data,task_id) VALUES(?1,?2,?3,?4,?5,?6,?7) ON CONFLICT(id) DO UPDATE SET status=excluded.status, data=excluded.data, task_id=excluded.task_id",
            params![r.id, r.workspace, r.session, r.status, r.created, serde_json::to_string(r)?, task_id],
        )?;
        Ok(())
    }
    pub fn session_edit(&self, workspace: &str, id: &str, patch: &Value) -> Result<()> {
        let run = self.run(id)?;
        ensure!(run.workspace == workspace, "Execução de outro projeto");
        let task_id = run.effective_task_id().to_string();
        let title = patch
            .get("title")
            .cloned()
            .map(serde_json::from_value::<String>)
            .transpose()?;
        let title = title.as_deref().map(str::trim);
        ensure!(
            title.is_none_or(|s| s.chars().count() <= 100 && !s.chars().any(char::is_control)),
            "Use até 100 caracteres em uma linha"
        );
        let pinned = patch
            .get("pinned")
            .cloned()
            .map(serde_json::from_value::<bool>)
            .transpose()?;
        let archived = patch
            .get("archived")
            .cloned()
            .map(serde_json::from_value::<bool>)
            .transpose()?;
        ensure!(
            title.is_some() || pinned.is_some() || archived.is_some(),
            "Informe uma mudança"
        );
        let mut db = self.db();
        let tx = db.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
        let (members, active): (i64, bool) = tx.query_row(
            "SELECT count(*), coalesce(max(status IN ('queued','running','waiting','delegating','cancelling')),0) FROM runs WHERE workspace=?1 AND (task_id=?2 OR session=?3)",
            params![workspace, task_id, run.session],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )?;
        ensure!(
            members > 0 && !(active && archived == Some(true)),
            "Aguarde o término da conversa para arquivar"
        );
        tx.execute(
            "INSERT INTO session_labels(workspace,session,title,pinned,archived) VALUES (?1,?2,coalesce(?3,''),coalesce(?4,0),coalesce(?5,0)) ON CONFLICT(workspace,session) DO UPDATE SET title=coalesce(?3,title), pinned=coalesce(?4,pinned), archived=coalesce(?5,archived)",
            params![workspace, task_id, title, pinned, archived],
        )?;
        if run.session != task_id {
            tx.execute(
                "DELETE FROM session_labels WHERE workspace=?1 AND session=?2 AND NOT EXISTS(SELECT 1 FROM runs WHERE workspace=?1 AND task_id=?2)",
                params![workspace, run.session],
            )?;
        }
        tx.commit()?;
        Ok(())
    }

    /// Rank after filtering, so a match in an old attempt opens that attempt.
    pub fn sessions(
        &self,
        ws: &str,
        scope: &str,
        query: &str,
        offset: usize,
        size: usize,
    ) -> Result<Value> {
        ensure!(
            matches!(
                scope,
                "" | "inbox" | "waiting" | "active" | "failed" | "archived" | "pinned"
            ),
            "Filtro inválido"
        );
        ensure!(query.len() <= 512, "Texto de busca muito longo");
        let db = self.db();
        let mut stmt = db.prepare(
            "
          WITH members AS (
            SELECT r.task_id, r.session, r.rowid AS seq, r.created, r.data, r.status,
                   coalesce(l.title,'') AS title, coalesce(l.pinned,0) AS pinned,
                   coalesce(l.archived,0) AS archived,
                   count(*) OVER (PARTITION BY r.task_id) AS total,
                   max(r.status IN ('waiting','queued','running','delegating','cancelling')) OVER (PARTITION BY r.task_id) AS active,
                   max(json_extract(r.data,'$.flow') IS NOT NULL) OVER (PARTITION BY r.task_id) AS has_flow,
                   max(json_extract(r.data,'$.mode') = 'isolated') OVER (PARTITION BY r.task_id) AS has_isolated,
                   sum(CASE WHEN r.status='waiting' THEN 1 ELSE 0 END) OVER (PARTITION BY r.task_id) AS waiting_approvals,
                   sum(json_extract(r.data,'$.cost')) OVER (PARTITION BY r.task_id) AS total_cost,
                   sum(CASE WHEN json_extract(r.data,'$.started') IS NOT NULL AND json_extract(r.data,'$.finished') IS NOT NULL
                       THEN CASE WHEN json_extract(r.data,'$.finished') > json_extract(r.data,'$.started')
                            THEN json_extract(r.data,'$.finished') - json_extract(r.data,'$.started') ELSE 0 END END) OVER (PARTITION BY r.task_id) AS total_duration
            FROM runs r LEFT JOIN session_labels l ON r.workspace=l.workspace AND l.session=r.task_id
            WHERE r.workspace=?1
          ), matches AS (
            SELECT *, row_number() OVER (PARTITION BY task_id ORDER BY (status='waiting') DESC, created DESC, seq DESC) AS position
            FROM members
            WHERE (CASE ?2 WHEN 'archived' THEN archived WHEN 'pinned' THEN pinned AND NOT archived
                   WHEN 'active' THEN status IN ('queued','running','delegating','waiting','cancelling')
                   WHEN 'waiting' THEN status='waiting'
                   WHEN 'failed' THEN NOT archived AND status IN ('failed','interrupted','blocked')
                   ELSE NOT archived END)
             AND (?3='' OR instr(ade_lower(title || ' ' || task_id || ' ' || json_extract(data,'$.prompt') || ' ' || json_extract(data,'$.runtime') || ' ' || json_extract(data,'$.agent') || ' ' || json_extract(data,'$.id') || ' ' || coalesce(json_extract(data,'$.summary'),'')),?3)>0)
          )
          SELECT data,task_id,title,pinned,archived,total,active,has_flow,has_isolated,waiting_approvals,total_cost,total_duration,count(*) OVER()
          FROM matches WHERE position=1
          ORDER BY (status='waiting') DESC,pinned DESC,created DESC,seq DESC LIMIT ?4 OFFSET ?5",
        )?;
        let mut rows = stmt.query(params![
            ws,
            scope,
            query.trim().to_lowercase(),
            size.clamp(1, 150) as i64,
            i64::try_from(offset)?
        ])?;
        let mut sessions = Vec::new();
        let mut count = 0;
        while let Some(row) = rows.next()? {
            let task_id = row.get::<_, String>(1)?;
            let run = decode_run(&row.get::<_, String>(0)?, Some(task_id.clone()))?;
            count = row.get::<_, i64>(12)?;
            sessions.push(json!({
                "run": run,
                "taskId": task_id,
                "title": row.get::<_, String>(2)?,
                "pinned": row.get::<_, bool>(3)?,
                "archived": row.get::<_, bool>(4)?,
                "total": row.get::<_, i64>(5)?,
                "active": row.get::<_, bool>(6)?,
                "hasFlow": row.get::<_, bool>(7)?,
                "hasIsolated": row.get::<_, bool>(8)?,
                "waitingApprovals": row.get::<_, i64>(9)?,
                "cost": row.get::<_, Option<f64>>(10)?,
                "durationMs": row.get::<_, Option<i64>>(11)?
            }));
        }
        Ok(json!({"sessions":sessions,"count":count}))
    }
    pub fn run(&self, id: &str) -> Result<Run> {
        self.find_run(id)?.context("Execução inexistente")
    }
    pub fn find_run(&self, id: &str) -> Result<Option<Run>> {
        let data: Option<(String, String)> = self
            .db()
            .query_row("SELECT data, task_id FROM runs WHERE id=?1", [id], |r| {
                Ok((r.get(0)?, r.get(1)?))
            })
            .optional()?;
        data.map(|(data, task_id)| decode_run(&data, Some(task_id)))
            .transpose()
    }
    pub fn has_event(&self, id: &str, kind: &str) -> Result<bool> {
        Ok(self.db().query_row(
            "SELECT EXISTS(SELECT 1 FROM events WHERE run=?1 AND kind=?2)",
            params![id, kind],
            |r| r.get(0),
        )?)
    }
    pub fn transfer_decisions(&self, id: &str) -> Result<Vec<Value>> {
        let db = self.db();
        let mut q = db.prepare(
            "SELECT seq,kind,payload FROM events WHERE run=?1 AND kind IN ('decision','redirect','applied')
             ORDER BY seq DESC LIMIT 500",
        )?;
        let mut rows = q.query([id])?;
        let mut decisions = vec![];
        while let Some(row) = rows.next()? {
            let data: Value = serde_json::from_str(&row.get::<_, String>(2)?)?;
            decisions.push(
                json!({"seq":row.get::<_, i64>(0)?,"kind":row.get::<_, String>(1)?,"data":data}),
            );
        }
        decisions.reverse();
        Ok(decisions)
    }
    pub fn runs(
        &self,
        ws: &str,
        session: &str,
        task_id: &str,
        active: bool,
        limit: usize,
        offset: usize,
    ) -> Result<Vec<Run>> {
        let db = self.db();
        let mut q = db.prepare(
            "SELECT data, task_id FROM runs WHERE (?1='' OR workspace=?1) AND (?2='' OR session=?2) AND (?3='' OR task_id=?3) AND (?4=0 OR status IN ('queued','running','waiting','cancelling','delegating')) ORDER BY created DESC,rowid DESC LIMIT ?5 OFFSET ?6",
        )?;
        q.query_map(
            params![
                ws,
                session,
                task_id,
                active,
                limit.min(500) as i64,
                offset as i64
            ],
            |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)),
        )?
        .map(|row| {
            let (data, tid) = row?;
            decode_run(&data, Some(tid))
        })
        .collect()
    }
    pub fn linked_runs(&self, ws: &str, id: &str) -> Result<Vec<Run>> {
        let db = self.db();
        let mut q = db.prepare(
            "SELECT data FROM runs AS r WHERE workspace=?1 AND id<>?2 AND (
                json_extract(data,'$.parent')=?2 OR json_extract(data,'$.previous')=?2
                OR json_extract(data,'$.replayedFrom')=?2 OR json_extract(data,'$.supersedes')=?2
                OR EXISTS(SELECT 1 FROM json_each(r.data,'$.inputs') WHERE value=?2)
                OR (json_type(data,'$.inputs') IS NULL AND EXISTS(
                    SELECT 1 FROM events e WHERE e.run=r.id AND (
                        (e.kind='integrate' AND json_extract(e.payload,'$.input')=?2)
                        OR (e.kind='queued' AND EXISTS(
                            SELECT 1 FROM json_each(e.payload,'$.request.inputs') WHERE value=?2
                        ))
                    )
                ))
            ) ORDER BY created DESC,rowid DESC",
        )?;
        q.query_map(params![ws, id], |r| r.get::<_, String>(0))?
            .map(|row| Ok(serde_json::from_str(&row?)?))
            .collect()
    }
    pub fn event(&self, id: &str, kind: &str, payload: &Value) -> Result<i64> {
        let db = self.db();
        db.execute(
            "INSERT INTO events(run,ts,kind,payload) VALUES(?1,?2,?3,?4)",
            params![id, now(), kind, serde_json::to_string(payload)?],
        )?;
        Ok(db.last_insert_rowid())
    }
    pub fn flows(&self, ws: &str, active: bool) -> Result<Vec<(String, String)>> {
        let db = self.db();
        let mut q=db.prepare("SELECT workspace,substr(key,6) FROM state WHERE key LIKE 'flow:%' AND (?1='' OR workspace=?1) AND (?2=0 OR json_extract(data,'$.status') IN ('running','waiting')) ORDER BY json_extract(data,'$.started') DESC LIMIT ?3")?;
        let rows = q.query_map(params![ws, active, if active { -1 } else { 60 }], |r| {
            Ok((r.get(0)?, r.get(1)?))
        })?;
        Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?)
    }
    pub fn trigger_flows(&self, ws: &str, trigger: &str) -> Result<Vec<String>> {
        let db = self.db();
        let mut q = db.prepare(
            "SELECT substr(key,6) FROM state WHERE workspace=?1 AND key LIKE 'flow:%'
             AND json_extract(data,'$.trigger.id')=?2
             AND json_extract(data,'$.status') IN ('running','waiting','uncertain','interrupted')",
        )?;
        Ok(q.query_map([ws, trigger], |r| r.get(0))?
            .collect::<rusqlite::Result<Vec<_>>>()?)
    }
    pub fn flow_successor(&self, workspace: &str, original: &str) -> Result<String> {
        let db = self.db();
        Ok(db.query_row(
            "WITH RECURSIVE successors(key) AS (
                SELECT 'flow:' || ?2
                UNION
                SELECT s.key FROM state s JOIN successors p
                ON 'flow:' || json_extract(s.data, '$.previous') = p.key
                WHERE s.workspace = ?1 AND s.key LIKE 'flow:%'
             ) SELECT substr(s.key,6) FROM state s JOIN successors p ON s.key = p.key
             WHERE s.workspace = ?1 ORDER BY json_extract(s.data, '$.started') DESC, s.rowid DESC LIMIT 1",
            params![workspace, original],
            |r| r.get(0),
        )?)
    }
    pub fn flow_attempts(&self, ws: &str, id: &str) -> Result<Vec<Run>> {
        let db = self.db();
        let mut q = db.prepare("SELECT data FROM runs WHERE workspace=?1 AND json_extract(data,'$.flow')=?2 ORDER BY created,rowid")?;
        q.query_map(params![ws, id], |r| r.get::<_, String>(0))?
            .map(|row| Ok(serde_json::from_str(&row?)?))
            .collect()
    }
    pub fn descendants(&self, id: &str) -> Result<Vec<Run>> {
        let db = self.db();
        let mut q = db.prepare(
            "WITH RECURSIVE tree(id) AS (
                 SELECT id FROM runs WHERE json_extract(data,'$.parent')=?1
                 UNION
                 SELECT runs.id FROM runs JOIN tree ON json_extract(runs.data,'$.parent')=tree.id
             ) SELECT data FROM runs JOIN tree ON tree.id=runs.id ORDER BY created,runs.rowid",
        )?;
        q.query_map([id], |r| r.get::<_, String>(0))?
            .map(|row| Ok(serde_json::from_str(&row?)?))
            .collect()
    }
    pub fn all_active(&self, ws: &str) -> Result<Vec<Run>> {
        let db = self.db();
        let mut q = db.prepare(
            "SELECT data, task_id FROM runs WHERE (?1='' OR workspace=?1) AND status IN ('queued','running','waiting','cancelling','delegating') ORDER BY created DESC,rowid DESC",
        )?;
        q.query_map([ws], |r| {
            Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?))
        })?
        .map(|row| {
            let (data, tid) = row?;
            decode_run(&data, Some(tid))
        })
        .collect()
    }
    pub fn expired(&self, ws: &str, before: i64) -> Result<Vec<(Run, bool, bool)>> {
        let db = self.db();
        let mut q = db.prepare(
            "WITH flow_refs AS MATERIALIZED (
                SELECT DISTINCT value.atom AS id FROM state, json_tree(state.data) AS value
                WHERE state.workspace=?1 AND state.key GLOB 'flow:*' AND value.type='text'
             )
             SELECT r.data, r.task_id, coalesce(l.pinned,0), f.id IS NOT NULL
             FROM runs r
             LEFT JOIN session_labels l ON l.workspace=r.workspace AND l.session=r.task_id
             LEFT JOIN flow_refs f ON f.id=r.id
             WHERE r.workspace=?1 AND json_extract(r.data,'$.finished') < ?2
             ORDER BY r.created,r.id",
        )?;
        q.query_map(params![ws, before], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, bool>(2)?,
                row.get::<_, bool>(3)?,
            ))
        })?
        .map(|row| {
            let (data, task_id, pinned, referenced) = row?;
            Ok((decode_run(&data, Some(task_id))?, pinned, referenced))
        })
        .collect()
    }
    pub fn events(&self, id: &str, after: i64, before: i64, limit: usize) -> Result<Vec<Value>> {
        let db = self.db();
        let order = if after > 0 { "ASC" } else { "DESC" };
        let mut q=db.prepare(&format!("SELECT seq,ts,kind,payload FROM events WHERE run=?1 AND seq>?2 AND (?3=0 OR seq<?3) ORDER BY seq {order} LIMIT ?4"))?;
        let mut rows = q
            .query_map(params![id, after, before, limit.min(500) as i64], |r| {
                Ok((
                    r.get::<_, i64>(0)?,
                    r.get::<_, i64>(1)?,
                    r.get::<_, String>(2)?,
                    r.get::<_, String>(3)?,
                ))
            })?
            .map(|row| {
                let (seq, ts, kind, s) = row?;
                Ok(json!({"seq":seq,"ts":ts,"kind":kind,"data":serde_json::from_str::<Value>(&s)?}))
            })
            .collect::<Result<Vec<_>>>()?;
        if after == 0 {
            rows.reverse();
        }
        Ok(rows)
    }
    pub fn comment_create(&self, input: NewComment<'_>) -> Result<String> {
        ensure!(
            input
                .visibility
                .is_none_or(|value| matches!(value, "batch" | "private")),
            "Visibilidade de comentário inválida"
        );
        let path = input.path.trim();
        let version = input.version.trim();
        ensure!(
            !path.is_empty()
                && path.len() <= MAX_COMMENT_PATH
                && !path.chars().any(char::is_control),
            "Caminho inválido"
        );
        ensure!(
            !version.is_empty()
                && version.len() <= MAX_COMMENT_VERSION
                && !version.chars().any(char::is_control),
            "Versão inválida"
        );
        validate_comment_text(input.text)?;
        let (author, author_kind) = normalize_comment_author(input.author, input.author_kind)?;
        let snippet = match input.snippet.filter(|s| !s.is_empty()) {
            Some(s) => {
                ensure!(s.len() <= MAX_COMMENT_SNIPPET, "Trecho muito grande");
                Some(s.to_string())
            }
            None => None,
        };
        let side = normalize_comment_side(input.side)?;
        if let Some(l) = input.line {
            ensure!((0..=MAX_COMMENT_LINE).contains(&l), "Linha inválida");
        }
        if let Some(e) = input.end_line {
            ensure!((0..=MAX_COMMENT_LINE).contains(&e), "Linha final inválida");
        }
        let (scope, side, line, end_line): (&str, Option<String>, Option<i64>, Option<i64>) =
            match input.scope.map(str::trim).filter(|s| !s.is_empty()) {
                Some("file") => {
                    ensure!(
                        side.is_none()
                            && input.line.is_none_or(|l| l == 0)
                            && input.end_line.is_none_or(|e| e == 0),
                        "Comentário de arquivo não deve informar linha ou lado"
                    );
                    ("file", None, None, None)
                }
                Some("line") => {
                    let l = input.line.filter(|&l| l >= 1).context("Linha inválida")?;
                    ensure!(
                        input.end_line.is_none_or(|e| e == l),
                        "Comentário de linha não deve informar intervalo"
                    );
                    ("line", side, Some(l), None)
                }
                Some("range") => {
                    let s = side.context("Intervalo exige o lado da alteração")?;
                    let l = input
                        .line
                        .filter(|&l| l >= 1)
                        .context("Linha inicial inválida")?;
                    let e = input
                        .end_line
                        .filter(|&e| e > l)
                        .context("Linha final inválida")?;
                    ensure!(e - l <= MAX_COMMENT_RANGE_SPAN, "Intervalo muito grande");
                    ("range", Some(s), Some(l), Some(e))
                }
                Some(_) => anyhow::bail!("Escopo de comentário inválido"),
                None => match (input.line, input.end_line) {
                    (None, None) | (Some(0), None) | (Some(0), Some(0)) => {
                        ensure!(side.is_none(), "Comentário de arquivo não aceita lado");
                        ("file", None, None, None)
                    }
                    (Some(l), Some(e)) if l >= 1 => {
                        ensure!(e >= l, "Linha final inválida");
                        if e > l {
                            let s = side.context("Intervalo exige o lado da alteração")?;
                            ensure!(e - l <= MAX_COMMENT_RANGE_SPAN, "Intervalo muito grande");
                            ("range", Some(s), Some(l), Some(e))
                        } else {
                            ("line", side, Some(l), None)
                        }
                    }
                    (Some(l), None) if l >= 1 => ("line", side, Some(l), None),
                    _ => anyhow::bail!("Linha inválida"),
                },
            };

        let mut db = self.db();
        let tx = db.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
        let existing: i64 = tx.query_row(
            "SELECT COUNT(*) FROM comments WHERE run=?1 AND path=?2",
            params![input.run, path],
            |r| r.get(0),
        )?;
        ensure!(
            existing < MAX_COMMENTS_PER_FILE,
            "Limite de comentários por arquivo atingido"
        );
        let id = uid();
        tx.execute(
            "INSERT INTO comments(
                 id, run, path, version, scope, side, line, end_line,
                 author, author_kind, text, snippet,
                 delivery, sent_at, sent_run_id,
                 resolution, resolved_at, resolved_by,
                 ts, updated_at, legacy
             ) VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,'pending',NULL,NULL,'open',NULL,NULL,?13,NULL,0)",
            params![
                id,
                input.run,
                path,
                version,
                scope,
                side,
                line,
                end_line,
                author,
                author_kind,
                input.text,
                snippet,
                now()
            ],
        )?;
        if let Some(value) = input.visibility {
            tx.execute(
                "INSERT INTO comment_visibility(comment_id, value) VALUES(?1, ?2)",
                params![id, value],
            )?;
        }
        tx.commit()?;
        Ok(id)
    }
    pub fn comment_visibility(&self, run: &str, id: &str, value: &str) -> Result<String> {
        ensure!(
            matches!(value, "batch" | "private" | "manual"),
            "Visibilidade de comentário inválida"
        );
        let mut db = self.db();
        let tx = db.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
        let path: String = tx
            .query_row(
                "SELECT path FROM comments WHERE run=?1 AND id=?2 AND delivery='pending'",
                params![run, id],
                |row| row.get(0),
            )
            .context("Comentário pendente não encontrado")?;
        if value == "manual" {
            tx.execute("DELETE FROM comment_visibility WHERE comment_id=?1", [id])?;
        } else {
            tx.execute(
                "INSERT INTO comment_visibility(comment_id, value) VALUES(?1, ?2)
                 ON CONFLICT(comment_id) DO UPDATE SET value=excluded.value",
                params![id, value],
            )?;
        }
        tx.commit()?;
        Ok(path)
    }
    pub fn comment_edit(&self, run: &str, comment_id: &str, text: &str) -> Result<String> {
        crate::valid_id(comment_id)?;
        validate_comment_text(text)?;
        let db = self.db();
        let path: String = db
            .query_row(
                "SELECT path FROM comments WHERE id=?1 AND run=?2",
                params![comment_id, run],
                |r| r.get(0),
            )
            .context("Comentário não encontrado")?;
        db.execute(
            "UPDATE comments SET text=?1, updated_at=?2 WHERE id=?3 AND run=?4",
            params![text, now(), comment_id, run],
        )?;
        Ok(path)
    }
    pub fn comment_reply(
        &self,
        run: &str,
        comment_id: &str,
        text: &str,
        author: Option<&str>,
        author_kind: Option<&str>,
    ) -> Result<String> {
        crate::valid_id(comment_id)?;
        validate_comment_text(text)?;
        let (author, author_kind) = normalize_comment_author(author, author_kind)?;
        let db = self.db();
        let path: String = db
            .query_row(
                "SELECT path FROM comments WHERE id=?1 AND run=?2",
                params![comment_id, run],
                |r| r.get(0),
            )
            .context("Comentário não encontrado")?;
        let reply_count: i64 = db.query_row(
            "SELECT COUNT(*) FROM comment_replies WHERE comment_id=?1",
            [comment_id],
            |r| r.get(0),
        )?;
        ensure!(
            reply_count < MAX_REPLIES_PER_COMMENT,
            "Limite de respostas atingido"
        );
        db.execute(
            "INSERT INTO comment_replies(id, comment_id, author, author_kind, text, ts) VALUES(?1,?2,?3,?4,?5,?6)",
            params![uid(), comment_id, author, author_kind, text, now()],
        )?;
        Ok(path)
    }
    pub fn comment_status(
        &self,
        run: &str,
        comment_id: &str,
        resolution: Option<&str>,
        delivery: Option<&str>,
        actor: Option<&str>,
        sent_run_id: Option<&str>,
    ) -> Result<String> {
        crate::valid_id(comment_id)?;
        ensure!(
            resolution.is_some() || delivery.is_some(),
            "Informe resolution ou delivery"
        );
        let run_ws = self.run(run)?.workspace;
        let resolved_actor = normalize_comment_author(actor, None)?.0;
        if let Some(target_run_id) = sent_run_id.filter(|s| !s.is_empty()) {
            crate::valid_id(target_run_id)?;
            let target_run = self.run(target_run_id)?;
            ensure!(target_run.workspace == run_ws, "Execução de outro projeto");
        }
        let mut db = self.db();
        let tx = db.transaction()?;
        let path: String = tx
            .query_row(
                "SELECT path FROM comments WHERE id=?1 AND run=?2",
                params![comment_id, run],
                |r| r.get(0),
            )
            .context("Comentário não encontrado")?;
        let ts = now();
        if let Some(res) = resolution {
            match res {
                "resolved" => {
                    tx.execute(
                        "UPDATE comments SET resolution='resolved', resolved_at=?1, resolved_by=?2 WHERE id=?3 AND run=?4",
                        params![ts, resolved_actor, comment_id, run],
                    )?;
                }
                "open" => {
                    tx.execute(
                        "UPDATE comments SET resolution='open', resolved_at=NULL, resolved_by=NULL WHERE id=?1 AND run=?2",
                        params![comment_id, run],
                    )?;
                }
                _ => anyhow::bail!("Estado de resolução inválido"),
            }
        }
        if let Some(del) = delivery {
            match del {
                "sent" => {
                    let target = sent_run_id.filter(|s| !s.is_empty());
                    tx.execute(
                        "UPDATE comments SET delivery='sent', sent_at=?1, sent_run_id=?2 WHERE id=?3 AND run=?4",
                        params![ts, target, comment_id, run],
                    )?;
                }
                "pending" => {
                    tx.execute(
                        "UPDATE comments SET delivery='pending', sent_at=NULL, sent_run_id=NULL WHERE id=?1 AND run=?2",
                        params![comment_id, run],
                    )?;
                }
                _ => anyhow::bail!("Estado de envio inválido"),
            }
        }
        tx.commit()?;
        Ok(path)
    }
    fn fetch_comments_with_replies(
        &self,
        where_sql: &str,
        query_params: Vec<rusqlite::types::Value>,
    ) -> Result<Vec<StoredComment>> {
        let db = self.db();
        let sql = format!(
            "SELECT id, run, path, version, scope, side, line, end_line,
                    author, author_kind, text, snippet,
                    delivery, sent_at, sent_run_id,
                    resolution, resolved_at, resolved_by,
                    ts, updated_at, legacy,
                    (SELECT value FROM comment_visibility WHERE comment_id = comments.id)
             FROM comments
             WHERE {where_sql}
             ORDER BY ts ASC, rowid ASC"
        );
        let mut rows: Vec<StoredComment> = {
            let mut q = db.prepare(&sql)?;
            let mapped = q.query_map(rusqlite::params_from_iter(query_params), |r| {
                Ok(StoredComment {
                    id: r.get(0)?,
                    run_id: r.get(1)?,
                    path: r.get(2)?,
                    version: r.get(3)?,
                    scope: r.get(4)?,
                    side: r.get(5)?,
                    line: r.get(6)?,
                    end_line: r.get(7)?,
                    author: r.get(8)?,
                    author_kind: r.get(9)?,
                    text: r.get(10)?,
                    snippet: r.get(11)?,
                    delivery: r.get(12)?,
                    sent_at: r.get(13)?,
                    sent_run_id: r.get(14)?,
                    resolution: r.get(15)?,
                    resolved_at: r.get(16)?,
                    resolved_by: r.get(17)?,
                    ts: r.get(18)?,
                    updated_at: r.get(19)?,
                    legacy: r.get::<_, i64>(20)? != 0,
                    visibility: r.get(21)?,
                    replies: Vec::new(),
                })
            })?;
            mapped.collect::<rusqlite::Result<Vec<_>>>()?
        };
        if rows.is_empty() {
            return Ok(Vec::new());
        }
        let mut replies_map: HashMap<String, Vec<ReviewCommentReplyInput>> = HashMap::new();
        {
            let placeholders = (1..=rows.len())
                .map(|i| format!("?{i}"))
                .collect::<Vec<_>>()
                .join(",");
            let reply_sql = format!(
                "SELECT id, comment_id, author, author_kind, text, ts
                 FROM comment_replies
                 WHERE comment_id IN ({placeholders})
                 ORDER BY ts ASC, rowid ASC"
            );
            let mut rq = db.prepare(&reply_sql)?;
            let ids: Vec<rusqlite::types::Value> =
                rows.iter().map(|r| r.id.clone().into()).collect();
            let mut reply_rows = rq.query(rusqlite::params_from_iter(ids))?;
            while let Some(rr) = reply_rows.next()? {
                let comment_id: String = rr.get(1)?;
                replies_map
                    .entry(comment_id)
                    .or_default()
                    .push(ReviewCommentReplyInput {
                        id: rr.get(0)?,
                        author: rr.get(2)?,
                        author_kind: rr.get(3)?,
                        text: rr.get(4)?,
                        ts: rr.get(5)?,
                    });
            }
        }
        for row in &mut rows {
            if let Some(replies) = replies_map.remove(&row.id) {
                row.replies = replies;
            }
        }
        Ok(rows)
    }
    fn load_comments_with_replies(
        &self,
        where_sql: &str,
        query_params: Vec<rusqlite::types::Value>,
        current_version: Option<&str>,
    ) -> Result<Vec<Value>> {
        let rows = self.fetch_comments_with_replies(where_sql, query_params)?;
        Ok(rows
            .into_iter()
            .map(|r| r.to_json(current_version, None))
            .collect())
    }
    pub(crate) fn comments_for_run(&self, run: &str) -> Result<Vec<StoredComment>> {
        self.fetch_comments_with_replies("run=?1", vec![run.to_string().into()])
    }
    pub(crate) fn comments_by_ids(&self, run: &str, ids: &[String]) -> Result<Vec<StoredComment>> {
        let mut unique = Vec::new();
        let mut seen = HashSet::new();
        for id in ids {
            crate::valid_id(id)?;
            if seen.insert(id.clone()) {
                unique.push(id.clone());
            }
        }
        if unique.is_empty() {
            return Ok(Vec::new());
        }
        let placeholders = (2..=unique.len() + 1)
            .map(|i| format!("?{i}"))
            .collect::<Vec<_>>()
            .join(",");
        let mut params_vec: Vec<rusqlite::types::Value> = Vec::with_capacity(unique.len() + 1);
        params_vec.push(run.to_string().into());
        for id in &unique {
            params_vec.push(id.clone().into());
        }
        let rows = self.fetch_comments_with_replies(
            &format!("run=?1 AND id IN ({placeholders})"),
            params_vec,
        )?;
        let mut by_id: HashMap<String, StoredComment> =
            rows.into_iter().map(|c| (c.id.clone(), c)).collect();
        let mut ordered = Vec::with_capacity(unique.len());
        for id in unique {
            let item = by_id.remove(&id).with_context(|| {
                format!("Comentário de revisão não encontrado nesta proposta: {id}")
            })?;
            ordered.push(item);
        }
        Ok(ordered)
    }
    pub(crate) fn mark_comments_sent(
        &self,
        source_run: &str,
        ids: &[String],
        sent_run_id: &str,
    ) -> Result<usize> {
        if ids.is_empty() {
            return Ok(0);
        }
        crate::valid_id(sent_run_id)?;
        let src = self.run(source_run)?;
        let target = self.run(sent_run_id)?;
        ensure!(
            src.workspace == target.workspace,
            "Execução de outro projeto"
        );
        let mut unique = Vec::new();
        let mut seen = HashSet::new();
        for id in ids {
            crate::valid_id(id)?;
            if seen.insert(id.clone()) {
                unique.push(id.clone());
            }
        }
        let mut db = self.db();
        let tx = db.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
        let ts = now();
        let mut updated = 0usize;
        for id in unique {
            let count = tx.execute(
                "UPDATE comments SET delivery='sent', sent_at=?1, sent_run_id=?2 WHERE run=?3 AND id=?4",
                params![ts, sent_run_id, source_run, id],
            )?;
            updated += count;
        }
        tx.commit()?;
        Ok(updated)
    }
    pub fn comments(
        &self,
        run: &str,
        path: &str,
        current_version: Option<&str>,
    ) -> Result<Vec<Value>> {
        self.load_comments_with_replies(
            "run=?1 AND path=?2",
            vec![run.to_string().into(), path.to_string().into()],
            current_version,
        )
    }
    pub fn resolve_task_id(&self, ws: &str, id: &str) -> Result<Option<String>> {
        let db = self.db();
        for sql in [
            "SELECT task_id FROM runs WHERE workspace=?1 AND task_id=?2 LIMIT 1",
            "SELECT task_id FROM runs WHERE workspace=?1 AND id=?2 LIMIT 1",
            "SELECT task_id FROM runs WHERE workspace=?1 AND session=?2 ORDER BY created ASC LIMIT 1",
        ] {
            if let Some(found) = db
                .query_row(sql, params![ws, id], |r| r.get::<_, String>(0))
                .optional()?
                && !found.is_empty()
            {
                return Ok(Some(found));
            }
        }
        Ok(None)
    }
    pub fn session_label(&self, ws: &str, task_id: &str) -> Result<(String, bool, bool)> {
        let row = self
            .db()
            .query_row(
                "SELECT title, pinned, archived FROM session_labels WHERE workspace=?1 AND session=?2",
                params![ws, task_id],
                |r| {
                    Ok((
                        r.get::<_, String>(0)?,
                        r.get::<_, bool>(1)?,
                        r.get::<_, bool>(2)?,
                    ))
                },
            )
            .optional()?;
        Ok(row.unwrap_or((String::new(), false, false)))
    }
    pub fn comments_for_runs(&self, run_ids: &[String]) -> Result<Vec<Value>> {
        if run_ids.is_empty() {
            return Ok(Vec::new());
        }
        let placeholders = (1..=run_ids.len())
            .map(|i| format!("?{i}"))
            .collect::<Vec<_>>()
            .join(",");
        let params: Vec<rusqlite::types::Value> =
            run_ids.iter().map(|id| id.clone().into()).collect();
        self.load_comments_with_replies(&format!("run IN ({placeholders})"), params, None)
    }
    pub fn events_for_run_kinds(
        &self,
        run_id: &str,
        kinds: &[&str],
        limit: usize,
    ) -> Result<Vec<Value>> {
        if kinds.is_empty() {
            return Ok(Vec::new());
        }
        let placeholders = (2..=kinds.len() + 1)
            .map(|i| format!("?{i}"))
            .collect::<Vec<_>>()
            .join(",");
        let limit_idx = kinds.len() + 2;
        let sql = format!(
            "SELECT seq, ts, kind, payload FROM events WHERE run=?1 AND kind IN ({placeholders}) ORDER BY seq DESC LIMIT ?{limit_idx}"
        );
        let db = self.db();
        let mut q = db.prepare(&sql)?;
        let mut params_vec: Vec<rusqlite::types::Value> = Vec::with_capacity(kinds.len() + 2);
        params_vec.push(run_id.to_string().into());
        for kind in kinds {
            params_vec.push((*kind).to_string().into());
        }
        params_vec.push((limit.min(500) as i64).into());
        let mut rows = q
            .query_map(rusqlite::params_from_iter(params_vec), |r| {
                Ok((
                    r.get::<_, i64>(0)?,
                    r.get::<_, i64>(1)?,
                    r.get::<_, String>(2)?,
                    r.get::<_, String>(3)?,
                ))
            })?
            .map(|row| {
                let (seq, ts, kind, s) = row?;
                Ok(json!({"seq":seq,"ts":ts,"kind":kind,"data":serde_json::from_str::<Value>(&s)?}))
            })
            .collect::<Result<Vec<_>>>()?;
        rows.reverse();
        Ok(rows)
    }
    pub fn delete(&self, id: &str) -> Result<()> {
        let mut db = self.db();
        let tx = db.transaction()?;
        let target: Option<(String, String, String)> = tx
            .query_row(
                "SELECT workspace, session, task_id FROM runs WHERE id=?1",
                [id],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            )
            .optional()?;
        tx.execute(
            "DELETE FROM comment_replies WHERE comment_id IN (SELECT id FROM comments WHERE run=?1)",
            [id],
        )?;
        for table in ["comments", "events"] {
            tx.execute(&format!("DELETE FROM {table} WHERE run=?1"), [id])?;
        }
        tx.execute("DELETE FROM runs WHERE id=?1", [id])?;
        if let Some((ws, session, task_id)) = target {
            for label_key in [session, task_id] {
                if !label_key.is_empty() {
                    tx.execute(
                        "DELETE FROM session_labels WHERE workspace=?1 AND session=?2 AND NOT EXISTS(SELECT 1 FROM runs WHERE workspace=?1 AND (task_id=?2 OR session=?2))",
                        params![ws, label_key],
                    )?;
                }
            }
        }
        tx.commit()?;
        Ok(())
    }
}
