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
    #[serde(default, skip_serializing_if = "Option::is_none")]
    timeout: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    turns: Option<u32>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    required_tools: Vec<String>,
    task: Request,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    acceptance: Vec<String>,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    transfer: BTreeMap<String, Vec<transfer::Kind>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    verification: Option<Verification>,
}
#[derive(Clone, Serialize, Deserialize, Debug)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Verification {
    source: String,
    command: String,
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
    #[serde(default, skip_serializing_if = "Option::is_none")]
    max_concurrent_steps: Option<usize>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    max_delegation_depth: Option<u8>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    chat_prompt: Option<String>,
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
        spec.chat_prompt
            .as_ref()
            .is_none_or(|prompt| !prompt.trim().is_empty() && prompt.len() <= 256 * 1024),
        "Mensagem do fluxo inválida"
    );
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
    ensure!(
        spec.max_concurrent_steps
            .is_none_or(|n| (1..=64).contains(&n)),
        "Limite de etapas simultâneas entre 1 e 64"
    );
    ensure!(
        spec.max_delegation_depth.is_none_or(|n| n <= 3),
        "Limite de profundidade da delegação entre 0 e 3"
    );
    let mut ids = HashSet::new();
    for s in &spec.steps {
        valid_id(&s.id)?;
        ensure!(
            s.task.web_evidence.is_none(),
            "Revise capturas em uma nova tarefa da tentativa de origem"
        );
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
        if let Some(check) = &s.verification {
            ensure!(
                spec.version == 3
                    && s.after.contains(&check.source)
                    && s.condition == "success"
                    && s.task.mode == Mode::Read
                    && check.command.len() <= 4096
                    && shell_words::split(&check.command).is_ok_and(|argv| !argv.is_empty()),
                "Verificação inválida em {}. Configure um comando e uma entrega de origem em uma etapa de leitura v3",
                s.id
            );
            let source = spec
                .steps
                .iter()
                .find(|step| step.id == check.source)
                .context("Etapa da entrega inexistente")?;
            ensure!(
                source.task.mode == Mode::Isolated && source.task.root == s.task.root,
                "A entrega exige uma etapa isolada na mesma raiz"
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
            s.timeout
                .is_none_or(|seconds| (1..=spec.timeout).contains(&seconds)),
            "O tempo limite da etapa {} deve caber no tempo do fluxo",
            s.id
        );
        ensure!(
            s.turns.is_none_or(|turns| turns <= 200),
            "Use um limite de 1 a 200 turnos na etapa {} ou 0 para executar sem esse limite",
            s.id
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
    #[serde(default, skip_serializing_if = "Option::is_none")]
    turns: Option<u32>,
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
    approval_id: Option<String>,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    approval_hash: String,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    approval_inputs: Vec<String>,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    root_revision: String,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    decisions: BTreeMap<String, Value>,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    reconciliations: BTreeMap<String, String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    transfer_key: Option<String>,
}
impl Node {
    fn request_transfer_review(&mut self, inputs: &[String], error: Option<String>) {
        self.approval_id = Some(uid());
        self.approval_hash.clear();
        self.approval_inputs = inputs.to_vec();
        self.approved = false;
        self.transfer_key = None;
        self.state = "approval".into();
        self.error = error;
    }

    fn done(&self) -> bool {
        matches!(
            self.state.as_str(),
            "completed"
                | "failed"
                | "skipped"
                | "reused"
                | "cancelled"
                | "interrupted"
                | "uncertain"
                | "invalid"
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
    #[serde(default)]
    redo: String,
    #[serde(default)]
    cancel_requested: bool,
    #[serde(default)]
    resumed_at: Option<i64>,
}
impl Batch {
    fn active(&self) -> bool {
        self.status == "running" || self.status == "waiting"
    }
}
pub(crate) struct DeliveryCheck {
    pub command: String,
    pub attempt: Option<String>,
    pub state: String,
}

impl Core {
    fn flow_input(&self, step: &Step, req: Request, spec: &Spec) -> Result<Input> {
        let mut input = self.compose(req)?;
        input.set_flow_context(
            &step.acceptance,
            (spec.version == 3).then(|| step.reviews_transfer()),
        )?;
        if step.verification.is_some()
            && (!delivery::checks_allowed(&input.policy) || input.environment.kind != "local")
        {
            input.blocked.push(
                "A verificação exige ambiente Local e políticas que permitam comandos e o acesso à entrega.".into(),
            );
        }
        if spec.steps.iter().any(|verifier| {
            verifier
                .verification
                .as_ref()
                .is_some_and(|check| check.source == step.id)
        }) && input.environment.kind != "local"
        {
            input
                .blocked
                .push("A etapa que produz a entrega deve usar o ambiente Local.".into());
        }
        input.agent.timeout = input
            .agent
            .timeout
            .min(step.timeout.unwrap_or(spec.timeout).min(spec.timeout));
        if let Some(turns) = step.turns {
            input.agent.turns = turns;
        }
        if input.agent.max_cost.is_some() && input.has("delegate") {
            input.blocked.push("Este executor não consegue repartir o teto de custo entre agentes filhos. Remova a delegação ou use uma etapa separada.".into());
        }
        for tool in &step.required_tools {
            if !input.has(tool) {
                input
                    .blocked
                    .push(format!("Ferramenta obrigatória indisponível: {tool}"));
            }
        }
        Ok(input)
    }

    pub(crate) fn flow_transfer_input(
        &self,
        req: Request,
        review: &transfer::Review,
    ) -> Result<Input> {
        let batch = self.batch(&req.workspace, &review.batch)?;
        let step = batch
            .spec
            .steps
            .iter()
            .find(|step| step.id == review.step)
            .context("Etapa inválida")?;
        self.flow_input(step, req, &batch.spec)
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
            turns: matches!(input.agent.runtime.as_str(), "claude" | "builtin")
                .then_some(input.agent.turns),
            tools: input.tools.clone(),
            required: input.requirements(),
            capabilities: input.capabilities.clone(),
            blocked: input.blocked.clone(),
            sharing: None,
        })
    }

    pub(super) fn recheck_flow_dispatch(&self, run: &Run, input: &Input) -> Result<()> {
        let flow = run.flow.as_deref().context("Execução fora de um fluxo")?;
        let b = self.batch(&run.workspace, flow)?;
        let step = b
            .spec
            .steps
            .iter()
            .find(|step| Some(&step.id) == run.step.as_ref())
            .context("Etapa inválida")?;
        let node = &b.nodes[&step.id];
        ensure!(
            b.active() && !b.cancel_requested && node.run.as_deref() == Some(&run.id),
            "A tentativa deixou de estar ativa nesta etapa"
        );
        let current = self.flow_input(step, input.request.clone(), &b.spec)?;
        ensure!(current.blocked.is_empty(), "{}", current.blocked.join("; "));
        ensure!(
            current.composed == input.composed
                && self.flow_executor(&current)?.fingerprint
                    == self.flow_executor(input)?.fingerprint,
            "O contexto ou o executor mudou enquanto a etapa aguardava na fila. Revise a etapa."
        );
        if step.approval || step.reviews_transfer() {
            ensure!(
                node.decisions
                    .get(&run.id)
                    .is_some_and(|reviewed| reviewed["allow"] == true
                        && reviewed["hash"] == node.approval_hash),
                "A aprovação desta tentativa precisa ser renovada"
            );
        }
        if !input.environment.remote() {
            let base = snapshot::load(&self.dir(&run.id)?)?;
            ensure!(
                base.revision()? == node.root_revision,
                "O checkout mudou enquanto a etapa aguardava na fila. Revise a etapa."
            );
        }
        Ok(())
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
        let approval = batch.nodes[&step.id]
            .approval_id
            .as_deref()
            .context("A etapa não aguarda aprovação")?;
        self.transfer_preview(
            &input,
            &step.selections(&batch.nodes),
            (&batch.id, &step.id, approval),
            None,
        )
    }

    pub(super) fn recover_flows(&self) -> Result<()> {
        for (ws, id) in self.0.db.flows("", true)? {
            self.refresh_batch(&ws, &id)?;
        }
        Ok(())
    }
    fn refresh_batch(&self, ws: &str, id: &str) -> Result<Batch> {
        let b = self.batch(ws, id)?;
        if !b.active() {
            return Ok(b);
        }
        let owner = self.state_lock(&format!("flow-{id}"))?;
        if owner.try_lock().is_err() {
            return Ok(b);
        }
        let _guard = self.locked("flows")?;
        let mut b = self.batch(ws, id)?;
        if b.active() {
            // An older controller could enqueue before recording the attempt on its node.
            for run in self.0.db.flow_attempts(ws, id)? {
                if let Some(node) = run.step.as_ref().and_then(|step| b.nodes.get_mut(step))
                    && !node.runs.contains(&run.id)
                {
                    node.run = Some(run.id.clone());
                    node.runs.push(run.id);
                    node.state = "dispatching".into();
                }
            }
            for step in &b.spec.steps {
                let node = b.nodes.get_mut(&step.id).unwrap();
                if node.done() {
                    continue;
                }
                if let Some(id) = &node.run
                    && let Some(mut run) = self.0.db.find_run(id)?
                {
                    if run.active() {
                        self.recover_run(&run)?;
                        run = self.run(id)?;
                    }
                    for child in self
                        .0
                        .db
                        .descendants(id)?
                        .iter()
                        .filter(|child| child.active())
                    {
                        self.recover_run(child)?;
                    }
                    if !run.active() && matches!(node.state.as_str(), "running" | "dispatching") {
                        self.settle(
                            node,
                            &run,
                            step.attempts,
                            &mut b.cost,
                            b.spec.max_cost.is_some(),
                        );
                        if node.done() {
                            continue;
                        }
                    }
                    if run.active() {
                        node.state = "uncertain".into();
                        node.error = Some(
                            "A tentativa anterior ainda está ativa em outra instância.".into(),
                        );
                        continue;
                    }
                }
                node.state = "interrupted".into();
                node.approved = false;
                node.approval_id = None;
                node.reserved = 0.;
                node.error = Some("Interrupção antes do último checkpoint".into());
            }
            b.status = if b.cancel_requested {
                "cancelled"
            } else {
                "interrupted"
            }
            .into();
            b.finished = Some(now());
            b.error = Some(
                "O processo anterior terminou. Revise as tentativas para retomar o fluxo.".into(),
            );
            self.save_batch(&b)?;
        }
        Ok(b)
    }

    fn valid_flow_artifacts(&self, run: &Run) -> bool {
        run.artifact_hash.as_ref().is_some_and(|expected| {
            self.flow_artifact_hash(&run.id, false)
                .is_ok_and(|actual| actual == *expected)
        })
    }

    fn completed_inputs_match(&self, b: &Batch, step: &Step, node: &Node) -> Result<bool> {
        let Some(run) = node
            .run
            .as_ref()
            .map(|id| self.0.db.find_run(id))
            .transpose()?
            .flatten()
        else {
            return Ok(false);
        };
        if !self.valid_flow_artifacts(&run) {
            return Ok(false);
        }
        let root = self.0.db.workspace(&b.workspace)?.root(run.root)?;
        if snapshot::fingerprint(&root)? != node.root_revision {
            return Ok(false);
        }
        let saved = self.input(&run.id)?;
        let current = self.flow_input(step, saved.request.clone(), &b.spec)?;
        if step.reviews_transfer() {
            let preview = self.transfer_preview(
                &current,
                &step.selections(&b.nodes),
                (&b.id, &step.id, ""),
                None,
            )?;
            if node.transfer_key.as_ref() != Some(&preview.content_key) {
                return Ok(false);
            }
        }
        Ok(current.blocked.is_empty()
            && saved.composed == current.composed
            && self.flow_executor(&saved)?.fingerprint == self.flow_executor(&current)?.fingerprint)
    }

    fn settle(&self, node: &mut Node, run: &Run, attempts: u32, cost: &mut f64, budgeted: bool) {
        node.error = run.error.clone();
        node.fingerprint = run.fingerprint.clone();
        let possible_effect = run.dispatched.unwrap_or(run.started.is_some());
        let unresolved_usage =
            budgeted && possible_effect && (run.usage_unconfirmed || run.cost.is_none());
        if !unresolved_usage {
            node.reserved = 0.;
        }
        if let Some(amount) = run.cost {
            node.reserved = (node.reserved - amount).max(0.);
            node.cost += amount;
            *cost += amount;
        }
        if run.transfer.is_none()
            && run
                .error
                .as_deref()
                .is_some_and(|error| error.starts_with(transfer::REVIEW_CHANGED))
        {
            node.request_transfer_review(
                run.inputs.as_deref().unwrap_or_default(),
                run.error.clone(),
            );
            return;
        }
        node.state = if run.remote_unconfirmed && possible_effect {
            node.error = Some(format!(
                "O ambiente remoto não confirmou o estado final. {}",
                run.error.as_deref().unwrap_or_default()
            ));
            "uncertain"
        } else if unresolved_usage {
            node.error = Some(
                "Uso incompleto ou desconhecido. Repetição suspensa no fluxo com orçamento.".into(),
            );
            "uncertain"
        } else if run.status == "completed" {
            if self.valid_flow_artifacts(run) {
                "completed"
            } else {
                node.error = Some("Artefato ausente ou alterado desde o checkpoint".into());
                "invalid"
            }
        } else if (run.status == "interrupted"
            || run.status == "cancelled"
            || (run.status == "failed" && run.exit_code.is_none()))
            && possible_effect
        {
            node.error = Some(format!(
                "Efeito sem confirmação. {}",
                run.error.as_deref().unwrap_or_default()
            ));
            "uncertain"
        } else if run.status == "interrupted" {
            "interrupted"
        } else if run.status == "cancelled" {
            "cancelled"
        } else if run.status == "failed"
            && (node.runs.len() as u32) < attempts
            && run.cost.is_some()
        {
            "pending"
        } else {
            "failed"
        }
        .into();
    }
    pub(crate) fn delivery_checks(&self, run: &Run) -> Result<Vec<DeliveryCheck>> {
        let (Some(original), Some(source)) = (&run.flow, &run.step) else {
            return Ok(vec![]);
        };
        let latest = self.0.db.flow_successor(&run.workspace, original)?;
        let batch = self.batch(&run.workspace, &latest)?;
        ensure!(
            batch.nodes.get(source).and_then(|node| node.run.as_deref()) == Some(run.id.as_str()),
            "Esta entrega foi substituída ou está sendo reexecutada"
        );
        let checks = batch
            .spec
            .steps
            .iter()
            .filter_map(|step| {
                let check = step
                    .verification
                    .as_ref()
                    .filter(|check| &check.source == source)?;
                let node = &batch.nodes[&step.id];
                Some(DeliveryCheck {
                    command: check.command.clone(),
                    attempt: node.run.clone(),
                    state: node.state.clone(),
                })
            })
            .collect::<Vec<_>>();
        ensure!(
            !checks.is_empty(),
            "A entrega exige verificações obrigatórias"
        );
        Ok(checks)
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
    fn flow_reconciliation(&self, b: &Batch) -> Result<BTreeMap<String, Value>> {
        let mut reviews = BTreeMap::new();
        let trust_epoch = self.0.db.workspace(&b.workspace)?.trust_epoch;
        for (step, node) in &b.nodes {
            if node.state != "uncertain" {
                continue;
            }
            let run = self.run(node.run.as_deref().context("Tentativa sem identificação")?)?;
            let evidence = self.reconcile(&run)?;
            let children_running = evidence["children"].as_array().is_some_and(|children| {
                children
                    .iter()
                    .any(|child| child["active"] == true || child["pidExists"] == true)
            });
            let token = sha(&serde_json::to_vec(&(
                &b.id,
                trust_epoch,
                step,
                &run.id,
                run.revision,
                &evidence,
            ))?);
            reviews.insert(
                step.clone(),
                json!({
                    "attempt": run.id,
                    "reason": node.error,
                    "evidence": evidence,
                    "token": token,
                    "canRetry": !run.active() && evidence["pidExists"] != true && !children_running
                        && (b.spec.max_cost.is_none() || (run.cost.is_some() && !run.usage_unconfirmed))
                }),
            );
        }
        Ok(reviews)
    }

    fn resume_flow(&self, mut b: Batch, decisions: &Value, owner: std::fs::File) -> Result<Value> {
        ensure!(
            matches!(b.status.as_str(), "interrupted" | "cancelled" | "uncertain"),
            "Este fluxo não pode ser retomado"
        );
        let mut reviews = self.flow_reconciliation(&b)?;
        for (step, review) in &reviews {
            ensure!(
                review["canRetry"] == true,
                "Não é possível repetir a etapa {step}. Confira o processo anterior e o uso do orçamento."
            );
            ensure!(
                decisions[step].is_string() && decisions[step] == review["token"],
                "Revise os efeitos da etapa {step} e confirme a tentativa antes de retomar."
            );
        }
        for id in order(&b.spec)? {
            let step = b.spec.steps.iter().find(|step| step.id == id).unwrap();
            let invalid_dependency = step.after.iter().any(|dep| b.nodes[dep].state == "invalid");
            let invalid_output = matches!(b.nodes[&id].state.as_str(), "completed" | "reused")
                && !self
                    .completed_inputs_match(&b, step, &b.nodes[&id])
                    .unwrap_or(false);
            let node = b.nodes.get_mut(&id).unwrap();
            if let Some(review) = reviews.remove(&id) {
                node.reconciliations.insert(
                    review["attempt"].as_str().unwrap().into(),
                    review["token"].as_str().unwrap().into(),
                );
                node.reserved = 0.;
            }
            if invalid_dependency || invalid_output {
                node.state = "invalid".into();
                node.error = Some(
                    "Entradas ou artefatos alterados ou ausentes. Reexecute a etapa de origem."
                        .into(),
                );
            } else if node.state == "completed" {
                node.state = "reused".into();
            } else if matches!(
                node.state.as_str(),
                "interrupted" | "cancelled" | "uncertain"
            ) {
                node.state = "pending".into();
                node.run = None;
                node.approval_id = None;
                node.approved = false;
                node.error = None;
            }
        }
        b.status = "running".into();
        b.finished = None;
        b.error = None;
        b.cancel_requested = false;
        b.resumed_at = Some(now());
        self.launch_flow(b, owner)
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
                        .map(|(_, id)| self.refresh_batch(ws, id))
                        .collect::<Result<Vec<_>>>()?
                ))
            }
            "flowState" => Ok(json!(self.refresh_batch(ws, id)?)),
            "flowReconcile" => {
                let gate = self.trust_lock(ws)?;
                gate.lock_shared()?;
                self.0.db.workspace(ws)?.require_trust()?;
                Ok(json!(
                    self.flow_reconciliation(&self.refresh_batch(ws, id)?)?
                ))
            }
            "flowResume" => {
                let gate = self.trust_lock(ws)?;
                gate.lock_shared()?;
                self.0.db.workspace(ws)?.require_trust()?;
                self.refresh_batch(ws, id)?;
                let owner = self.state_lock(&format!("flow-{id}"))?;
                owner
                    .try_lock()
                    .context("Outra instância controla este fluxo")?;
                let _guard = self.locked("flows")?;
                let _retention = self.retention_lock(ws)?;
                self.resume_flow(self.batch(ws, id)?, &v["decisions"], owner)
            }
            "flowCancel" => {
                let _guard = self.locked("flows")?;
                let mut b = self.batch(ws, id)?;
                ensure!(b.active(), "O fluxo já terminou");
                b.cancel_requested = true;
                self.save_batch(&b)?;
                Ok(json!(b))
            }
            "flowTransferPreview" => {
                let b = self.refresh_batch(ws, id)?;
                let step = string(v, "step");
                ensure!(
                    b.active()
                        && !b.cancel_requested
                        && b.nodes.get(step).is_some_and(|n| n.state == "approval"),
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
                self.0.db.workspace(ws)?.require_trust()?;
                ensure!(
                    b.active()
                        && !b.cancel_requested
                        && !lock(&self.0.jobs)
                            .get(id)
                            .is_some_and(CancellationToken::is_cancelled),
                    "O fluxo já terminou ou está sendo cancelado"
                );
                let step = string(v, "step");
                let node = b.nodes.get(step).context("Etapa inválida")?;
                ensure!(node.state == "approval", "A etapa não aguarda aprovação");
                let approval = string(v, "approval");
                ensure!(
                    node.approval_id.as_deref() == Some(approval),
                    "A aprovação mudou. Revise a tentativa atual."
                );
                let allow = flag(v, "allow");
                let spec = b
                    .spec
                    .steps
                    .iter()
                    .find(|s| s.id == step)
                    .context("Etapa inválida")?;
                let hash = if allow && spec.reviews_transfer() {
                    let token = string(v, "token");
                    ensure!(!token.is_empty(), "Revise a transferência antes de aprovar");
                    let preview = self.review_transfer(&b, spec)?;
                    ensure!(
                        preview.token == token,
                        "O destino, conteúdo ou política mudou. Revise a transferência novamente"
                    );
                    preview.token
                } else {
                    node.approval_hash.clone()
                };
                let node = b.nodes.get_mut(step).unwrap();
                node.approval_hash = hash;
                node.decisions.insert(
                    approval.into(),
                    json!({"hash":node.approval_hash,"allow":allow,"at":now()}),
                );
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
                let gate = self.trust_lock(ws)?;
                gate.lock_shared()?;
                let _retention = self.retention_lock(ws)?;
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
                        !last.nodes.values().any(|n| n.state == "uncertain"),
                        "Reconcilie os efeitos na retomada do fluxo anterior."
                    );
                    ensure!(
                        last.spec.id == spec.id && spec.steps.iter().any(|s| s.id == redo),
                        "Etapa a repetir inválida"
                    );
                    for check in last
                        .spec
                        .steps
                        .iter()
                        .filter_map(|step| step.verification.as_ref())
                    {
                        ensure!(
                            !spec.steps.iter().any(|step| step.id == check.source)
                                || spec.steps.iter().any(|step| step
                                    .verification
                                    .as_ref()
                                    .is_some_and(|current| current.source == check.source)),
                            "A entrega da etapa {} ainda exige verificação obrigatória",
                            check.source
                        );
                    }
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
                    redo,
                    cancel_requested: false,
                    resumed_at: None,
                };
                let owner = self.locked(&format!("flow-{}", batch.id))?;
                self.launch_flow(batch, owner)
            }
            _ => bail!("Comando de fluxo inválido"),
        }
    }
    fn launch_flow(&self, batch: Batch, owner: std::fs::File) -> Result<Value> {
        let previous = batch
            .previous
            .as_ref()
            .map(|id| self.batch(&batch.workspace, id))
            .transpose()?;
        self.save_batch(&batch)?;
        let core = self.clone();
        let state = batch.clone();
        let cancel = CancellationToken::new();
        lock(&self.0.jobs).insert(batch.id.clone(), cancel.clone());
        tokio::spawn(async move {
            if let Err(error) = core
                .flow_loop(&state, previous, &state.redo, cancel.clone())
                .await
            {
                let was_cancelled = cancel.is_cancelled();
                cancel.cancel();
                if let Err(stop) = core.stop_flow(&state, was_cancelled, &error).await {
                    let _ = core.event(
                        &state.id,
                        "flowStopError",
                        json!({"error":format!("{stop:#}")}),
                    );
                }
            }
            lock(&core.0.jobs).remove(&state.id);
            drop(owner);
        });
        Ok(json!(batch))
    }

    async fn stop_flow(&self, state: &Batch, cancelled: bool, error: &anyhow::Error) -> Result<()> {
        let b = self.batch(&state.workspace, &state.id)?;
        for node in b.nodes.values().filter(|n| !n.done()) {
            if let Some(id) = &node.run
                && let Some(run) = self.0.db.find_run(id)?
            {
                if run.active() {
                    self.recover_run(&run)?;
                    self.wait(id).await?;
                }
                for child in self
                    .0
                    .db
                    .descendants(id)?
                    .iter()
                    .filter(|child| child.active())
                {
                    self.recover_run(child)?;
                    self.wait(&child.id).await?;
                }
            }
        }
        let _guard = self.locked("flows")?;
        let mut b = self.batch(&state.workspace, &state.id)?;
        for node in b.nodes.values_mut().filter(|n| !n.done()) {
            if matches!(node.state.as_str(), "running" | "dispatching")
                && let Some(id) = &node.run
                && let Some(run) = self.0.db.find_run(id)?
            {
                self.settle(node, &run, 0, &mut b.cost, b.spec.max_cost.is_some());
            } else {
                node.state = "cancelled".into();
                node.reserved = 0.;
            }
        }
        b.error = Some(format!("{error:#}"));
        b.status = if cancelled || b.cancel_requested {
            "cancelled"
        } else if b.nodes.values().any(|n| n.state == "uncertain") {
            "uncertain"
        } else {
            "failed"
        }
        .into();
        b.finished = Some(now());
        self.save_batch(&b)
    }
    async fn flow_loop(
        &self,
        state: &Batch,
        previous: Option<Batch>,
        redo: &str,
        cancel: CancellationToken,
    ) -> Result<()> {
        loop {
            if self.batch(&state.workspace, &state.id)?.cancel_requested {
                cancel.cancel();
            }
            ensure!(!cancel.is_cancelled(), "Fluxo cancelado");
            ensure!(
                now() - state.resumed_at.unwrap_or(state.started)
                    < (state.spec.timeout as i64) * 1000,
                "Tempo do fluxo esgotado"
            );
            let core = self.clone();
            let last = previous.clone();
            let target = redo.to_owned();
            let id = state.id.clone();
            let ws = state.workspace.clone();
            let done = tokio::task::spawn_blocking(move || {
                let _guard = lock(&core.0.flow_guard);
                let _process = core.locked("flows")?;
                let mut b = core.batch(&ws, &id)?;
                ensure!(!b.cancel_requested, "Fluxo cancelado");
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
            if !matches!(node.state.as_str(), "running" | "dispatching") {
                continue;
            }
            let r = self.run(node.run.as_ref().unwrap())?;
            if r.active() {
                continue;
            }
            changed = true;
            self.settle(
                node,
                &r,
                step.attempts,
                &mut b.cost,
                b.spec.max_cost.is_some(),
            );
        }
        if changed {
            self.save_batch(b)?;
        }
        let mut reserved: f64 = b.nodes.values().map(|n| n.reserved).sum();
        if let Some(max) = b.spec.max_cost {
            ensure!(b.cost <= max, "Orçamento do fluxo excedido");
        }
        let budget_unconfirmed =
            b.spec.max_cost.is_some() && b.nodes.values().any(|n| n.state == "uncertain");
        let mut dispatched = b
            .nodes
            .values()
            .filter(|node| matches!(node.state.as_str(), "dispatching" | "running"))
            .count();
        let mut revisions = BTreeMap::new();
        let delivery_sources = b
            .spec
            .steps
            .iter()
            .filter_map(|step| {
                step.verification
                    .as_ref()
                    .map(|check| check.source.as_str())
            })
            .collect::<HashSet<_>>();
        let mut artifacts = BTreeMap::new();
        for step in &b.spec.steps {
            if b.nodes[&step.id].state != "pending" {
                continue;
            }
            let deps = step.after.iter().map(|k| &b.nodes[k]).collect::<Vec<_>>();
            if deps.iter().any(|d| !d.done()) {
                continue;
            }
            let interrupted = deps
                .iter()
                .any(|d| matches!(d.state.as_str(), "uncertain" | "interrupted"));
            let invalid = deps.iter().any(|d| {
                d.state == "invalid"
                    // In v3, only the reviewed selection reads upstream artifacts.
                    || b.spec.version < 3 && matches!(d.state.as_str(), "completed" | "reused")
                        && !d.run.as_ref().is_some_and(|id| {
                            *artifacts.entry(id.clone()).or_insert_with(|| {
                                self.run(id)
                                    .is_ok_and(|run| self.valid_flow_artifacts(&run))
                            })
                        })
            });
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
            let verification = step.verification.as_ref().map(|check| {
                (
                    b.nodes[&check.source].run.clone().unwrap_or_default(),
                    check.command.clone(),
                )
            });
            if b.spec.version < 3 {
                req.inputs.extend(inputs.clone());
            }
            let node = b.nodes.get_mut(&step.id).unwrap();
            changed = true;
            if invalid || interrupted {
                node.state = if invalid { "invalid" } else { "interrupted" }.into();
                node.error = Some(
                    if invalid {
                        "Artefato de uma etapa anterior ausente ou alterado"
                    } else {
                        "Uma etapa anterior precisa ser reconciliada"
                    }
                    .into(),
                );
                continue;
            }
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
            let input = if step.reviews_transfer() {
                match self.flow_input(step, req, &b.spec) {
                    Ok(input) => input,
                    Err(e) => {
                        node.request_transfer_review(&inputs, Some(format!("{e:#}")));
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
                self.flow_input(step, req, &b.spec)?
            };
            let root = input.request.root;
            if let std::collections::btree_map::Entry::Vacant(e) = revisions.entry(root) {
                let path = self.0.db.workspace(&b.workspace)?.root(root)?;
                e.insert(snapshot::fingerprint(&path)?);
            }
            let transfer = if step.reviews_transfer() {
                let approval = node.approval_id.as_deref().unwrap_or_default();
                match self.transfer_preview(&input, &selections, (&b.id, &step.id, approval), None)
                {
                    Ok(preview) => Some(transfer::Review {
                        sources: selections,
                        token: preview.token,
                        content_key: preview.content_key,
                        batch: b.id.clone(),
                        step: step.id.clone(),
                        approval: approval.into(),
                    }),
                    Err(e) => {
                        node.request_transfer_review(&inputs, Some(format!("{e:#}")));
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
            node.root_revision.clone_from(&revisions[&root]);
            if hash != node.input_hash && !step.reviews_transfer() {
                node.approved = false;
            }
            node.input_hash = hash;
            if let Some(old) = previous.and_then(|p| p.nodes.get(&step.id))
                && redo != step.id
                && node.runs.is_empty()
                && old.input_hash == node.input_hash
                && step.verification.is_none()
                && matches!(old.state.as_str(), "completed" | "reused")
                && old.run.as_ref().is_some_and(|id| {
                    self.run(id).is_ok_and(|run| {
                        self.valid_flow_artifacts(&run)
                            && (!delivery_sources.contains(step.id.as_str())
                                || run.delivery_version.is_some())
                    })
                })
            {
                node.state = "reused".into();
                node.run = old.run.clone();
                node.fingerprint = old.fingerprint.clone();
                node.transfer_key = old.transfer_key.clone();
                continue;
            }
            if let Some(review) = &transfer {
                if node.approval_id.is_none()
                    || !node.approved
                    || node.approval_hash != review.token
                {
                    let error = node.approved.then(|| {
                        "Destino, conteúdo ou política mudou. Revise a transferência.".into()
                    });
                    node.request_transfer_review(&inputs, error);
                    continue;
                }
                node.executor = Some(self.flow_executor(&input)?);
                node.transfer_key = Some(review.content_key.clone());
            } else if step.approval {
                let approval_hash = sha(&serde_json::to_vec(&(
                    &node.input_hash,
                    input.trust_epoch,
                    &input.composed,
                    &input.request.inputs,
                ))?);
                if approval_hash != node.approval_hash
                    || node.approval_id.is_none()
                    || !node.approved
                {
                    node.approval_hash = approval_hash;
                    node.approval_id = Some(uid());
                    node.approval_inputs = input.request.inputs.clone();
                    node.approved = false;
                    node.state = "approval".into();
                    continue;
                }
            }
            if budget_unconfirmed
                || b.spec
                    .max_concurrent_steps
                    .is_some_and(|limit| dispatched >= limit)
            {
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
            let supersedes = node
                .run
                .clone()
                .or_else(|| node.runs.last().cloned())
                .or_else(|| {
                    previous
                        .and_then(|p| p.nodes.get(&step.id))
                        .and_then(|n| n.run.clone())
                });
            let attempt = node.approval_id.take().unwrap_or_else(uid);
            node.approved = false;
            node.runs.push(attempt.clone());
            node.run = Some(attempt.clone());
            node.state = "dispatching".into();
            let ordinal = node.runs.len() as u32;
            self.save_batch(b)?;
            self.enqueue(
                input,
                Origin {
                    id: Some(attempt),
                    flow: Some(b.id.clone()),
                    step: Some(step.id.clone()),
                    attempt: Some(ordinal),
                    max_delegation_depth: b.spec.max_delegation_depth,
                    rate_limit_retries: step.attempts - 1,
                    inputs: (b.spec.version == 3).then_some(inputs),
                    supersedes,
                    transfer,
                    delivery_managed: delivery_sources.contains(step.id.as_str()),
                    verification,
                    ..Origin::default()
                },
            )?;
            b.nodes.get_mut(&step.id).unwrap().state = "running".into();
            dispatched += 1;
            self.save_batch(b)?;
        }
        let uncertain = b.nodes.values().any(|n| n.state == "uncertain");
        let budget_paused = uncertain
            && b.spec.max_cost.is_some()
            && !b
                .nodes
                .values()
                .any(|n| matches!(n.state.as_str(), "running" | "dispatching"));
        if budget_paused || b.nodes.values().all(Node::done) {
            b.status = if uncertain {
                "uncertain"
            } else if b
                .nodes
                .values()
                .any(|n| matches!(n.state.as_str(), "failed" | "invalid" | "interrupted"))
            {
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
