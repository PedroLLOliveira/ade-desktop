use crate::{Config, Run, Workspace, now, uid};
use anyhow::{Context, Result, ensure};
use rusqlite::{Connection, OptionalExtension, TransactionBehavior, params};
use serde::{Serialize, de::DeserializeOwned};
use serde_json::{Value, json};
use std::{
    path::Path,
    sync::{Mutex, MutexGuard},
    time::Duration,
};

pub(crate) struct Store(Mutex<Connection>);

pub(crate) const SCHEMA_VERSION: i64 = 1;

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
    std::fs::File::open(target)?.sync_all()?;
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
            match version {
                0 => tx.execute_batch(include_str!("schema.sql"))?,
                _ => unreachable!("versão validada"),
            }
            tx.pragma_update(None, "user_version", SCHEMA_VERSION)?;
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
        Ok(Self(Mutex::new(db)))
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
            let config: Config = serde_json::from_str(crate::files::SAMPLE_CONFIG)?;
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
    pub fn config(&self, id: &str) -> Result<Config> {
        self.get(id, "config")
    }
    pub fn save(&self, r: &Run) -> Result<()> {
        let db = self.db();
        db.execute("INSERT INTO runs VALUES(?1,?2,?3,?4,?5,?6) ON CONFLICT(id) DO UPDATE SET status=excluded.status, data=excluded.data",params![r.id,r.workspace,r.session,r.status,r.created,serde_json::to_string(r)?])?;
        Ok(())
    }
    pub fn session_edit(&self, workspace: &str, id: &str, patch: &Value) -> Result<()> {
        let run = self.run(id)?;
        ensure!(run.workspace == workspace, "Execução de outro projeto");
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
        let (members,active):(i64,bool)=tx.query_row("SELECT count(*), coalesce(max(status IN ('queued','running','waiting','delegating','cancelling')),0) FROM runs WHERE workspace=?1 AND session=?2",params![workspace,run.session],|row|Ok((row.get(0)?,row.get(1)?)))?;
        ensure!(
            members > 0 && !(active && archived == Some(true)),
            "Aguarde o término da conversa para arquivar"
        );
        tx.execute("INSERT INTO session_labels(workspace,session,title,pinned,archived) VALUES (?1,?2,coalesce(?3,''),coalesce(?4,0),coalesce(?5,0)) ON CONFLICT(workspace,session) DO UPDATE SET title=coalesce(?3,title), pinned=coalesce(?4,pinned), archived=coalesce(?5,archived)", params![workspace,run.session,title,pinned,archived])?;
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
        let mut stmt=db.prepare("
          WITH members AS (
            SELECT r.session, r.rowid AS seq, r.created, r.data, r.status,
                   coalesce(l.title,'') AS title, coalesce(l.pinned,0) AS pinned,
                   coalesce(l.archived,0) AS archived,
                   count(*) OVER (PARTITION BY r.session) AS total,
                   max(r.status IN ('waiting','queued','running','delegating','cancelling')) OVER (PARTITION BY r.session) AS active
            FROM runs r LEFT JOIN session_labels l ON r.workspace=l.workspace AND r.session=l.session
            WHERE r.workspace=?1
          ), matches AS (
            SELECT *, row_number() OVER (PARTITION BY session ORDER BY (status='waiting') DESC, created DESC,seq DESC) AS position
            FROM members
            WHERE (CASE ?2 WHEN 'archived' THEN archived WHEN 'pinned' THEN pinned AND NOT archived
                   WHEN 'active' THEN status IN ('queued','running','delegating','waiting','cancelling')
                   WHEN 'waiting' THEN status='waiting'
                   WHEN 'failed' THEN NOT archived AND status IN ('failed','interrupted','blocked')
                   ELSE NOT archived END)
             AND (?3='' OR instr(ade_lower(title || ' ' || json_extract(data,'$.prompt') || ' ' || json_extract(data,'$.runtime') || ' ' || json_extract(data,'$.agent') || ' ' || json_extract(data,'$.id') || ' ' || coalesce(json_extract(data,'$.summary'),'')),?3)>0)
          )
          SELECT data,title,pinned,archived,total,active,count(*) OVER()
          FROM matches WHERE position=1
          ORDER BY (status='waiting') DESC,pinned DESC,created DESC,seq DESC LIMIT ?4 OFFSET ?5")?;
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
            count = row.get::<_, i64>(6)?;
            sessions.push(json!({"run":serde_json::from_str::<Run>(&row.get::<_,String>(0)?)?,"title":row.get::<_,String>(1)?,"pinned":row.get::<_,bool>(2)?,"archived":row.get::<_,bool>(3)?,"total":row.get::<_,i64>(4)?,"active":row.get::<_,bool>(5)?}));
        }
        Ok(json!({"sessions":sessions,"count":count}))
    }
    pub fn run(&self, id: &str) -> Result<Run> {
        self.find_run(id)?.context("Execução inexistente")
    }
    pub fn find_run(&self, id: &str) -> Result<Option<Run>> {
        let data: Option<String> = self
            .db()
            .query_row("SELECT data FROM runs WHERE id=?1", [id], |r| r.get(0))
            .optional()?;
        data.map(|data| serde_json::from_str(&data).map_err(Into::into))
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
        active: bool,
        limit: usize,
        offset: usize,
    ) -> Result<Vec<Run>> {
        let db = self.db();
        let mut q=db.prepare("SELECT data FROM runs WHERE (?1='' OR workspace=?1) AND (?2='' OR session=?2) AND (?3=0 OR status IN ('queued','running','waiting','cancelling','delegating')) ORDER BY created DESC,rowid DESC LIMIT ?4 OFFSET ?5")?;
        q.query_map(
            params![ws, session, active, limit.min(500) as i64, offset as i64],
            |r| r.get::<_, String>(0),
        )?
        .map(|row| Ok(serde_json::from_str(&row?)?))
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
        let mut q=db.prepare("SELECT data FROM runs WHERE (?1='' OR workspace=?1) AND status IN ('queued','running','waiting','cancelling','delegating') ORDER BY created DESC,rowid DESC")?;
        q.query_map([ws], |r| r.get::<_, String>(0))?
            .map(|row| Ok(serde_json::from_str(&row?)?))
            .collect()
    }
    pub fn expired(&self, ws: &str, before: i64) -> Result<Vec<(Run, bool, bool)>> {
        let db = self.db();
        let mut q = db.prepare(
            "WITH flow_refs AS MATERIALIZED (
                SELECT DISTINCT value.atom AS id FROM state, json_tree(state.data) AS value
                WHERE state.workspace=?1 AND state.key GLOB 'flow:*' AND value.type='text'
             )
             SELECT r.data, coalesce(l.pinned,0), f.id IS NOT NULL
             FROM runs r
             LEFT JOIN session_labels l ON l.workspace=r.workspace AND l.session=r.session
             LEFT JOIN flow_refs f ON f.id=r.id
             WHERE r.workspace=?1 AND json_extract(r.data,'$.finished') < ?2
             ORDER BY r.created,r.id",
        )?;
        q.query_map(params![ws, before], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, bool>(1)?,
                row.get::<_, bool>(2)?,
            ))
        })?
        .map(|row| {
            let (data, pinned, referenced) = row?;
            Ok((serde_json::from_str(&data)?, pinned, referenced))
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
    pub fn comment(
        &self,
        run: &str,
        path: &str,
        version: &str,
        line: i64,
        text: &str,
    ) -> Result<()> {
        ensure!(
            !text.trim().is_empty() && text.len() <= 8192,
            "Comentário inválido"
        );
        self.db().execute(
            "INSERT INTO comments VALUES(?1,?2,?3,?4,?5,?6)",
            params![run, path, version, line, text, now()],
        )?;
        Ok(())
    }
    pub fn comments(&self, run: &str, path: &str) -> Result<Vec<Value>> {
        let db = self.db();
        let mut q = db.prepare(
            "SELECT version,line,text,ts FROM comments WHERE run=?1 AND path=?2 ORDER BY ts",
        )?;
        let rows=q.query_map([run,path],|r|Ok(json!({"version":r.get::<_,String>(0)?,"line":r.get::<_,i64>(1)?,"text":r.get::<_,String>(2)?,"ts":r.get::<_,i64>(3)?})))?;
        Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?)
    }
    pub fn delete(&self, id: &str) -> Result<()> {
        let mut db = self.db();
        let tx = db.transaction()?;
        for table in ["comments", "events"] {
            tx.execute(&format!("DELETE FROM {table} WHERE run=?1"), [id])?;
        }
        tx.execute("DELETE FROM session_labels WHERE (workspace,session) IN (SELECT workspace,session FROM runs WHERE id=?1) AND NOT EXISTS(SELECT 1 FROM runs WHERE runs.id<>?1 AND runs.workspace=session_labels.workspace AND runs.session=session_labels.session)",[id])?;
        tx.execute("DELETE FROM runs WHERE id=?1", [id])?;
        tx.commit()?;
        Ok(())
    }
}
