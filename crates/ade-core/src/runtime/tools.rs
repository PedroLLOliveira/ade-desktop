use super::mcp::Server;
use crate::{
    api::string,
    jobs::{Job, Origin},
    process, *,
};
use anyhow::{bail, ensure};

#[derive(Default)]
pub(super) struct Tools {
    pub definitions: Vec<Value>,
    mcp: Vec<Server>,
    mapped: HashMap<String, (usize, String)>,
}

impl Tools {
    pub async fn load(job: &Job) -> Result<Self> {
        let mut set = Self::default();
        let mut add = |id: &str, name: &str, desc: &str, properties: Value, required: &[&str]| {
            if job.input.has(id) {
                set.definitions.push(json!({"type":"function","function":{"name":name,"description":desc,
                    "parameters":{"type":"object","properties":properties,"required":required,"additionalProperties":false}}}));
            }
        };
        add(
            "read",
            "list_files",
            "List files and folders in a relative path.",
            json!({"path":{"type":"string"}}),
            &[],
        );
        add(
            "read",
            "read_file",
            "Read a relative UTF-8 file and its SHA-256 hash.",
            json!({"path":{"type":"string"}}),
            &["path"],
        );
        add(
            "search",
            "search",
            "Search text in project files.",
            json!({"query":{"type":"string"}}),
            &["query"],
        );
        add(
            "write",
            "write_file",
            "Write a file. Set hash to the value returned by read_file. Omit it for a new file.",
            json!({"path":{"type":"string"},"content":{"type":"string"},"hash":{"type":"string"}}),
            &["path", "content"],
        );
        add(
            "command",
            "run_command",
            "Request permission to run an executable without a shell.",
            json!({"argv":{"type":"array","items":{"type":"string"}}}),
            &["argv"],
        );
        add(
            "delegate",
            "delegate",
            "Delegate a self-contained task to another approved agent.",
            json!({"agent":{"type":"string","enum":job.input.agent.delegates},"prompt":{"type":"string"}}),
            &["agent", "prompt"],
        );
        for a in &job.input.mcp {
            let mut server = Server::connect(job, a).await?;
            for (index, tool) in server.tools().await?.iter().enumerate() {
                let label = format!("mcp_{}_{}", set.mcp.len(), index);
                let actual = string(tool, "name").to_string();
                set.mapped
                    .insert(label.clone(), (set.mcp.len(), actual.clone()));
                set.definitions.push(json!({"type":"function","function":{"name":label,"description":format!("{}/{}: {}",a.name,actual,string(tool,"description")),"parameters":tool["inputSchema"]}}));
            }
            set.mcp.push(server);
        }
        Ok(set)
    }
    pub async fn call(&mut self, job: &Job, name: &str, args: Value) -> Result<Value> {
        ensure!(
            self.definitions
                .iter()
                .any(|d| d["function"]["name"] == name),
            "Ferramenta fora do escopo"
        );
        let path = string(&args, "path");
        match name {
            "list_files" => Ok(json!(
                files::entries(&job.work, path)?
                    .into_iter()
                    .take(512)
                    .collect::<Vec<_>>()
            )),
            "read_file" => files::read(&job.work, path),
            "search" => {
                let mut w = job.core.0.db.workspace(&job.input.request.workspace)?;
                w.roots = vec![job.work.clone()];
                files::search(&w, string(&args, "query"), false, false, false, 100)
            }
            "write_file" => {
                if job.input.request.mode == Mode::Direct {
                    job.require("Confirmar escrita no checkout", args.clone())
                        .await?;
                }
                let text = args["content"].as_str().context("Conteúdo ausente")?;
                files::write(&job.work, path, text, args["hash"].as_str())
            }
            "run_command" => {
                let argv: Vec<String> = serde_json::from_value(args["argv"].clone())?;
                job.require("Executar comando", json!({"argv":argv}))
                    .await?;
                let spec = job.input.environment.build(
                    &job.work,
                    &argv,
                    Default::default(),
                    false,
                    false,
                )?;
                let (code, out, err) = process::capture(spec, b"", 256 * 1024, 120).await?;
                Ok(json!({"exit":code,"stdout":out,"stderr":err}))
            }
            "delegate" => {
                job.delegate(string(&args, "agent"), string(&args, "prompt"))
                    .await
            }
            _ => {
                let Some((index, actual)) = self.mapped.get(name) else {
                    bail!("Ferramenta desconhecida")
                };
                let server = &mut self.mcp[*index];
                job.require(
                    "Usar ferramenta MCP",
                    json!({"server":server.id,"tool":actual,"arguments":args}),
                )
                .await?;
                server.call(actual, args).await
            }
        }
    }
}

impl Job {
    async fn delegate(&self, agent: &str, prompt: &str) -> Result<Value> {
        ensure!(
            self.depth < self.max_delegation_depth,
            "Limite de profundidade de delegação alcançado ({})",
            self.max_delegation_depth
        );
        ensure!(
            self.input.agent.delegates.iter().any(|id| id == agent),
            "Delegação não permitida"
        );
        ensure!(
            self.input.request.mode != Mode::Direct,
            "Delegação exige uma execução isolada"
        );
        ensure!(
            self.input.agent.max_cost.is_none(),
            "Delegação com orçamento global não é suportada"
        );
        let req = Request {
            agent: agent.into(),
            prompt: prompt.into(),
            root: self.input.request.root,
            workspace: self.input.request.workspace.clone(),
            environment: self.input.environment.id.clone(),
            intent: self.input.request.intent,
            mode: if self.input.has("write") {
                Mode::Isolated
            } else {
                Mode::Read
            },
            ..Request::default()
        };
        let mut child = self.core.compose(req)?;
        child.tools.retain(|tool| self.input.has(tool));
        child
            .mcp
            .retain(|a| self.input.has(&format!("mcp:{}", a.id)));
        child
            .agent
            .delegates
            .retain(|id| self.input.agent.delegates.contains(id));
        child.agent.timeout = child.agent.timeout.min(self.input.agent.timeout);
        child.agent.turns = child.agent.turns.min(self.input.agent.turns);
        child.agent.max_tokens = child.agent.max_tokens.min(self.input.agent.max_tokens);
        child.agent.tools = child.tools.clone();
        for (key, value) in [
            ("write", child.has("write")),
            ("command", child.has("command")),
            (
                "files",
                child.has("read") || child.has("write") || child.has("search"),
            ),
        ] {
            child.capabilities.insert(key.into(), Some(value));
        }
        ensure!(
            child.environment.kind == self.input.environment.kind
                && serde_json::to_value(&child.environment)?
                    == serde_json::to_value(&self.input.environment)?,
            "O ambiente mudou. Reinicie a execução"
        );
        ensure!(
            child.policy == self.input.policy,
            "A política mudou. Reinicie a execução"
        );
        self.require("Delegar tarefa",json!({"agent":agent,"prompt":prompt,"runtime":child.agent.runtime,"tools":child.tools,"mode":child.request.mode})).await?;
        let run = self.core.enqueue(
            child,
            Origin {
                parent: Some(self.id.clone()),
                depth: self.depth + 1,
                max_delegation_depth: Some(self.max_delegation_depth),
                ..Origin::default()
            },
        )?;
        // A etapa pai pode atingir o prazo enquanto aguarda a resposta do filho.
        let _child_scope = lock(&self.core.0.jobs)
            .get(&run.id)
            .cloned()
            .map(CancellationToken::drop_guard);
        self.event("child", json!({"id":run.id,"agent":agent}))?;
        self.update(|r| r.status = "delegating".into())?;
        let end = self.core.wait(&run.id).await?;
        self.update(|r| r.status = "running".into())?;
        Ok(
            json!({"id":run.id,"state":end.status,"error":end.error,"result":self.core.result(&run.id)?}),
        )
    }
}
