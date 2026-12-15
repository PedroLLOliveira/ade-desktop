use crate::{api::string, jobs::Job, process::Process, *};
use anyhow::{bail, ensure};
use std::{
    collections::{BTreeMap, HashSet},
    fs,
};

struct Client<'a> {
    job: &'a Job,
    process: Process,
    session: String,
    children: HashSet<String>,
    answer: String,
    next: u64,
}
impl Client<'_> {
    async fn rpc(&mut self, method: &str, params: Value) -> Result<Value> {
        self.send_rpc(method, params, None).await
    }

    async fn send_rpc(
        &mut self,
        method: &str,
        params: Value,
        transfer: Option<transfer::Record>,
    ) -> Result<Value> {
        self.next += 1;
        let id = self.next;
        self.process
            .json(json!({"jsonrpc":"2.0","id":id,"method":method,"params":params}))
            .await?;
        self.job.record_transfer(transfer)?;
        loop {
            let msg = tokio::select! {
                biased;
                _=self.job.cancel.cancelled()=>{
                    if !self.session.is_empty(){
                        self.process.json(json!({"jsonrpc":"2.0","method":"session/cancel","params":{"sessionId":self.session}})).await?;
                        self.job.event("acpCancel",json!({"session":self.session}))?;
                        let _=tokio::time::timeout(std::time::Duration::from_millis(350),self.process.receive()).await;
                    }
                    bail!("Sessão ACP cancelada");
                }
                row=self.process.receive()=>row?,
            };
            ensure!(msg["jsonrpc"] == "2.0", "Resposta ACP incompatível");
            if msg.get("method").is_some() {
                if let Some(request_id) = msg.get("id") {
                    let response = self.request(string(&msg, "method"), &msg["params"]).await;
                    let body = match response {
                        Ok(result) => json!({"jsonrpc":"2.0","id":request_id,"result":result}),
                        Err(e) => {
                            json!({"jsonrpc":"2.0","id":request_id,"error":{"code":-32000,"message":e.to_string()}})
                        }
                    };
                    self.process.json(body).await?;
                } else if msg["method"] == "session/update" {
                    self.update(&msg["params"], method == "session/prompt")?;
                }
            } else if msg["id"] == id {
                if let Some(e) = msg.get("error") {
                    bail!("ACP {method}: {}", clip(&e.to_string(), 4096));
                }
                return Ok(msg["result"].clone());
            }
        }
    }
    fn known(&self, s: &str) -> bool {
        self.session.is_empty() || s == self.session || self.children.contains(s)
    }
    fn update(&mut self, p: &Value, collect: bool) -> Result<()> {
        let session = string(p, "sessionId");
        ensure!(self.known(session), "Sessão ACP não anunciada");
        let update = &p["update"];
        let job = self.job;
        match string(update,"sessionUpdate"){
            "agent_message_chunk"=>{
                if let Some(text)=update["content"]["text"].as_str() {
                    if collect && session==self.session {self.answer.push_str(text);}
                    ensure!(self.answer.len()<=8*1024*1024,"Resposta maior que 8 MiB");
                    if collect{job.event("delta",json!({"text":text,"session":session,"child":session!=self.session}))?;}
                }
            }
            "tool_call"=>job.tool_event(json!({"session":session,"id":update["toolCallId"],"name":update["title"],"status":update["status"],"kind":update["kind"],"locations":update["locations"]}))?,
            "tool_call_update"=>job.event("toolUpdate",json!({"session":session,"id":update["toolCallId"],"status":update["status"],"locations":update["locations"]}))?,
            "plan"=>job.event("plan",json!({"session":session,"steps":update["entries"]}))?,
            "subagent_update"=>{
                let child=string(update,"sessionId");
                ensure!(!child.is_empty() && child!=session && child!=self.session,"Filho ACP inválido");
                self.children.insert(child.into());
                job.event("subagent",json!({"id":child,"parent":session,"title":update["title"],"description":update["description"],"status":update["status"],"source":"acp"}))?;
            }
            "usage_update"=>{
                let cost=&update["cost"];
                job.usage(update["used"].as_u64(),if cost["currency"]=="USD"{cost["amount"].as_f64()}else{None})?;
            }
            "session_message"|"session_message_chunk"=>job.event("subagentMessage",json!({"session":session,"update":update}))?,
            _=>()
        }
        Ok(())
    }
    async fn request(&self, method: &str, params: &Value) -> Result<Value> {
        ensure!(
            self.known(string(params, "sessionId")),
            "Sessão desconhecida"
        );
        let job = self.job;
        match method {
            "session/request_permission" => {
                let call = &params["toolCall"];
                let allowed = match string(call, "kind") {
                    "read" => job.input.has("read"),
                    "search" => job.input.has("search"),
                    "edit" | "delete" | "move" => job.input.has("write"),
                    _ => job.input.has("command"),
                };
                let options = params["options"]
                    .as_array()
                    .context("Opções de autorização ausentes")?;
                let find = |kind: &str| {
                    options
                        .iter()
                        .find(|o| o["kind"] == kind)
                        .and_then(|o| o["optionId"].as_str())
                };
                let allow = allowed
                    && find("allow_once").is_some()
                    && job
                        .permission(
                            "Autorizar ferramenta uma vez",
                            json!({"session":params["sessionId"],"tool":call}),
                        )
                        .await?;
                let selected = find(if allow { "allow_once" } else { "reject_once" });
                Ok(if let Some(option) = selected {
                    json!({"outcome":{"outcome":"selected","optionId":option}})
                } else {
                    json!({"outcome":{"outcome":"cancelled"}})
                })
            }
            "fs/read_text_file" | "fs/write_text_file" => {
                let path = Path::new(string(params, "path"));
                let cwd = job.input.environment.cwd(&job.work);
                let relative = files::relative(Path::new(&cwd), path)?;
                if method == "fs/read_text_file" {
                    ensure!(job.input.has("read"), "Leitura não autorizada");
                    let text = if job.input.environment.remote() {
                        job.input
                            .environment
                            .helper(&job.root, "read", json!({"path":relative}))
                            .await?["content"]
                            .as_str()
                            .context("Arquivo remoto inválido")?
                            .to_string()
                    } else {
                        files::text(&files::resolve(&job.work, &relative)?)?
                    };
                    let start = params["line"].as_u64().unwrap_or(1).saturating_sub(1) as usize;
                    let limit = params["limit"].as_u64().unwrap_or(u32::MAX as u64) as usize;
                    return Ok(
                        json!({"content":text.split_inclusive('\n').skip(start).take(limit).collect::<String>()}),
                    );
                }
                ensure!(job.input.has("write"), "Escrita não autorizada");
                let text = params["content"].as_str().context("Sem conteúdo")?;
                let hash = if job.input.environment.remote() {
                    job.input
                        .environment
                        .helper(&job.root, "read", json!({"path":relative,"missingOk":true}))
                        .await?["hash"]
                        .as_str()
                        .map(String::from)
                } else {
                    files::current_hash(&files::resolve(&job.work, &relative)?)?
                };
                ensure!(
                    job.permission(
                        "Alterar arquivo",
                        json!({"path":relative,"hash":hash,"proposed":text})
                    )
                    .await?,
                    "Escrita recusada"
                );
                if job.input.environment.remote() {
                    job.input
                        .environment
                        .helper(
                            &job.root,
                            "write",
                            json!({"path":relative,"content":text,"hash":hash}),
                        )
                        .await?;
                } else {
                    files::write(&job.work, &relative, text, hash.as_deref())?;
                }
                Ok(json!({}))
            }
            _ => bail!("Método do cliente não suportado: {method}"),
        }
    }
}

impl Job {
    pub(crate) async fn acp(&self) -> Result<String> {
        let input = &self.input;
        let mut env = BTreeMap::new();
        let argv = if let Some(a) = &input.adapter {
            a.command.clone()
        } else {
            let perm = |name: &str| if input.has(name) { "allow" } else { "deny" };
            let cfg = json!({"permission":{"*":"deny","read":perm("read"),"list":perm("search"),"grep":perm("search"),"glob":perm("search"),"edit":if input.has("write"){"ask"}else{"deny"},"bash":if input.has("command"){"ask"}else{"deny"},"external_directory":"deny"}});
            env.insert("OPENCODE_CONFIG_CONTENT".into(), cfg.to_string());
            env.insert("OPENCODE_DISABLE_AUTOUPDATE".into(), "1".into());
            env.insert("OPENCODE_DISABLE_PROJECT_CONFIG".into(), "true".into());
            vec!["opencode".into(), "acp".into(), "--pure".into()]
        };
        let mut client = Client {
            job: self,
            process: self.spawn(&argv, env)?,
            session: String::new(),
            children: HashSet::new(),
            answer: String::new(),
            next: 0,
        };
        let init=client.rpc("initialize",json!({"protocolVersion":1,
            "clientInfo":{"name":"ade","version":env!("CARGO_PKG_VERSION")},
            "clientCapabilities":{"fs":{"readTextFile":input.has("read"),"writeTextFile":input.has("write")},"terminal":false,"subagents":{}}
        })).await?;
        ensure!(
            init["protocolVersion"] == 1,
            "BLOQUEADA: protocolo ACP incompatível"
        );
        let caps = &init["agentCapabilities"];
        self.event(
            "initialize",
            json!({"agent":init["agentInfo"],"capabilities":caps,"protocolVersion":1}),
        )?;
        let mut negotiated = input.clone();
        negotiated
            .capabilities
            .insert("resume".into(), Some(caps["loadSession"] == true));
        let mut params = json!({"cwd":input.environment.cwd(&self.work),"mcpServers":[]});
        let setup = if let Some(native) = &input.native_id {
            ensure!(
                caps["loadSession"] == true,
                "BLOQUEADA: retomada indisponível"
            );
            params["sessionId"] = json!(native);
            client.session = native.clone();
            client.rpc("session/load", params).await?
        } else {
            let setup = client.rpc("session/new", params).await?;
            client.session = setup["sessionId"]
                .as_str()
                .context("ACP não devolveu ID de sessão")?
                .to_owned();
            setup
        };
        let session = client.session.clone();
        self.update(|r| r.native_id = Some(session.clone()))?;
        let model_option = setup["configOptions"].as_array().and_then(|options| {
            options
                .iter()
                .find(|o| o["category"] == "model" || o["id"] == "model")
        });
        let models = setup["models"]["availableModels"].as_array();
        let model_available = model_option.is_some() || models.is_some();
        negotiated
            .capabilities
            .insert("model".into(), Some(model_available));
        self.event("capabilities",json!({"capabilities":negotiated.capabilities,"models":models,"options":model_option,"nativeId":session}))?;
        fs::write(
            self.dir.join("negotiated.json"),
            serde_json::to_vec_pretty(&negotiated.capabilities)?,
        )?;
        let missing = negotiated.missing(true);
        ensure!(missing.is_empty(), "BLOQUEADA: {}", missing.join(", "));
        let model = &input.agent.model;
        if !model.is_empty() {
            if let Some(option) = model_option {
                client
                    .rpc(
                        "session/set_config_option",
                        json!({"sessionId":session,"configId":option["id"],"value":model}),
                    )
                    .await?;
            } else {
                ensure!(
                    models.is_some_and(|m| m.iter().any(|a| a["modelId"] == *model)),
                    "BLOQUEADA: modelo indisponível"
                );
                client
                    .rpc(
                        "session/set_model",
                        json!({"sessionId":session,"modelId":model}),
                    )
                    .await?;
            }
        }
        let (prompt, transfer) = self.reviewed_prompt().await?;
        let answer = client
            .send_rpc(
                "session/prompt",
                json!({"sessionId":session,"prompt":[{"type":"text","text":prompt}]}),
                transfer,
            )
            .await?;
        self.event("stop", answer.clone())?;
        ensure!(
            matches!(string(&answer, "stopReason"), "end_turn" | "stop_sequence"),
            "Turno incompleto: {}",
            answer["stopReason"]
        );
        if let Some(usage) = answer.get("usage") {
            self.usage(usage["totalTokens"].as_u64(), None)?;
        }
        Ok(client.answer)
    }
}
