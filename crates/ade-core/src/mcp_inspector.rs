//! Short-lived stdio diagnostics; no model request or persistent protocol payloads.
use crate::{
    api::{flag, number, string},
    process::Process,
    runtime::mcp::{MethodNotFound, Server},
    *,
};
use anyhow::ensure;
use std::time::Duration;

struct Inspection {
    core: Core,
    id: String,
}
impl Drop for Inspection {
    fn drop(&mut self) {
        lock(&self.core.0.mcp_inspections).remove(&self.id);
    }
}

fn failure(stage: &str, message: &str) -> Value {
    json!({"ok":false,"stage":stage,"message":message})
}

impl Core {
    pub(crate) fn mcp_inspect_cancel(&self, v: &Value) -> Result<Value> {
        let registry = lock(&self.0.mcp_inspections);
        if let Some((workspace, token)) = registry.get(string(v, "request")) {
            ensure!(
                workspace == string(v, "workspace"),
                "Inspeção de outro workspace"
            );
            token.cancel();
        }
        Ok(Value::Null)
    }

    pub(crate) fn mcp_inspect_export(&self, v: &Value) -> Result<Value> {
        self.0
            .db
            .workspace(string(v, "workspace"))?
            .require_trust()?;
        ensure!(
            flag(v, "reviewed"),
            "Revise as entradas e saídas antes de exportar"
        );
        let content = string(v, "content");
        ensure!(content.len() <= 1024 * 1024, "Relatório maior que 1 MiB");
        let report: Value = serde_json::from_str(content)?;
        ensure!(
            report["format"] == "ade.mcp-inspection/1",
            "Formato de relatório inválido"
        );
        let folder = Path::new(string(v, "folder")).canonicalize()?;
        let name = format!("ade-mcp-{}.json", uid());
        files::write(&folder, &name, content, None)?;
        Ok(json!(folder.join(name)))
    }

    pub(crate) async fn mcp_inspect(&self, v: &Value) -> Result<Value> {
        let workspace = string(v, "workspace");
        let ws = self.0.db.workspace(workspace)?;
        ws.require_trust()?;
        let cfg = self.0.db.config(workspace)?;
        ensure!(cfg.policy.commands, "A política bloqueia comandos e MCP");
        let adapter = cfg
            .adapters
            .iter()
            .find(|a| a.id == string(v, "id") && a.kind == "mcp")
            .context("Servidor MCP não registrado")?;
        ensure!(!adapter.disabled, "Ative o adaptador antes de inspecionar");
        let environment = cfg.env(string(v, "environment"))?;
        ensure!(
            !cfg.policy.require_sandbox || environment.kind == "docker",
            "A política exige contêiner"
        );
        ensure!(
            !cfg.policy.offline || (environment.kind == "docker" && !environment.network),
            "A política exige contêiner sem rede"
        );
        let root = ws.root(number(v, "root"))?;
        // Another window may have replaced the command or environment under the same ID
        // before the first catalog request. Only execute the saved, displayed destination.
        if let Some(expected) = v.get("expectedDestination") {
            let viewed: Environment = api::parse(&expected["environment"])?;
            ensure!(
                expected["command"] == json!(&adapter.command)
                    && expected["root"] == json!(&root)
                    && serde_json::to_value(viewed)? == serde_json::to_value(&environment)?,
                "O destino mudou. Reabra o projeto e confira a configuração antes de consultar."
            );
        }
        let target = sha(&serde_json::to_vec(&(
            &ws.id,
            ws.trust_epoch,
            &root,
            &environment,
            adapter,
            &cfg.policy,
        ))?);
        let op = string(v, "op");
        ensure!(
            matches!(op, "catalog" | "validate" | "call"),
            "Operação de inspeção inválida"
        );
        ensure!(
            op == "catalog" || string(v, "target") == target,
            "O destino mudou; consulte novamente antes de iniciar o servidor"
        );
        ensure!(
            op != "call" || flag(v, "confirmed"),
            "Confirme a chamada da ferramenta MCP"
        );
        ensure!(
            serde_json::to_vec(&v["arguments"])?.len() <= 65536,
            "Parâmetros maiores que 64 KiB"
        );
        let id = string(v, "request").to_string();
        valid_id(&id)?;
        let token = CancellationToken::new();
        {
            let mut registry = lock(&self.0.mcp_inspections);
            ensure!(
                !registry.contains_key(&id),
                "Identificador de inspeção já ativo"
            );
            ensure!(
                registry
                    .values()
                    .filter(|(owner, _)| owner == workspace)
                    .count()
                    < cfg.policy.concurrency,
                "Limite de inspeções simultâneas atingido"
            );
            registry.insert(id.clone(), (workspace.into(), token.clone()));
        }
        let _inspection = Inspection {
            core: self.clone(),
            id,
        };
        let mut stage = "initialization";
        let operation = async {
            let _lease = self.trust_lease(workspace).await?;
            self.require_epoch(workspace, ws.trust_epoch)?;
            ensure!(
                serde_json::to_value(self.0.db.config(workspace)?)? == serde_json::to_value(&cfg)?,
                "A configuração mudou"
            );
            let spec =
                environment.build(&root, &adapter.command, Default::default(), false, false)?;
            let mut server = Server::new(adapter.id.clone(), Process::spawn(spec)?);
            stage = "transport";
            let init = server.initialize().await?;
            stage = "negotiation";
            Server::validate_init(&init)?;
            stage = "transport";
            server.initialized().await?;
            let tools = if init["capabilities"]["tools"].is_object() {
                server.tools().await?
            } else {
                vec![]
            };
            let prompts = if init["capabilities"]["prompts"].is_object() {
                server.catalog("prompts/list", "prompts").await?
            } else {
                vec![]
            };
            let resources = if init["capabilities"]["resources"].is_object() {
                server.catalog("resources/list", "resources").await?
            } else {
                vec![]
            };
            let templates = if init["capabilities"]["resources"].is_object() {
                match server
                    .catalog("resources/templates/list", "resourceTemplates")
                    .await
                {
                    Ok(templates) => templates,
                    Err(error) if error.downcast_ref::<MethodNotFound>().is_some() => vec![],
                    Err(error) => return Err(error),
                }
            } else {
                vec![]
            };
            ensure!(
                templates.iter().all(|t| t["uriTemplate"].is_string())
                    && prompts.iter().all(|p| p["name"].is_string())
                    && resources.iter().all(|r| r["uri"].is_string()),
                "Catálogo inválido"
            );
            let catalog = json!({"server":init["serverInfo"],"protocol":init["protocolVersion"],"capabilities":init["capabilities"],"tools":tools,"prompts":prompts,"resources":resources,"resourceTemplates":templates});
            ensure!(
                serde_json::to_vec(&catalog)?.len() <= 1024 * 1024,
                "Catálogo MCP maior que 1 MiB"
            );
            let key = sha(&serde_json::to_vec(&(
                &ws.id,
                ws.trust_epoch,
                &root,
                &environment,
                adapter,
                &cfg.policy,
                &catalog,
            ))?);
            let mut result = json!({"ok":true,"stage":"catalog","catalog":catalog,"target":target,"key":key,"at":now()});
            if op != "catalog" {
                stage = "negotiation";
                ensure!(
                    string(v, "key") == key,
                    "A configuração ou o catálogo mudou; consulte novamente"
                );
                stage = "schema";
                let tool = tools
                    .iter()
                    .find(|t| t["name"] == v["tool"])
                    .context("Ferramenta fora do catálogo")?;
                ensure!(v["arguments"].is_object(), "Informe um objeto JSON");
                ensure!(
                    serde_json::to_vec(&tool["inputSchema"])?.len() <= 65536,
                    "Schema maior que 64 KiB"
                );
                let validator = jsonschema::options()
                    .offline()
                    .with_pattern_options(
                        jsonschema::PatternOptions::regex().size_limit(1024 * 1024),
                    )
                    .build(&tool["inputSchema"])
                    .map_err(|_| {
                        anyhow::anyhow!("Schema inválido ou referência externa indisponível")
                    })?;
                ensure!(
                    validator.is_valid(&v["arguments"]),
                    "Parâmetros incompatíveis com o schema"
                );
                result["stage"] = json!("validated");
                if op == "call" {
                    // Recheck the saved target immediately before a side effect.
                    stage = "negotiation";
                    self.require_epoch(workspace, ws.trust_epoch)?;
                    ensure!(
                        serde_json::to_value(self.0.db.config(workspace)?)?
                            == serde_json::to_value(&cfg)?,
                        "A configuração mudou; consulte novamente"
                    );
                    stage = "execution";
                    let response = server
                        .call(string(v, "tool"), v["arguments"].clone())
                        .await?;
                    ensure!(
                        response["content"].is_array()
                            && response.get("isError").is_none_or(Value::is_boolean),
                        "Resultado de ferramenta inválido"
                    );
                    result["ok"] = json!(response["isError"] != true);
                    if response["isError"] == true {
                        result["message"] = json!(
                            "A ferramenta informou um erro. Revise o resultado antes de repetir."
                        );
                    }
                    result["stage"] = json!("execution");
                    result["result"] = response;
                }
            }
            Ok::<_, anyhow::Error>(result)
        };
        let result = tokio::select! {
            _ = token.cancelled() => return Ok(failure("cancelled", "Inspeção cancelada. Se uma chamada já foi enviada, confira seus efeitos antes de repetir.")),
            result = tokio::time::timeout(Duration::from_secs(10), operation) => result,
        };
        // Protocol and stderr errors may contain credentials; expose only the failed phase.
        Ok(match result {
            Err(_) => failure(
                "timeout",
                "O servidor não concluiu em 10 segundos. Confira seus efeitos antes de repetir uma chamada.",
            ),
            Ok(Err(_)) => failure(
                stage,
                match stage {
                    "initialization" => {
                        "Não foi possível iniciar o servidor. Confira o comando e o ambiente."
                    }
                    "negotiation" => {
                        "Protocolo incompatível ou catálogo alterado. Consulte novamente."
                    }
                    "schema" => {
                        "Parâmetros incompatíveis, schema inválido ou referência externa não suportada."
                    }
                    "execution" => {
                        "A chamada falhou ou retornou uma resposta inválida. Confira seus efeitos antes de repetir."
                    }
                    _ => "Falha de transporte ou resposta MCP inválida. Confira o servidor.",
                },
            ),
            Ok(Ok(result)) => result,
        })
    }
}
