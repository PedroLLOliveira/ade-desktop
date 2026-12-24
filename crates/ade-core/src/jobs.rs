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
    pub verification: Option<(String, String, Option<delivery::BrowserPlan>)>,
    pub task_id: Option<String>,
}
#[derive(Default)]
pub(crate) struct Redirects {
    queued: Vec<(String, String)>,
    sending: Vec<String>,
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
    pub verification: Option<(String, String, Option<delivery::BrowserPlan>)>,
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
        if input.blocked.is_empty()
            && let Some(url) = &req.github_url
        {
            crate::github::validate_origin(&root, url)?;
        }
        let prev = if let Some(id) = &origin.replay {
            Some(self.run(id)?)
        } else if !req.previous.is_empty() {
            Some(self.run(&req.previous)?)
        } else {
            None
        };
        if let Some(p) = &prev {
            ensure!(
                p.workspace == req.workspace,
                "Tentativa anterior de outro projeto"
            );
        }
        let proposal_source = if origin.replay.is_none()
            && let Some(pid) = req.proposal_from.as_deref().filter(|s| !s.is_empty())
        {
            valid_id(pid)?;
            let src = self.run(pid)?;
            ensure!(
                src.workspace == req.workspace,
                "Proposta anterior de outro projeto"
            );
            ensure!(
                src.root == req.root,
                "A proposta selecionada pertence a outra raiz do projeto"
            );
            ensure!(
                src.mode == Mode::Isolated && !src.active() && src.started.is_some(),
                "Selecione uma proposta isolada já encerrada"
            );
            ensure!(
                req.mode != Mode::Direct,
                "Continuar a partir da proposta exige cópia isolada ou somente leitura"
            );
            Some(src)
        } else {
            None
        };
        let parent_run = origin
            .parent
            .as_deref()
            .map(|parent_id| {
                let p = self.run(parent_id)?;
                ensure!(
                    p.workspace == req.workspace,
                    "Execução de origem de outro projeto"
                );
                Ok::<_, anyhow::Error>(p)
            })
            .transpose()?;
        let explicit_task = req
            .task_id
            .as_deref()
            .filter(|s| !s.is_empty())
            .or_else(|| origin.task_id.as_deref().filter(|s| !s.is_empty()));
        if let Some(tid) = explicit_task {
            valid_id(tid)?;
        }
        let _review_lock = if origin.replay.is_none() && !req.review_comments.is_empty() {
            let src = proposal_source.as_ref().context(
                "Enviar comentários de revisão exige vincular a proposta isolada correspondente",
            )?;
            let guard = self.locked(&format!("review-comments-{}", req.workspace))?;
            let stored = self.0.db.comments_by_ids(&src.id, &req.review_comments)?;
            let selected: std::collections::HashSet<&str> =
                req.review_comments.iter().map(String::as_str).collect();
            for c in stored {
                ensure!(
                    c.resolution != "resolved",
                    "Comentário resolvido não pode ser enviado ({}). Reabra-o antes de solicitar ajuste.",
                    c.path
                );
                ensure!(
                    c.delivery != "sent",
                    "Comentário já enviado anteriormente ({}). Evite envio duplicado.",
                    c.path
                );
            }
            for active_run in self.0.db.all_active(&req.workspace)? {
                if active_run.proposal_from.as_deref() == Some(src.id.as_str())
                    && let Ok(active_input) = self.input(&active_run.id)
                    && active_input
                        .request
                        .review_comments
                        .iter()
                        .any(|cid| selected.contains(cid.as_str()))
                {
                    bail!(
                        "Um ou mais comentários selecionados já estão sendo processados na tentativa {}.",
                        &active_run.id[..active_run.id.len().min(8)]
                    );
                }
            }
            Some(guard)
        } else {
            None
        };
        let reconciliation = prev
            .as_ref()
            .or(proposal_source.as_ref())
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
        let task_id = explicit_task
            .map(str::to_string)
            .or_else(|| prev.as_ref().map(|p| p.effective_task_id().to_string()))
            .or_else(|| {
                proposal_source
                    .as_ref()
                    .map(|p| p.effective_task_id().to_string())
            })
            .or_else(|| {
                parent_run
                    .as_ref()
                    .map(|p| p.effective_task_id().to_string())
            })
            .unwrap_or_else(|| session.clone());
        let mut run = Run {
            id: id.clone(),
            session,
            task_id: Some(task_id),
            workspace: req.workspace.clone(),
            root: req.root,
            prompt: clip(&req.prompt, 4096),
            github_url: req.github_url.clone(),
            agent: input.agent.name.clone(),
            runtime: input.agent.runtime.clone(),
            model: input.agent.model.clone(),
            environment: input.environment.id.clone(),
            profile: req.profile.clone(),
            mode: req.mode.clone(),
            status: "queued".into(),
            created: now(),
            attempt: origin.attempt.unwrap_or_else(|| {
                prev.as_ref()
                    .or(proposal_source.as_ref())
                    .map_or(1, |p| p.attempt + 1)
            }),
            previous: prev.as_ref().map(|p| p.id.clone()),
            parent: origin.parent,
            dispatched: origin.flow.as_ref().map(|_| false),
            flow: origin.flow,
            step: origin.step,
            delivery_managed: origin.delivery_managed,
            replayed_from: origin.replay,
            supersedes: origin.supersedes,
            inputs: Some(inputs),
            proposal_from: proposal_source.as_ref().map(|p| p.id.clone()),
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
        lock(&self.0.jobs).insert(id.clone(), cancel);
        if job.input.capabilities.get("redirect") == Some(&Some(true)) && !job.input.acp() {
            lock(&self.0.redirects).insert(id, Redirects::default());
        }
        tokio::spawn(async move {
            let mut result = job.execute().await;
            let _ = job.close_redirects();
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
    pub(crate) fn adjustment_target(&self, v: &Value) -> Result<Run> {
        let run = self.run(api::string(v, "id"))?;
        for (name, expected) in [
            ("workspace", Some(run.workspace.as_str())),
            ("taskId", Some(run.effective_task_id())),
            ("flowId", run.flow.as_deref()),
            ("stepId", run.step.as_deref()),
        ] {
            if let Some(value) = v.get(name) {
                ensure!(
                    value.as_str().is_some() && value.as_str() == expected,
                    "A tentativa não corresponde ao projeto, à tarefa ou à etapa selecionada"
                );
            }
        }
        Ok(run)
    }
    pub(crate) fn adjustments(&self, v: &Value) -> Result<Value> {
        let run = self.adjustment_target(v)?;
        let supported = self.input(&run.id).is_ok_and(|input| {
            input.capabilities.get("redirect") == Some(&Some(true)) && !input.acp()
        });
        let queues = lock(&self.0.redirects);
        let can_send = queues.contains_key(&run.id) && self.accepts_redirect(&run.id);
        let events =
            self.0
                .db
                .events_for_run_kinds(&run.id, &["redirect", "redirectStatus"], 500)?;
        Ok(json!({"run":run,"supported":supported,"canSend":can_send,"events":events}))
    }
    fn accepts_redirect(&self, id: &str) -> bool {
        lock(&self.0.jobs)
            .get(id)
            .is_some_and(|job| !job.is_cancelled())
    }
    pub fn redirect(&self, id: &str, text: &str) -> Result<()> {
        ensure!(
            !text.trim().is_empty() && text.len() < 64000,
            "Digite um ajuste de até 63.999 bytes"
        );
        let mut queues = lock(&self.0.redirects);
        let queue = queues
            .get_mut(id)
            .filter(|_| self.accepts_redirect(id))
            .context(
                "Esta execução já encerrou o envio de ajustes ou o runtime não oferece suporte",
            )?;
        let adjustment = uid();
        self.event(
            id,
            "redirect",
            json!({"id":adjustment,"text":text,"state":"queued"}),
        )?;
        queue.queued.push((adjustment, text.into()));
        Ok(())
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
    pub(crate) fn redirects_for_turn(&self) -> Vec<String> {
        let mut queues = lock(&self.core.0.redirects);
        let Some(queue) = queues.get_mut(&self.id) else {
            return vec![];
        };
        std::mem::take(&mut queue.queued)
            .into_iter()
            .map(|(id, text)| {
                queue.sending.push(id);
                text
            })
            .collect()
    }
    pub(crate) fn redirects_delivered(&self, turn: u32) -> Result<()> {
        let mut queues = lock(&self.core.0.redirects);
        if let Some(queue) = queues.get_mut(&self.id) {
            while let Some(id) = queue.sending.last() {
                self.event(
                    "redirectStatus",
                    json!({"id":id,"state":"delivered","turn":turn}),
                )?;
                queue.sending.pop();
            }
        }
        Ok(())
    }
    pub(crate) fn continue_for_redirects(&self) -> bool {
        let mut queues = lock(&self.core.0.redirects);
        if queues
            .get(&self.id)
            .is_some_and(|queue| !queue.queued.is_empty())
        {
            return true;
        }
        // Close acceptance under the same lock used to enqueue a new adjustment.
        queues.remove(&self.id);
        false
    }
    fn close_redirects(&self) -> Result<()> {
        let mut queues = lock(&self.core.0.redirects);
        if let Some(queue) = queues.remove(&self.id) {
            for (id, _) in queue.queued {
                self.event("redirectStatus", json!({"id":id,"state":"ended"}))?;
            }
            let state = if self.cancel.is_cancelled() {
                "ended"
            } else {
                "failed"
            };
            for id in queue.sending {
                self.event("redirectStatus", json!({"id":id,"state":state}))?;
            }
        }
        Ok(())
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
            let (base, proposal_summary) = tokio::task::spawn_blocking(move || -> Result<_> {
                let (replayed_from, proposal_from) = {
                    let r = lock(&job.run);
                    (r.replayed_from.clone(), r.proposal_from.clone())
                };
                if job.input.routing_only {
                    let empty = job.dir.join("routing-base");
                    fs::create_dir(&empty)?;
                    Ok((snapshot::prepare(&empty, &job.dir, &Mode::Read)?, None))
                } else if let Some(id) = replayed_from {
                    let base = snapshot::restore(
                        &job.root,
                        &job.dir,
                        &job.core.dir(&id)?,
                        &job.input.request.mode,
                    )?;
                    Ok((base, None))
                } else if let Some(src_id) = proposal_from {
                    let _purge_lock = job.core.locked("purge")?;
                    let src_run = job.core.run(&src_id)?;
                    ensure!(
                        src_run.workspace == job.input.request.workspace
                            && src_run.root == job.input.request.root
                            && src_run.mode == Mode::Isolated
                            && !src_run.active()
                            && src_run.started.is_some(),
                        "Proposta de origem indisponível"
                    );
                    let (_, src_dir, src_work) = job.core.roots(&src_run)?;
                    ensure!(
                        !src_dir.join("remote-base.json").exists(),
                        "A proposta de origem é remota e não possui cópia isolada local"
                    );
                    let (base, summary) = snapshot::prepare_from_proposal(
                        &job.root,
                        &job.dir,
                        &src_dir,
                        &src_work,
                        &job.input.request.mode,
                        job.input.request.proposal_version.as_deref(),
                        job.input.request.proposal_conflict.unwrap_or_default(),
                    )?;
                    Ok((base, Some(summary)))
                } else {
                    let base = snapshot::prepare(&job.root, &job.dir, &job.input.request.mode)?;
                    Ok((base, None))
                }
            })
            .await??;
            self.update(|r| r.base = base.head.clone())?;
            let mut snapshot_event = json!({
                "head": base.head,
                "worktree": base.worktree,
                "files": base.files.len(),
                "excludedLinks": base.excluded
            });
            if let Some(summary) = proposal_summary {
                snapshot_event["proposal"] = summary;
            }
            self.event("snapshot", snapshot_event)?;
        }
        if self.cancel.is_cancelled() {
            bail!("Cancelada");
        }
        if self.verification.is_some() {
            self.recheck_dispatch().await?;
        }
        let mut reviewed = self.clone();
        let _delivery = if let Some((source, command, browser)) = &self.verification {
            let copy = self
                .verify_delivery(source, command, browser.as_ref())
                .await?;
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
            let result = reviewed.runtime().await;
            self.close_redirects()?;
            let answer = result?;
            ensure!(!self.cancel.is_cancelled(), "Cancelada pelo usuário");
            fs::write(self.dir.join("result.md"), &answer)?;
            if let Some(profile) = &self.input.profile
                && (self.input.request.intent.is_none() || self.input.request.mode != Mode::Read)
            {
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
        let replayed_from = {
            let r = lock(&self.run);
            r.replayed_from.clone()
        };
        if replayed_from.is_none()
            && !self.input.request.review_comments.is_empty()
            && let Some(src_id) = self.input.request.proposal_from.as_deref()
        {
            if status == "completed" {
                self.core.0.db.mark_comments_sent(
                    src_id,
                    &self.input.request.review_comments,
                    &self.id,
                )?;
                self.event(
                    "reviewCommentsSent",
                    json!({
                        "sourceRun": src_id,
                        "commentIds": &self.input.request.review_comments
                    }),
                )?;
            } else {
                self.event(
                    "reviewCommentsPending",
                    json!({
                        "sourceRun": src_id,
                        "commentIds": &self.input.request.review_comments,
                        "reason": status
                    }),
                )?;
            }
        }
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
