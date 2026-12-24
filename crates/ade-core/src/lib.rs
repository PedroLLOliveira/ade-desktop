//! Núcleo compartilhado pela janela Tauri e pela CLI do ADE.
mod api;
pub mod backup;
mod context;
mod delivery;
mod diff_review;
mod eval_suite;
mod evaluation;
mod files;
mod flow;
mod git;
mod github;
mod harness;
mod history;
mod index;
mod integrate;
mod interaction;
mod jobs;
mod mcp_inspector;
mod process;
mod protocol;
mod provider_test;
mod remote;
mod resources;
mod runtime;
mod snapshot;
mod store;
mod terminal;
mod transfer;
mod types;
mod updates;
mod watch;
mod web_evidence;
mod web_preview;
pub use interaction::Reply;
pub use remote::helper;
pub use types::*;
pub use web_evidence::{WebItem, WebSelection};

use anyhow::{Context, Result};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{
    collections::HashMap,
    path::{Path, PathBuf},
    sync::{Arc, Mutex, MutexGuard},
    time::{SystemTime, UNIX_EPOCH},
};
use tokio::sync::oneshot;
use tokio_util::sync::CancellationToken;

pub type Emit = Arc<dyn Fn(&str, Value) + Send + Sync>;

pub fn sha(bytes: &[u8]) -> String {
    format!("{:x}", Sha256::digest(bytes))
}
pub fn uid() -> String {
    uuid::Uuid::new_v4().to_string()
}
pub fn now() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as i64
}
fn clip(text: &str, max: usize) -> String {
    if text.len() <= max {
        return text.into();
    }
    let mut n = max;
    while !text.is_char_boundary(n) {
        n -= 1;
    }
    format!("{}…", &text[..n])
}
fn lock<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|e| e.into_inner())
}

pub fn default_home() -> Result<PathBuf> {
    if let Some(value) = std::env::var_os("ADE_HOME") {
        return Ok(value.into());
    }
    Ok(directories::ProjectDirs::from("dev", "ade", "ade-desktop")
        .context("Diretório de dados indisponível")?
        .data_local_dir()
        .to_path_buf())
}

#[derive(Clone)]
pub struct Core(Arc<Inner>);
struct Inner {
    _backup_lock: std::fs::File,
    home: PathBuf,
    db: store::Store,
    emit: Emit,
    jobs: Mutex<HashMap<String, CancellationToken>>,
    approvals: Mutex<HashMap<String, (String, oneshot::Sender<Reply>)>>,
    watchers: Mutex<HashMap<(String, usize), watch::RootWatch>>,
    filesystem: Mutex<()>,
    index: Arc<index::Index>,
    terminals: Mutex<HashMap<String, terminal::Terminal>>,
    scheduling: Mutex<()>,
    flow_guard: Mutex<()>,
    redirects: Mutex<HashMap<String, jobs::Redirects>>,
    protocols: Mutex<HashMap<String, Arc<protocol::Server>>>,
    web_previews: Mutex<HashMap<String, web_preview::Preview>>,
    mcp_inspections: Mutex<HashMap<String, (String, CancellationToken)>>,
}
impl Core {
    pub fn new(home: &Path, emit: Emit) -> Result<Self> {
        #[cfg(unix)]
        let fresh = !home.exists();
        std::fs::create_dir_all(home.join("runs"))?;
        let home = home.canonicalize()?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            if fresh {
                std::fs::set_permissions(&home, std::fs::Permissions::from_mode(0o700))?;
            }
            std::fs::set_permissions(home.join("runs"), std::fs::Permissions::from_mode(0o700))?;
        }
        let backup_lock = backup::lock_file(&home, "backup")?;
        backup_lock.lock_shared()?;
        let db = store::Store::new(&home)?;
        let core = Self(Arc::new(Inner {
            _backup_lock: backup_lock,
            home,
            db,
            emit,
            jobs: Mutex::default(),
            approvals: Mutex::default(),
            watchers: Mutex::default(),
            filesystem: Mutex::default(),
            terminals: Mutex::default(),
            index: Default::default(),
            scheduling: Mutex::default(),
            redirects: Mutex::default(),
            protocols: Mutex::default(),
            web_previews: Mutex::default(),
            mcp_inspections: Mutex::default(),
            flow_guard: Mutex::default(),
        }));
        core.recover()?;
        Ok(core)
    }
    pub fn silent(home: &Path) -> Result<Self> {
        Self::new(home, Arc::new(|_, _| {}))
    }
    fn recover(&self) -> Result<()> {
        for run in self.0.db.all_active("")? {
            self.recover_run(&run)?;
        }
        self.recover_flows()
    }
    fn recover_run(&self, run: &Run) -> Result<()> {
        let path = self.dir(&run.id)?;
        std::fs::create_dir_all(&path)?;
        let owner = std::fs::File::options()
            .create(true)
            .truncate(false)
            .read(true)
            .write(true)
            .open(path.join("owner.lock"))?;
        if owner.try_lock().is_err() {
            return Ok(());
        }
        let mut run = self.run(&run.id)?;
        if !run.active() {
            return Ok(());
        }
        run.status = "interrupted".into();
        run.revision += 1;
        run.finished = Some(now());
        run.error=Some("A execução foi interrompida. Confira os processos, a base e as mudanças antes de repetir.".into());
        self.save(&run)?;
        self.event(
            &run.id,
            "interrupted",
            json!({"pid":run.pid,"base":run.base}),
        )?;
        Ok(())
    }
    fn state_lock(&self, name: &str) -> Result<std::fs::File> {
        valid_id(name)?;
        let locks = self.0.home.join("locks");
        std::fs::create_dir_all(&locks)?;
        Ok(std::fs::File::options()
            .create(true)
            .truncate(false)
            .read(true)
            .write(true)
            .open(locks.join(name))?)
    }
    fn locked(&self, name: &str) -> Result<std::fs::File> {
        let file = self.state_lock(name)?;
        file.lock()?;
        Ok(file)
    }
    fn retention_lock(&self, workspace: &str) -> Result<std::fs::File> {
        valid_id(workspace)?;
        self.locked(&format!("retention-{workspace}"))
    }

    fn trust_lock(&self, workspace: &str) -> Result<std::fs::File> {
        valid_id(workspace)?;
        self.state_lock(&format!("trust-{workspace}"))
    }
    async fn trust_lease(&self, workspace: &str) -> Result<std::fs::File> {
        let gate = self.trust_lock(workspace)?;
        tokio::task::spawn_blocking(move || {
            gate.lock_shared()?;
            Ok(gate)
        })
        .await?
    }
    fn require_epoch(&self, workspace: &str, epoch: u64) -> Result<()> {
        let current = self.0.db.workspace(workspace)?;
        current.require_trust()?;
        anyhow::ensure!(
            current.trust_epoch == epoch,
            "A confiança do workspace mudou. Revise a ação novamente."
        );
        Ok(())
    }
    fn dir(&self, id: &str) -> Result<PathBuf> {
        valid_id(id)?;
        Ok(self.0.home.join("runs").join(id))
    }
    fn save(&self, run: &Run) -> Result<()> {
        self.0.db.save(run)?;
        (self.0.emit)("run", json!(run));
        Ok(())
    }
    fn event(&self, id: &str, kind: &str, value: Value) -> Result<()> {
        let seq = self.0.db.event(id, kind, &value)?;
        (self.0.emit)("event", json!({"id":id,"seq":seq,"kind":kind}));
        Ok(())
    }
    pub fn shutdown(&self) {
        for (_, token) in lock(&self.0.mcp_inspections).values() {
            token.cancel();
        }
        for token in lock(&self.0.jobs).values() {
            token.cancel();
        }
        lock(&self.0.approvals).clear();
        lock(&self.0.watchers).clear();
        self.close_terminals();
        lock(&self.0.web_previews).clear();
        lock(&self.0.protocols).clear();
    }
    pub async fn close(&self) {
        self.shutdown();
        // Let the owner finish snapshots and release file locks. A later startup
        // reconciles any controller that did not stop within this grace period.
        let _ = tokio::time::timeout(std::time::Duration::from_secs(8), async {
            while !lock(&self.0.jobs).is_empty() {
                tokio::time::sleep(std::time::Duration::from_millis(50)).await;
            }
        })
        .await;
    }
}
