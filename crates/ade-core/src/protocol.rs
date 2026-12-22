use crate::{
    api::{number, string},
    process::Process,
    *,
};
use anyhow::{bail, ensure};
use std::{
    collections::BTreeMap,
    sync::atomic::{AtomicU64, Ordering},
    time::Duration,
};
use tokio::{
    io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt},
    process::ChildStdin,
    sync::{Mutex as AsyncMutex, watch},
};

type Replies = Arc<Mutex<HashMap<u64, oneshot::Sender<Value>>>>;

pub(super) struct Server {
    id: String,
    core: std::sync::Weak<Inner>,
    workspace: String,
    epoch: u64,
    index: usize,
    environment: String,
    dap: bool,
    input: Arc<AsyncMutex<ChildStdin>>,
    next: AtomicU64,
    replies: Replies,
    ready: watch::Receiver<bool>,
    cancel: CancellationToken,
    docs: AsyncMutex<HashMap<String, (String, u64)>>,
    root: PathBuf,
    local: PathBuf,
    pub(super) pid: Option<u32>,
}
impl Drop for Server {
    fn drop(&mut self) {
        self.cancel.cancel();
    }
}

async fn packet(p: &mut Process) -> Result<Value> {
    let mut size = None;
    for _ in 0..16 {
        let mut line = String::new();
        ensure!(
            (&mut p.stdout).take(8192).read_line(&mut line).await? > 0,
            "Servidor encerrou a conexão"
        );
        if line.trim().is_empty() {
            break;
        }
        if let Some((name, value)) = line.split_once(':')
            && name.eq_ignore_ascii_case("Content-Length")
        {
            size = Some(value.trim().parse::<usize>()?);
        }
    }
    let len = size.context("Cabeçalho Content-Length ausente")?;
    ensure!(len <= 16 * 1024 * 1024, "Mensagem maior que 16 MiB");
    let mut data = vec![0; len];
    p.stdout.read_exact(&mut data).await?;
    Ok(serde_json::from_slice(&data)?)
}
async fn send(input: &AsyncMutex<ChildStdin>, message: Value) -> Result<()> {
    let body = serde_json::to_vec(&message)?;
    let mut writer = input.lock().await;
    writer
        .write_all(format!("Content-Length: {}\r\n\r\n", body.len()).as_bytes())
        .await?;
    writer.write_all(&body).await?;
    writer.flush().await?;
    Ok(())
}

impl Server {
    fn launch(
        c: &Core,
        ws: &Workspace,
        idx: usize,
        env: &Environment,
        adapter: &Adapter,
    ) -> Result<Arc<Self>> {
        let gate = c.trust_lock(&ws.id)?;
        gate.lock_shared()?;
        c.require_epoch(&ws.id, ws.trust_epoch)?;
        let local = ws.root(idx)?;
        let root = PathBuf::from(env.cwd(&local));
        let spec = env.build(&local, &adapter.command, BTreeMap::new(), false, false)?;
        let mut p = Process::spawn(spec).with_context(|| format!(
            "Não foi possível iniciar {}. Confira se {} está instalado no ambiente {} e revise o comando em Configurações → Adaptadores.",
            adapter.name, adapter.command[0], env.name
        ))?;
        let target_key = remote::destination_key(ws, &local, env)?;
        let (ready_tx, ready) = watch::channel(false);
        let server = Arc::new(Self {
            id: uid(),
            core: Arc::downgrade(&c.0),
            workspace: ws.id.clone(),
            epoch: ws.trust_epoch,
            index: idx,
            environment: env.id.clone(),
            dap: adapter.kind == "dap",
            input: Arc::new(AsyncMutex::new(p.stdin.take().unwrap())),
            next: AtomicU64::new(1),
            replies: Default::default(),
            ready,
            cancel: CancellationToken::new(),
            docs: Default::default(),
            root: root.clone(),
            local,
            pid: p.child.id(),
        });
        let cancel = server.cancel.clone();
        let pending = server.replies.clone();
        let input = server.input.clone();
        let id = server.id.clone();
        let dap = server.dap;
        let emit = c.0.emit.clone();
        let workspace = ws.id.clone();
        let epoch = ws.trust_epoch;
        let environment = env.id.clone();
        let remote = !matches!(env.kind.as_str(), "local" | "docker");
        let weak = Arc::downgrade(&c.0);
        tokio::spawn(async move {
            let running = async {
                loop {
                    let msg = packet(&mut p).await?;
                    let reply = if dap {
                        msg["request_seq"].as_u64()
                    } else if msg.get("method").is_none() {
                        msg["id"].as_u64()
                    } else {
                        None
                    };
                    if let Some(seq) = reply {
                        if let Some(sender) = lock(&pending).remove(&seq) {
                            let _ = sender.send(msg);
                        }
                    } else if dap {
                        if msg["type"] == "request" {
                            send(&input,json!({"seq":0,"type":"response","request_seq":msg["seq"],"command":msg["command"],"success":false,"message":"Reverse requests disabled"})).await?;
                        } else {
                            if msg["event"] == "initialized" {
                                let _ = ready_tx.send(true);
                            }
                            emit(
                                "dap",
                                json!({"id":id,"workspace":workspace,"root":idx,"event":msg["event"],"body":msg["body"]}),
                            );
                        }
                    } else if let Some(req) = msg.get("id") {
                        let result = match string(&msg, "method") {
                            "workspace/configuration" => {
                                json!(vec![
                                    Value::Null;
                                    msg["params"]["items"].as_array().map_or(0, Vec::len)
                                ])
                            }
                            "workspace/workspaceFolders" => {
                                json!([{"uri":uri(&root)?,"name":"workspace"}])
                            }
                            "workspace/applyEdit" => {
                                json!({"applied":false,"failureReason":"Revisão manual obrigatória"})
                            }
                            _ => Value::Null,
                        };
                        send(&input, json!({"jsonrpc":"2.0","id":req,"result":result})).await?;
                    } else if msg["method"] == "textDocument/publishDiagnostics" {
                        let params = &msg["params"];
                        if let Some(path) = from_uri(&root, string(params, "uri")) {
                            let mut rows=params["diagnostics"].as_array().into_iter().flatten().take(1000).map(|d|json!({
                                "root":idx,"path":path,"line":number(&d["range"]["start"],"line")+1,"column":number(&d["range"]["start"],"character")+1,
                                "severity":d["severity"],"message":d["message"]
                            })).collect::<Vec<_>>();
                            for row in &mut rows {
                                row["server"] = json!(id);
                                row["environment"] = json!(environment);
                                if remote {
                                    row["remote"] = json!(environment);
                                    row["remoteKey"] = json!(target_key);
                                }
                            }
                            emit(
                                "diagnostics",
                                json!({"workspace":workspace,"root":idx,"path":path,"rows":rows,"server":id,"environment":environment}),
                            );
                        }
                    }
                }
                #[allow(unreachable_code)]
                Ok::<(), anyhow::Error>(())
            };
            let revoked = async {
                loop {
                    tokio::time::sleep(Duration::from_millis(250)).await;
                    let Some(core) = weak.upgrade().map(Core) else {
                        break;
                    };
                    if core.require_epoch(&workspace, epoch).is_err() {
                        break;
                    }
                }
            };
            let error = tokio::select! {
                biased;
                _ = cancel.cancelled() => None,
                _ = revoked => None,
                r = running => r.err().map(|e| format!("{e:#} {}", p.stderr())),
            };
            lock(&pending).clear();
            cancel.cancel();
            emit(
                "protocolExit",
                json!({"id":id,"error":error,"workspace":workspace}),
            );
        });
        Ok(server)
    }
    async fn send(&self, message: Value) -> Result<()> {
        let core = self
            .core
            .upgrade()
            .map(Core)
            .context("Servidor encerrado")?;
        let _lease = core.trust_lease(&self.workspace).await?;
        core.require_epoch(&self.workspace, self.epoch)?;
        tokio::select! {
            biased;
            _ = self.cancel.cancelled() => bail!("Servidor encerrado"),
            result = tokio::time::timeout(Duration::from_secs(20), send(&self.input, message)) => result?,
        }
    }
    async fn request(&self, method: &str, params: Value) -> Result<Value> {
        ensure!(!self.cancel.is_cancelled(), "Servidor encerrado");
        let n = self.next.fetch_add(1, Ordering::SeqCst);
        let (tx, rx) = oneshot::channel();
        lock(&self.replies).insert(n, tx);
        let msg = if self.dap {
            json!({"seq":n,"type":"request","command":method,"arguments":params})
        } else {
            json!({"jsonrpc":"2.0","id":n,"method":method,"params":params})
        };
        if let Err(error) = self.send(msg).await {
            lock(&self.replies).remove(&n);
            return Err(error);
        }
        let reply = tokio::time::timeout(Duration::from_secs(20), rx).await;
        lock(&self.replies).remove(&n);
        let v = reply.context("Servidor sem resposta")??;
        if self.dap {
            ensure!(
                v["success"] == true,
                "DAP {method}: {} {}",
                v["message"],
                v["body"]
            );
            Ok(v["body"].clone())
        } else {
            if let Some(error) = v.get("error") {
                bail!("LSP {method}: {error}");
            }
            Ok(v["result"].clone())
        }
    }
    async fn notify(&self, method: &str, params: Value) -> Result<()> {
        self.send(json!({"jsonrpc":"2.0","method":method,"params":params}))
            .await
    }
    async fn document(&self, path: &str, content: &str, language: &str) -> Result<String> {
        files::resolve(&self.local, path)?;
        let url = uri(&self.root.join(path))?;
        let mut docs = self.docs.lock().await;
        let hash = sha(content.as_bytes());
        if let Some((previous, version)) = docs.get_mut(&url) {
            if hash != *previous {
                *version += 1;
                self.notify("textDocument/didChange",json!({"textDocument":{"uri":url,"version":version},"contentChanges":[{"text":content}]})).await?;
                *previous = hash;
            }
        } else {
            self.notify("textDocument/didOpen",json!({"textDocument":{"uri":url,"languageId":language,"version":1,"text":content}})).await?;
            docs.insert(url.clone(), (hash, 1));
        }
        Ok(url)
    }
}
fn uri(p: &Path) -> Result<String> {
    Ok(reqwest::Url::from_file_path(p)
        .map_err(|_| anyhow::anyhow!("Caminho absoluto necessário"))?
        .to_string())
}
fn from_uri(root: &Path, s: &str) -> Option<String> {
    let path = reqwest::Url::parse(s).ok()?.to_file_path().ok()?;
    files::relative(root, &path).ok()
}
fn symbols(root: &Path, rows: &[Value], file: &str, dest: &mut Vec<Value>) {
    for row in rows {
        if dest.len() >= 1000 {
            return;
        }
        let location = &row["location"];
        let path = if let Some(url) = location["uri"].as_str() {
            let Some(path) = from_uri(root, url) else {
                continue;
            };
            path
        } else {
            file.into()
        };
        let pos = row
            .get("selectionRange")
            .or_else(|| row.get("range"))
            .unwrap_or(&location["range"]);
        dest.push(json!({"path":path,"name":row["name"],"kind":row["kind"],"line":number(&pos["start"],"line")+1,"column":number(&pos["start"],"character")+1}));
        if let Some(children) = row["children"].as_array() {
            symbols(root, children, &path, dest);
        }
    }
}

impl Core {
    pub(super) fn close_workspace_servers(&self, workspace: &str) {
        lock(&self.0.protocols).retain(|_, server| {
            if server.workspace == workspace {
                server.cancel.cancel();
                false
            } else {
                true
            }
        });
    }
    pub(super) async fn protocol(&self, action: &str, v: &Value) -> Result<Value> {
        if action == "stopServers" {
            lock(&self.0.protocols).clear();
            return Ok(Value::Null);
        }
        let ws = self.0.db.workspace(string(v, "workspace"))?;
        ws.require_trust()?;
        let index = number(v, "root");
        let cfg = self.0.db.config(&ws.id)?;
        let env = cfg.env(string(v, "environment"))?;
        let id = string(v, "id");
        if action == "dap" {
            let key = format!("{}:dap:{id}", ws.id);
            let method = string(v, "method");
            let server = lock(&self.0.protocols)
                .get(&key)
                .filter(|p| p.epoch == ws.trust_epoch)
                .cloned()
                .context("Depurador encerrado")?;
            ensure!(
                server.index == index && server.environment == env.id,
                "A sessão de depuração pertence a outra raiz ou ambiente"
            );
            ensure!(
                matches!(
                    method,
                    "continue"
                        | "next"
                        | "stepIn"
                        | "stepOut"
                        | "pause"
                        | "stackTrace"
                        | "threads"
                        | "scopes"
                        | "variables"
                        | "disconnect"
                        | "setBreakpoints"
                ),
                "Comando DAP não permitido"
            );
            let result = server.request(method, v["params"].clone()).await;
            if method == "disconnect" {
                lock(&self.0.protocols).remove(&key);
            }
            return result;
        }
        let adapter = cfg
            .adapters
            .iter()
            .find(|a| a.id == id && a.kind == if action == "lsp" { "lsp" } else { "dap" })
            .context("Adaptador indisponível. Confira Configurações → Adaptadores.")?;
        ensure!(
            !adapter.disabled,
            "Ative o adaptador em Configurações → Adaptadores."
        );
        if action == "debugStart" {
            let server = Server::launch(self, &ws, index, &env, adapter)?;
            let init=server.request("initialize",json!({"clientID":"ade","adapterID":adapter.id,"linesStartAt1":true,"columnsStartAt1":true,"pathFormat":"path","supportsRunInTerminalRequest":false})).await?;
            let file = string(v, "path");
            files::resolve(&server.local, file)?;
            let mut options = adapter.options.clone();
            if !options.is_object() {
                options = json!({});
            }
            let path = server.root.join(file);
            let selected = string(v, "program");
            let program = if selected.is_empty() { file } else { selected };
            ensure!(
                files::resolve(&server.local, program)?.is_file(),
                "O programa precisa ser um arquivo na raiz ativa"
            );
            options["program"] = json!(server.root.join(program));
            options["cwd"] = json!(server.root);
            let mut ready = server.ready.clone();
            let setup = async {
                tokio::time::timeout(Duration::from_secs(10), ready.wait_for(|r| *r)).await??;
                let bps = v["breakpoints"]
                    .as_array()
                    .into_iter()
                    .flatten()
                    .filter_map(|p| p.as_u64())
                    .map(|n| json!({"line":n}))
                    .collect::<Vec<_>>();
                if !bps.is_empty() {
                    server
                        .request(
                            "setBreakpoints",
                            json!({"source":{"path":path},"breakpoints":bps}),
                        )
                        .await?;
                }
                if init["supportsConfigurationDoneRequest"] == true {
                    server.request("configurationDone", json!({})).await?;
                }
                Ok::<(), anyhow::Error>(())
            };
            // GDB emits initialized after initialize and immediately starts the
            // inferior on launch. Finish configuration before it starts, or GDB
            // can reject breakpoint/configuration requests with "notStopped".
            // Adapters that emit initialized during launch need both futures.
            let executable = Path::new(&adapter.command[0])
                .file_stem()
                .and_then(|s| s.to_str())
                .unwrap_or_default();
            if executable == "gdb" || executable.starts_with("gdb-") || executable.ends_with("-gdb")
            {
                match setup.await {
                    Ok(()) => {
                        server.request("launch", options).await?;
                    }
                    Err(error)
                        if error.to_string().starts_with(
                            "DAP configurationDone: \"launch or attach not specified\"",
                        ) =>
                    {
                        // Newer GDB waits for configurationDone before answering launch.
                        tokio::try_join!(
                            server.request("launch", options),
                            server.request("configurationDone", json!({})),
                        )?;
                    }
                    Err(error) => return Err(error),
                }
            } else {
                tokio::try_join!(server.request("launch", options), setup)?;
            }
            self.require_epoch(&ws.id, ws.trust_epoch)?;
            let reply = json!({"id":server.id,"pid":server.pid,"capabilities":init});
            lock(&self.0.protocols).insert(format!("{}:dap:{}", ws.id, server.id), server);
            return Ok(reply);
        }
        let key = format!("{}:{index}:lsp:{}:{}", ws.id, env.id, adapter.id);
        if string(v, "method") == "restart"
            && let Some(previous) = lock(&self.0.protocols).remove(&key)
        {
            previous.cancel.cancel();
        }
        let existing = lock(&self.0.protocols)
            .get(&key)
            .filter(|p| p.epoch == ws.trust_epoch && !p.cancel.is_cancelled())
            .cloned();
        let server = if let Some(server) = existing {
            server
        } else {
            let s = Server::launch(self, &ws, index, &env, adapter)?;
            let root_uri = uri(&s.root)?;
            s.request("initialize",json!({"processId":null,"rootUri":root_uri,"clientInfo":{"name":"ade","version":env!("CARGO_PKG_VERSION")},
                "workspaceFolders":[{"uri":root_uri,"name":ws.name}],"initializationOptions":adapter.options,
                "capabilities":{"workspace":{"configuration":true,"workspaceFolders":true},"textDocument":{"documentSymbol":{"hierarchicalDocumentSymbolSupport":true},"publishDiagnostics":{}}}})).await?;
            s.notify("initialized", json!({})).await?;
            self.require_epoch(&ws.id, ws.trust_epoch)?;
            lock(&self.0.protocols).insert(key, s.clone());
            s
        };
        let path = string(v, "path");
        let url = server
            .document(path, string(v, "content"), string(v, "language"))
            .await?;
        let position = json!({"line":number(v,"line").saturating_sub(1),"character":number(v,"column").saturating_sub(1)});
        let method = string(v, "method");
        let (rpc, params) = match method {
            "sync" | "restart" => return Ok(json!({"pid":server.pid,"id":server.id})),
            "symbols" => (
                "textDocument/documentSymbol",
                json!({"textDocument":{"uri":url}}),
            ),
            "workspaceSymbols" => ("workspace/symbol", json!({"query":v["query"]})),
            "definition" => (
                "textDocument/definition",
                json!({"textDocument":{"uri":url},"position":position}),
            ),
            "completion" => (
                "textDocument/completion",
                json!({"textDocument":{"uri":url},"position":position}),
            ),
            _ => bail!("Método LSP inválido"),
        };
        let result = server.request(rpc, params).await?;
        if method == "definition" {
            let first = result.as_array().and_then(|a| a.first()).unwrap_or(&result);
            let path = from_uri(&server.root, string(first, "uri"))
                .context("Definição não encontrada na raiz")?;
            let pos = &first["range"]["start"];
            return Ok(
                json!({"path":path,"root":index,"line":number(pos,"line")+1,"column":number(pos,"character")+1}),
            );
        }
        if method == "completion" {
            return Ok(result.get("items").cloned().unwrap_or(result));
        }
        let mut grouped = vec![];
        if let Some(rows) = result.as_array() {
            symbols(&server.root, rows, path, &mut grouped);
        }
        Ok(json!(grouped))
    }
}
