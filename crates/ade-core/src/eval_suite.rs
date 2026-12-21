use crate::{
    api::{parse, string},
    evaluation, *,
};
use anyhow::{bail, ensure};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet};

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Suite {
    format: String,
    version: String,
    prompt: String,
    cases: Vec<Case>,
    criteria: Vec<Criterion>,
}
#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Case {
    id: String,
    name: String,
    input: String,
    expected: String,
}
#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Criterion {
    id: String,
    version: String,
    blocking: bool,
    evaluator: Evaluator,
}
#[derive(Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
enum Evaluator {
    Contains,
    Command { command: String },
    Model { judge: String },
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct RequestSuite {
    workspace: String,
    #[serde(default)]
    root: usize,
    suite: Suite,
    #[serde(default)]
    responses: BTreeMap<String, String>,
    agent: Option<String>,
    reference: Option<Reference>,
}
#[derive(Deserialize)]
struct Reference {
    format: String,
    revision: String,
    cases: Vec<ReferenceCase>,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ReferenceCase {
    case_id: String,
    criterion_id: String,
    fingerprint: String,
    status: Status,
}
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
enum Status {
    Passed,
    Failed,
    Inconclusive,
    InfrastructureError,
}

impl Suite {
    fn validate(&self) -> Result<()> {
        ensure!(
            self.format == "ade.eval-suite/1",
            "Formato de suíte incompatível"
        );
        valid_id(&self.version)?;
        ensure!(
            !self.prompt.trim().is_empty() && self.prompt.len() <= 64 * 1024,
            "Defina um prompt de até 64 KiB"
        );
        ensure!(
            !self.cases.is_empty()
                && !self.criteria.is_empty()
                && self.cases.len().saturating_mul(self.criteria.len()) <= 200,
            "Defina entre 1 e 200 combinações de caso e critério"
        );
        let mut cases = BTreeSet::new();
        for case in &self.cases {
            valid_id(&case.id)?;
            ensure!(cases.insert(&case.id), "Caso duplicado: {}", case.id);
            ensure!(
                !case.name.trim().is_empty()
                    && case.name.len() <= 160
                    && !case.input.trim().is_empty()
                    && case.input.len() <= 64 * 1024
                    && case.expected.len() <= 64 * 1024,
                "Nome, entrada ou esperado inválido no caso {}",
                case.id
            );
        }
        let mut criteria = BTreeSet::new();
        for criterion in &self.criteria {
            valid_id(&criterion.id)?;
            valid_id(&criterion.version)?;
            ensure!(
                criteria.insert(&criterion.id),
                "Critério duplicado: {}",
                criterion.id
            );
            match &criterion.evaluator {
                Evaluator::Contains => ensure!(
                    self.cases.iter().all(|case| !case.expected.is_empty()),
                    "O avaliador de texto exige um trecho esperado em cada caso"
                ),
                Evaluator::Command { command } => ensure!(
                    command.len() <= 4096
                        && shell_words::split(command).is_ok_and(|args| !args.is_empty()),
                    "Comando de avaliação inválido"
                ),
                Evaluator::Model { judge } => valid_id(judge)?,
            }
        }
        Ok(())
    }
}

impl Core {
    pub(super) fn lab_suite(&self, action: &str, payload: &Value) -> Result<Value> {
        let workspace = string(payload, "workspace");
        self.0.db.workspace(workspace)?;
        let _guard = self.locked(&format!("lab-{workspace}"))?;
        let mut lab: Value = self.0.db.get(workspace, "lab")?;
        if action == "suiteExport" {
            let versions = lab["versions"]
                .as_array()
                .context("Salve uma versão do prompt no Laboratório")?;
            let requested = string(payload, "promptVersion");
            let selected = if requested.is_empty() {
                versions.first()
            } else {
                versions.iter().find(|version| version["id"] == requested)
            }
            .context("Versão do prompt não encontrada")?;
            // Only reviewed fields belong in ade.eval-suite/1. Lineage stays local.
            let cases = lab["cases"]
                .as_array()
                .context("Adicione casos ao Laboratório")?
                .iter()
                .map(|case| {
                    json!({
                        "id":case["id"],"name":case["name"],
                        "input":case["input"],"expected":case["expected"]
                    })
                })
                .collect::<Vec<_>>();
            let mut suite = json!({
                "format":"ade.eval-suite/1","version":string(payload,"version"),
                "prompt":selected["prompt"],"cases":cases,
                "criteria":[{"id":"trecho","version":"1","blocking":true,"evaluator":{"kind":"contains"}}]
            });
            if let Some(criteria) = payload.get("criteria").or_else(|| lab.get("suiteCriteria")) {
                suite["criteria"] = criteria.clone();
            }
            parse::<Suite>(&suite)?.validate()?;
            return Ok(suite);
        }
        let suite: Suite = parse(&payload["suite"])?;
        suite.validate()?;
        if !lab.is_object() {
            lab = json!({"cases":[],"versions":[],"evaluations":[]});
        }
        let versions = array(&mut lab, "versions")?;
        let prompt_id = if let Some(id) = versions
            .iter()
            .find(|row| row["prompt"] == suite.prompt)
            .and_then(|row| row["id"].as_str())
        {
            id.to_owned()
        } else {
            let id = uid();
            versions.insert(0, json!({"id":id,"prompt":suite.prompt,"ts":now()}));
            id
        };
        let cases = array(&mut lab, "cases")?;
        for case in suite.cases {
            if let Some(index) = cases.iter().position(|row| row["id"] == case.id) {
                cases[index] = json!(case);
            } else {
                cases.push(json!(case));
            }
        }
        lab["suiteCriteria"] = json!(suite.criteria);
        self.0.db.put(workspace, "lab", &lab)?;
        Ok(json!({"promptVersion":prompt_id,"cases":lab["cases"].as_array().map(Vec::len)}))
    }

    pub async fn run_eval_suite(
        &self,
        payload: Value,
        allow_network: bool,
        allow_command: bool,
    ) -> Result<Value> {
        let req: RequestSuite =
            parse(&payload).context("Confira o formato da suíte, das respostas e da referência")?;
        req.suite.validate()?;
        let ws = self.0.db.workspace(&req.workspace)?;
        ws.require_trust()?;
        let root = ws.root(req.root)?;
        let revision =
            git::head(&root).context("Abra uma raiz Git com commit para executar a suíte")?;
        let reference = reference_cases(&req)?;
        ensure!(
            req.responses
                .values()
                .all(|answer| answer.len() <= 2 * 1024 * 1024)
                && req
                    .responses
                    .keys()
                    .all(|id| req.suite.cases.iter().any(|case| &case.id == id)),
            "Respostas acima do limite ou caso desconhecido"
        );
        ensure!(
            req.agent.is_none() || allow_network,
            "O modo local exige respostas fornecidas pelo projeto"
        );
        ensure!(
            req.agent.is_none() || req.responses.is_empty(),
            "Escolha respostas fornecidas ou um agente"
        );
        let mut commands = false;
        for criterion in &req.suite.criteria {
            match &criterion.evaluator {
                Evaluator::Command { .. } => commands = true,
                Evaluator::Model { .. } => {
                    ensure!(allow_network, "Avaliador de modelo exige --allow-network")
                }
                Evaluator::Contains => {}
            }
        }
        if commands {
            let policy = self.0.db.config(&req.workspace)?.policy;
            ensure!(
                allow_command && policy.commands && !policy.offline && !policy.require_sandbox,
                "Avaliador de comando exige --allow-command e política que permita o processo local"
            );
        }

        let checkout = commands.then(|| snapshot::fingerprint(&root)).transpose()?;
        let mut results = vec![];
        let mut infrastructure_error = false;
        let mut inconclusive = false;
        let mut failed = false;
        let mut regression = false;
        let mut seen = BTreeSet::new();
        for case in &req.suite.cases {
            let response = if let Some(agent) = &req.agent {
                let prompt = if req.suite.prompt.contains("{{entrada}}") {
                    req.suite.prompt.replace("{{entrada}}", &case.input)
                } else {
                    format!("{}\n\n{}", req.suite.prompt, case.input)
                };
                self.suite_model(&req, agent, prompt).await.map(Some)
            } else {
                Ok(req.responses.get(&case.id).cloned())
            };
            for criterion in &req.suite.criteria {
                let fingerprint = sha(&serde_json::to_vec(&(
                    &case.input,
                    &case.expected,
                    &criterion.version,
                    &criterion.evaluator,
                ))?);
                let key = (case.id.as_str(), criterion.id.as_str());
                seen.insert(key);
                let (status, reason) = match &response {
                    Ok(Some(response)) if !response.trim().is_empty() => {
                        self.suite_verdict(
                            &req,
                            (&root, checkout.as_deref()),
                            case,
                            criterion,
                            response,
                        )
                        .await
                    }
                    Ok(_) => (Status::Inconclusive, "Resposta ausente ou vazia".into()),
                    Err(_) => (
                        Status::InfrastructureError,
                        "Agente indisponível ou execução incompleta".into(),
                    ),
                };
                let previous = reference.get(&key);
                let change = compare(previous.copied(), &fingerprint, status);
                if criterion.blocking {
                    infrastructure_error |= status == Status::InfrastructureError;
                    inconclusive |= status == Status::Inconclusive;
                    failed |= status == Status::Failed;
                    regression |= change == "regression";
                }
                results.push(json!({
                    "caseId":case.id,"criterionId":criterion.id,"evaluatorVersion":criterion.version,
                    "evaluatorSha256":sha(&serde_json::to_vec(&criterion.evaluator)?),
                    "fingerprint":fingerprint,"blocking":criterion.blocking,"status":status,"reason":reason,
                    "previous":previous.map(|r| r.status),"change":change
                }));
            }
        }
        ensure!(
            git::head(&root).as_deref() == Some(&revision),
            "O commit do projeto mudou durante a suíte"
        );
        let (status, exit) = if infrastructure_error {
            ("infrastructureError", 2)
        } else if inconclusive {
            ("inconclusive", 3)
        } else if regression {
            ("regression", 1)
        } else if failed {
            ("failed", 1)
        } else {
            ("passed", 0)
        };
        let removed = reference
            .keys()
            .filter(|key| !seen.contains(key))
            .map(|(case, criterion)| json!({"caseId":case,"criterionId":criterion}))
            .collect::<Vec<_>>();
        Ok(json!({
            "format":"ade.eval-report/1","revision":revision,"adeVersion":env!("CARGO_PKG_VERSION"),
            "suiteVersion":req.suite.version,"suiteSha256":sha(&serde_json::to_vec(&req.suite)?),
            "referenceRevision":req.reference.as_ref().map(|reference| &reference.revision),
            "checkoutSha256":checkout,
            "providerCallsAllowed":allow_network,"commandsAllowed":allow_command,
            "status":status,"exitCode":exit,"cases":results,"removed":removed
        }))
    }

    async fn suite_model(&self, req: &RequestSuite, agent: &str, prompt: String) -> Result<String> {
        valid_id(agent)?;
        let mut input = self.compose(Request {
            workspace: req.workspace.clone(),
            root: req.root,
            agent: agent.into(),
            prompt,
            mode: Mode::Read,
            ..Request::default()
        })?;
        let provider = input
            .provider
            .as_ref()
            .context("Provedor não configurado")?;
        let url = reqwest::Url::parse(&provider.url)?;
        ensure!(
            input.agent.runtime == "builtin"
                && input.environment.kind == "local"
                && input.documents.is_empty()
                && input.blocked.is_empty()
                && input
                    .agent
                    .max_cost
                    .is_some_and(|cost| cost.is_finite() && cost > 0.)
                && url.scheme() == "https"
                && url.username().is_empty()
                && url.password().is_none()
                && url.query().is_none()
                && url.fragment().is_none()
                && !provider.credential.is_empty(),
            "Configure Runtime ADE, HTTPS, referência do cofre, limite de custo e agente sem documentos"
        );
        input.tools.clear();
        input.mcp.clear();
        let run = self.enqueue(input, Default::default())?;
        let end = self.wait(&run.id).await?;
        ensure!(end.status == "completed", "Execução sem resposta");
        self.result(&run.id)
    }

    async fn suite_verdict(
        &self,
        req: &RequestSuite,
        checkout: (&Path, Option<&str>),
        case: &Case,
        criterion: &Criterion,
        answer: &str,
    ) -> (Status, String) {
        let data = json!({"input":case.input,"expected":case.expected,"response":answer});
        match &criterion.evaluator {
            Evaluator::Contains => match evaluation::contains_verdict(answer, &case.expected) {
                Ok((passed, reason)) => verdict(passed, reason),
                Err(_) => (Status::Inconclusive, "Trecho esperado indisponível".into()),
            },
            Evaluator::Command { command } => {
                let result = async {
                    let policy = self.0.db.config(&req.workspace)?.policy;
                    self.0.db.workspace(&req.workspace)?.require_trust()?;
                    ensure!(
                        policy.commands && !policy.offline && !policy.require_sandbox,
                        "Política de execução mudou"
                    );
                    let copy = tempfile::tempdir_in(&self.0.home)?;
                    let prepared = snapshot::prepare(checkout.0, copy.path(), &Mode::Read)?;
                    ensure!(
                        Some(prepared.revision()?.as_str()) == checkout.1,
                        "O checkout mudou durante a suíte"
                    );
                    evaluation::command_verdict(
                        &Environment::local(),
                        &copy.path().join("work"),
                        command,
                        &data,
                    )
                    .await
                }
                .await;
                match result {
                    Ok((0, _, _)) => verdict(true, "Comando aprovou (saída 0)"),
                    Ok((1, _, _)) => verdict(false, "Comando reprovou (saída 1)"),
                    Ok((3, _, _)) => (Status::Inconclusive, "Comando sem decisão (saída 3)".into()),
                    Ok((code, _, _)) => (
                        Status::InfrastructureError,
                        format!("Falha do avaliador (saída {code})"),
                    ),
                    Err(_) => (
                        Status::InfrastructureError,
                        "Comando indisponível ou tempo esgotado".into(),
                    ),
                }
            }
            Evaluator::Model { judge } => match self
                .suite_model(req, judge, evaluation::judge_prompt(&data))
                .await
            {
                Ok(text) => match evaluation::judge_verdict(&text) {
                    Ok((passed, _)) => verdict(passed, "Decisão estruturada do avaliador"),
                    Err(_) => (
                        Status::Inconclusive,
                        "O avaliador não retornou uma decisão estruturada".into(),
                    ),
                },
                Err(_) => (
                    Status::InfrastructureError,
                    "Avaliador indisponível ou execução incompleta".into(),
                ),
            },
        }
    }
}

fn array<'a>(lab: &'a mut Value, key: &str) -> Result<&'a mut Vec<Value>> {
    if lab[key].is_null() {
        lab[key] = json!([]);
    }
    lab[key]
        .as_array_mut()
        .context("Estado inválido do Laboratório")
}

fn verdict(passed: bool, reason: &str) -> (Status, String) {
    (
        if passed {
            Status::Passed
        } else {
            Status::Failed
        },
        reason.into(),
    )
}

fn reference_cases(req: &RequestSuite) -> Result<BTreeMap<(&str, &str), &ReferenceCase>> {
    let Some(reference) = &req.reference else {
        return Ok(BTreeMap::new());
    };
    ensure!(
        reference.format == "ade.eval-report/1"
            && matches!(reference.revision.len(), 40 | 64)
            && reference.revision.bytes().all(|b| b.is_ascii_hexdigit())
            && reference.cases.len() <= 200,
        "Referência incompatível"
    );
    let mut rows = BTreeMap::new();
    for row in &reference.cases {
        valid_id(&row.case_id)?;
        valid_id(&row.criterion_id)?;
        ensure!(
            row.fingerprint.len() == 64 && row.fingerprint.bytes().all(|b| b.is_ascii_hexdigit()),
            "Identidade de critério inválida na referência"
        );
        if rows
            .insert((row.case_id.as_str(), row.criterion_id.as_str()), row)
            .is_some()
        {
            bail!("Critério duplicado na referência");
        }
    }
    Ok(rows)
}

fn compare(previous: Option<&ReferenceCase>, fingerprint: &str, status: Status) -> &'static str {
    match previous {
        None => "new",
        Some(row) if row.fingerprint != fingerprint => "notComparable",
        Some(row) if row.status == status => "unchanged",
        Some(row) if row.status == Status::Passed && status == Status::Failed => "regression",
        Some(row) if row.status == Status::Failed && status == Status::Passed => "improved",
        _ => "changed",
    }
}
