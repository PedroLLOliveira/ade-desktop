use crate::{Config, Run, Workspace, now, uid};
use anyhow::{Context, Result, ensure};
use rusqlite::{Connection, OptionalExtension, params};
use serde::{Serialize, de::DeserializeOwned};
use serde_json::{Value, json};
use std::{
    path::Path,
    sync::{Mutex, MutexGuard},
    time::Duration,
};

pub(crate) struct Store(Mutex<Connection>);

impl Store {
    pub fn new(home: &Path) -> Result<Self> {
        let db = Connection::open(home.join("ade.sqlite3"))?;
        db.busy_timeout(Duration::from_secs(5))?;
        db.execute_batch(include_str!("schema.sql"))?;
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
    pub fn open(
        &self,
        mut roots: Vec<std::path::PathBuf>,
        name: Option<String>,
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
        let mut ws = self
            .recent()?
            .into_iter()
            .find(|w| w.roots == roots)
            .unwrap_or_else(|| Workspace {
                id: uid(),
                name: roots
                    .iter()
                    .map(|p| p.file_name().unwrap_or(p.as_os_str()).to_string_lossy())
                    .collect::<Vec<_>>()
                    .join(" + "),
                roots,
                updated: now(),
                trusted: false,
            });
        if let Some(n) = name.filter(|n| !n.trim().is_empty()) {
            ws.name = n;
        }
        ws.updated = now();
        self.save_ws(&ws)?;
        self.put("", "active", &ws.id)?;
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
        self.db().execute("INSERT INTO runs VALUES(?1,?2,?3,?4,?5,?6) ON CONFLICT(id) DO UPDATE SET status=excluded.status, data=excluded.data",params![r.id,r.workspace,r.session,r.status,r.created,serde_json::to_string(r)?])?;
        Ok(())
    }
    pub fn run(&self, id: &str) -> Result<Run> {
        let data: String = self
            .db()
            .query_row("SELECT data FROM runs WHERE id=?1", [id], |r| r.get(0))
            .context("Execução inexistente")?;
        Ok(serde_json::from_str(&data)?)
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
    pub fn all_active(&self, ws: &str) -> Result<Vec<Run>> {
        let db = self.db();
        let mut q=db.prepare("SELECT data FROM runs WHERE (?1='' OR workspace=?1) AND status IN ('queued','running','waiting','cancelling','delegating') ORDER BY created DESC,rowid DESC")?;
        q.query_map([ws], |r| r.get::<_, String>(0))?
            .map(|row| Ok(serde_json::from_str(&row?)?))
            .collect()
    }
    pub fn expired(&self, ws: &str, before: i64) -> Result<Vec<Run>> {
        let db = self.db();
        let mut q=db.prepare("SELECT data FROM runs WHERE workspace=?1 AND json_extract(data,'$.finished') < ?2 ORDER BY created")?;
        q.query_map(params![ws, before], |r| r.get::<_, String>(0))?
            .map(|row| Ok(serde_json::from_str(&row?)?))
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
        tx.execute("DELETE FROM runs WHERE id=?1", [id])?;
        tx.commit()?;
        Ok(())
    }
}
