use crate::{
    api::{flag, parse, string},
    jobs::Origin,
    transfer::{self, SourceSelection},
    *,
};
use anyhow::{bail, ensure};
use serde::{Deserialize, Serialize};
use std::{
    collections::{BTreeMap, HashSet},
    time::Duration,
};

#[derive(Clone, Serialize, Deserialize, Debug)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Step {
    id: String,
    name: String,
    after: Vec<String>,
    condition: String,
    approval: bool,
    attempts: u32,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    required_tools: Vec<String>,
    task: Request,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    acceptance: Vec<String>,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    transfer: BTreeMap<String, Vec<transfer::Kind>>,
}
impl Step {
    fn reviews_transfer(&self) -> bool {
        self.transfer.values().any(|items| !items.is_empty())
    }

    fn selections(&self, nodes: &BTreeMap<String, Node>) -> Vec<SourceSelection> {
        self.transfer
            .iter()
            .filter(|(_, items)| !items.is_empty())
            .map(|(step, items)| SourceSelection {
                step: step.clone(),
                run: nodes[step].run.clone(),
                items: items.clone(),
            })
            .collect()
    }
}
#[derive(Clone, Serialize, Deserialize, Debug)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Spec {
    id: String,
    name: String,
    version: u8,
    timeout: u64,
    max_cost: Option<f64>,
    steps: Vec<Step>,
}

fn parse_spec(value: &Value) -> Result<Spec> {
    parse(value).context("Especificação inválida. Confira os campos e a versão do fluxo")
}

fn order(spec: &Spec) -> Result<Vec<String>> {
    ensure!(
        matches!(spec.version, 1..=3),
        "Versão de fluxo {} incompatível. Use uma especificação v1, v2 ou v3",
        spec.version
    );
    valid_id(&spec.id)?;
    ensure!(
        !spec.name.trim().is_empty() && !spec.steps.is_empty() && spec.steps.len() <= 64,
        "Defina um nome e entre 1 e 64 etapas"
    );
    ensure!(
        (1..=86400).contains(&spec.timeout),
        "Tempo limite do fluxo inválido"
    );
    ensure!(
        spec.max_cost.is_none_or(|c| c.is_finite() && c > 0.),
        "Orçamento inválido"
    );
    let mut ids = HashSet::new();
    for s in &spec.steps {
        valid_id(&s.id)?;
        ensure!(
            spec.version == 3 || (s.transfer.is_empty() && s.acceptance.is_empty()),
            "transfer e acceptance exigem a versão 3"
        );
        if spec.version == 3 {
            ensure!(
                s.task.inputs.is_empty()
                    && s.task.previous.is_empty()
                    && !s.task.resume
                    && s.task.handoff == Handoff::Full,
                "Configure entradas pelo campo transfer na etapa {}",
                s.id
            );
            ensure!(
                s.acceptance.join("\n").len() <= 64 * 1024,
                "Critérios acima de 64 KiB"
            );
            ensure!(
                s.transfer.iter().all(|(id, items)| {
                    s.after.contains(id)
                        && items.iter().collect::<HashSet<_>>().len() == items.len()
                }),
                "Seleção de transferência inválida na etapa {}",
                s.id
            );
        }
        ensure!(ids.insert(&s.id), "Etapa duplicada: {}", s.id);
        ensure!(
            spec.version >= 2 || s.required_tools.is_empty(),
            "requiredTools exige v2 ou posterior na etapa {}",
            s.id
        );
        ensure!(
            matches!(s.condition.as_str(), "success" | "failure" | "always"),
            "Condição inválida"
        );
        ensure!(
            (1..=8).contains(&s.attempts),
            "Limite de tentativas entre 1 e 8"
        );
        ensure!(
            s.attempts == 1 || spec.max_cost.is_some(),
            "Correção automática exige orçamento de tempo e custo"
        );
        ensure!(
            s.task.mode != Mode::Direct,
            "Fluxos exigem leitura ou cópia isolada"
        );
        ensure!(
            !s.task.prompt.trim().is_empty(),
            "Objetivo ausente em {}",
            s.id
        );
    }
    let mut finished = vec![];
    for s in &spec.steps {
        ensure!(
            s.after.iter().all(|id| ids.contains(id)),
            "Dependência desconhecida em {}",
            s.id
        );
        ensure!(
            s.condition != "failure" || !s.after.is_empty(),
            "Condição de falha exige dependências"
        );
    }
    while finished.len() < spec.steps.len() {
        let next = spec
            .steps
            .iter()
            .find(|s| !finished.contains(&s.id) && s.after.iter().all(|d| finished.contains(d)));
        let Some(step) = next else {
            bail!("Ciclo de dependências no fluxo");
        };
        finished.push(step.id.clone());
    }
    Ok(finished)
}

#[derive(Clone, Serialize, Deserialize, Debug)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Executor {
    pub(crate) fingerprint: String,
    agent: String,
    runtime: String,
    model: String,
    profile: String,
    root: usize,
    environment: String,
    environment_kind: String,
    target: String,
    provider: Option<String>,
    endpoint: Option<String>,
    credential: Option<String>,
    mode: Mode,
    policy: Policy,
    timeout: u64,
    tools: Vec<String>,
    required: Vec<String>,
    capabilities: BTreeMap<String, Option<bool>>,
    blocked: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    sharing: Option<BTreeMap<String, Vec<transfer::Kind>>>,
}

#[derive(Clone, Serialize, Deserialize, Debug, Default)]
#[serde(rename_all = "camelCase")]
struct Node {
    state: String,
    runs: Vec<String>,
    fingerprint: Option<String>,
    input_hash: String,
    approved: bool,
    error: Option<String>,
    run: Option<String>,
    cost: f64,
    #[serde(default)]
    reserved: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    executor: Option<Executor>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    review_token: Option<String>,
}
impl Node {
    fn done(&self) -> bool {
        matches!(
            self.state.as_str(),
            "completed" | "failed" | "skipped" | "reused" | "cancelled" | "interrupted"
        )
    }
}
#[derive(Clone, Serialize, Deserialize, Debug)]
#[serde(rename_all = "camelCase")]
struct Batch {
    id: String,
    workspace: String,
    spec: Spec,
    status: String,
    started: i64,
    finished: Option<i64>,
    nodes: BTreeMap<String, Node>,
    error: Option<String>,
    cost: f64,
    previous: Option<String>,
}
impl Batch {
    fn active(&self) -> bool {
        self.status == "running" || self.status == "waiting"
    }
}
impl Core {
    fn flow_input(&self, step: &Step, req: Request, spec: &Spec) -> Result<Input> {
        let mut input = self.compose(req)?;
        input.set_flow_context(
            &step.acceptance,
            (spec.version == 3).then(|| step.reviews_transfer()),
        )?;
        input.agent.timeout = input.agent.timeout.min(spec.timeout);
        for tool in &step.required_tools {
            if !input.has(tool) {
                input
                    .blocked
                    .push(format!("Ferramenta obrigatória indisponível: {tool}"));
            }
        }
        Ok(input)
    }

    pub(crate) fn flow_executor(&self, input: &Input) -> Result<Executor> {
        let root = self
            .0
            .db
            .workspace(&input.request.workspace)?
            .root(input.request.root)?;
        let fingerprint = sha(&serde_json::to_vec(&(
            root,
            &input.agent,
            &input.profile,
            &input.provider,
            &input.environment,
            &input.policy,
            &input.adapter,
            &input.tools,
            &input.mcp,
        ))?);
        Ok(Executor {
            fingerprint,
            agent: input.agent.id.clone(),
            runtime: input.agent.runtime.clone(),
            model: input.agent.model.clone(),
            profile: input.request.profile.clone(),
            root: input.request.root,
            environment: input.environment.id.clone(),
            environment_kind: input.environment.kind.clone(),
            target: input.environment.target.clone(),
            provider: input.provider.as_ref().map(|p| p.id.clone()),
            endpoint: input.provider.as_ref().map(|p| p.url.clone()),
            credential: input.provider.as_ref().map(|p| p.credential.clone()),
            mode: input.request.mode.clone(),
            policy: input.policy.clone(),
            timeout: input.agent.timeout,
            tools: input.tools.clone(),
            required: input.requirements(),
            capabilities: input.capabilities.clone(),
            blocked: input.blocked.clone(),
            sharing: None,
        })
    }

    fn flow_executors(&self, ws: &str, spec: &Spec) -> Result<BTreeMap<String, Executor>> {
        spec.steps
            .iter()
            .map(|step| {
                let mut req = step.task.clone();
                req.workspace = ws.into();
                let mut executor = self
                    .flow_input(step, req, spec)
                    .and_then(|input| self.flow_executor(&input))
                    .with_context(|| format!("Etapa {}", step.id))?;
                executor.sharing = (spec.version == 3).then(|| step.transfer.clone());
                Ok((step.id.clone(), executor))
            })
            .collect()
    }

    fn review_transfer(&self, batch: &Batch, step: &Step) -> Result<transfer::Preview> {
        let mut request = step.task.clone();
        request.workspace.clone_from(&batch.workspace);
        let input = self.flow_input(step, request, &batch.spec)?;
        self.transfer_preview(
            &input,
            &step.selections(&batch.nodes),
            (&batch.id, &step.id),
            None,
        )
    }

    pub(super) fn recover_flows(&self) -> Result<()> {
        for (ws, id) in self.0.db.flows("", true)? {
            let owner = self.state_lock(&format!("flow-{id}"))?;
            if owner.try_lock().is_err() {
                continue;
            }
            let _guard = self.locked("flows")?;
            let mut b = self.batch(&ws, &id)?;
            if !b.active() {
                continue;
            }
            for n in b.nodes.values_mut().filter(|n| !n.done()) {
                n.state = "interrupted".into();
                n.reserved = 0.;
                n.error = Some("Interrupção antes do último checkpoint".into());
            }
            b.status = "interrupted".into();
            b.finished = Some(now());
            b.error = Some(
                "O processo anterior terminou. Revise as tentativas antes de repetir uma etapa."
                    .into(),
            );
            self.save_batch(&b)?;
        }
        Ok(())
    }
    fn batch(&self, ws: &str, id: &str) -> Result<Batch> {
        valid_id(id)?;
        self.0
            .db
            .get::<Option<Batch>>(ws, &format!("flow:{id}"))?
            .context("Fluxo não encontrado")
    }
    fn save_batch(&self, b: &Batch) -> Result<()> {
        self.0.db.put(&b.workspace, &format!("flow:{}", b.id), b)?;
        (self.0.emit)("flow", json!(b));
        Ok(())
    }
    pub(super) fn flow(&self, action: &str, v: &Value) -> Result<Value> {
        let ws = string(v, "workspace");
        let id = string(v, "id");
        match action {
            "validateFlow" => Ok(json!(order(&parse_spec(&v["spec"])?)?)),
            "flowPreview" => {
                let spec = parse_spec(&v["spec"])?;
                order(&spec)?;
                Ok(json!(self.flow_executors(ws, &spec)?))
            }
            "flowList" => {
                self.0.db.workspace(ws)?;
                let ids = self.0.db.flows(ws, false)?;
                Ok(json!(
                    ids.iter()
                        .map(|(_, id)| self.batch(ws, id))
                        .collect::<Result<Vec<_>>>()?
                ))
            }
            "flowState" => Ok(json!(self.batch(ws, id)?)),
            "flowTransferPreview" => {
                let b = self.batch(ws, id)?;
                let step = string(v, "step");
                ensure!(
                    b.active() && b.nodes.get(step).is_some_and(|n| n.state == "approval"),
                    "A etapa não aguarda revisão"
                );
                let spec = b
                    .spec
                    .steps
                    .iter()
                    .find(|s| s.id == step)
                    .context("Etapa inválida")?;
                ensure!(
                    spec.reviews_transfer(),
                    "A etapa não tem transferência selecionada"
                );
                Ok(json!(self.review_transfer(&b, spec)?))
            }
            "flowApprove" => {
                let _guard = lock(&self.0.flow_guard);
                let _process = self.locked("flows")?;
                let mut b = self.batch(ws, id)?;
                ensure!(b.active(), "O fluxo já terminou");
                let step = string(v, "step");
                ensure!(
                    b.nodes.get(step).is_some_and(|n| n.state == "approval"),
                    "A etapa não aguarda aprovação"
                );
                let spec = b
                    .spec
                    .steps
                    .iter()
                    .find(|s| s.id == step)
                    .context("Etapa inválida")?;
                let allow = flag(v, "allow");
                let token = if allow && spec.reviews_transfer() {
                    let token = string(v, "token");
                    ensure!(!token.is_empty(), "Revise a transferência antes de aprovar");
                    let preview = self.review_transfer(&b, spec)?;
                    ensure!(
                        preview.token == token,
                        "O destino, conteúdo ou política mudou. Revise a transferência novamente"
                    );
                    Some(preview.token)
                } else {
                    None
                };
                let node = b.nodes.get_mut(step).unwrap();
                node.review_token = token;
                if allow {
                    node.approved = true;
                    node.state = "pending".into();
                    node.error = None;
                } else {
                    node.state = "failed".into();
                    node.error = Some("Aprovação recusada".into());
                }
                self.save_batch(&b)?;
                Ok(json!(b))
            }
            "flowStart" => {
                let _guard = lock(&self.0.flow_guard);
                self.0.db.workspace(ws)?.require_trust()?;
                let spec = parse_spec(&v["spec"])?;
                order(&spec)?;
                let redo = string(v, "step").to_owned();
                let previous = if id.is_empty() {
                    None
                } else {
                    let last = self.batch(ws, id)?;
                    ensure!(!last.active(), "Aguarde o fluxo anterior");
                    ensure!(
                        last.spec.id == spec.id && spec.steps.iter().any(|s| s.id == redo),
                        "Etapa a repetir inválida"
                    );
                    Some(last)
                };
                let mut executors = if spec.version >= 2 {
                    let executors = self.flow_executors(ws, &spec)?;
                    for (id, executor) in &executors {
                        ensure!(
                            executor.blocked.is_empty(),
                            "Etapa {id}: {}",
                            executor.blocked.join("; ")
                        );
                    }
                    executors
                } else {
                    BTreeMap::new()
                };
                let batch = Batch {
                    id: uid(),
                    workspace: ws.into(),
                    status: "running".into(),
                    started: now(),
                    finished: None,
                    nodes: spec
                        .steps
                        .iter()
                        .map(|s| {
                            (
                                s.id.clone(),
                                Node {
                                    state: "pending".into(),
                                    executor: executors.remove(&s.id),
                                    ..Node::default()
                                },
                            )
                        })
                        .collect(),
                    spec,
                    error: None,
                    cost: 0.0,
                    previous: previous.as_ref().map(|b| b.id.clone()),
                };
                let owner = self.locked(&format!("flow-{}", batch.id))?;
                self.save_batch(&batch)?;
                let core = self.clone();
                let state = batch.clone();
                let cancel = CancellationToken::new();
                lock(&self.0.jobs).insert(batch.id.clone(), cancel.clone());
                tokio::spawn(async move {
                    let result = core.flow_loop(&state, previous, redo, cancel.clone()).await;
                    if let Err(error) = result {
                        let _guard = lock(&core.0.flow_guard);
                        let mut b = core
                            .batch(&state.workspace, &state.id)
                            .unwrap_or(state.clone());
                        for node in b.nodes.values_mut().filter(|n| !n.done()) {
                            if let Some(r) = &node.run {
                                let _ = core.cancel(r);
                            }
                            node.state = "cancelled".into();
                        }
                        b.error = Some(format!("{error:#}"));
                        b.status = if cancel.is_cancelled() {
                            "cancelled"
                        } else {
                            "failed"
                        }
                        .into();
                        b.finished = Some(now());
                        let _ = core.save_batch(&b);
                    }
                    lock(&core.0.jobs).remove(&state.id);
                    drop(owner);
                });
                Ok(json!(batch))
            }
            _ => bail!("Comando de fluxo inválido"),
        }
    }
    async fn flow_loop(
        &self,
        state: &Batch,
        previous: Option<Batch>,
        redo: String,
        cancel: CancellationToken,
    ) -> Result<()> {
        loop {
            ensure!(!cancel.is_cancelled(), "Fluxo cancelado");
            ensure!(
                now() - state.started < (state.spec.timeout as i64) * 1000,
                "Tempo do fluxo esgotado"
            );
            let core = self.clone();
            let last = previous.clone();
            let target = redo.clone();
            let id = state.id.clone();
            let ws = state.workspace.clone();
            let done = tokio::task::spawn_blocking(move || {
                let _guard = lock(&core.0.flow_guard);
                let _process = core.locked("flows")?;
                let mut b = core.batch(&ws, &id)?;
                core.advance(&mut b, last.as_ref(), &target)
            })
            .await??;
            if done {
                return Ok(());
            }
            tokio::time::sleep(Duration::from_millis(150)).await;
        }
    }
    fn advance(&self, b: &mut Batch, previous: Option<&Batch>, redo: &str) -> Result<bool> {
        let mut changed = false;
        for step in &b.spec.steps {
            let node = b.nodes.get_mut(&step.id).unwrap();
            if node.state != "running" {
                continue;
            }
            let r = self.run(node.run.as_ref().unwrap())?;
            if r.active() {
                continue;
            }
            changed = true;
            node.reserved = 0.;
            if r.transfer.is_none()
                && r.error
                    .as_deref()
                    .is_some_and(|e| e.starts_with(transfer::REVIEW_CHANGED))
            {
                node.error = r.error;
                node.review_token = None;
                node.approved = false;
                node.state = "approval".into();
                continue;
            }
            if let Some(cost) = r.cost {
                node.cost += cost;
                b.cost += cost;
            } else if b.spec.max_cost.is_some() && r.started.is_some() {
                bail!("Uso desconhecido na etapa {}. Repetição suspensa.", step.id);
            }
            node.error = r.error.clone();
            node.fingerprint = r.fingerprint.clone();
            node.state = if r.status == "completed" {
                "completed"
            } else if r.status == "failed"
                && (node.runs.len() as u32) < step.attempts
                && r.cost.is_some()
            {
                "pending"
            } else {
                "failed"
            }
            .into();
        }
        let mut reserved: f64 = b.nodes.values().map(|n| n.reserved).sum();
        if let Some(max) = b.spec.max_cost {
            ensure!(b.cost <= max, "Orçamento do fluxo excedido");
        }
        let mut revisions = BTreeMap::new();
        for step in &b.spec.steps {
            if b.nodes[&step.id].state != "pending" {
                continue;
            }
            let deps = step.after.iter().map(|k| &b.nodes[k]).collect::<Vec<_>>();
            if deps.iter().any(|d| !d.done()) {
                continue;
            }
            let should = match step.condition.as_str() {
                "failure" => deps.iter().any(|d| d.state == "failed"),
                "success" => deps
                    .iter()
                    .all(|d| matches!(d.state.as_str(), "completed" | "reused")),
                _ => true,
            };
            let upstream = deps
                .iter()
                .map(|d| (&d.fingerprint, d.state == "failed"))
                .collect::<Vec<_>>();
            let mut req = step.task.clone();
            req.workspace = b.workspace.clone();
            let task_key = sha(&if let Some(executor) = &b.nodes[&step.id].executor
                && !step.reviews_transfer()
            {
                serde_json::to_vec(&(step, &upstream, &executor.fingerprint))?
            } else {
                serde_json::to_vec(&(step, &upstream))?
            });
            let inputs = deps
                .iter()
                .filter_map(|d| d.run.clone())
                .collect::<Vec<_>>();
            let selections = step.selections(&b.nodes);
            if b.spec.version < 3 {
                req.inputs.extend(inputs.clone());
            }
            let node = b.nodes.get_mut(&step.id).unwrap();
            changed = true;
            if !should {
                node.state = "skipped".into();
                continue;
            }
            if let Some(failed) = &node.run {
                self.before_retry(&self.run(failed)?)?;
                if b.spec.version < 3 {
                    req.inputs.push(failed.clone());
                }
            }
            // The review binds the current executor for transfers, including after config changes.
            if step.reviews_transfer()
                && node.review_token.is_none()
                && (previous.is_none() || redo == step.id || !node.runs.is_empty())
            {
                node.state = "approval".into();
                continue;
            }
            let mut input = if step.reviews_transfer() {
                match self.flow_input(step, req, &b.spec) {
                    Ok(input) => input,
                    Err(e) => {
                        node.state = "approval".into();
                        node.review_token = None;
                        node.error = Some(format!("{e:#}"));
                        continue;
                    }
                }
            } else if let Some(frozen) = &node.executor {
                let input = self
                    .flow_input(step, req, &b.spec)
                    .with_context(|| format!("Etapa {}", step.id))?;
                ensure!(
                    self.flow_executor(&input)?.fingerprint == frozen.fingerprint,
                    "A configuração da etapa {} mudou. Revise a prévia e inicie uma nova execução",
                    step.id
                );
                ensure!(
                    input.blocked.is_empty(),
                    "Etapa {}: {}",
                    step.id,
                    input.blocked.join("; ")
                );
                input
            } else {
                self.compose(req)?
            };
            let root = input.request.root;
            if let std::collections::btree_map::Entry::Vacant(e) = revisions.entry(root) {
                let path = self.0.db.workspace(&b.workspace)?.root(root)?;
                e.insert(snapshot::fingerprint(&path)?);
            }
            let transfer = if step.reviews_transfer() {
                match self.transfer_preview(&input, &selections, (&b.id, &step.id), None) {
                    Ok(preview) => Some(transfer::Review {
                        sources: selections,
                        timeout: b.spec.timeout,
                        token: preview.token,
                        content_key: preview.content_key,
                        batch: b.id.clone(),
                        step: step.id.clone(),
                    }),
                    Err(e) => {
                        node.state = "approval".into();
                        node.review_token = None;
                        node.error = Some(format!("{e:#}"));
                        continue;
                    }
                }
            } else {
                None
            };
            let material = (
                task_key,
                &revisions[&root],
                &input.agent,
                &input.profile,
                &input.environment,
                &input.policy,
                &input.provider,
                &input.adapter,
                &input.documents,
                &input.mcp,
            );
            let hash = sha(&if let Some(transfer) = &transfer {
                serde_json::to_vec(&(material, &transfer.content_key))?
            } else {
                serde_json::to_vec(&material)?
            });
            if hash != node.input_hash {
                node.approved = false;
            }
            node.input_hash = hash;
            if let Some(old) = previous.and_then(|p| p.nodes.get(&step.id))
                && redo != step.id
                && node.runs.is_empty()
                && old.input_hash == node.input_hash
                && matches!(old.state.as_str(), "completed" | "reused")
                && old.run.as_ref().is_some_and(|r| self.run(r).is_ok())
            {
                node.state = "reused".into();
                node.run = old.run.clone();
                node.fingerprint = old.fingerprint.clone();
                continue;
            }
            if let Some(review) = &transfer {
                if node.review_token.as_ref() != Some(&review.token) {
                    if node.review_token.take().is_some() {
                        node.error = Some(
                            "Destino, conteúdo ou política mudou. Revise a transferência.".into(),
                        );
                    }
                    node.state = "approval".into();
                    continue;
                }
                node.executor = Some(self.flow_executor(&input)?);
            } else if step.approval && !node.approved {
                node.state = "approval".into();
                continue;
            }
            if let Some(id) = previous
                .and_then(|p| p.nodes.get(&step.id))
                .and_then(|n| n.run.as_ref())
                && let Ok(r) = self.run(id)
            {
                self.before_retry(&r)?;
            }
            if let Some(max) = b.spec.max_cost {
                let allocation = input.agent.max_cost.context(
                    "Cada agente precisa de um limite de custo para fluxos com orçamento",
                )?;
                ensure!(
                    allocation + b.cost <= max + 1e-10,
                    "Orçamento insuficiente para a etapa {}",
                    step.id
                );
                if allocation + b.cost + reserved > max + 1e-10 {
                    continue;
                }
                node.reserved = allocation;
                reserved += allocation;
            }
            input.agent.timeout = input.agent.timeout.min(b.spec.timeout);
            let supersedes = node.run.clone().or_else(|| {
                previous
                    .and_then(|p| p.nodes.get(&step.id))
                    .and_then(|n| n.run.clone())
            });
            let r = self.enqueue(
                input,
                Origin {
                    flow: Some(b.id.clone()),
                    step: Some(step.id.clone()),
                    attempt: Some(node.runs.len() as u32 + 1),
                    inputs: (b.spec.version == 3).then_some(inputs),
                    supersedes,
                    transfer,
                    ..Origin::default()
                },
            )?;
            node.review_token = None;
            node.runs.push(r.id.clone());
            node.run = Some(r.id);
            node.state = "running".into();
            self.save_batch(b)?;
        }
        if b.nodes.values().all(Node::done) {
            b.status = if b.nodes.values().any(|n| n.state == "failed") {
                "failed"
            } else {
                "completed"
            }
            .into();
            b.finished = Some(now());
            changed = true;
        } else {
            let status = if b.nodes.values().any(|n| n.state == "approval") {
                "waiting"
            } else {
                "running"
            };
            if b.status != status {
                b.status = status.into();
                changed = true;
            }
        }
        if changed {
            self.save_batch(b)?;
        }
        Ok(!b.active())
    }
}
