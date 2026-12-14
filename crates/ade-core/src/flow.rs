use crate::{
    api::{flag, parse, string},
    jobs::Origin,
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
    task: Request,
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

fn order(spec: &Spec) -> Result<Vec<String>> {
    ensure!(spec.version == 1, "Versão do fluxo incompatível");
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
        ensure!(ids.insert(&s.id), "Etapa duplicada: {}", s.id);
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
            "validateFlow" => Ok(json!(order(&parse(&v["spec"])?)?)),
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
            "flowApprove" => {
                let _guard = lock(&self.0.flow_guard);
                let _process = self.locked("flows")?;
                let mut b = self.batch(ws, id)?;
                ensure!(b.active(), "O fluxo já terminou");
                let node = b
                    .nodes
                    .get_mut(string(v, "step"))
                    .context("Etapa inválida")?;
                ensure!(node.state == "approval", "A etapa não aguarda aprovação");
                if flag(v, "allow") {
                    node.approved = true;
                    node.state = "pending".into();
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
                let spec: Spec = parse(&v["spec"])?;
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
            let task_key = sha(&serde_json::to_vec(&(step, &upstream))?);
            req.inputs.extend(deps.iter().filter_map(|d| d.run.clone()));
            let node = b.nodes.get_mut(&step.id).unwrap();
            changed = true;
            if !should {
                node.state = "skipped".into();
                continue;
            }
            if let Some(failed) = &node.run {
                self.before_retry(&self.run(failed)?)?;
                req.inputs.push(failed.clone());
            }
            let mut input = self.compose(req)?;
            let root = input.request.root;
            if let std::collections::btree_map::Entry::Vacant(e) = revisions.entry(root) {
                let path = self.0.db.workspace(&b.workspace)?.root(root)?;
                e.insert(snapshot::fingerprint(&path)?);
            }
            let hash = sha(&serde_json::to_vec(&(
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
            ))?);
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
            if step.approval && !node.approved {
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
            let r = self.enqueue(
                input,
                Origin {
                    flow: Some(b.id.clone()),
                    step: Some(step.id.clone()),
                    attempt: Some(node.runs.len() as u32 + 1),
                    ..Origin::default()
                },
            )?;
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
