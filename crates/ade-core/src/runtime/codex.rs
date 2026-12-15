//! Adaptador do Codex pelo protocolo `codex app-server` (JSON-RPC em stdio).
//!
//! O `codex exec` não tem canal de resposta: tudo que exige o usuário falha ou
//! é negado em silêncio. O app-server envia essas situações como requisições do
//! servidor para o cliente; cada uma vira um [`Interaction`] e a resposta do
//! usuário volta no formato nativo. Nada é aprovado sem decisão explícita.
use crate::{
    api::string,
    interaction::{Interaction, Kind, Reply},
    jobs::Job,
    process::Process,
    *,
};
use anyhow::{bail, ensure};
use std::collections::HashMap;

struct Client<'a> {
    job: &'a Job,
    process: Process,
    next: u64,
    thread: String,
    turn: String,
    items: HashMap<String, Value>,
    answer: String,
    failed: Option<String>,
    done: bool,
    tokens: Option<u64>,
}

/// Decisão nativa para pedidos de aprovação de comando ou de arquivo.
fn decision(reply: &Reply) -> &'static str {
    match reply {
        Reply::Allow | Reply::Answer(_) => "accept",
        Reply::AllowSession => "acceptForSession",
        Reply::Cancelled => "cancel",
        Reply::Deny | Reply::Expired => "decline",
    }
}
/// O Codex lista as decisões válidas; sem a lista, as aprovações de sessão existem.
fn session_offered(params: &Value) -> bool {
    params["availableDecisions"]
        .as_array()
        .is_none_or(|all| all.iter().any(|d| d == "acceptForSession"))
}
fn elicitation_action(reply: &Reply) -> &'static str {
    match reply {
        Reply::Allow | Reply::AllowSession | Reply::Answer(_) => "accept",
        Reply::Cancelled | Reply::Expired => "cancel",
        Reply::Deny => "decline",
    }
}
/// Converte a resposta do usuário em `{id: {answers: [texto…]}}`.
fn answers(reply: &Reply) -> Value {
    let mut out = serde_json::Map::new();
    if let Reply::Answer(Value::Object(map)) = reply {
        for (id, value) in map {
            let list = match value {
                Value::Array(items) => items
                    .iter()
                    .map(|v| {
                        v.as_str()
                            .map(String::from)
                            .unwrap_or_else(|| v.to_string())
                    })
                    .collect(),
                Value::String(text) => vec![text.clone()],
                other => vec![other.to_string()],
            };
            out.insert(id.clone(), json!({"answers":list}));
        }
    }
    json!({"answers":out})
}

impl Client<'_> {
    fn id(&mut self) -> u64 {
        self.next += 1;
        self.next
    }
    async fn read(&mut self) -> Result<Value> {
        tokio::select! {
            biased;
            _ = self.job.cancel.cancelled() => {
                if !self.turn.is_empty() {
                    let id = self.id();
                    self.process.json(json!({"jsonrpc":"2.0","id":id,"method":"turn/interrupt",
                        "params":{"threadId":self.thread,"turnId":self.turn}})).await?;
                    self.job.event("codexInterrupt", json!({"turn":self.turn}))?;
                    let _ = tokio::time::timeout(std::time::Duration::from_millis(350), self.process.receive()).await;
                }
                bail!("Sessão Codex cancelada")
            }
            row = self.process.receive() => row,
        }
    }
    async fn rpc(&mut self, method: &str, params: Value) -> Result<Value> {
        self.send_rpc(method, params, None).await
    }

    async fn send_rpc(
        &mut self,
        method: &str,
        params: Value,
        transfer: Option<transfer::Record>,
    ) -> Result<Value> {
        let id = self.id();
        self.process
            .json(json!({"jsonrpc":"2.0","id":id,"method":method,"params":params}))
            .await?;
        self.job.record_transfer(transfer)?;
        loop {
            let msg = self.read().await?;
            if msg.get("method").is_some() {
                self.incoming(&msg).await?;
            } else if msg["id"] == id {
                if let Some(e) = msg.get("error") {
                    bail!("Codex {method}: {}", clip(&e.to_string(), 4096));
                }
                return Ok(msg["result"].clone());
            }
        }
    }
    async fn incoming(&mut self, msg: &Value) -> Result<()> {
        let method = string(msg, "method");
        let params = &msg["params"];
        let Some(request_id) = msg.get("id") else {
            return self.notification(method, params);
        };
        let body = match self.request(method, params).await {
            Ok(result) => json!({"jsonrpc":"2.0","id":request_id,"result":result}),
            Err(e) => {
                // Nunca falha em silêncio: o motivo real chega ao registro.
                self.job.event(
                    "interactionError",
                    json!({"method":method,"error":format!("{e:#}")}),
                )?;
                json!({"jsonrpc":"2.0","id":request_id,"error":{"code":-32000,"message":e.to_string()}})
            }
        };
        self.process.json(body).await
    }
    /// Avisa o agente quando o pedido não foi atendido pelo usuário.
    async fn tell(&mut self, what: &str, reply: &Reply) -> Result<()> {
        if !matches!(reply, Reply::Expired) || self.turn.is_empty() {
            return Ok(());
        }
        let id = self.id();
        let text = format!(
            "{}: {what}. Nada foi autorizado; siga sem essa ação ou explique o que faltou.",
            reply.refusal()
        );
        self.process
            .json(
                json!({"jsonrpc":"2.0","id":id,"method":"turn/steer","params":{
                "threadId":self.thread,"expectedTurnId":self.turn,
                "input":[{"type":"text","text":text,"text_elements":[]}]}}),
            )
            .await
    }
    async fn request(&mut self, method: &str, params: &Value) -> Result<Value> {
        let item = self.items.get(string(params, "itemId")).cloned();
        match method {
            "item/commandExecution/requestApproval" => {
                let payload = json!({"command":params["command"],"cwd":params["cwd"],
                    "reason":params["reason"],"network":params["networkApprovalContext"]});
                let reply = self
                    .job
                    .interact(
                        Interaction::new(Kind::Approval, "Executar comando", payload)
                            .session(session_offered(params)),
                    )
                    .await?;
                self.tell("o comando não foi executado", &reply).await?;
                Ok(json!({"decision":decision(&reply)}))
            }
            "item/fileChange/requestApproval" => {
                let payload = json!({"reason":params["reason"],"grantRoot":params["grantRoot"],
                    "changes":item.as_ref().map(|i| i["changes"].clone())});
                let reply = self
                    .job
                    .interact(
                        Interaction::new(Kind::Approval, "Alterar arquivos", payload)
                            .session(session_offered(params)),
                    )
                    .await?;
                self.tell("as alterações não foram aplicadas", &reply)
                    .await?;
                Ok(json!({"decision":decision(&reply)}))
            }
            "item/permissions/requestApproval" => {
                let payload = json!({"permissions":params["permissions"],"reason":params["reason"],"cwd":params["cwd"]});
                let reply = self
                    .job
                    .interact(
                        Interaction::new(Kind::Approval, "Conceder permissões adicionais", payload)
                            .session(true),
                    )
                    .await?;
                self.tell("as permissões não foram concedidas", &reply)
                    .await?;
                let granted = if reply.allowed() {
                    params["permissions"].clone()
                } else {
                    json!({})
                };
                let scope = if reply == Reply::AllowSession {
                    "session"
                } else {
                    "turn"
                };
                Ok(json!({"permissions":granted,"scope":scope}))
            }
            "item/tool/requestUserInput" => {
                let reply = self
                    .job
                    .interact(Interaction::new(
                        Kind::Question,
                        "O agente fez uma pergunta",
                        json!({"questions":params["questions"]}),
                    ))
                    .await?;
                self.tell("a pergunta ficou sem resposta", &reply).await?;
                Ok(answers(&reply))
            }
            "mcpServer/elicitation/request" => {
                let server = &params["serverName"];
                let url = params["mode"] == "url";
                let (kind, title, payload) = if url {
                    (
                        Kind::Authorization,
                        "Autorização externa necessária",
                        json!({"server":server,"message":params["message"],"url":params["url"]}),
                    )
                } else {
                    (
                        Kind::Elicitation,
                        "Confirmação do conector",
                        json!({"server":server,"message":params["message"],"schema":params["requestedSchema"]}),
                    )
                };
                let reply = self
                    .job
                    .interact(Interaction::new(kind, title, payload))
                    .await?;
                self.tell("a confirmação do conector não foi dada", &reply)
                    .await?;
                let content = match &reply {
                    Reply::Answer(content) => content.clone(),
                    Reply::Allow if !url => json!({}),
                    _ => Value::Null,
                };
                Ok(json!({"action":elicitation_action(&reply),"content":content}))
            }
            _ => bail!("Requisição do Codex sem suporte na ADE: {method}"),
        }
    }
    fn notification(&mut self, method: &str, params: &Value) -> Result<()> {
        let job = self.job;
        match method {
            "turn/started" if self.turn.is_empty() => {
                self.turn = string(&params["turn"], "id").into();
            }
            "item/started" => {
                let item = &params["item"];
                if self.items.len() < 512 {
                    self.items.insert(string(item, "id").into(), item.clone());
                }
            }
            "item/completed" => {
                let item = &params["item"];
                match string(item, "type") {
                    "agentMessage" => {
                        self.answer = string(item, "text").into();
                        job.event("message", json!({"text":self.answer}))?;
                    }
                    "reasoning" | "userMessage" => (),
                    kind => job.tool_event(json!({
                        "name":kind,"id":item["id"],"status":item["status"],
                        "command":item["command"],"server":item["server"],"tool":item["tool"],
                        "exitCode":item["exitCode"],"error":item["error"],
                        // O resumo vem antes do detalhe cortado para o erro nunca se perder.
                        "detail":clip(&item.to_string(),2048)}))?,
                }
            }
            "thread/tokenUsage/updated" => {
                self.tokens = params["tokenUsage"]["total"]["totalTokens"].as_u64();
            }
            "error" => {
                let message = string(&params["error"], "message");
                if params["willRetry"] == true {
                    job.event(
                        "log",
                        json!({"text":format!("Codex tentará de novo: {message}")}),
                    )?;
                } else {
                    self.failed = Some(format!("Codex: {message}"));
                }
            }
            "mcpServer/startupStatus/updated" if params["status"] == "failed" => {
                job.event(
                    "log",
                    json!({"text":format!("Conector {} indisponível: {}",
                    params["name"], params["error"])}),
                )?;
            }
            "turn/completed" => {
                let turn = &params["turn"];
                match string(turn, "status") {
                    "completed" => (),
                    "interrupted" => self.failed = Some("Codex: turno interrompido".into()),
                    _ => {
                        let message = string(&turn["error"], "message");
                        self.failed = Some(format!(
                            "Codex: {}",
                            if message.is_empty() {
                                "turno falhou"
                            } else {
                                message
                            }
                        ));
                    }
                }
                self.done = true;
            }
            _ => (),
        }
        Ok(())
    }
}

impl Job {
    pub(crate) async fn codex(&self) -> Result<String> {
        let input = &self.input;
        let process = self.spawn(&["codex".into(), "app-server".into()], Default::default())?;
        let mut client = Client {
            job: self,
            process,
            next: 0,
            thread: String::new(),
            turn: String::new(),
            items: HashMap::new(),
            answer: String::new(),
            failed: None,
            done: false,
            tokens: None,
        };
        client
            .rpc(
                "initialize",
                json!({"clientInfo":{"name":"ade","version":env!("CARGO_PKG_VERSION")},
                    "capabilities":{"experimentalApi":true}}),
            )
            .await?;
        client
            .process
            .json(json!({"jsonrpc":"2.0","method":"initialized"}))
            .await?;
        let sandbox = if input.has("write") {
            "workspace-write"
        } else {
            "read-only"
        };
        let mut params = json!({"cwd":input.environment.cwd(&self.work),"sandbox":sandbox,
            "approvalPolicy":"on-request","approvalsReviewer":"user"});
        if !input.agent.model.is_empty() {
            params["model"] = json!(input.agent.model);
        }
        let started = client.rpc("thread/start", params).await?;
        client.thread = started["thread"]["id"]
            .as_str()
            .context("Codex não devolveu o ID da conversa")?
            .into();
        let thread = client.thread.clone();
        self.update(|r| r.native_id = Some(thread))?;
        self.event(
            "codexThread",
            json!({"thread":client.thread,"sandbox":sandbox,"approvalPolicy":"on-request"}),
        )?;
        let (prompt, transfer) = self.reviewed_prompt().await?;
        let turn = client
            .send_rpc(
                "turn/start",
                json!({"threadId":client.thread,
                    "input":[{"type":"text","text":prompt,"text_elements":[]}]}),
                transfer,
            )
            .await?;
        if client.turn.is_empty() {
            client.turn = string(&turn["turn"], "id").into();
        }
        while !client.done {
            let msg = client.read().await?;
            if msg.get("method").is_some() {
                client.incoming(&msg).await?;
            }
        }
        self.usage(client.tokens, None)?;
        if let Some(error) = client.failed {
            bail!("{error}");
        }
        ensure!(
            !client.answer.is_empty(),
            "O Codex terminou sem uma resposta final. {}",
            client.process.stderr()
        );
        Ok(client.answer)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn nothing_is_accepted_without_the_user() {
        assert_eq!(decision(&Reply::Allow), "accept");
        assert_eq!(decision(&Reply::AllowSession), "acceptForSession");
        assert!(session_offered(&json!({})));
        assert!(session_offered(
            &json!({"availableDecisions":["accept","acceptForSession"]})
        ));
        assert!(!session_offered(
            &json!({"availableDecisions":["accept","cancel"]})
        ));
        assert_eq!(decision(&Reply::Deny), "decline");
        assert_eq!(decision(&Reply::Expired), "decline");
        assert_eq!(decision(&Reply::Cancelled), "cancel");
        assert_eq!(elicitation_action(&Reply::Expired), "cancel");
        assert_eq!(elicitation_action(&Reply::Deny), "decline");
        assert_eq!(elicitation_action(&Reply::Allow), "accept");
    }

    #[test]
    fn answers_follow_the_native_shape() {
        let reply = Reply::Answer(json!({"a":"um","b":["x","y"],"c":3}));
        assert_eq!(
            answers(&reply),
            json!({"answers":{"a":{"answers":["um"]},"b":{"answers":["x","y"]},"c":{"answers":["3"]}}})
        );
        assert_eq!(answers(&Reply::Deny), json!({"answers":{}}));
    }
}
