use crate::{api::string, jobs::Job, process::Process, *};
use anyhow::{bail, ensure};

#[derive(Debug)]
pub(crate) struct MethodNotFound;
impl std::fmt::Display for MethodNotFound {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("Método MCP não suportado")
    }
}
impl std::error::Error for MethodNotFound {}

pub(crate) struct Server {
    pub id: String,
    process: Process,
    serial: u64,
}
impl Server {
    pub fn new(id: String, process: Process) -> Self {
        Self {
            id,
            process,
            serial: 0,
        }
    }
    pub async fn rpc(&mut self, method: &str, params: Value) -> Result<Value> {
        self.serial += 1;
        self.process
            .json(json!({"jsonrpc":"2.0","id":self.serial,"method":method,"params":params}))
            .await?;
        loop {
            let row = self.process.receive().await?;
            ensure!(row["jsonrpc"] == "2.0", "Resposta JSON-RPC inválida");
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
                if err["code"] == -32601 {
                    return Err(MethodNotFound.into());
                }
                bail!("Erro MCP: {err}");
            }
            ensure!(row["result"].is_object(), "Resultado MCP inválido");
            return Ok(row["result"].clone());
        }
    }
    pub async fn initialize(&mut self) -> Result<Value> {
        self.rpc("initialize", json!({"protocolVersion":"2025-11-25","capabilities":{},"clientInfo":{"name":"ade","version":env!("CARGO_PKG_VERSION")}})).await
    }
    pub fn validate_init(init: &Value) -> Result<()> {
        ensure!(
            matches!(
                string(init, "protocolVersion"),
                "2025-11-25" | "2025-06-18" | "2025-03-26" | "2024-11-05"
            ) && init["capabilities"].is_object()
                && init["serverInfo"]["name"].is_string()
                && init["serverInfo"]["version"].is_string(),
            "MCP incompatível"
        );
        Ok(())
    }
    pub async fn initialized(&mut self) -> Result<()> {
        self.process
            .json(json!({"jsonrpc":"2.0","method":"notifications/initialized"}))
            .await
    }
    pub async fn connect(job: &Job, a: &Adapter) -> Result<Self> {
        let process = job.spawn(&a.command, Default::default())?;
        let mut s = Self::new(a.id.clone(), process);
        let init = s.initialize().await?;
        Self::validate_init(&init)?;
        ensure!(
            init["capabilities"]["tools"].is_object(),
            "MCP sem ferramentas"
        );
        s.initialized().await?;
        job.event(
            "mcpConnected",
            json!({"server":s.id,"info":init["serverInfo"],"protocol":init["protocolVersion"]}),
        )?;
        Ok(s)
    }
    pub async fn catalog(&mut self, method: &str, field: &str) -> Result<Vec<Value>> {
        let mut items = vec![];
        let mut params = json!({});
        let mut cursors = std::collections::HashSet::new();
        for _ in 0..20 {
            let page = self.rpc(method, params).await?;
            let rows = page[field].as_array().context("Catálogo MCP inválido")?;
            items.extend(rows.iter().cloned());
            ensure!(
                serde_json::to_vec(&items)?.len() <= 1024 * 1024,
                "Catálogo MCP maior que 1 MiB"
            );
            ensure!(items.len() <= 80, "Limite de 80 itens por catálogo MCP");
            match page.get("nextCursor") {
                None => return Ok(items),
                Some(Value::String(next)) if !next.is_empty() => {
                    ensure!(cursors.insert(next.clone()), "Cursor MCP repetido");
                    params = json!({"cursor":next});
                }
                _ => bail!("Cursor MCP inválido"),
            }
        }
        bail!("Limite de páginas MCP excedido")
    }
    pub async fn tools(&mut self) -> Result<Vec<Value>> {
        let tools = self.catalog("tools/list", "tools").await?;
        let mut names = std::collections::HashSet::new();
        for item in &tools {
            ensure!(
                item["name"]
                    .as_str()
                    .is_some_and(|name| !name.is_empty() && names.insert(name))
                    && item["inputSchema"].is_object(),
                "Ferramenta MCP inválida"
            );
        }
        Ok(tools)
    }
    pub async fn call(&mut self, name: &str, arguments: Value) -> Result<Value> {
        self.rpc("tools/call", json!({"name":name,"arguments":arguments}))
            .await
    }
}
