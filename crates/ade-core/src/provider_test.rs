use crate::api::{opt_str, string};
use crate::*;
use anyhow::ensure;
use std::time::{Duration, Instant};

/// Sends a one-token request to a saved provider. Only a fixed message and a category leave this
/// function: the response body and the key never do.
impl Core {
    pub(super) async fn provider_test(&self, v: &Value) -> Result<Value> {
        let ws = string(v, "workspace");
        self.0.db.workspace(ws)?;
        let provider = self
            .0
            .db
            .config(ws)?
            .providers
            .into_iter()
            .find(|p| p.id == string(v, "id"))
            .context("Provedor não encontrado")?;
        let model = string(v, "model").trim().to_string();
        ensure!(!model.is_empty(), "Informe um modelo para o teste");
        let typed = opt_str(v, "value")?
            .filter(|s| !s.is_empty())
            .map(String::from);
        let key = match typed {
            Some(key) => Some(key),
            None if !provider.credential.is_empty() => {
                let p = provider.clone();
                let stored = tokio::task::spawn_blocking(move || -> Result<String> {
                    Ok(api::secret_key(&p.credential, &p.url)?.get_password()?)
                })
                .await?
                .ok();
                if stored.is_none() {
                    return Ok(outcome(
                        false,
                        "key",
                        None,
                        "Sem chave no cofre do sistema.",
                        0,
                    ));
                }
                stored
            }
            None => None,
        };
        let http = reqwest::Client::builder()
            .redirect(reqwest::redirect::Policy::none())
            .timeout(Duration::from_secs(15))
            .build()?;
        let mut request = http
            .post(format!(
                "{}/chat/completions",
                provider.url.trim_end_matches('/')
            ))
            .json(&json!({"model":model,"stream":false,"max_tokens":1,
                "messages":[{"role":"user","content":"ping"}]}));
        if let Some(key) = &key {
            request = request.bearer_auth(key);
        }
        let started = Instant::now();
        let sent = request.send().await;
        let ms = started.elapsed().as_millis() as u64;
        Ok(match sent {
            Err(e) if e.is_timeout() => outcome(
                false,
                "timeout",
                None,
                "O provedor não respondeu em 15 segundos.",
                ms,
            ),
            Err(_) => outcome(
                false,
                "network",
                None,
                "Não foi possível conectar ao endereço informado.",
                ms,
            ),
            Ok(r) => {
                let status = r.status().as_u16();
                let (ok, kind, text) = match status {
                    200..=299 => (true, "ok", "Conexão e modelo funcionando."),
                    401 | 403 => (false, "key", "O provedor recusou a chave."),
                    404 => (false, "model", "Endereço ou modelo não encontrado."),
                    400 | 422 => (
                        false,
                        "model",
                        "O provedor recusou o modelo ou a requisição.",
                    ),
                    429 => (false, "limit", "Limite de uso do provedor atingido."),
                    _ => (false, "other", "O provedor respondeu com erro."),
                };
                outcome(ok, kind, Some(status), text, ms)
            }
        })
    }
}

fn outcome(ok: bool, kind: &str, status: Option<u16>, message: &str, ms: u64) -> Value {
    json!({"ok":ok,"kind":kind,"status":status,"message":message,"ms":ms})
}
