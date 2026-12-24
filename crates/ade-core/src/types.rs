use anyhow::{Result, ensure};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{collections::BTreeMap, path::PathBuf};

#[derive(Clone, Serialize, Deserialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Workspace {
    pub id: String,
    pub name: String,
    pub roots: Vec<PathBuf>,
    pub updated: i64,
    #[serde(default)]
    pub trusted: bool,
    #[serde(default)]
    pub trust_epoch: u64,
}

impl Workspace {
    pub fn root(&self, index: usize) -> Result<PathBuf> {
        let path = self
            .roots
            .get(index)
            .ok_or_else(|| anyhow::anyhow!("Raiz inválida"))?;
        ensure!(
            path.is_dir() && &path.canonicalize()? == path,
            "Raiz movida ou indisponível: {}",
            path.display()
        );
        Ok(path.clone())
    }
    pub fn require_trust(&self) -> Result<()> {
        ensure!(
            self.trusted,
            "Autorize a execução de processos neste workspace em Configurações."
        );
        Ok(())
    }
}

#[derive(Clone, Serialize, Deserialize, Debug, Default, PartialEq, Eq)]
#[serde(default, rename_all = "camelCase", deny_unknown_fields)]
pub struct Source {
    pub root: usize,
    pub path: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub remote: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub remote_key: Option<String>,
}

#[derive(Clone, Serialize, Deserialize, Debug, Default)]
#[serde(default, rename_all = "camelCase", deny_unknown_fields)]
pub struct Profile {
    pub id: String,
    pub name: String,
    pub instructions: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub harness_root: Option<usize>,
    pub sources: Vec<Source>,
    pub checks: Vec<String>,
    pub required: Vec<String>,
}

#[derive(Clone, Serialize, Deserialize, Debug)]
#[serde(default, rename_all = "camelCase", deny_unknown_fields)]
pub struct Agent {
    pub id: String,
    pub name: String,
    pub role: String,
    pub runtime: String,
    pub model: String,
    pub provider: String,
    pub prompt: String,
    pub output: String,
    pub tools: Vec<String>,
    pub sources: Vec<Source>,
    pub delegates: Vec<String>,
    pub timeout: u64,
    /// Segundos até um pedido ao usuário expirar e contar como recusa.
    pub interaction_timeout: u64,
    pub turns: u32,
    pub max_tokens: u32,
    pub max_cost: Option<f64>,
}

impl Default for Agent {
    fn default() -> Self {
        Self {
            id: "assistant".into(),
            name: "Assistente".into(),
            role: "Engenharia de software".into(),
            runtime: "claude".into(),
            model: String::new(),
            provider: String::new(),
            prompt: String::new(),
            output: String::new(),
            tools: ["read", "search", "write"].map(String::from).to_vec(),
            sources: vec![],
            delegates: vec![],
            timeout: 600,
            interaction_timeout: 300,
            turns: 12,
            max_tokens: 4096,
            max_cost: None,
        }
    }
}

#[derive(Clone, Serialize, Deserialize, Debug, Default)]
#[serde(default, rename_all = "camelCase", deny_unknown_fields)]
pub struct Environment {
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub disabled: bool,
    pub id: String,
    pub name: String,
    pub kind: String,
    pub image: String,
    pub target: String,
    pub path: String,
    pub network: bool,
    pub command: Vec<String>,
    pub helper: Vec<String>,
}

impl Environment {
    pub fn local() -> Self {
        Self {
            id: "local".into(),
            kind: "local".into(),
            name: "Local".into(),
            network: true,
            ..Self::default()
        }
    }
}

#[derive(Clone, Serialize, Deserialize, Debug, Default)]
#[serde(default, rename_all = "camelCase", deny_unknown_fields)]
pub struct Provider {
    pub id: String,
    pub name: String,
    pub url: String,
    pub credential: String,
    pub models: Vec<String>,
    pub input_price: Option<f64>,
    pub output_price: Option<f64>,
}

#[derive(Clone, Serialize, Deserialize, Default, Debug)]
#[serde(default, rename_all = "camelCase", deny_unknown_fields)]
pub struct Adapter {
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub disabled: bool,
    pub id: String,
    pub name: String,
    pub kind: String,
    pub command: Vec<String>,
    pub extensions: Vec<String>,
    pub options: Value,
}

#[derive(Clone, Serialize, Deserialize, Debug, PartialEq)]
#[serde(default, rename_all = "camelCase", deny_unknown_fields)]
pub struct Policy {
    pub concurrency: usize,
    pub write: bool,
    pub commands: bool,
    pub require_sandbox: bool,
    pub offline: bool,
    pub retention_days: u32,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub deny_flow_transfers: bool,
}
impl Default for Policy {
    fn default() -> Self {
        Self {
            concurrency: 3,
            write: true,
            commands: false,
            require_sandbox: false,
            offline: false,
            retention_days: 30,
            deny_flow_transfers: false,
        }
    }
}

#[derive(Clone, Serialize, Deserialize, Debug)]
#[serde(default, rename_all = "camelCase", deny_unknown_fields)]
pub struct Config {
    pub version: u8,
    pub agents: Vec<Agent>,
    pub profiles: Vec<Profile>,
    pub providers: Vec<Provider>,
    pub environments: Vec<Environment>,
    pub adapters: Vec<Adapter>,
    pub policy: Policy,
}

impl Default for Config {
    fn default() -> Self {
        Self {
            version: 1,
            agents: vec![],
            profiles: vec![],
            providers: vec![Provider {
                id: "local".into(),
                name: "Ollama local".into(),
                url: "http://127.0.0.1:11434/v1".into(),
                ..Provider::default()
            }],
            environments: vec![
                Environment::local(),
                Environment {
                    id: "docker".into(),
                    name: "Container".into(),
                    kind: "docker".into(),
                    image: "node:22-bookworm-slim".into(),
                    ..Environment::default()
                },
            ],
            adapters: vec![],
            policy: Policy::default(),
        }
    }
}

pub fn valid_id(id: &str) -> Result<()> {
    ensure!(
        !id.is_empty()
            && id.len() <= 96
            && id
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b"_-.".contains(&b))
            && !id.starts_with('.'),
        "Identificador inválido: {id}"
    );
    Ok(())
}

impl Config {
    pub fn validate(&self) -> Result<()> {
        ensure!(self.version == 1, "Versão de configuração não suportada");
        ensure!(
            (1..=16).contains(&self.policy.concurrency),
            "Concorrência deve ser de 1 a 16"
        );
        macro_rules! ids {
            ($items:expr) => {{
                let mut seen = std::collections::HashSet::new();
                for item in $items {
                    valid_id(&item.id)?;
                    ensure!(
                        !item.name.trim().is_empty(),
                        "Informe um nome para {}",
                        item.id
                    );
                    ensure!(seen.insert(&item.id), "ID duplicado: {}", item.id);
                }
            }};
        }
        ids!(&self.agents);
        ids!(&self.profiles);
        ids!(&self.environments);
        ids!(&self.providers);
        ids!(&self.adapters);
        ensure!(
            self.environments
                .iter()
                .any(|e| e.id == "local" && e.kind == "local"),
            "Mantenha o ambiente local"
        );
        for env in &self.environments {
            ensure!(
                env.helper.first().is_none_or(|v| !v.trim().is_empty()),
                "Informe o caminho do auxiliar"
            );
            ensure!(
                matches!(
                    env.kind.as_str(),
                    "local" | "docker" | "ssh" | "wsl" | "devcontainer" | "extension"
                ),
                "Ambiente não suportado"
            );
            match env.kind.as_str() {
                "docker" => ensure!(
                    !env.image.is_empty()
                        && !env.image.starts_with('-')
                        && !env.image.contains(char::is_whitespace),
                    "Imagem inválida"
                ),
                "ssh" | "wsl" => {
                    ensure!(
                        !env.target.starts_with('-')
                            && !env.target.is_empty()
                            && env
                                .target
                                .bytes()
                                .all(|b| b.is_ascii_alphanumeric() || b"@._-:[]".contains(&b)),
                        "Destino inválido"
                    );
                    ensure!(
                        env.path.starts_with('/'),
                        "Informe um diretório remoto absoluto"
                    );
                }
                "extension" => ensure!(!env.command.is_empty(), "Informe o processo do ambiente"),
                _ => (),
            }
        }
        for agent in &self.agents {
            ensure!(
                (1..=86400).contains(&agent.timeout)
                    && (1..=86400).contains(&agent.interaction_timeout)
                    && (1..=200).contains(&agent.turns)
                    && (1..=1_000_000).contains(&agent.max_tokens),
                "Limites inválidos no agente {}",
                agent.name
            );
            ensure!(
                agent
                    .max_cost
                    .is_none_or(|cost| cost.is_finite() && cost > 0.0),
                "Orçamento inválido"
            );
        }
        for p in &self.providers {
            if !p.credential.is_empty() {
                valid_id(&p.credential)?;
            }
            let u = reqwest::Url::parse(&p.url)?;
            ensure!(
                u.username().is_empty()
                    && u.password().is_none()
                    && u.query().is_none()
                    && u.fragment().is_none(),
                "A URL não pode conter credenciais ou parâmetros"
            );
            ensure!(
                u.scheme() == "https"
                    || u.scheme() == "http"
                        && matches!(u.host_str(), Some("localhost" | "127.0.0.1" | "[::1]")),
                "Use HTTPS ou o host local"
            );
            for price in [p.input_price, p.output_price].into_iter().flatten() {
                ensure!(price.is_finite() && price >= 0.0, "Preço inválido");
            }
        }
        for a in &self.adapters {
            ensure!(
                !matches!(
                    a.id.as_str(),
                    "claude" | "opencode" | "codex" | "builtin" | "check" | "integrate"
                ),
                "ID reservado"
            );
            ensure!(
                matches!(
                    a.kind.as_str(),
                    "acp" | "cli" | "mcp" | "lsp" | "dap" | "provider"
                ),
                "Tipo de adaptador inválido"
            );
            ensure!(
                !a.command.is_empty() && !a.command[0].trim().is_empty(),
                "Informe o comando do adaptador"
            );
        }
        Ok(())
    }
    pub fn env(&self, id: &str) -> Result<Environment> {
        let env = self
            .environments
            .iter()
            .find(|e| e.id == id)
            .ok_or_else(|| anyhow::anyhow!("Ambiente não encontrado: {id}"))?;
        ensure!(!env.disabled, "Ambiente desativado: {id}");
        Ok(env.clone())
    }
}

#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum Mode {
    #[default]
    Read,
    Isolated,
    Direct,
}

#[derive(Clone, Copy, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum TaskIntent {
    Ask,
    Plan,
    Implement,
    Review,
}

#[derive(Clone, Debug, Serialize, Deserialize, Default, PartialEq)]
#[serde(rename_all = "camelCase")]
pub enum Handoff {
    #[default]
    Full,
    Answer,
    ResultAndChecks,
}
impl Handoff {
    fn is_full(&self) -> bool {
        *self == Self::Full
    }
}

/// The selected text is a frozen piece of the editor, including unsaved changes.
/// Offsets use UTF-16 to match the WebView. The hash covers the complete buffer.
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct EditorExcerpt {
    pub path: String,
    pub text: String,
    pub start: usize,
    pub line: usize,
    pub hash: String,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ReviewCommentReplyInput {
    pub id: String,
    pub author: String,
    pub author_kind: String,
    pub text: String,
    pub ts: i64,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ReviewCommentInput {
    pub id: String,
    pub run_id: String,
    pub path: String,
    pub version: String,
    pub scope: String,
    pub side: Option<String>,
    pub line: Option<i64>,
    pub end_line: Option<i64>,
    pub author: String,
    pub author_kind: String,
    pub snippet: Option<String>,
    pub text: String,
    #[serde(default)]
    pub replies: Vec<ReviewCommentReplyInput>,
}

#[derive(Clone, Copy, Debug, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum ProposalConflictPolicy {
    #[default]
    Fail,
    KeepProposal,
    PreferOriginal,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase", deny_unknown_fields)]
pub struct Request {
    pub workspace: String,
    pub root: usize,
    pub prompt: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub github_url: Option<String>,
    pub agent: String,
    pub profile: String,
    pub runtime: String,
    pub provider: String,
    pub model: String,
    pub environment: String,
    pub mode: Mode,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub intent: Option<TaskIntent>,
    pub required: Vec<String>,
    pub sources: Vec<Source>,
    pub previous: String,
    pub resume: bool,
    pub inputs: Vec<String>,
    pub direct_approved: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub task_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub proposal_from: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub proposal_version: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub proposal_conflict: Option<ProposalConflictPolicy>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub review_comments: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub direct_trust_epoch: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub excerpt: Option<EditorExcerpt>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub web_evidence: Option<crate::WebSelection>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub web_approval: Option<String>,
    #[serde(skip_serializing_if = "Handoff::is_full")]
    pub handoff: Handoff,
}

impl Default for Request {
    fn default() -> Self {
        Self {
            workspace: String::new(),
            root: 0,
            prompt: String::new(),
            github_url: None,
            agent: String::new(),
            profile: String::new(),
            runtime: String::new(),
            provider: String::new(),
            model: String::new(),
            environment: "local".into(),
            mode: Mode::Read,
            intent: None,
            required: vec![],
            sources: vec![],
            previous: String::new(),
            resume: false,
            inputs: vec![],
            direct_approved: false,
            direct_trust_epoch: None,
            task_id: None,
            proposal_from: None,
            proposal_version: None,
            proposal_conflict: None,
            review_comments: vec![],
            excerpt: None,
            web_evidence: None,
            web_approval: None,
            handoff: Handoff::Full,
        }
    }
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Document {
    pub source: Source,
    pub hash: String,
    pub revision: Option<String>,
    pub text: String,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Input {
    #[serde(default)]
    pub trust_epoch: u64,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub(crate) routing_only: bool,
    pub request: Request,
    pub agent: Agent,
    pub environment: Environment,
    pub profile: Option<Profile>,
    pub provider: Option<Provider>,
    pub adapter: Option<Adapter>,
    pub tools: Vec<String>,
    pub documents: Vec<Document>,
    pub composed: String,
    pub policy: Policy,
    pub capabilities: BTreeMap<String, Option<bool>>,
    pub blocked: Vec<String>,
    pub native_id: Option<String>,
    #[serde(default)]
    pub mcp: Vec<Adapter>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub acceptance: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reviewed_transfer: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub web_review: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub web_image_hash: Option<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub review_comments: Vec<ReviewCommentInput>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) verification: Option<FlowVerification>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct FlowVerification {
    pub delivery: String,
    pub version: String,
    pub command: String,
}

#[derive(Clone, Debug, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct Run {
    pub revision: u64,
    pub id: String,
    pub session: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub task_id: Option<String>,
    pub workspace: String,
    pub root: usize,
    pub prompt: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub github_url: Option<String>,
    pub agent: String,
    pub runtime: String,
    pub model: String,
    pub environment: String,
    pub profile: String,
    pub mode: Mode,
    pub status: String,
    pub created: i64,
    pub started: Option<i64>,
    pub finished: Option<i64>,
    pub attempt: u32,
    pub parent: Option<String>,
    pub previous: Option<String>,
    pub replayed_from: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub supersedes: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub inputs: Option<Vec<String>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub transfer: Option<crate::transfer::Record>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub proposal_from: Option<String>,
    pub native_id: Option<String>,
    pub base: Option<String>,
    pub error: Option<String>,
    pub exit_code: Option<i32>,
    pub tokens: Option<u64>,
    pub cost: Option<f64>,
    pub tool_calls: u32,
    pub pid: Option<u32>,
    pub flow: Option<String>,
    pub step: Option<String>,
    pub fingerprint: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub dispatched: Option<bool>,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub remote_unconfirmed: bool,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub usage_unconfirmed: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub artifact_hash: Option<String>,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub delivery_managed: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub delivery_version: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub delivery_result_hash: Option<String>,
    pub summary: String,
}

impl Run {
    pub fn effective_task_id(&self) -> &str {
        self.task_id
            .as_deref()
            .filter(|s| !s.is_empty())
            .unwrap_or(&self.session)
    }
    pub fn active(&self) -> bool {
        matches!(
            self.status.as_str(),
            "queued" | "running" | "waiting" | "cancelling" | "delegating"
        )
    }
    pub fn metadata(&self) -> Value {
        json!({"runtime":self.runtime,"model":self.model,"base":self.base,"attempt":self.attempt,
            "status":self.status,"summary":self.summary,"error":self.error,"cost":self.cost,"tokens":self.tokens})
    }
}
