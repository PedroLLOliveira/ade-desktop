use crate::*;
use anyhow::{bail, ensure};
use serde::de::DeserializeOwned;
use std::fs;

pub(crate) fn parse<T: DeserializeOwned>(v: &Value) -> Result<T> {
    Ok(serde_json::from_value(v.clone())?)
}
pub(crate) fn string<'a>(v: &'a Value, key: &str) -> &'a str {
    v[key].as_str().unwrap_or_default()
}
pub(crate) fn number(v: &Value, key: &str) -> usize {
    v[key].as_u64().unwrap_or(0) as usize
}
pub(crate) fn flag(v: &Value, key: &str) -> bool {
    v[key].as_bool().unwrap_or_default()
}

pub fn secret_key(id: &str, endpoint: &str) -> Result<keyring::Entry> {
    valid_id(id)?;
    keyring::Entry::new(
        "dev.ade.desktop",
        &format!("{}-{}", id, sha(endpoint.as_bytes())),
    )
    .map_err(credential_error)
}

pub(crate) fn credential_error(error: keyring::Error) -> anyhow::Error {
    let message = match error {
        keyring::Error::NoEntry => {
            "Chave ausente no cofre do sistema. Salve a chave para esta URL em Configurações → Provedores."
        }
        keyring::Error::BadEncoding(_) | keyring::Error::Ambiguous(_) => {
            "A credencial não pôde ser lida. Use uma nova referência e salve a chave em Configurações → Provedores."
        }
        keyring::Error::TooLong(_, _) | keyring::Error::Invalid(_, _) => {
            "O cofre recusou os dados da credencial. Confira a referência e a chave em Configurações → Provedores."
        }
        _ => {
            "Não foi possível acessar o cofre do sistema. Desbloqueie-o ou verifique o serviço de credenciais e tente novamente."
        }
    };
    anyhow::anyhow!(message)
}

impl Core {
    pub async fn dispatch(&self, action: &str, v: Value) -> Result<Value> {
        match action {
            "suiteExport" | "suiteImport" => return self.lab_suite(action, &v),
            "evaluate" => return self.evaluate(&v).await,
            "resources" => return self.sample_resources().await,
            "pending" => return Ok(json!(lock(&self.0.jobs).len())),
            "shutdown" => {
                self.close().await;
                return Ok(Value::Null);
            }
            "remote" => return self.remote(&v).await,
            "compose" => return Ok(json!(self.compose_async(parse(&v)?).await?)),
            "start" => {
                let input = self.compose_async(parse(&v)?).await?;
                let core = self.clone();
                let run = tokio::task::spawn_blocking(move || {
                    core.enqueue(input, jobs::Origin::default())
                })
                .await??;
                return Ok(json!(run));
            }
            "adapterInfo" => return self.adapter_info(&v).await,
            "combine" => {
                return self
                    .combine(
                        string(&v, "workspace"),
                        parse(&v["ids"])?,
                        string(&v, "command"),
                    )
                    .await;
            }
            "lsp" | "debugStart" | "dap" | "stopServers" => return self.protocol(action, &v).await,
            "webPreviewCapture" => return self.capture_web_preview(&v).await,
            "webPreviewVerify" => return self.verify_web_preview(&v).await,
            "verify" => return self.verify(string(&v, "id"), string(&v, "command")).await,
            "cancel" => {
                self.cancel(string(&v, "id"))?;
                return Ok(Value::Null);
            }
            "approve" => {
                self.approve(string(&v, "id"), flag(&v, "allow"))?;
                return Ok(Value::Null);
            }
            "respond" => {
                let reply = match (flag(&v, "allow"), v.get("answer")) {
                    (_, Some(answer)) if !answer.is_null() => Reply::Answer(answer.clone()),
                    (true, _) if string(&v, "scope") == "session" => Reply::AllowSession,
                    (true, _) => Reply::Allow,
                    _ => Reply::Deny,
                };
                self.respond(string(&v, "id"), reply)?;
                return Ok(Value::Null);
            }
            "redirect" => {
                self.redirect(string(&v, "id"), string(&v, "text"))?;
                return Ok(Value::Null);
            }
            _ => (),
        }
        let core = self.clone();
        let action = action.to_string();
        tokio::task::spawn_blocking(move || core.sync(&action, &v)).await?
    }
    pub fn run(&self, id: &str) -> Result<Run> {
        self.0.db.run(id)
    }
    pub fn input(&self, id: &str) -> Result<Input> {
        Ok(serde_json::from_slice(&fs::read(
            self.dir(id)?.join("input.json"),
        )?)?)
    }
    pub fn result(&self, id: &str) -> Result<String> {
        let f = self.dir(id)?.join("result.md");
        if f.exists() {
            Ok(fs::read_to_string(f)?)
        } else {
            Ok(String::new())
        }
    }
    pub fn roots(&self, run: &Run) -> Result<(PathBuf, PathBuf, PathBuf)> {
        let root = self.0.db.workspace(&run.workspace)?.root(run.root)?;
        let dir = self.dir(&run.id)?;
        let work = if run.runtime == "integrate" {
            valid_id(&run.session)?;
            self.0
                .home
                .join("integrations")
                .join(&run.session)
                .join(format!("root-{}", run.root))
        } else {
            snapshot::work(&root, &dir, &run.mode)
        };
        Ok((root, dir, work))
    }
    fn sync(&self, a: &str, v: &Value) -> Result<Value> {
        let data = &self.0;
        let db = &data.db;
        let ws = string(v, "workspace");
        let id = string(v, "id");
        let idx = number(v, "root");
        let path = string(v, "path");
        let root = || db.workspace(ws)?.root(idx);
        let trusted = || -> Result<Workspace> {
            let w = db.workspace(ws)?;
            w.require_trust()?;
            Ok(w)
        };
        let size = v["limit"].as_u64().unwrap_or(100) as usize;
        Ok(match a {
            "validateFlow"
            | "flowPreview"
            | "flowTransferPreview"
            | "flowStart"
            | "flowApprove"
            | "flowList"
            | "flowState"
            | "flowResume"
            | "flowReconcile"
            | "flowCancel" => self.flow(a, v)?,
            "ptyStart" | "ptyWrite" | "ptyResize" | "ptyClose" => self.terminal(a, v)?,
            "webPreviewStart" | "webPreviewStop" | "webPreviewOpen" => self.web_preview(a, v)?,
            "webEvidence" => self.web_evidence(v)?,
            "bootstrap" => {
                let tools = [
                    "git",
                    "docker",
                    "opencode",
                    "claude",
                    "codex",
                    "node",
                    "ssh",
                    "wsl",
                    "devcontainer",
                ];
                let tools: std::collections::BTreeMap<_, _> =
                    tools.iter().map(|&t| (t, which::which(t).ok())).collect();
                json!({"recent":db.recent()?,"active":db.get::<String>("","active")?,"tools":tools,
                    "home":data.home,"os":std::env::consts::OS,"version":env!("CARGO_PKG_VERSION")})
            }
            "sample" => {
                let _registry = self.locked("workspace-registry")?;
                json!(db.open(vec![files::sample(&data.home)?], Some("Órbita".into()))?)
            }
            "createWorkspace" => {
                let parent = Path::new(string(v, "parent")).canonicalize()?;
                let name = string(v, "name");
                ensure!(
                    !name.is_empty() && !name.contains(['/', '\\']),
                    "Escolha um nome de pasta"
                );
                let dir = files::resolve(&parent, name)?;
                fs::create_dir(&dir)?;
                let _registry = self.locked("workspace-registry")?;
                json!(db.open(vec![dir], None)?)
            }
            "open" => {
                let _registry = self.locked("workspace-registry")?;
                json!(db.open(parse(&v["roots"])?, v["name"].as_str().map(String::from))?)
            }
            "closeWorkspace" => {
                db.put("", "active", &"")?;
                lock(&data.watchers).clear();
                data.index.clear();
                Value::Null
            }
            "workspace" => {
                let _registry = self.locked("workspace-registry")?;
                let mut w = db.workspace(ws)?;
                for index in 0..w.roots.len() {
                    w.root(index)?;
                }
                w.updated = now();
                db.save_ws(&w)?;
                db.put("", "active", &w.id)?;
                json!({"workspace":w,"layout":db.get::<Value>(ws,"layout")?,"config":db.config(ws)?,
                    "lab":db.get::<Value>(ws,"lab")?,"flows":db.get::<Value>(ws,"flows")?})
            }
            "trustStatus" => json!(db.workspace(ws)?),
            "trust" => {
                let gate = self.trust_lock(ws)?;
                let deadline = std::time::Instant::now() + std::time::Duration::from_millis(250);
                loop {
                    match gate.try_lock() {
                        Ok(()) => break,
                        Err(std::fs::TryLockError::WouldBlock)
                            if std::time::Instant::now() < deadline =>
                        {
                            std::thread::sleep(std::time::Duration::from_millis(10));
                        }
                        Err(error) => {
                            return Err(error)
                                .context("Aguarde as operações em despacho e tente novamente");
                        }
                    }
                }
                let _registry = self.locked("workspace-registry")?;
                let mut w = db.workspace(ws)?;
                let trusted = flag(v, "trusted");
                if let Some(expected) = v["trustEpoch"].as_u64() {
                    ensure!(
                        w.trust_epoch == expected,
                        "A confiança do workspace mudou. Confirme novamente."
                    );
                }
                if w.trusted && !trusted {
                    ensure!(
                        db.all_active(ws)?.is_empty() && db.flows(ws, true)?.is_empty(),
                        "Encerre tarefas e fluxos antes de revogar a confiança"
                    );
                    w.trust_epoch += 1;
                }
                w.trusted = trusted;
                db.save_ws(&w)?;
                if !trusted {
                    self.close_workspace_terminals(ws);
                    self.close_workspace_servers(ws);
                }
                json!(w)
            }
            "watch" => {
                self.watch(db.workspace(ws)?)?;
                Value::Null
            }
            "watchOpen" => json!(self.changed_open_files(&db.workspace(ws)?, parse(&v["files"])?)),
            "saveState" => {
                db.workspace(ws)?;
                let key = string(v, "key");
                ensure!(
                    matches!(key, "layout" | "lab" | "flows"),
                    "Chave de estado inválida"
                );
                let _lab = (key == "lab")
                    .then(|| self.locked(&format!("lab-{ws}")))
                    .transpose()?;
                db.put(ws, key, &v["data"])?;
                Value::Null
            }
            "saveConfig" | "validateConfig" => {
                db.workspace(ws)?;
                let config: Config = parse(&v["config"])?;
                config.validate()?;
                if a == "saveConfig" {
                    let _retention = self.retention_lock(ws)?;
                    db.put(ws, "config", &config)?;
                }
                json!(config)
            }
            "credential" => {
                let cfg = db.config(ws)?;
                let p = cfg
                    .providers
                    .iter()
                    .find(|p| p.id == id)
                    .context("Provedor não encontrado")?;
                let entry = secret_key(&p.credential, &p.url)?;
                if flag(v, "delete") {
                    entry.delete_credential().map_err(credential_error)?;
                } else {
                    let secret = string(v, "value");
                    ensure!(!secret.is_empty(), "Informe uma chave");
                    entry.set_password(secret).map_err(credential_error)?;
                }
                Value::Null
            }
            "list" => json!(files::entries(&root()?, path)?),
            "read" if flag(v, "missingOk") && !files::resolve(&root()?, path)?.try_exists()? => {
                Value::Null
            }
            "read" => files::read(&root()?, path)?,
            "write" => {
                let _guard = lock(&data.filesystem);
                let content = v["content"].as_str().context("Conteúdo ausente")?;
                let result = files::write(&root()?, path, content, v["hash"].as_str())?;
                data.index.invalidate(ws);
                result
            }
            "mkdir" => {
                let _guard = lock(&data.filesystem);
                let dest = files::resolve(&root()?, path)?;
                fs::create_dir_all(dest)?;
                Value::Null
            }
            "rename" => {
                let _guard = lock(&data.filesystem);
                let src = files::resolve(&root()?, path)?;
                let dest = files::resolve(&root()?, string(v, "to"))?;
                ensure!(
                    !path.is_empty() && !dest.try_exists()?,
                    "O destino já existe"
                );
                fs::rename(src, dest)?;
                data.index.invalidate(ws);
                Value::Null
            }
            "merge" => {
                let (text, conflict) = snapshot::merge(
                    string(v, "base"),
                    string(v, "current"),
                    string(v, "proposed"),
                );
                json!({"merged":text,"conflict":conflict})
            }
            "index" => self.index_settings(ws, v["enabled"].as_bool())?,
            "search" if flag(v, "names") && db.get::<bool>(ws, "indexEnabled")? => {
                data.index.search(
                    &db.workspace(ws)?,
                    string(v, "query"),
                    flag(v, "regex"),
                    flag(v, "sensitive"),
                    size,
                )?
            }
            "search" => files::search(
                &db.workspace(ws)?,
                string(v, "query"),
                flag(v, "names"),
                flag(v, "regex"),
                flag(v, "sensitive"),
                size,
            )?,
            "skills" => {
                let mut list = vec![];
                for (index, dir) in db.workspace(ws)?.roots.iter().enumerate() {
                    for file in
                        files::walk(dir).filter(|p| p.file_name().is_some_and(|n| n == "SKILL.md"))
                    {
                        let Ok(path) = files::relative(dir, &file) else {
                            continue;
                        };
                        list.push(json!({"root":index,"path":path,"size":file.metadata()?.len()}));
                        if list.len() >= 500 {
                            break;
                        }
                    }
                }
                json!(list)
            }
            "git" => {
                let gate = self.trust_lock(ws)?;
                gate.lock_shared()?;
                let _guard = lock(&data.filesystem);
                let workspace = trusted()?;
                let root = workspace.root(idx)?;
                let message = string(v, "message");
                match string(v, "op") {
                    "status" | "" => git::status(&root)?,
                    "preview" => git::preview(&root, message, workspace.trust_epoch)?,
                    op => git::operation(
                        &root,
                        op,
                        path,
                        message,
                        string(v, "token"),
                        workspace.trust_epoch,
                    )?,
                }
            }
            "sessions" => db.sessions(
                ws,
                string(v, "scope"),
                string(v, "query"),
                number(v, "offset"),
                size,
            )?,
            "sessionEdit" => {
                let _retention = self.retention_lock(ws)?;
                db.session_edit(ws, id, &v["patch"])?;
                Value::Null
            }
            "runs" => json!(db.runs(
                ws,
                string(v, "session"),
                flag(v, "active"),
                size,
                number(v, "offset")
            )?),
            "run" => json!(db.run(id)?),
            "runLineage" => self.lineage(ws, id)?,
            "deliveryStatus" => {
                let run = db.run(id)?;
                db.workspace(&run.workspace)?.require_trust()?;
                ensure!(
                    run.delivery_managed,
                    "Tentativa sem verificação obrigatória"
                );
                let (root, dir, work) = self.roots(&run)?;
                let status = self.delivery_approval(&run, &root, &dir, &work);
                let checks = self.delivery_checks(&run).unwrap_or_default().into_iter()
                    .map(|spec| {
                        let result = spec.attempt.as_deref().and_then(|id| self.delivery_result(id, &run, &spec.command).ok());
                        json!({"command":spec.command,"attempt":spec.attempt,"state":spec.state,"result":result})
                    }).collect::<Vec<_>>();
                json!({"error": status.err().map(|error| error.to_string()), "checks": checks})
            }
            "checks" => {
                let run = db.run(id)?;
                db.workspace(&run.workspace)?.require_trust()?;
                let _guard = lock(&data.filesystem);
                let file = self.dir(id)?.join("checks.json");
                let checks: Vec<Value> = if file.try_exists()? {
                    serde_json::from_reader(fs::File::open(file)?)?
                } else {
                    Vec::new()
                };
                let selected = checks.iter().rev().nth(number(v, "offset"));
                json!({"count":checks.len(),"check":selected})
            }
            "details" => {
                let run = db.run(id)?;
                let dir = self.dir(id)?;
                let artifacts = [
                    "result.md",
                    "input.json",
                    "negotiated.json",
                    "base.json",
                    "remote-base.json",
                    "remote-end.json",
                    "changes.json",
                    "checks.json",
                    "patch.diff",
                ]
                .iter()
                .filter(|p| dir.join(p).is_file())
                .collect::<Vec<_>>();
                let mut input = self.input(id).ok();
                if let Some(input) = input.as_mut()
                    && let Ok(data) = fs::read(dir.join("negotiated.json"))
                {
                    input.capabilities = serde_json::from_slice(&data)?;
                }
                let permission_local = lock(&data.approvals).values().any(|(run, _)| run == id);
                json!({"run":run,"result":self.result(id)?,"input":input,"artifacts":artifacts, "permissionLocal":permission_local,
                  "directory":dir,"events":db.events(id,0,0,size)?})
            }
            "events" => json!(db.events(
                id,
                number(v, "after") as i64,
                number(v, "before") as i64,
                size
            )?),
            "changes" | "diff" => {
                let run = db.run(id)?;
                let gate = self.trust_lock(&run.workspace)?;
                gate.lock_shared()?;
                db.workspace(&run.workspace)?.require_trust()?;
                ensure!(!run.active(), "Aguarde o fim da execução");
                let (_, dir, work) = self.roots(&run)?;
                if a == "changes" && dir.join("remote-base.json").exists() {
                    serde_json::from_slice(&fs::read(dir.join("changes.json"))?)?
                } else if a == "changes" {
                    json!(snapshot::changes(&dir, &work)?)
                } else {
                    let mut diff = snapshot::diff(&dir, &work, path)?;
                    diff["comments"] = json!(db.comments(id, path)?);
                    diff
                }
            }
            "review" | "apply" => {
                let s: snapshot::Selection = parse(v)?;
                let run = db.run(&s.id)?;
                let gate = self.trust_lock(&run.workspace)?;
                gate.lock_shared()?;
                let _guard = lock(&data.filesystem);
                let workspace = db.workspace(&run.workspace)?;
                workspace.require_trust()?;
                ensure!(
                    !run.active() && run.mode == Mode::Isolated,
                    "Selecione uma cópia isolada finalizada"
                );
                ensure!(
                    run.runtime != "integrate" || run.status == "completed",
                    "Resolva os conflitos e conclua a integração antes de aplicar"
                );
                ensure!(
                    db.config(&run.workspace)?.policy.write,
                    "Escrita bloqueada pela política atual"
                );
                let (r, dir, work) = self.roots(&run)?;
                let token = if a == "apply" {
                    Some(string(v, "token"))
                } else {
                    None
                };
                let value = if run.delivery_managed {
                    let _flows = self.locked("flows")?;
                    let proof = self.delivery_approval(&run, &r, &dir, &work)?;
                    snapshot::review_delivery(
                        &dir,
                        &work,
                        &r,
                        &s,
                        token,
                        workspace.trust_epoch,
                        Some(&proof),
                    )?
                } else {
                    snapshot::review(&dir, &work, &r, &s, token, workspace.trust_epoch)?
                };
                if token.is_some() {
                    data.index.invalidate(&run.workspace);
                    self.event(&s.id,"applied",json!({"path":s.path,"version":s.version,"hunks":s.hunks,"token":token,"bufferOnly":s.buffer.is_some()}))?;
                }
                value
            }
            "comment" => {
                db.run(id)?;
                db.comment(
                    id,
                    path,
                    string(v, "version"),
                    number(v, "line") as i64,
                    string(v, "text"),
                )?;
                json!(db.comments(id, path)?)
            }
            "purge" | "purgePreview" => {
                let gate = self.trust_lock(ws)?;
                gate.lock_shared()?;
                let w = trusted()?;
                let _lock = self.locked("purge")?;
                let _workspace = self.retention_lock(ws)?;
                let days = db.config(ws)?.policy.retention_days;
                ensure!(days > 0, "Retenção ilimitada");
                let before = now() - days as i64 * 86_400_000;
                ensure!(
                    db.all_active(ws)?.is_empty() && db.flows(ws, true)?.is_empty(),
                    "Aguarde o fim das execuções e dos fluxos neste workspace"
                );
                let mut eligible = vec![];
                let mut pinned = 0;
                let mut referenced = 0;
                for (run, is_pinned, in_flow) in db.expired(ws, before)? {
                    if run.active() {
                        continue;
                    }
                    if is_pinned {
                        pinned += 1;
                    } else if in_flow {
                        referenced += 1;
                    } else {
                        eligible.push(run);
                    }
                }
                let ids = eligible.iter().map(|run| &run.id).collect::<Vec<_>>();
                let token = sha(&serde_json::to_vec(&(ws, days, &ids))?);
                if a == "purgePreview" {
                    json!({"workspace":w.name,"retentionDays":days,"attempts":ids,
                        "pinnedAttempts":pinned,"flowAttempts":referenced,"token":token})
                } else {
                    if flag(v, "confirm") {
                        if let Some(reviewed) = v.get("token") {
                            ensure!(
                                reviewed.as_str() == Some(&token),
                                "O alcance da limpeza mudou. Revise a prévia novamente."
                            );
                        }
                        for run in &eligible {
                            lock(&data.web_previews).remove(&run.id);
                            snapshot::remove(
                                &w.root(run.root)?,
                                &self.dir(&run.id)?,
                                &self.roots(run)?.2,
                            )?;
                            db.delete(&run.id)?;
                        }
                    }
                    json!(ids)
                }
            }
            "reconcile" => self.reconcile(&db.run(id)?)?,
            "replay" => json!(self.replay(id)?),
            "export" => {
                let run = self.run(id)?;
                ensure!(
                    !run.active() && flag(v, "reviewed"),
                    "Revise os dados da execução antes de exportar"
                );
                let report: Value = serde_json::from_str(string(v, "content"))?;
                ensure!(
                    report["format"] == "ade.run/1" && report["run"]["id"] == id,
                    "Identificador ou formato inválido"
                );
                let folder = Path::new(string(v, "folder")).canonicalize()?;
                let name = format!("ade-{}-{}.json", id, now());
                files::write(&folder, &name, string(v, "content"), None)?;
                self.event(
                    id,
                    "exported",
                    json!({"operation":uid(),"hash":sha(string(v,"content").as_bytes())}),
                )?;
                json!(folder.join(name))
            }
            _ => bail!("Comando desconhecido: {a}"),
        })
    }
}
