use crate::{
    api::string,
    interaction::{Interaction, Kind, Reply},
    jobs::Job,
    *,
};
use anyhow::{bail, ensure};

/// Pergunta do Claude (`AskUserQuestion`) no formato comum de perguntas.
fn claude_questions(input: &Value) -> Value {
    let list = input["questions"].as_array().cloned().unwrap_or_default();
    json!(
        list.iter()
            .enumerate()
            .map(|(i, q)| json!({
                "id": format!("q{i}"), "header": q["header"], "question": q["question"],
                "options": q["options"], "isOther": true, "isSecret": false,
                "multiSelect": q["multiSelect"]
            }))
            .collect::<Vec<_>>()
    )
}
/// Resposta no formato nativo: `answers` indexado pelo texto da pergunta.
/// Múltipla escolha segue ao Claude como rótulos separados por vírgula.
fn claude_answer(input: &Value, answer: &Value) -> Value {
    let mut answers = serde_json::Map::new();
    for (i, q) in input["questions"]
        .as_array()
        .into_iter()
        .flatten()
        .enumerate()
    {
        let text = match &answer[format!("q{i}")] {
            Value::String(text) => Some(text.clone()),
            Value::Array(items) => Some(
                items
                    .iter()
                    .filter_map(Value::as_str)
                    .collect::<Vec<_>>()
                    .join(", "),
            ),
            _ => None,
        };
        if let Some(text) = text {
            answers.insert(string(q, "question").into(), json!(text));
        }
    }
    let mut updated = input.clone();
    updated["answers"] = Value::Object(answers);
    updated
}
/// Regra que o Claude sugere para lembrar a decisão, limitada à sessão.
fn claude_session_rule(request: &Value) -> Option<Value> {
    let mut rule = request["permission_suggestions"]
        .as_array()?
        .iter()
        .find(|s| s["type"] == "addRules" && s["behavior"] == "allow")?
        .clone();
    rule["destination"] = json!("session");
    Some(rule)
}
/// Resposta de controle do Claude. Sem decisão do usuário nada é permitido.
fn claude_reply(request: &Value, ask: bool, reply: &Reply) -> Value {
    let input = &request["input"];
    match reply {
        Reply::Answer(answer) if ask => {
            json!({"behavior":"allow","updatedInput":claude_answer(input,answer)})
        }
        Reply::Allow if !ask => json!({"behavior":"allow","updatedInput":input}),
        Reply::AllowSession if !ask => {
            let rules: Vec<Value> = claude_session_rule(request).into_iter().collect();
            json!({"behavior":"allow","updatedInput":input,"updatedPermissions":rules})
        }
        other => {
            json!({"behavior":"deny","message":format!("{}. Nada foi executado.",other.refusal())})
        }
    }
}

fn claude_tokens(usage: &Value) -> Option<u64> {
    let mut total = usage["input_tokens"]
        .as_u64()?
        .checked_add(usage["output_tokens"].as_u64()?)?;
    for cache in ["cache_creation_input_tokens", "cache_read_input_tokens"] {
        if let Some(value) = usage.get(cache) {
            total = total.checked_add(value.as_u64()?)?;
        }
    }
    Some(total)
}

fn claude_failure(result: &Value, assistant_error: &str) -> String {
    let message = match (string(result, "subtype"), assistant_error) {
        ("error_max_budget_usd", _) => {
            "Orçamento da tentativa atingido. Confira o custo e o limite do agente."
        }
        ("error_max_turns", _) => "Limite de turnos da tentativa atingido.",
        (_, "rate_limit") => {
            "Limite de uso atingido. Confira a cota e aguarde antes de tentar novamente."
        }
        (_, "authentication_failed") => "Falha de autenticação. Confira o acesso da conta na CLI.",
        (_, "billing_error") => "Confira o saldo e o faturamento da conta na CLI.",
        _ => {
            let diagnostic = format!(
                "{} {} {}",
                string(result, "subtype"),
                string(result, "result"),
                result["errors"]
            );
            return format!(
                "Claude Code: {}",
                clip(&crate::transfer::redact(&diagnostic), 2048)
            );
        }
    };
    format!("Claude Code: {message}")
}

impl Job {
    pub(crate) async fn cli(&self) -> Result<String> {
        let agent = &self.input.agent;
        let input = &self.input;
        let mut command = vec![];
        let mut env = std::collections::BTreeMap::new();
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
                let allowed = tools.join(",");
                // A pergunta ao usuário não é um risco de política: é a própria conversa.
                if !input.routing_only {
                    tools.push("AskUserQuestion");
                }
                let tools = tools.join(",");
                command.extend(
                    [
                        "claude",
                        "-p",
                        "--verbose",
                        "--output-format",
                        "stream-json",
                        "--input-format",
                        "stream-json",
                        "--permission-prompt-tool",
                        "stdio",
                        "--permission-mode",
                        "default",
                        "--strict-mcp-config",
                        "--setting-sources",
                        "user",
                        "--disable-slash-commands",
                        "--tools",
                        &tools,
                    ]
                    .map(String::from),
                );
                if !allowed.is_empty() {
                    command.extend(["--allowedTools".into(), allowed]);
                }
                command.extend(["--max-turns".into(), agent.turns.to_string()]);
                if input.routing_only {
                    command.extend(
                        [
                            "--bare",
                            "--disallowedTools",
                            "*",
                            "--mcp-config",
                            r#"{"mcpServers":{}}"#,
                        ]
                        .map(String::from),
                    );
                }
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
            _ => {
                let adapter = input.adapter.as_ref().context("Adaptador inexistente")?;
                command = adapter.command.clone();
            }
        }
        let mut p = self.spawn(&command, env)?;
        let (mut body, transfer) = self.reviewed_prompt().await?;
        if input.adapter.as_ref().is_some_and(|a| a.kind == "provider") {
            body = json!({"version":1,"method":"complete","model":agent.model,"prompt":body,"maxTokens":agent.max_tokens}).to_string();
        }
        if runtime == "claude" {
            // O canal fica aberto: pedidos de permissão chegam como control_request.
            p.json(json!({"type":"user","message":{"role":"user","content":[{"type":"text","text":body}]}}))
                .await?;
        } else {
            body.push('\n');
            p.send(body.as_bytes()).await?;
            p.stdin.take();
        }
        self.record_transfer(transfer)?;
        let mut answer = String::new();
        let mut failed = None;
        let mut received = false;
        let mut assistant_error = String::new();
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
                    "control_request"=>{
                        let request=&row["request"];
                        if string(request,"subtype")=="can_use_tool" {
                            let tool=string(request,"tool_name");
                            let ask=tool=="AskUserQuestion";
                            let reply=if input.routing_only {
                                Reply::Deny
                            } else { self.interact(if ask {
                                Interaction::new(Kind::Question,"O agente fez uma pergunta",json!({"questions":claude_questions(&request["input"])}))
                            } else {
                                Interaction::new(Kind::Approval,&format!("Usar ferramenta {tool}"),json!({"tool":tool,"input":request["input"],"reason":request["description"]})).session(claude_session_rule(request).is_some())
                            }).await? };
                            let body=claude_reply(request,ask,&reply);
                            p.json(json!({"type":"control_response","response":{"subtype":"success","request_id":row["request_id"],"response":body}})).await?;
                        } else {
                            self.event("interactionError",json!({"method":request["subtype"],"error":"Requisição de controle do Claude sem suporte na ADE"}))?;
                            p.json(json!({"type":"control_response","response":{"subtype":"error","request_id":row["request_id"],"error":"Sem suporte na ADE"}})).await?;
                        }
                    }
                    "system" if string(&row,"subtype")=="permission_denied"=>self.event("log",json!({"text":format!("Claude negou {}: {}",row["tool_name"],row["message"])}))?,
                    "assistant"=>{
                        assistant_error = string(&row, "error").to_owned();
                        if !assistant_error.is_empty() {
                            // A structured CLI error can echo account details in a text block.
                            continue;
                        }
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
                        p.stdin.take();
                        answer=string(&row,"result").into();
                        if row["is_error"]==true || row["subtype"]!="success" {
                            failed=Some(claude_failure(&row, &assistant_error));
                        }
                        let cost = row["total_cost_usd"].as_f64().filter(|n| n.is_finite() && *n >= 0.);
                        self.usage(claude_tokens(&row["usage"]),cost)?;
                    }
                    "system" if string(&row,"subtype").starts_with("task_")=>self.event("subagent",json!({"id":row["task_id"],"title":row["description"],"status":row["subtype"],"source":"native"}))?,
                    _=>()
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn claude_usage_distinguishes_unknown_from_zero() {
        assert_eq!(
            claude_tokens(&json!({"input_tokens":0,"output_tokens":0})),
            Some(0)
        );
        assert_eq!(
            claude_tokens(
                &json!({"input_tokens":8,"output_tokens":3,"cache_creation_input_tokens":4,"cache_read_input_tokens":9})
            ),
            Some(24)
        );
        for usage in [
            json!({"input_tokens":1}),
            json!({"input_tokens":1,"output_tokens":2,"cache_read_input_tokens":-1}),
            json!({"input_tokens":u64::MAX,"output_tokens":1}),
        ] {
            assert_eq!(claude_tokens(&usage), None);
        }
    }

    #[test]
    fn claude_failure_does_not_echo_account_information() {
        let result =
            json!({"result":"token=abc123 user@example.test","errors":["API_KEY=test123"]});
        for (code, hint) in [
            ("rate_limit", "cota"),
            ("authentication_failed", "autenticação"),
            ("billing_error", "saldo"),
            ("", "[REMOVIDO]"),
        ] {
            let message = claude_failure(&result, code);
            assert!(message.contains(hint));
            assert!(
                !message.contains("abc123")
                    && !message.contains("example.test")
                    && !message.contains("test123")
            );
        }
        assert!(
            claude_failure(&json!({"subtype":"error_max_budget_usd"}), "").contains("Orçamento")
        );
    }

    fn bash() -> Value {
        json!({"input":{"command":"ls"},"permission_suggestions":[
            {"type":"addDirectories","directories":["/x"],"destination":"session"},
            {"type":"addRules","behavior":"allow","destination":"localSettings",
             "rules":[{"toolName":"Bash","ruleContent":"ls *"}]}]})
    }

    #[test]
    fn claude_only_allows_what_the_user_allowed() {
        let request = bash();
        assert_eq!(
            claude_reply(&request, false, &Reply::Allow),
            json!({"behavior":"allow","updatedInput":request["input"]})
        );
        for reply in [Reply::Deny, Reply::Expired, Reply::Cancelled] {
            let out = claude_reply(&request, false, &reply);
            assert_eq!(out["behavior"], "deny", "{reply:?}");
            assert!(
                out["message"]
                    .as_str()
                    .unwrap()
                    .contains("Nada foi executado")
            );
        }
        // Responder uma ferramenta comum com texto não vale como permissão.
        assert_eq!(
            claude_reply(&request, false, &Reply::Answer(json!({})))["behavior"],
            "deny"
        );
        assert_eq!(
            claude_reply(&request, true, &Reply::Allow)["behavior"],
            "deny"
        );
    }

    #[test]
    fn session_permission_never_writes_to_disk() {
        let request = bash();
        let out = claude_reply(&request, false, &Reply::AllowSession);
        assert_eq!(out["behavior"], "allow");
        let rules = out["updatedPermissions"].as_array().unwrap();
        assert_eq!(rules.len(), 1);
        assert_eq!(rules[0]["destination"], "session");
        assert_eq!(rules[0]["rules"][0]["ruleContent"], "ls *");
        // Sem regra sugerida, só esta chamada é permitida.
        let bare = json!({"input":{"command":"ls"}});
        assert_eq!(
            claude_reply(&bare, false, &Reply::AllowSession)["updatedPermissions"],
            json!([])
        );
        assert!(claude_session_rule(&bare).is_none());
    }

    #[test]
    fn claude_question_round_trip_uses_the_question_text() {
        let request = json!({"input":{"questions":[
            {"question":"Qual cor?","header":"Cor","options":[{"label":"Azul"}],"multiSelect":false},
            {"question":"Quais?","header":"Q","options":[{"label":"A"},{"label":"B"}],"multiSelect":true}]}});
        let shown = claude_questions(&request["input"]);
        assert_eq!(shown[0]["id"], "q0");
        assert_eq!(shown[0]["isOther"], true);
        assert_eq!(shown[1]["multiSelect"], true);
        let out = claude_reply(
            &request,
            true,
            &Reply::Answer(json!({"q0":"Azul","q1":["A","B"]})),
        );
        assert_eq!(
            out["updatedInput"]["answers"],
            json!({"Qual cor?":"Azul","Quais?":"A, B"})
        );
    }
}
