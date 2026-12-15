use crate::{process::Process, *};
use anyhow::{bail, ensure};
use std::{collections::BTreeMap, fs, time::Duration};

#[derive(Clone, Default)]
pub(crate) struct Origin {
    pub id: Option<String>,
    pub parent: Option<String>,
    pub flow: Option<String>,
    pub step: Option<String>,
    pub attempt: Option<u32>,
    pub depth: u8,
    pub max_delegation_depth: Option<u8>,
    pub rate_limit_retries: u32,
    pub replay: Option<String>,
    pub supersedes: Option<String>,
    pub inputs: Option<Vec<String>>,
    pub transfer: Option<transfer::Review>,
    pub delivery_managed: bool,
    pub verification: Option<(String, String)>,
}
#[derive(Clone)]
pub(crate) struct Job {
    pub core: Core,
    pub id: String,
    pub input: Input,
    pub run: Arc<Mutex<Run>>,
    pub root: PathBuf,
    pub dir: PathBuf,
    pub work: PathBuf,
    pub cancel: CancellationToken,
    pub transfer: Option<transfer::Review>,
    pub depth: u8,
    pub verification: Option<(String, String)>,
    pub max_delegation_depth: u8,
    pub rate_limit_retries: u32,
}

impl Core {
    pub fn start(&self, req: Request) -> Result<Run> {
        self.enqueue(self.compose(req)?, Origin::default())
    }
    pub(crate) fn enqueue(&self, input: Input, origin: Origin) -> Result<Run> {
        Self::require_web_review(&input)?;
        let req = &input.request;
        let gate = self.trust_lock(&req.workspace)?;
        gate.lock_shared()?;
        if input.blocked.is_empty() {
            self.require_epoch(&req.workspace, input.trust_epoch)?;
        }
        let _retention = self.retention_lock(&req.workspace)?;
        let root = self.0.db.workspace(&req.workspace)?.root(req.root)?;
        let prev = if let Some(id) = &origin.replay {
            Some(self.run(id)?)
        } else if !req.previous.is_empty() {
            Some(self.run(&req.previous)?)
        } else {
            None
        };
        let reconciliation = prev
            .as_ref()
            .filter(|r| input.blocked.is_empty() && !r.active())
            .map(|r| self.before_retry(r))
            .transpose()?;
        let id = origin.id.unwrap_or_else(uid);
        let dir = self.dir(&id)?;
        fs::create_dir(&dir)?;
        let owner = fs::File::create(dir.join("owner.lock"))?;
        owner.try_lock()?;
        let session = prev
            .as_ref()
            .filter(|p| p.runtime == input.agent.runtime)
            .map(|p| p.session.clone())
            .unwrap_or_else(|| id.clone());
        let mut inputs = origin.inputs.unwrap_or_else(|| req.inputs.clone());
        if let Some(evidence) = &req.web_evidence
            && !inputs.contains(&evidence.run)
        {
            inputs.push(evidence.run.clone());
        }
        let mut run = Run {
            id: id.clone(),
            session,
            workspace: req.workspace.clone(),
            root: req.root,
            prompt: clip(&req.prompt, 4096),
            agent: input.agent.name.clone(),
            runtime: input.agent.runtime.clone(),
            model: input.agent.model.clone(),
            environment: input.environment.id.clone(),
            profile: req.profile.clone(),
            mode: req.mode.clone(),
            status: "queued".into(),
            created: now(),
            attempt: origin
                .attempt
                .unwrap_or_else(|| prev.as_ref().map_or(1, |p| p.attempt + 1)),
            previous: prev.as_ref().map(|p| p.id.clone()),
            parent: origin.parent,
            dispatched: origin.flow.as_ref().map(|_| false),
            flow: origin.flow,
            step: origin.step,
            delivery_managed: origin.delivery_managed,
            replayed_from: origin.replay,
            supersedes: origin.supersedes,
            inputs: Some(inputs),
            ..Run::default()
        };
        fs::write(dir.join("input.json"), serde_json::to_vec_pretty(&input)?)?;
        if !input.blocked.is_empty() {
            run.status = "blocked".into();
            run.finished = Some(now());
            run.error = Some(input.blocked.join("\n"));
            self.save(&run)?;
            self.event(
                &id,
                "blocked",
                json!({"reasons":input.blocked,"capabilities":input.capabilities}),
            )?;
            return Ok(run);
        }
        let cancel = run
            .parent
            .as_ref()
            .or(run.flow.as_ref())
            .and_then(|id| {
                lock(&self.0.jobs)
                    .get(id)
                    .map(CancellationToken::child_token)
            })
            .unwrap_or_default();
        let work = snapshot::work(&root, &dir, &run.mode);
        let job = Job {
            core: self.clone(),
            id: id.clone(),
            input,
            run: Arc::new(Mutex::new(run.clone())),
            root,
            dir,
            work,
            cancel: cancel.clone(),
            depth: origin.depth,
            max_delegation_depth: origin.max_delegation_depth.unwrap_or(3),
            rate_limit_retries: origin.rate_limit_retries,
            transfer: origin.transfer,
            verification: origin.verification,
        };
        self.save(&run)?;
        if let Some(state) = reconciliation {
            self.event(&id, "reconciled", state)?;
        }
        self.event(
            &id,
            "queued",
            json!({"request":job.input.request,"capabilities":job.input.capabilities}),
        )?;
        lock(&self.0.jobs).insert(id, cancel);
        tokio::spawn(async move {
            let mut result = job.execute().await;
            if job.input.environment.remote()
                && job.dir.join("remote-base.json").exists()
                && let Err(err) = job.remote_end().await
            {
                let _ = job.event("remoteError", json!({"error":format!("{err:#}")}));
                if lock(&job.run).flow.is_some() {
                    let _ = job.update(|r| r.remote_unconfirmed = true);
                    result = result.and(Err(
                        err.context("O ambiente remoto não confirmou o estado final")
                    ));
                }
            }
            let worker = job.clone();
            let finished = tokio::task::spawn_blocking(move || worker.finish(result)).await;
            if let Err(err) = finished.map_err(anyhow::Error::from).and_then(|s| s) {
                let _ = job.update(|r| {
                    r.status = "failed".into();
                    r.error = Some(format!("Falha ao salvar artefatos: {err:#}"));
                    r.finished = Some(now());
                });
            }
            lock(&job.core.0.jobs).remove(&job.id);
            // Pedidos que a execução deixou pendentes (ex.: cancelada enquanto
            // esperava) ficam registrados como cancelados, nunca em aberto.
            let orphaned: Vec<String> = {
                let mut approvals = lock(&job.core.0.approvals);
                let ids = approvals
                    .iter()
                    .filter(|(_, (run, _))| run == &job.id)
                    .map(|(id, _)| id.clone())
                    .collect::<Vec<_>>();
                for id in &ids {
                    approvals.remove(id);
                }
                ids
            };
            for id in orphaned {
                let reply = Reply::Cancelled;
                let _ = job.event(
                    "decision",
                    json!({"id":id,"allow":false,"state":reply.state(),"reason":reply.refusal()}),
                );
            }
            lock(&job.core.0.redirects).remove(&job.id);
            drop(owner);
        });
        Ok(run)
    }
    pub fn cancel(&self, id: &str) -> Result<()> {
        let token = lock(&self.0.jobs)
            .get(id)
            .cloned()
            .context("Execução encerrada ou controlada por outro processo")?;
        self.event(id, "cancelRequested", json!({}))?;
        token.cancel();
        Ok(())
    }
    pub fn redirect(&self, id: &str, text: &str) -> Result<()> {
        let run = self.run(id)?;
        ensure!(
            run.active()
                && run.runtime == "builtin"
                && !text.trim().is_empty()
                && text.len() < 64000,
            "Mensagem durante a execução indisponível"
        );
        lock(&self.0.redirects)
            .entry(id.into())
            .or_default()
            .push(text.into());
        self.event(id, "redirect", json!({"text":text}))
    }
    pub async fn wait(&self, id: &str) -> Result<Run> {
        loop {
            let r = self.run(id)?;
            if !r.active() {
                return Ok(r);
            }
            tokio::time::sleep(Duration::from_millis(60)).await;
        }
    }
}

impl Job {
    pub fn update(&self, f: impl FnOnce(&mut Run)) -> Result<()> {
        let mut run = lock(&self.run);
        f(&mut run);
        run.revision += 1;
        self.core.save(&run)
    }
    pub fn event(&self, kind: &str, value: Value) -> Result<()> {
        self.core.event(&self.id, kind, value)
    }
    pub fn spawn(&self, argv: &[String], mut env: BTreeMap<String, String>) -> Result<Process> {
        if lock(&self.run).flow.is_some() {
            env.insert("ADE_OPERATION_ID".into(), self.id.clone());
        }
        let spec = self.input.environment.build(
            &self.work,
            argv,
            env,
            self.input.request.mode == Mode::Read,
            false,
        )?;
        let mut command = spec.argv.clone();
        for arg in &mut command {
            *arg = clip(arg, 2048);
        }
        let p = Process::spawn(spec)?;
        self.update(|r| r.pid = p.child.id())?;
        self.event(
            "process",
            json!({"operation":uid(),"argv":command,"pid":p.child.id()}),
        )?;
        Ok(p)
    }
    async fn acquire(&self) -> Result<()> {
        loop {
            if self.cancel.is_cancelled() {
                bail!("Cancelada na fila");
            }
            {
                let _guard = lock(&self.core.0.scheduling);
                let key = &self.input.request.workspace;
                let _queue = self.core.locked(&format!("queue-{key}"))?;
                let active = self.core.0.db.all_active(key)?;
                let running = active
                    .iter()
                    .filter(|r| r.id != self.id && r.status != "queued" && r.status != "delegating")
                    .collect::<Vec<_>>();
                let direct = self.input.request.mode == Mode::Direct;
                let busy = active.iter().any(|r| {
                    r.id != self.id
                        && r.status != "queued"
                        && r.root == self.input.request.root
                        && (direct || r.mode == Mode::Direct)
                });
                let earlier = active
                    .iter()
                    .rev()
                    .take_while(|r| r.id != self.id)
                    .any(|r| r.status == "queued");
                if !busy
                    && (!earlier || self.depth > 0)
                    && running.len() < self.input.policy.concurrency
                {
                    self.update(|r| {
                        r.started = Some(now());
                        r.status = "running".into();
                    })?;
                    return Ok(());
                }
            }
            tokio::time::sleep(Duration::from_millis(120)).await;
        }
    }
    async fn execute(&self) -> Result<String> {
        self.acquire().await?;
        self.core
            .require_epoch(&self.input.request.workspace, self.input.trust_epoch)?;
        self.event(
            "context",
            json!({"hash":sha(self.input.composed.as_bytes()),"tools":self.input.tools}),
        )?;
        if self.input.environment.remote() {
            let data = tokio::select! {
                _=self.cancel.cancelled()=>bail!("Cancelada"),
                data=self.input.environment.helper(&self.root,"state",json!({}))=>data?
            };
            fs::write(
                self.dir.join("remote-base.json"),
                serde_json::to_vec(&data)?,
            )?;
            self.update(|r| r.base = data["head"].as_str().map(String::from))?;
            self.event("snapshot",json!({"head":data["head"],"remote":true,"files":data["files"].as_object().map(|v|v.len())}))?;
        } else {
            let job = self.clone();
            let base = tokio::task::spawn_blocking(move || {
                if let Some(id) = lock(&job.run).replayed_from.clone() {
                    snapshot::restore(
                        &job.root,
                        &job.dir,
                        &job.core.dir(&id)?,
                        &job.input.request.mode,
                    )
                } else {
                    snapshot::prepare(&job.root, &job.dir, &job.input.request.mode)
                }
            })
            .await??;
            self.update(|r| r.base = base.head.clone())?;
            self.event("snapshot",json!({"head":base.head,"worktree":base.worktree,"files":base.files.len(),"excludedLinks":base.excluded}))?;
        }
        if self.cancel.is_cancelled() {
            bail!("Cancelada");
        }
        if self.verification.is_some() {
            self.recheck_dispatch().await?;
        }
        let mut reviewed = self.clone();
        let _delivery = if let Some((source, command)) = &self.verification {
            let copy = self.verify_delivery(source, command).await?;
            reviewed.work = copy.path().join("work");
            Some(copy)
        } else {
            None
        };
        let task = async {
            if lock(&self.run).flow.is_some() {
                self.recheck_dispatch().await?;
                self.update(|r| r.dispatched = Some(true))?;
            }
            let answer = reviewed.runtime().await?;
            ensure!(!self.cancel.is_cancelled(), "Cancelada pelo usuário");
            fs::write(self.dir.join("result.md"), &answer)?;
            if let Some(profile) = &self.input.profile {
                for check in &profile.checks {
                    if !self
                        .permission("Executar verificação do perfil", json!({"command":check}))
                        .await?
                    {
                        bail!("Verificação recusada");
                    }
                    let result = self
                        .core
                        .verify_at(&self.id, &self.input.environment, &reviewed.work, check)
                        .await?;
                    ensure!(result["code"] == 0, "Verificação falhou: {check}");
                }
            }
            Ok(answer)
        };
        tokio::pin!(task);
        tokio::select! {
            biased;
            _=self.cancel.cancelled()=>{
                if self.input.acp(){let _=tokio::time::timeout(Duration::from_millis(550),&mut task).await;}
                bail!("Cancelada pelo usuário")
            }
            r=tokio::time::timeout(Duration::from_secs(self.input.agent.timeout),&mut task)=> r.context("Tempo limite excedido")?,
        }
    }
    async fn recheck_dispatch(&self) -> Result<()> {
        let job = self.clone();
        tokio::task::spawn_blocking(move || {
            let run = lock(&job.run).clone();
            job.core.recheck_flow_dispatch(&run, &job.input)
        })
        .await?
        .map_err(|err| {
            if self.transfer.is_some() {
                anyhow::anyhow!("{} {err:#}", transfer::REVIEW_CHANGED)
            } else {
                anyhow::anyhow!("BLOQUEADA: {err:#}")
            }
        })
    }
    async fn remote_end(&self) -> Result<()> {
        let before = serde_json::from_slice(&fs::read(self.dir.join("remote-base.json"))?)?;
        let limit = if self.cancel.is_cancelled() { 3 } else { 90 };
        let data = tokio::time::timeout(
            Duration::from_secs(limit),
            self.input
                .environment
                .helper(&self.root, "state", json!({})),
        )
        .await??;
        let changes = remote::changes(&before, &data)?;
        fs::write(self.dir.join("remote-end.json"), serde_json::to_vec(&data)?)?;
        fs::write(
            self.dir.join("changes.json"),
            serde_json::to_vec_pretty(&changes)?,
        )?;
        self.event("changes",json!({"count":changes.len(),"remote":true,"files":changes.iter().take(100).map(|c|&c["path"]).collect::<Vec<_>>(),"head":data["head"]}))
    }
    pub(super) fn finish(&self, result: Result<String>) -> Result<()> {
        let mut fingerprint = Vec::new();
        if self.dir.join("remote-end.json").exists() {
            fingerprint.extend(fs::read(self.dir.join("changes.json"))?);
        }
        if self.dir.join("base.json").exists() {
            let base = snapshot::load(&self.dir)?;
            let changes = snapshot::changes(&self.dir, &self.work)?;
            fs::write(
                self.dir.join("changes.json"),
                serde_json::to_vec_pretty(&changes)?,
            )?;
            fingerprint.extend(serde_json::to_vec(&changes)?);
            let mut patch = String::new();
            for c in &changes {
                let path = c["path"].as_str().unwrap();
                if let (Ok(before), Ok(after)) = (
                    snapshot::original(&self.dir, &base, path),
                    snapshot::current_text(&self.work, path),
                ) {
                    let diff = similar::TextDiff::configure()
                        .timeout(Duration::from_secs(1))
                        .diff_lines(
                            before.as_deref().unwrap_or_default(),
                            after.as_deref().unwrap_or_default(),
                        );
                    patch.push_str(
                        &diff
                            .unified_diff()
                            .header(&format!("a/{path}"), &format!("b/{path}"))
                            .to_string(),
                    );
                    if patch.len() > 16 * 1024 * 1024 {
                        patch.push_str("\n[Diff truncado. Consulte os arquivos individuais.]\n");
                        break;
                    }
                }
            }
            fs::write(self.dir.join("patch.diff"), patch)?;
            self.event("changes", json!({"count":changes.len()}))?;
        }
        let (status, summary, error) = match result {
            Ok(text) => {
                fingerprint.extend(text.as_bytes());
                ("completed", clip(&text, 2048), None)
            }
            Err(e) => {
                let message = format!("{e:#}");
                let state = if self.cancel.is_cancelled() {
                    "cancelled"
                } else if message.starts_with("BLOQUEADA:") {
                    "blocked"
                } else {
                    "failed"
                };
                (state, String::new(), Some(clip(&message, 8192)))
            }
        };
        if let Ok(bytes) = fs::read(self.dir.join("checks.json")) {
            for mut check in serde_json::from_slice::<Vec<Value>>(&bytes)? {
                if let Some(row) = check.as_object_mut() {
                    for key in ["operation", "started", "duration"] {
                        row.remove(key);
                    }
                }
                fingerprint.extend(serde_json::to_vec(&check)?);
            }
        }
        if let Some(error) = &error {
            fingerprint.extend(error.as_bytes());
        }
        fingerprint.extend(status.as_bytes());
        let delivery_version = if status == "completed" && lock(&self.run).delivery_managed {
            let revision = snapshot::delivery_version(
                &snapshot::load(&self.dir)?.revision()?,
                &snapshot::fingerprint(&self.work)?,
            );
            fingerprint.extend(revision.as_bytes());
            Some(revision)
        } else {
            None
        };
        let artifact_hash = if status == "completed" && lock(&self.run).flow.is_some() {
            Some(self.core.flow_artifact_hash(&self.id, true)?)
        } else {
            None
        };
        self.event(status, json!({"error":error}))?;
        self.update(|r| {
            r.status = status.into();
            r.error = error;
            r.summary = summary;
            r.finished = Some(now());
            r.fingerprint = Some(sha(&fingerprint));
            r.artifact_hash = artifact_hash;
            r.delivery_version = delivery_version;
        })
    }
}

impl Core {
    pub(crate) fn flow_artifact_hash(&self, id: &str, sync: bool) -> Result<String> {
        let dir = self.dir(id)?;
        let mut manifest = BTreeMap::new();
        for name in [
            "input.json",
            "result.md",
            "base.json",
            "changes.json",
            "patch.diff",
            "checks.json",
            "remote-base.json",
            "remote-end.json",
        ] {
            match fs::OpenOptions::new()
                .read(true)
                .write(sync)
                .open(dir.join(name))
            {
                Ok(mut file) => {
                    let mut digest = Sha256::new();
                    std::io::copy(&mut file, &mut digest)?;
                    if sync {
                        file.sync_all()?;
                    }
                    manifest.insert(name, format!("{:x}", digest.finalize()));
                }
                Err(err)
                    if err.kind() == std::io::ErrorKind::NotFound
                        && !matches!(name, "input.json" | "result.md") => {}
                Err(err) => {
                    return Err(err).with_context(|| format!("Artefato {name} da tentativa {id}"));
                }
            }
        }
        #[cfg(unix)]
        if sync {
            fs::File::open(&dir)?.sync_all()?;
        }
        Ok(sha(&serde_json::to_vec(&manifest)?))
    }

    pub(crate) async fn verify_at(
        &self,
        id: &str,
        env: &Environment,
        dir: &Path,
        command: &str,
    ) -> Result<Value> {
        let args = shell_words::split(command)?;
        let spec = env.build(dir, &args, Default::default(), false, false)?;
        let operation = uid();
        let started = now();
        self.event(
            id,
            "checkStarted",
            json!({"operation":operation,"command":command}),
        )?;
        let (code, out, err, uncertain) = match process::capture(spec, b"", 1024 * 1024, 300).await
        {
            Ok((code, out, err)) => (
                code,
                out,
                err,
                code < 0 || (env.kind == "ssh" && code == 255),
            ),
            Err(error) => (-1, String::new(), format!("{error:#}"), true),
        };
        let result = json!({"operation":operation,"command":command,"started":started,"duration":now()-started,"code":code,"stdout":out,"stderr":err,"uncertain":uncertain});
        self.save_check(id, result)
    }
    pub(crate) fn save_check(&self, id: &str, result: Value) -> Result<Value> {
        let dir = self.dir(id)?;
        let path = dir.join("checks.json");
        let _guard = lock(&self.0.filesystem);
        let _process = self.locked(&format!("checks-{id}"))?;
        let mut history: Vec<Value> = if path.exists() {
            serde_json::from_slice(&fs::read(&path)?)?
        } else {
            vec![]
        };
        history.push(result.clone());
        let mut temp = tempfile::NamedTempFile::new_in(dir)?;
        serde_json::to_writer_pretty(&mut temp, &history)?;
        temp.persist(path)?;
        let mut event = json!({
            "operation":result["operation"], "code":result["code"], "uncertain":result["uncertain"],
            "command":result["command"], "stdout":clip(api::string(&result, "stdout"), 8192),
            "stderr":clip(api::string(&result, "stderr"), 4096)
        });
        for field in ["web", "delivery"] {
            if let Some(data) = result.get(field) {
                event[field] = data.clone();
            }
        }
        self.event(id, "check", event)?;
        Ok(result)
    }
    pub(super) fn current_run_environment(&self, run: &Run) -> Result<Environment> {
        let recorded = self.input(&run.id)?.environment;
        let current = self.0.db.config(&run.workspace)?.env(&run.environment)?;
        ensure!(
            json!(recorded) == json!(current),
            "O ambiente da tentativa mudou. Revise o destino antes de executar outra tarefa."
        );
        Ok(current)
    }
    pub async fn verify(&self, id: &str, command: &str) -> Result<Value> {
        let run = self.run(id)?;
        let _lease = self.trust_lease(&run.workspace).await?;
        ensure!(!run.active(), "Aguarde a execução");
        self.0.db.workspace(&run.workspace)?.require_trust()?;
        let (_, _, work) = self.roots(&run)?;
        let env = self.current_run_environment(&run)?;
        self.verify_at(id, &env, &work, command).await
    }
}
