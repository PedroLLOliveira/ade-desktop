use crate::*;
use anyhow::{bail, ensure};
use std::collections::BTreeSet;
use std::{collections::BTreeMap, io, process::Stdio};
use tokio::{
    io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader},
    process::{Child, ChildStdin, ChildStdout, Command},
};

static CONTAINERS: Mutex<BTreeSet<String>> = Mutex::new(BTreeSet::new());
pub fn containers() -> BTreeSet<String> {
    lock(&CONTAINERS).clone()
}

/// argv is never interpolated into a local shell. The SSH transport quotes each argument.
#[derive(Clone, Debug)]
pub struct Spec {
    pub argv: Vec<String>,
    pub cwd: PathBuf,
    pub env: BTreeMap<String, String>,
    pub container: Option<String>,
}
impl Environment {
    pub fn cwd(&self, root: &Path) -> String {
        match self.kind.as_str() {
            "docker" => "/workspace".into(),
            "ssh" | "wsl" | "extension" | "devcontainer" if !self.path.is_empty() => {
                self.path.clone()
            }
            _ => root.to_string_lossy().to_string(),
        }
    }
    pub fn shell(&self) -> Vec<String> {
        if self.kind == "local" {
            if cfg!(windows) {
                return vec!["powershell.exe".into(), "-NoLogo".into()];
            }
            return vec![
                std::env::var("SHELL").unwrap_or_else(|_| "/bin/sh".into()),
                "-i".into(),
            ];
        }
        vec!["/bin/sh".into(), "-i".into()]
    }
    pub fn build(
        &self,
        root: &Path,
        args: &[String],
        vars: BTreeMap<String, String>,
        readonly: bool,
        pty: bool,
    ) -> Result<Spec> {
        ensure!(!args.is_empty() && !args[0].is_empty(), "Comando ausente");
        let mut spec = Spec {
            argv: vec![],
            cwd: root.to_path_buf(),
            env: BTreeMap::new(),
            container: None,
        };
        let cwd = self.cwd(root);
        match self.kind.as_str() {
            "local" => {
                spec.argv = args.to_vec();
                spec.env = vars;
            }
            "docker" => {
                ensure!(
                    !root.to_string_lossy().contains(','),
                    "O caminho da montagem contém vírgula"
                );
                let name = format!("ade-{}", uid());
                let mut argv = vec![
                    "docker",
                    "run",
                    "--rm",
                    "--init",
                    "--pull=never",
                    "--cap-drop=ALL",
                    "--security-opt=no-new-privileges",
                    "--read-only",
                    "--tmpfs",
                    "/tmp:rw,exec,nosuid,size=1g,mode=1777",
                    "--pids-limit=512",
                    "--name",
                    &name,
                    "-e",
                    "HOME=/tmp",
                    "-e",
                    "TERM=xterm-256color",
                    "-w",
                    "/workspace",
                ];
                if !self.network {
                    argv.push("--network=none");
                }
                argv.push(if pty { "-it" } else { "-i" });
                spec.argv = argv.into_iter().map(String::from).collect();
                #[cfg(unix)]
                {
                    // Docker uses numeric IDs so that writes keep the host user's ownership.
                    let (uid, gid) = unsafe { (libc::geteuid(), libc::getegid()) };
                    spec.argv.extend(["--user".into(), format!("{uid}:{gid}")]);
                }
                let ro = if readonly { ",readonly" } else { "" };
                spec.argv.extend([
                    "--mount".into(),
                    format!("type=bind,source={},target=/workspace{ro}", root.display()),
                ]);
                for (k, v) in vars {
                    spec.argv.extend(["-e".into(), format!("{k}={v}")]);
                }
                spec.argv
                    .extend(["--entrypoint".into(), args[0].clone(), self.image.clone()]);
                spec.argv.extend_from_slice(&args[1..]);
                spec.container = Some(name);
            }
            "ssh" | "wsl" | "devcontainer" => {
                let mut cmd = vec!["env".into()];
                cmd.extend(vars.into_iter().map(|(k, v)| format!("{k}={v}")));
                cmd.extend_from_slice(args);
                if self.kind == "ssh" {
                    let script = format!(
                        "cd -- {} && exec {}",
                        shell_words::quote(&cwd),
                        shell_words::join(&cmd)
                    );
                    spec.argv = vec![
                        "ssh".into(),
                        if pty { "-tt" } else { "-T" }.into(),
                        "-o".into(),
                        "BatchMode=yes".into(),
                        "--".into(),
                        self.target.clone(),
                        script,
                    ];
                } else if self.kind == "wsl" {
                    spec.argv = vec![
                        "wsl.exe".into(),
                        "-d".into(),
                        self.target.clone(),
                        "--cd".into(),
                        cwd,
                        "--exec".into(),
                    ];
                    spec.argv.extend(cmd);
                } else {
                    spec.argv = vec![
                        "devcontainer".into(),
                        "exec".into(),
                        "--workspace-folder".into(),
                        root.to_string_lossy().into_owned(),
                    ];
                    if !self.path.is_empty() {
                        spec.argv.extend([
                            "sh".into(),
                            "-c".into(),
                            "cd -- \"$1\" && shift && exec \"$@\"".into(),
                            "ade".into(),
                            self.path.clone(),
                        ]);
                    }
                    spec.argv.extend(cmd);
                }
            }
            "extension" => {
                spec.argv = self.command.clone();
                spec.argv.extend(["exec".into(),json!({"version":1,"root":root,"cwd":cwd,"argv":args,"env":vars,"readOnly":readonly,"pty":pty}).to_string()]);
            }
            _ => bail!("Ambiente desconhecido"),
        }
        Ok(spec)
    }
}

/// The child lives in its own process group. Cancelling a future also stops descendants.
pub struct Process {
    pub child: Child,
    pub stdin: Option<ChildStdin>,
    pub stdout: BufReader<ChildStdout>,
    pub errors: Arc<Mutex<String>>,
    stderr_task: tokio::task::JoinHandle<()>,
    container: Option<String>,
    pid: Option<u32>,
}
pub fn cleanup_container(name: &str) {
    lock(&CONTAINERS).remove(name);
    let _ = std::process::Command::new("docker")
        .args(["rm", "-f", name])
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status();
}
pub fn kill_tree(pid: u32) {
    #[cfg(unix)]
    if pid > 1 && pid < i32::MAX as u32 {
        // Each child is a new process group, never the editor's group.
        unsafe {
            libc::kill(-(pid as i32), libc::SIGKILL);
        }
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;

        // taskkill writes localized status lines. Never mix them into the JSON
        // stream of "ade serve" or open a console over the desktop.
        let _ = std::process::Command::new("taskkill")
            .args(["/PID", &pid.to_string(), "/T", "/F"])
            .creation_flags(0x08000000)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status();
    }
}
impl Drop for Process {
    fn drop(&mut self) {
        if let Some(pid) = self.pid.take() {
            kill_tree(pid);
        }
        let _ = self.child.start_kill();
        if let Some(name) = self.container.take() {
            cleanup_container(&name);
        }
    }
}

impl Process {
    pub fn spawn(spec: Spec) -> Result<Self> {
        let mut command = Command::new(&spec.argv[0]);
        command
            .current_dir(&spec.cwd)
            .args(&spec.argv[1..])
            .envs(spec.env)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .kill_on_drop(true);
        #[cfg(unix)]
        command.process_group(0);
        #[cfg(windows)]
        command.creation_flags(0x08000000);
        let mut child = command
            .spawn()
            .with_context(|| format!("Falha ao iniciar {}", spec.argv[0]))?;
        let pid = child.id();
        let stdin = child.stdin.take();
        let stdout = BufReader::new(child.stdout.take().unwrap());
        let mut stderr = child.stderr.take().unwrap();
        let errors = Arc::new(Mutex::new(String::new()));
        let copy = errors.clone();
        let stderr_task = tokio::spawn(async move {
            let mut buf = [0u8; 4096];
            while let Ok(n) = stderr.read(&mut buf).await {
                if n == 0 {
                    break;
                }
                let mut tail = lock(&copy);
                tail.push_str(&String::from_utf8_lossy(&buf[..n]));
                if tail.len() > 65536 {
                    let mut start = tail.len() - 32768;
                    while !tail.is_char_boundary(start) {
                        start += 1;
                    }
                    tail.drain(..start);
                }
            }
        });
        if let Some(name) = &spec.container {
            lock(&CONTAINERS).insert(name.clone());
        }
        Ok(Self {
            child,
            stdin,
            stdout,
            errors,
            stderr_task,
            container: spec.container,
            pid,
        })
    }
    pub async fn send(&mut self, body: &[u8]) -> Result<()> {
        let input = self.stdin.as_mut().context("Entrada encerrada")?;
        input.write_all(body).await?;
        input.flush().await?;
        Ok(())
    }
    pub async fn json(&mut self, value: Value) -> Result<()> {
        let mut data = serde_json::to_vec(&value)?;
        data.push(b'\n');
        self.send(&data).await
    }
    pub async fn line(&mut self) -> Result<Option<String>> {
        let mut buf = Vec::new();
        let count = (&mut self.stdout)
            .take(4 * 1024 * 1024 + 1)
            .read_until(b'\n', &mut buf)
            .await?;
        ensure!(count <= 4 * 1024 * 1024, "Linha maior que 4 MiB");
        if count == 0 {
            return Ok(None);
        }
        Ok(Some(String::from_utf8_lossy(&buf).into_owned()))
    }
    pub async fn receive(&mut self) -> Result<Value> {
        let Some(s) = self.line().await? else {
            tokio::task::yield_now().await;
            bail!("Processo encerrou a conexão. {}", self.stderr());
        };
        serde_json::from_str(&s).with_context(|| format!("Resposta inválida: {}", clip(&s, 512)))
    }
    pub fn stderr(&self) -> String {
        clip(lock(&self.errors).trim(), 8192)
    }
    pub async fn wait(&mut self) -> io::Result<i32> {
        let status = self.child.wait().await?;
        #[cfg(unix)]
        if let Some(pid) = self.pid {
            kill_tree(pid);
        }
        self.pid = None;
        if let Some(name) = self.container.take() {
            lock(&CONTAINERS).remove(&name);
        }
        let _ = tokio::time::timeout(std::time::Duration::from_millis(250), &mut self.stderr_task)
            .await;
        Ok(status.code().unwrap_or(-1))
    }
    pub async fn collect(&mut self, input: &[u8], limit: usize) -> Result<(i32, String, String)> {
        let mut stdin = self.stdin.take().context("Processo sem stdin")?;
        let write = async {
            stdin.write_all(input).await?;
            drop(stdin);
            Ok::<_, anyhow::Error>(())
        };
        let mut out = vec![];
        let read = async {
            (&mut self.stdout)
                .take(limit as u64 + 1)
                .read_to_end(&mut out)
                .await?;
            ensure!(
                out.len() <= limit,
                "Saída maior do que o limite de {limit} bytes"
            );
            Ok::<_, anyhow::Error>(())
        };
        tokio::try_join!(write, read)?;
        let code = self.wait().await?;
        Ok((
            code,
            String::from_utf8_lossy(&out).to_string(),
            self.stderr(),
        ))
    }
}

pub async fn capture(
    spec: Spec,
    input: &[u8],
    limit: usize,
    timeout: u64,
) -> Result<(i32, String, String)> {
    let mut p = Process::spawn(spec)?;
    tokio::time::timeout(
        std::time::Duration::from_secs(timeout),
        p.collect(input, limit),
    )
    .await
    .context("Tempo de processo esgotado")?
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn docker_is_readonly_and_offline() -> Result<()> {
        let spec = Config::default().environments[1].build(
            &std::env::current_dir()?,
            &["node".into()],
            BTreeMap::new(),
            true,
            false,
        )?;
        assert!(spec.argv.iter().any(|v| v.ends_with("/workspace,readonly")));
        assert!(spec.argv.contains(&"--network=none".into()));
        assert!(spec.argv.contains(&"--read-only".into()));
        Ok(())
    }
}
