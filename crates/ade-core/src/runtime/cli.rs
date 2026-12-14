use crate::{api::string, jobs::Job, *};
use anyhow::{bail, ensure};

impl Job {
    pub(crate) async fn cli(&self) -> Result<String> {
        let agent = &self.input.agent;
        let input = &self.input;
        let mut command = vec![];
        let mut env = std::collections::BTreeMap::new();
        let mut body = input.composed.clone();
        let runtime = agent.runtime.as_str();
        match runtime {
            "claude" => {
                let mut tools = vec![];
                if input.has("read") {
                    tools.push("Read");
                }
                if input.has("search") {
                    tools.extend(["Glob", "Grep"]);
                }
                if input.has("write") {
                    tools.extend(["Edit", "Write"]);
                }
                if input.has("command") {
                    tools.push("Bash");
                }
                let tools = tools.join(",");
                command.extend(
                    [
                        "claude",
                        "-p",
                        "--verbose",
                        "--output-format",
                        "stream-json",
                        "--permission-mode",
                        "dontAsk",
                        "--strict-mcp-config",
                        "--setting-sources",
                        "user",
                        "--disable-slash-commands",
                        "--tools",
                        &tools,
                    ]
                    .map(String::from),
                );
                if !tools.is_empty() {
                    command.extend(["--allowedTools".into(), tools]);
                }
                command.extend(["--max-turns".into(), agent.turns.to_string()]);
                if !agent.model.is_empty() {
                    command.extend(["--model".into(), agent.model.clone()]);
                }
                if let Some(max) = agent.max_cost {
                    command.extend(["--max-budget-usd".into(), max.to_string()]);
                }
                if let Some(id) = &input.native_id {
                    command.extend(["--resume".into(), id.clone()]);
                }
                env.insert(
                    "CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC".into(),
                    "1".into(),
                );
            }
            "codex" => {
                let sandbox = if input.has("write") {
                    "workspace-write"
                } else {
                    "read-only"
                };
                command.extend(
                    [
                        "codex",
                        "exec",
                        "--json",
                        "--skip-git-repo-check",
                        "--sandbox",
                        sandbox,
                    ]
                    .map(String::from),
                );
                if !agent.model.is_empty() {
                    command.extend(["--model".into(), agent.model.clone()]);
                }
                command.push("-".into());
            }
            _ => {
                let adapter = input.adapter.as_ref().context("Adaptador inexistente")?;
                command = adapter.command.clone();
                if adapter.kind == "provider" {
                    body=json!({"version":1,"method":"complete","model":agent.model,"prompt":body,"maxTokens":agent.max_tokens}).to_string();
                }
            }
        }
        let mut p = self.spawn(&command, env)?;
        p.send(body.as_bytes()).await?;
        p.send(b"\n").await?;
        p.stdin.take();
        let mut answer = String::new();
        let mut failed = None;
        let mut received = false;
        while let Some(line) = p.line().await? {
            if input.adapter.as_ref().is_some_and(|a| a.kind == "cli") {
                self.event("message", json!({"text":clip(&line,16384)}))?;
                answer.push_str(&line);
                ensure!(answer.len() < 8 * 1024 * 1024, "Saída excedeu 8 MiB");
                continue;
            }
            let Ok(row) = serde_json::from_str::<Value>(&line) else {
                self.event("log", json!({"text":clip(&line,2048)}))?;
                continue;
            };
            let kind = string(&row, "type");
            if runtime == "claude" {
                if let Some(id) = row["session_id"].as_str()
                    && lock(&self.run).native_id.is_none()
                {
                    self.update(|r| r.native_id = Some(id.to_owned()))?;
                }
                match kind{
                    "assistant"=>{
                        if let Some(blocks)=row["message"]["content"].as_array(){
                            for block in blocks{
                                match string(block,"type"){
                                    "text"=>self.event("message",json!({"text":block["text"]}))?,
                                    "tool_use"=>self.tool_event(json!({"id":block["id"],"name":block["name"],"input":clip(&block["input"].to_string(),4096)}))?,
                                    _=>()
                                }
                            }
                        }
                    }
                    "result"=>{
                        received=true;
                        answer=string(&row,"result").into();
                        if row["is_error"]==true || row["subtype"]!="success" {
                            failed=Some(format!("Claude Code: {} {} {}",row["subtype"],answer,row["errors"]));
                        }
                        let usage=&row["usage"];
                        let total=usage["input_tokens"].as_u64().zip(usage["output_tokens"].as_u64())
                            .map(|(a,b)|a+b+usage["cache_creation_input_tokens"].as_u64().unwrap_or(0)+usage["cache_read_input_tokens"].as_u64().unwrap_or(0));
                        self.usage(total,row["total_cost_usd"].as_f64())?;
                    }
                    "system" if string(&row,"subtype").starts_with("task_")=>self.event("subagent",json!({"id":row["task_id"],"title":row["description"],"status":row["subtype"],"source":"native"}))?,
                    _=>()
                }
            } else if runtime == "codex" {
                match kind {
                    "thread.started" => {
                        self.update(|r| r.native_id = row["thread_id"].as_str().map(String::from))?
                    }
                    "item.completed" => {
                        let item = &row["item"];
                        match string(item, "type") {
                            "agent_message" => {
                                answer = string(item, "text").into();
                                self.event("message", json!({"text":answer}))?;
                            }
                            "reasoning" => (),
                            _ => self.tool_event(
                                json!({"name":item["type"],"detail":clip(&item.to_string(),2048)}),
                            )?,
                        }
                    }
                    "turn.completed" => {
                        received = true;
                        let u = &row["usage"];
                        self.usage(
                            u["input_tokens"]
                                .as_u64()
                                .zip(u["output_tokens"].as_u64())
                                .map(|(a, b)| a + b),
                            None,
                        )?;
                    }
                    "turn.failed" | "error" => failed = Some(clip(&row.to_string(), 4096)),
                    _ => (),
                }
            } else {
                ensure!(row["version"] == 1, "Versão do provedor incompatível");
                match kind {
                    "delta" => {
                        let text = string(&row, "text");
                        answer.push_str(text);
                        self.event("delta", json!({"text":text}))?;
                    }
                    "result" => {
                        received = true;
                        if let Some(text) = row["text"].as_str() {
                            answer = text.into();
                        }
                        let cost = row["cost"].as_f64();
                        ensure!(
                            cost.is_none_or(|v| v.is_finite() && v >= 0.),
                            "Custo inválido informado pelo provedor"
                        );
                        self.usage(row["tokens"].as_u64(), cost)?;
                    }
                    "error" => failed = Some(string(&row, "message").to_string()),
                    _ => bail!("Resposta não reconhecida do provedor"),
                }
                ensure!(
                    answer.len() <= 8 * 1024 * 1024,
                    "Resposta do provedor acima de 8 MiB"
                );
            }
        }
        let code = p.wait().await?;
        self.update(|r| r.exit_code = Some(code))?;
        if let Some(error) = failed {
            bail!("{error}");
        }
        ensure!(
            code == 0,
            "{} terminou com código {code}. {}",
            command[0],
            p.stderr()
        );
        ensure!(
            received || input.adapter.as_ref().is_some_and(|a| a.kind == "cli"),
            "Processo encerrou sem uma resposta final. {}",
            p.stderr()
        );
        Ok(answer)
    }
}
