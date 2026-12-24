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
pub(crate) fn opt_str<'a>(v: &'a Value, key: &str) -> Result<Option<&'a str>> {
    match v.get(key) {
        None | Some(Value::Null) => Ok(None),
        Some(Value::String(s)) => Ok(Some(s.as_str())),
        Some(_) => bail!("Campo '{key}' inválido"),
    }
}
pub(crate) fn opt_i64(v: &Value, key: &str) -> Result<Option<i64>> {
    match v.get(key) {
        None | Some(Value::Null) => Ok(None),
        Some(Value::Number(n)) => Ok(Some(n.as_i64().context("Número inteiro inválido")?)),
        Some(_) => bail!("Campo '{key}' inválido"),
    }
}

/// The provider ID alone can outlive an edit in a second window. Older API
/// clients without a snapshot still use the currently saved provider.
pub(crate) fn ensure_provider_target(v: &Value, provider: &Provider) -> Result<()> {
    ensure!(
        opt_str(v, "expectedUrl")?.is_none_or(|url| url == provider.url)
            && opt_str(v, "expectedCredential")?.is_none_or(|id| id == provider.credential),
        "O endereço ou a referência da chave mudou. Reabra o provedor e confira o destino."
    );
    Ok(())
}

pub(crate) async fn stored_secret(provider: &Provider) -> Result<String> {
    let id = provider.credential.clone();
    let endpoint = provider.url.clone();
    tokio::task::spawn_blocking(move || {
        secret_key(&id, &endpoint)?
            .get_password()
            .map_err(credential_error)
    })
    .await?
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
            "updateCheck" | "updateDownload" => return crate::updates::handle(action, &v).await,
            "pending" => return Ok(json!(lock(&self.0.jobs).len())),
            "shutdown" => {
                self.close().await;
                return Ok(Value::Null);
            }
            "remote" => return self.remote(&v).await,
            "githubPreview" => return self.github_preview(&v).await,
            "githubChecks" => return self.github_checks(&v).await,
            "githubDraftPreview" | "githubDraftCreate" => {
                return self.github_draft(action, &v).await;
            }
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
            "mcpInspect" => return self.mcp_inspect(&v).await,
            "mcpInspectCancel" => return self.mcp_inspect_cancel(&v),
            "mcpInspectExport" => return self.mcp_inspect_export(&v),
            "testProvider" => return self.provider_test(&v).await,
            "reviewDiffPreview" => return self.diff_review(v, false).await,
            "reviewDiff" => return self.diff_review(v, true).await,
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
                let run = self.adjustment_target(&v)?;
                self.redirect(&run.id, string(&v, "text"))?;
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
    pub(super) fn sync(&self, a: &str, v: &Value) -> Result<Value> {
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
            "orchestrationGet"
            | "orchestrationSave"
            | "orchestrationPlan"
            | "orchestrationPreview"
            | "orchestrationStart"
            | "orchestrationCancel" => self.orchestration(a, v)?,
            "validateFlow"
            | "flowPreview"
            | "flowTransferPreview"
            | "flowStart"
            | "flowTriggerSave"
            | "flowTriggerList"
            | "flowTriggerRevoke"
            | "flowTrigger"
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
                json!(db.open_sample(files::sample(&data.home)?)?)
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
                    "lab":db.get::<Value>(ws,"lab")?,"flows":db.get::<Value>(ws,"flows")?,
                    "draft":db.get::<Value>(ws,"draft")?,"harnessBindings":crate::harness::bindings(&db.get(ws, "harness")?)})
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
                    matches!(key, "layout" | "lab" | "flows" | "draft"),
                    "Chave de estado inválida"
                );
                let _lab = (key == "lab")
                    .then(|| self.locked(&format!("lab-{ws}")))
                    .transpose()?;
                db.put(ws, key, &v["data"])?;
                Value::Null
            }
            "harnessPreview" | "harnessApply" | "harnessRemove" | "harnessRestore" => {
                self.harness(a, v)?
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
            "githubCredential" => self.github_credential(v)?,
            "credential" => {
                let cfg = db.config(ws)?;
                let p = cfg
                    .providers
                    .iter()
                    .find(|p| p.id == id)
                    .context("Provedor não encontrado")?;
                ensure_provider_target(v, p)?;
                let entry = secret_key(&p.credential, &p.url)?;
                if flag(v, "check") {
                    return match entry.get_password() {
                        Ok(_) => Ok(json!(true)),
                        Err(keyring::Error::NoEntry) => Ok(json!(false)),
                        Err(error) => Err(credential_error(error)),
                    };
                }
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
                string(v, "taskId"),
                flag(v, "active"),
                size,
                number(v, "offset")
            )?),
            "task" => self.task_context(
                ws,
                if id.is_empty() {
                    string(v, "taskId")
                } else {
                    id
                },
            )?,
            "proposalCheck" => self.proposal_check(v)?,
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
                    "proposal.json",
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
            "adjustments" => self.adjustments(v)?,
            "events" => json!(db.events(
                id,
                number(v, "after") as i64,
                number(v, "before") as i64,
                size
            )?),
            "partialChanges" => {
                let run = db.run(id)?;
                db.workspace(&run.workspace)?.require_trust()?;
                let (_, dir, work) = self.roots(&run)?;
                ensure!(
                    run.mode == Mode::Isolated && dir.join("base.json").is_file(),
                    "A cópia protegida ainda não está disponível"
                );
                if path.is_empty() {
                    let files = snapshot::changes(&dir, &work)?;
                    json!({"total":files.len(),"files":files.iter().take(100).collect::<Vec<_>>()})
                } else {
                    let diff = snapshot::diff(&dir, &work, path)?;
                    json!({"hunks":diff["hunks"]})
                }
            }
            "changes" | "diff" => {
                let run = db.run(id)?;
                let gate = self.trust_lock(&run.workspace)?;
                gate.lock_shared()?;
                db.workspace(&run.workspace)?.require_trust()?;
                ensure!(!run.active(), "Aguarde o fim da execução");
                let (_, dir, work) = self.roots(&run)?;
                let compare_to = opt_str(v, "compareTo")?.filter(|s| !s.is_empty());
                if let Some(other_id) = compare_to {
                    ensure!(
                        !dir.join("remote-base.json").exists(),
                        "Comparação entre tentativas indisponível para cópia remota"
                    );
                    let other = db.run(other_id)?;
                    ensure!(
                        other.workspace == run.workspace && other.root == run.root,
                        "Escolha uma tentativa da mesma raiz do projeto."
                    );
                    ensure!(!other.active(), "Aguarde o fim da tentativa comparada");
                    ensure!(
                        run.mode == Mode::Isolated && other.mode == Mode::Isolated,
                        "Comparação disponível apenas entre cópias isoladas"
                    );
                    let (_, _, other_work) = self.roots(&other)?;
                    ensure!(
                        work.is_dir() && other_work.is_dir(),
                        "A cópia isolada de uma das tentativas não está mais disponível."
                    );
                    if a == "changes" {
                        json!(snapshot::changes_between(&other_work, &work)?)
                    } else {
                        let mut diff = snapshot::diff_between(&other_work, &work, path)?;
                        diff["comments"] = json!([]);
                        diff
                    }
                } else if a == "changes" && dir.join("remote-base.json").exists() {
                    serde_json::from_slice(&fs::read(dir.join("changes.json"))?)?
                } else if a == "changes" {
                    ensure!(
                        work.is_dir(),
                        "A cópia isolada desta proposta foi descartada ou removida."
                    );
                    json!(snapshot::changes(&dir, &work)?)
                } else {
                    ensure!(
                        work.is_dir() || dir.join("remote-base.json").exists(),
                        "A cópia isolada desta proposta foi descartada ou removida."
                    );
                    let mut diff = snapshot::diff(&dir, &work, path)?;
                    diff["comments"] = json!(db.comments(id, path, diff["version"].as_str())?);
                    diff
                }
            }
            "discard" => {
                let _guard = lock(&data.filesystem);
                ensure!(flag(v, "confirm"), "Confirme o descarte da proposta");
                let run = db.run(id)?;
                db.workspace(&run.workspace)?.require_trust()?;
                ensure!(!run.active(), "Aguarde o fim da execução");
                ensure!(
                    run.mode == Mode::Isolated,
                    "Somente cópias isoladas podem ser descartadas"
                );
                let (r, dir, work) = self.roots(&run)?;
                snapshot::remove_work(&r, &dir, &work)?;
                self.event(&run.id, "discarded", json!({"root": run.root}))?;
                json!({"discarded": true, "id": run.id})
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
                let version = string(v, "version");
                db.comment_create(store::NewComment {
                    run: id,
                    path,
                    version,
                    scope: opt_str(v, "scope")?,
                    side: opt_str(v, "side")?,
                    line: opt_i64(v, "line")?,
                    end_line: opt_i64(v, "endLine")?,
                    author: opt_str(v, "author")?,
                    author_kind: opt_str(v, "authorKind")?,
                    snippet: opt_str(v, "snippet")?,
                    visibility: opt_str(v, "visibility")?,
                    text: string(v, "text"),
                })?;
                let current_version = opt_str(v, "currentVersion")?.unwrap_or(version);
                json!(db.comments(id, path, Some(current_version))?)
            }
            "commentVisibility" => {
                db.run(id)?;
                let comment_path =
                    db.comment_visibility(id, string(v, "commentId"), string(v, "visibility"))?;
                json!(db.comments(id, &comment_path, opt_str(v, "currentVersion")?)?)
            }
            "commentEdit" => {
                db.run(id)?;
                let comment_path =
                    db.comment_edit(id, string(v, "commentId"), string(v, "text"))?;
                json!(db.comments(id, &comment_path, opt_str(v, "currentVersion")?)?)
            }
            "commentReply" => {
                db.run(id)?;
                let comment_path = db.comment_reply(
                    id,
                    string(v, "commentId"),
                    string(v, "text"),
                    opt_str(v, "author")?,
                    opt_str(v, "authorKind")?,
                )?;
                json!(db.comments(id, &comment_path, opt_str(v, "currentVersion")?)?)
            }
            "commentStatus" => {
                db.run(id)?;
                let comment_path = db.comment_status(
                    id,
                    string(v, "commentId"),
                    opt_str(v, "resolution")?,
                    opt_str(v, "delivery")?,
                    opt_str(v, "actor")?,
                    opt_str(v, "sentRunId")?,
                )?;
                json!(db.comments(id, &comment_path, opt_str(v, "currentVersion")?)?)
            }
            "reviewComments" => {
                let run = db.run(id)?;
                db.workspace(&run.workspace)?.require_trust()?;
                ensure!(!run.active(), "Aguarde o fim da execução");
                let (_, dir, work) = self.roots(&run)?;
                let filter_path = opt_str(v, "path")?.filter(|s| !s.is_empty());
                let mut rows = db.comments_for_run(id)?;
                if let Some(target_path) = filter_path {
                    rows.retain(|c| c.path == target_path);
                }
                let mut in_flight: std::collections::HashMap<String, String> =
                    std::collections::HashMap::new();
                for active_run in db.all_active(&run.workspace)? {
                    if active_run.proposal_from.as_deref() == Some(id)
                        && let Ok(active_input) = self.input(&active_run.id)
                    {
                        for cid in active_input.request.review_comments {
                            in_flight
                                .entry(cid)
                                .or_insert_with(|| active_run.id.clone());
                        }
                    }
                }
                let mut versions: std::collections::HashMap<String, Option<String>> =
                    std::collections::HashMap::new();
                let mut out = Vec::with_capacity(rows.len());
                for c in rows {
                    if !versions.contains_key(&c.path) {
                        let ver = snapshot::diff(&dir, &work, &c.path)
                            .ok()
                            .and_then(|d| d["version"].as_str().map(str::to_string));
                        versions.insert(c.path.clone(), ver);
                    }
                    let current_ver = versions.get(&c.path).and_then(|v| v.as_deref());
                    let active_id = in_flight.get(&c.id).map(String::as_str);
                    out.push(c.to_json(current_ver, active_id));
                }
                json!(out)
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
