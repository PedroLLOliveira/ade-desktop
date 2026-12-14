use crate::{api::string, jobs::Job, process::Process, *};
use anyhow::{bail, ensure};

pub(super) struct Server {
    pub id: String,
    process: Process,
    serial: u64,
}
impl Server {
    async fn rpc(&mut self, method: &str, params: Value) -> Result<Value> {
        self.serial += 1;
        self.process
            .json(json!({"jsonrpc":"2.0","id":self.serial,"method":method,"params":params}))
            .await?;
        loop {
            let row = self.process.receive().await?;
            if row.get("method").is_some() {
                if let Some(id) = row.get("id") {
                    let msg = if row["method"] == "ping" {
                        json!({"jsonrpc":"2.0","id":id,"result":{}})
                    } else {
                        json!({"jsonrpc":"2.0","id":id,"error":{"code":-32601,"message":"Unsupported client capability"}})
                    };
                    self.process.json(msg).await?;
                }
                continue;
            }
            ensure!(row["id"] == self.serial, "ID de resposta MCP inválido");
            if let Some(err) = row.get("error") {
                bail!("Erro MCP: {err}");
            }
            return Ok(row["result"].clone());
        }
    }
    pub async fn connect(job: &Job, a: &Adapter) -> Result<Self> {
        let process = job.spawn(&a.command, Default::default())?;
        let mut s = Self {
            id: a.id.clone(),
            process,
            serial: 0,
        };
        let init=s.rpc("initialize",json!({"protocolVersion":"2025-11-25","capabilities":{},"clientInfo":{"name":"ade","version":env!("CARGO_PKG_VERSION")}})).await?;
        ensure!(
            matches!(
                string(&init, "protocolVersion"),
                "2025-11-25" | "2025-06-18" | "2025-03-26" | "2024-11-05"
            ) && init["capabilities"]["tools"].is_object(),
            "MCP incompatível ou sem ferramentas"
        );
        s.process
            .json(json!({"jsonrpc":"2.0","method":"notifications/initialized"}))
            .await?;
        job.event(
            "mcpConnected",
            json!({"server":s.id,"info":init["serverInfo"],"protocol":init["protocolVersion"]}),
        )?;
        Ok(s)
    }
    pub async fn tools(&mut self) -> Result<Vec<Value>> {
        let mut tools = vec![];
        let mut params = json!({});
        for _ in 0..20 {
            let page = self.rpc("tools/list", params).await?;
            for item in page["tools"]
                .as_array()
                .context("Sem lista de ferramentas")?
            {
                ensure!(
                    item["name"].is_string() && item["inputSchema"].is_object(),
                    "Ferramenta MCP inválida"
                );
                tools.push(item.clone());
                ensure!(tools.len() <= 80, "Limite de 80 ferramentas por servidor");
            }
            let Some(next) = page["nextCursor"].as_str() else {
                break;
            };
            params = json!({"cursor":next});
        }
        Ok(tools)
    }
    pub async fn call(&mut self, name: &str, arguments: Value) -> Result<Value> {
        self.rpc("tools/call", json!({"name":name,"arguments":arguments}))
            .await
    }
}
