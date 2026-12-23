use crate::*;
use crate::{
    api::{number, string},
    process::{cleanup_container, kill_tree},
};
use anyhow::{bail, ensure};
use portable_pty::{ChildKiller, CommandBuilder, MasterPty, PtySize};
use std::io::{Read, Write};

pub(super) struct Terminal {
    workspace: String,
    epoch: u64,
    master: Box<dyn MasterPty + Send>,
    input: Box<dyn Write + Send>,
    killer: Box<dyn ChildKiller + Sync + Send>,
    pub(super) pid: Option<u32>,
    pub(super) container: Option<String>,
}
impl Terminal {
    fn stop(&mut self) {
        if let Some(pid) = self.pid.take() {
            kill_tree(pid);
        }
        let _ = self.killer.kill();
        if let Some(name) = self.container.take() {
            cleanup_container(&name);
        }
    }
}
fn size(v: &Value) -> PtySize {
    PtySize {
        cols: number(v, "cols").clamp(2, 600) as u16,
        rows: number(v, "rows").clamp(2, 300) as u16,
        pixel_width: 0,
        pixel_height: 0,
    }
}
impl Core {
    pub(super) fn close_terminals(&self) {
        let all = std::mem::take(&mut *lock(&self.0.terminals));
        for (_, mut terminal) in all {
            terminal.stop();
        }
    }
    pub(super) fn close_workspace_terminals(&self, workspace: &str) {
        lock(&self.0.terminals).retain(|_, terminal| {
            if terminal.workspace == workspace {
                terminal.stop();
                false
            } else {
                true
            }
        });
    }
    pub(super) fn terminal(&self, action: &str, v: &Value) -> Result<Value> {
        let id = string(v, "id").to_string();
        valid_id(&id)?;
        let lease = match action {
            "ptyStart" => Some((string(v, "workspace").to_owned(), None)),
            "ptyWrite" | "ptyResize" => {
                let list = lock(&self.0.terminals);
                let terminal = list.get(&id).context("Terminal encerrado")?;
                Some((terminal.workspace.clone(), Some(terminal.epoch)))
            }
            _ => None,
        };
        let gate = lease
            .as_ref()
            .map(|(ws, _)| self.trust_lock(ws))
            .transpose()?;
        if let Some(gate) = &gate {
            gate.lock_shared()?;
        }
        let mut list = lock(&self.0.terminals);
        if let Some((workspace, Some(epoch))) = &lease {
            let terminal = list.get(&id).context("Terminal encerrado")?;
            ensure!(
                terminal.workspace == *workspace && terminal.epoch == *epoch,
                "Terminal substituído"
            );
            self.require_epoch(workspace, *epoch)?;
        }
        match action {
            "ptyStart" => {
                ensure!(
                    !list.contains_key(&id) && list.len() < 24,
                    "Terminal já aberto ou limite atingido"
                );
                let ws = string(v, "workspace");
                let w = self.0.db.workspace(ws)?;
                w.require_trust()?;
                let config = self.0.db.config(ws)?;
                let env = config.env(string(v, "environment"))?;
                let root = w.root(number(v, "root"))?;
                let spec = env.build(&root, &env.shell(), Default::default(), false, true)?;
                let pair = portable_pty::native_pty_system().openpty(size(v))?;
                let mut command = CommandBuilder::new(&spec.argv[0]);
                command.args(&spec.argv[1..]);
                // PowerShell passes verbatim drive prefixes to Node, which can
                // misinterpret the drive as a file when spawning test workers.
                #[cfg(windows)]
                let cwd = dunce::simplified(&spec.cwd).to_path_buf();
                #[cfg(not(windows))]
                let cwd = spec.cwd;
                command.cwd(cwd);
                command.env("TERM", "xterm-256color");
                command.env("COLORTERM", "truecolor");
                let mut child = pair.slave.spawn_command(command)?;
                drop(pair.slave);
                let mut output = pair.master.try_clone_reader()?;
                let pid = child.process_id();
                list.insert(
                    id.clone(),
                    Terminal {
                        workspace: w.id.clone(),
                        epoch: w.trust_epoch,
                        input: pair.master.take_writer()?,
                        master: pair.master,
                        killer: child.clone_killer(),
                        pid,
                        container: spec.container,
                    },
                );
                let weak = Arc::downgrade(&self.0);
                let monitor = weak.clone();
                let terminal_id = id.clone();
                tokio::spawn(async move {
                    loop {
                        tokio::time::sleep(std::time::Duration::from_millis(250)).await;
                        let Some(core) = monitor.upgrade().map(Core) else {
                            break;
                        };
                        let mut terminals = lock(&core.0.terminals);
                        if terminals.get(&terminal_id).is_none_or(|t| t.pid != pid) {
                            break;
                        }
                        if core.require_epoch(&w.id, w.trust_epoch).is_err() {
                            let mut terminal = terminals.remove(&terminal_id).unwrap();
                            drop(terminals);
                            terminal.stop();
                            break;
                        }
                    }
                });
                let output_id = id.clone();
                let emit = self.0.emit.clone();
                std::thread::spawn(move || {
                    let mut buf = [0u8; 16384];
                    while let Ok(n) = output.read(&mut buf) {
                        if n == 0 {
                            break;
                        }
                        emit("pty", json!({"id":output_id,"bytes":&buf[..n]}));
                    }
                });
                std::thread::spawn(move || {
                    let status = child.wait().ok().map(|s| s.exit_code());
                    if let Some(inner) = weak.upgrade() {
                        let mut list = lock(&inner.terminals);
                        if list.get(&id).is_some_and(|term| term.pid == pid) {
                            list.remove(&id);
                        }
                        (inner.emit)("ptyExit", json!({"id":id,"status":status}));
                    }
                });
                return Ok(json!({"pid":pid}));
            }
            "ptyWrite" => {
                let s = string(v, "data");
                ensure!(s.len() <= 1024 * 1024, "Entrada muito longa");
                let term = list.get_mut(&id).context("Terminal encerrado")?;
                term.input.write_all(s.as_bytes())?;
                term.input.flush()?;
            }
            "ptyResize" => list
                .get(&id)
                .context("Terminal encerrado")?
                .master
                .resize(size(v))?,
            "ptyClose" => {
                if let Some(mut terminal) = list.remove(&id) {
                    drop(list);
                    terminal.stop();
                }
            }
            _ => bail!("Ação de terminal desconhecida"),
        }
        Ok(Value::Null)
    }
}
