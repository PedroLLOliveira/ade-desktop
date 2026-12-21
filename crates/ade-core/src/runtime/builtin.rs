use super::tools::Tools;
use crate::{
    api::{number, string},
    jobs::Job,
    *,
};
use anyhow::{bail, ensure};
use futures_util::StreamExt;
use std::collections::BTreeMap;

#[derive(Default)]
struct Call {
    id: String,
    name: String,
    args: String,
}
#[derive(Default)]
struct Completion {
    text: String,
    calls: BTreeMap<usize, Call>,
    usage: Option<(u64, u64)>,
    reason: Option<String>,
}
impl Completion {
    fn read(&mut self, job: &Job, value: &Value) -> Result<()> {
        if value.get("error").is_some_and(|e| !e.is_null()) {
            bail!("O provedor informou um erro na resposta. Confira o modelo e a conta.");
        }
        if let Some(usage) = value.get("usage") {
            self.usage = usage["prompt_tokens"]
                .as_u64()
                .zip(usage["completion_tokens"].as_u64());
        }
        let choice = &value["choices"][0];
        if let Some(reason) = choice["finish_reason"].as_str() {
            self.reason = Some(reason.into());
        }
        let part = choice.get("delta").unwrap_or(&choice["message"]);
        if let Some(text) = part["content"].as_str().filter(|s| !s.is_empty()) {
            self.text.push_str(text);
            ensure!(
                self.text.len() <= 8 * 1024 * 1024,
                "Resposta maior que 8 MiB"
            );
            job.event("delta", json!({"text":text}))?;
        }
        if let Some(calls) = part["tool_calls"].as_array() {
            for (i, call) in calls.iter().enumerate() {
                let index = if call.get("index").is_some() {
                    number(call, "index")
                } else {
                    i
                };
                ensure!(index < 32, "Muitas ferramentas simultâneas");
                let row = self.calls.entry(index).or_default();
                row.id.push_str(string(call, "id"));
                row.name.push_str(string(&call["function"], "name"));
                row.args.push_str(string(&call["function"], "arguments"));
                ensure!(
                    row.args.len() <= 1024 * 1024,
                    "Entrada da ferramenta maior que 1 MiB"
                );
            }
        }
        Ok(())
    }
}

impl Job {
    async fn completion(&self, response: reqwest::Response) -> Result<Completion> {
        let mut out = Completion::default();
        let status = response.status();
        if !status.is_success() {
            // The provider can echo the entire request, including credentials.
            // Keep the status and a fixed recovery hint, never the raw body.
            let (category, hint) = match status.as_u16() {
                401 | 403 => ("credentials", "Confira a credencial e as permissões."),
                429 => (
                    "rateLimit",
                    "Limite do provedor atingido. Confira a cota antes de tentar novamente.",
                ),
                408 | 500..=599 => (
                    "uncertain",
                    "Confira o resultado no provedor antes de tentar novamente.",
                ),
                _ => ("request", "Revise o endereço, o modelo e a requisição."),
            };
            self.event(
                "providerFailure",
                json!({"httpStatus":status.as_u16(),"category":category}),
            )?;
            bail!("Provedor HTTP {status}. {hint}");
        }
        let sse = response
            .headers()
            .get("content-type")
            .and_then(|v| v.to_str().ok())
            .is_some_and(|v| v.contains("text/event-stream"));
        let mut stream = response.bytes_stream();
        let mut bytes = Vec::new();
        let mut total = 0;
        let mut done = false;
        while let Some(chunk) = stream.next().await {
            let chunk = chunk?;
            total += chunk.len();
            ensure!(total <= 32 * 1024 * 1024, "Resposta HTTP maior que 32 MiB");
            bytes.extend_from_slice(&chunk);
            if !sse {
                continue;
            }
            while let Some(index) = bytes.iter().position(|c| *c == b'\n') {
                let line = bytes.drain(..=index).collect::<Vec<_>>();
                let Some(data) = std::str::from_utf8(&line)?.trim().strip_prefix("data:") else {
                    continue;
                };
                let data = data.trim();
                if data == "[DONE]" {
                    done = true;
                    break;
                }
                if !data.is_empty() {
                    out.read(self, &serde_json::from_str(data)?)?;
                }
            }
            if done {
                break;
            }
        }
        if !sse {
            out.read(self, &serde_json::from_slice(&bytes)?)?;
        } else {
            ensure!(
                done || out.reason.is_some(),
                "Streaming interrompido antes da conclusão"
            );
        }
        ensure!(
            !matches!(out.reason.as_deref(), Some("length" | "content_filter")),
            "Resposta incompleta: {:?}",
            out.reason
        );
        ensure!(
            !out.text.is_empty() || !out.calls.is_empty(),
            "O provedor não retornou texto nem ferramentas"
        );
        Ok(out)
    }

    pub(crate) async fn builtin(&self) -> Result<String> {
        let provider = self.input.provider.as_ref().context("Provedor ausente")?;
        let agent = &self.input.agent;
        let mut http = reqwest::Client::builder().redirect(reqwest::redirect::Policy::none());
        if let Some(path) = std::env::var_os("ADE_PROVIDER_CA_FILE") {
            let pem = tokio::fs::read(path)
                .await
                .context("Não foi possível ler o arquivo de CA em ADE_PROVIDER_CA_FILE")?;
            let certificates = reqwest::Certificate::from_pem_bundle(&pem)
                .context("ADE_PROVIDER_CA_FILE deve conter certificados PEM")?;
            ensure!(
                !certificates.is_empty(),
                "ADE_PROVIDER_CA_FILE não contém certificados"
            );
            for certificate in certificates {
                http = http.add_root_certificate(certificate);
            }
        }
        let http = http.build()?;
        let url = format!("{}/chat/completions", provider.url.trim_end_matches('/'));
        let key = if !provider.credential.is_empty() {
            let p = provider.clone();
            Some(
                tokio::task::spawn_blocking(move || -> Result<String> {
                    crate::api::secret_key(&p.credential, &p.url)?
                        .get_password()
                        .map_err(crate::api::credential_error)
                })
                .await??,
            )
        } else {
            None
        };
        let mut tools = Tools::load(self).await?;
        let (prompt, first_transfer) = self.reviewed_prompt().await?;
        let content = match self.web_image()? {
            Some(url) => {
                json!([{"type":"text","text":prompt},{"type":"image_url","image_url":{"url":url}}])
            }
            None => json!(prompt),
        };
        let mut messages = vec![json!({"role":"user","content":content})];
        let prices = provider.input_price.zip(provider.output_price);
        let mut cost = prices.map(|_| 0.0);
        let mut tokens = Some(0u64);
        let mut retries = 0;
        for turn in 1..=agent.turns {
            for text in self.redirects_for_turn() {
                messages.push(json!({"role":"user","content":text}));
            }
            let mut body = json!({"model":agent.model,"stream":true,"messages":messages,"max_tokens":agent.max_tokens,"stream_options":{"include_usage":true}});
            if !tools.definitions.is_empty() {
                body["tools"] = json!(&tools.definitions);
            }
            let serialized = serde_json::to_vec(&body)?;
            ensure!(
                serialized.len() < 8 * 1024 * 1024,
                "Janela de contexto maior que 8 MiB"
            );
            let estimate = prices.map(|(a, b)| {
                (serialized.len() as f64 * a + agent.max_tokens as f64 * b) / 1_000_000.0
            });
            if let (Some(budget), Some(spent), Some(upper)) = (agent.max_cost, cost, estimate) {
                ensure!(
                    spent + upper <= budget,
                    "Orçamento insuficiente para reservar o próximo turno"
                );
            }
            self.event("turn",json!({"turn":turn,"operation":uid(),"model":agent.model,"requestHash":sha(&serialized),"estimatedMaxCost":estimate}))?;
            let mut request = http
                .post(&url)
                .header(reqwest::header::CONTENT_TYPE, "application/json")
                .body(serialized);
            if let Some(token) = &key {
                request = request.bearer_auth(token);
            }
            if self.input.agent.max_cost.is_some() {
                self.update(|run| run.usage_unconfirmed = true)?;
            }
            let mut first_response = turn == 1;
            let response = loop {
                if !first_response
                    && (self.transfer.is_some() || self.input.request.web_evidence.is_some())
                {
                    self.reviewed_prompt().await?;
                }
                let response = match request
                    .try_clone()
                    .context("Requisição de modelo não reproduzível")?
                    .send()
                    .await
                {
                    Ok(response) => response,
                    Err(_) => {
                        self.event("providerFailure", json!({"category":"network","turn":turn}))?;
                        bail!(
                            "Falha de rede ao consultar o provedor. Confira o resultado antes de repetir."
                        );
                    }
                };
                if first_response {
                    self.record_transfer(first_transfer.clone())?;
                    first_response = false;
                }
                if response.status() != reqwest::StatusCode::TOO_MANY_REQUESTS
                    || retries >= self.rate_limit_retries
                {
                    break response;
                }
                let retry_after = match response.headers().get(reqwest::header::RETRY_AFTER) {
                    Some(value) => match value
                        .to_str()
                        .ok()
                        .and_then(|value| value.parse::<u64>().ok())
                    {
                        Some(seconds) => seconds,
                        None => break response,
                    },
                    None => 0,
                };
                let delay = retry_after.max(1 << retries);
                retries += 1;
                self.event(
                    "retry",
                    json!({"turn":turn,"httpStatus":429,"retry":retries,"delaySeconds":delay}),
                )?;
                tokio::time::sleep(std::time::Duration::from_secs(
                    delay.min(self.input.agent.timeout),
                ))
                .await;
            };
            if response.status().is_success() {
                self.redirects_delivered(turn)?;
            }
            let response = self.completion(response).await?;
            match response.usage {
                Some((input, output)) => {
                    tokens = tokens.map(|t| t.saturating_add(input).saturating_add(output));
                    cost = cost.zip(prices).map(|(spent, (a, b))| {
                        spent + (input as f64 * a + output as f64 * b) / 1_000_000.0
                    });
                }
                None => {
                    tokens = None;
                    cost = None;
                }
            }
            self.usage(tokens, cost)?;
            if let Some(budget) = agent.max_cost {
                ensure!(
                    cost.is_some_and(|c| c <= budget),
                    "Custo excedido ou uso não informado. Execução interrompida."
                );
            }
            if response.calls.is_empty() {
                if turn == agent.turns || !self.continue_for_redirects() {
                    return Ok(response.text);
                }
                messages.push(json!({"role":"assistant","content":response.text}));
                continue;
            }
            let calls:Vec<_>=response.calls.values().map(|c|json!({"id":c.id,"type":"function","function":{"name":c.name,"arguments":c.args}})).collect();
            messages.push(json!({"role":"assistant","content":response.text,"tool_calls":calls}));
            for call in response.calls.values() {
                ensure!(
                    !call.id.is_empty() && !call.name.is_empty(),
                    "Chamada incompleta"
                );
                let args: Value = serde_json::from_str(&call.args)?;
                self.tool_event(
                    json!({"id":call.id,"name":call.name,"path":args["path"],"input":clip(&call.args,4096)}),
                )?;
                let value = match tools.call(self, &call.name, args).await {
                    Ok(v) => clip(&v.to_string(), 65536),
                    Err(e) => json!({"error":format!("{e:#}")}).to_string(),
                };
                self.event(
                    "toolResult",
                    json!({"id":call.id,"name":call.name,"result":clip(&value,4096)}),
                )?;
                messages.push(json!({"role":"tool","tool_call_id":call.id,"content":value}));
            }
        }
        bail!("Limite de {} turnos alcançado", agent.turns)
    }
}
