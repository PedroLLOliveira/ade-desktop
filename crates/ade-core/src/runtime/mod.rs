mod acp;
mod builtin;
mod cli;
mod codex;
pub(crate) mod mcp;
mod tools;
use crate::jobs::Job;
use crate::*;
use anyhow::ensure;

impl Job {
    pub async fn runtime(&self) -> Result<String> {
        let result = if self.input.acp() {
            self.acp().await?
        } else if self.input.agent.runtime == "builtin" {
            self.builtin().await?
        } else if self.input.agent.runtime == "codex" {
            self.codex().await?
        } else {
            self.cli().await?
        };
        ensure!(result.len() <= 8 * 1024 * 1024, "Resposta maior que 8 MiB");
        Ok(result)
    }
    pub(super) fn usage(&self, tokens: Option<u64>, cost: Option<f64>) -> Result<()> {
        self.update(|r| {
            if tokens.is_some() || r.runtime == "builtin" {
                r.tokens = tokens;
            }
            if cost.is_some() || r.runtime == "builtin" {
                r.cost = cost;
            }
            if r.runtime == "builtin" {
                r.usage_unconfirmed = false;
            }
        })?;
        self.event("usage", json!({"tokens":tokens,"cost":cost}))
    }
    pub(super) fn tool_event(&self, mut v: Value) -> Result<()> {
        v["operation"] = json!(uid());
        self.update(|r| r.tool_calls += 1)?;
        self.event("tool", v)
    }
}
