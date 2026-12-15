//! Pedidos de interação humana, independentes do provedor.
//!
//! Cada adaptador (ADE, ACP, Codex…) traduz o evento nativo para um
//! [`Interaction`], espera a [`Reply`] do usuário e a traduz de volta ao
//! protocolo nativo. O pedido vive como evento `permission` (persistido) e o
//! desfecho como evento `decision`, com o estado final do pedido:
//! `approved`, `denied`, `answered`, `expired` ou `cancelled`.
use crate::{jobs::Job, *};
use anyhow::{bail, ensure};
use std::time::Duration;

/// Natureza do pedido. O contrato de resposta de cada tipo é:
/// - `Approval`: `Allow`/`Deny`.
/// - `Question`: `Answer({id: texto})` ou `Deny`.
/// - `Elicitation`: `Answer(conteúdo estruturado)` ou `Deny`.
/// - `Authorization`: `Allow` (feito) ou `Deny` (desistiu).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Kind {
    Approval,
    Question,
    Elicitation,
    Authorization,
}
impl Kind {
    fn as_str(self) -> &'static str {
        match self {
            Kind::Approval => "approval",
            Kind::Question => "question",
            Kind::Elicitation => "elicitation",
            Kind::Authorization => "authorization",
        }
    }
}

pub(crate) struct Interaction {
    pub kind: Kind,
    pub title: String,
    /// Dados mostrados ao usuário (comando, diff, perguntas, esquema, URL…).
    pub payload: Value,
    /// Opções de escolha para a interface, quando o provedor as oferece.
    pub options: Vec<Value>,
}
impl Interaction {
    pub fn new(kind: Kind, title: &str, payload: Value) -> Self {
        Self {
            kind,
            title: title.into(),
            payload,
            options: vec![],
        }
    }
    /// Oferece "permitir nesta sessão" quando o provedor sabe lembrar a decisão.
    pub fn session(mut self, offered: bool) -> Self {
        if offered {
            self.options
                .push(json!({"id":"session","label":"Permitir nesta sessão"}));
        }
        self
    }
}

/// Resposta já normalizada. `Expired` e `Cancelled` nunca vêm do usuário.
#[derive(Clone, Debug, PartialEq)]
pub enum Reply {
    Allow,
    /// Permite e lembra a decisão até o fim da sessão do agente.
    AllowSession,
    Deny,
    Answer(Value),
    Expired,
    Cancelled,
}
impl Reply {
    pub fn allowed(&self) -> bool {
        matches!(self, Reply::Allow | Reply::AllowSession | Reply::Answer(_))
    }
    pub fn state(&self) -> &'static str {
        match self {
            Reply::Allow | Reply::AllowSession => "approved",
            Reply::Deny => "denied",
            Reply::Answer(_) => "answered",
            Reply::Expired => "expired",
            Reply::Cancelled => "cancelled",
        }
    }
    /// Motivo legível para repassar ao agente quando não houve autorização.
    pub fn refusal(&self) -> &'static str {
        match self {
            Reply::Expired => "O usuário não respondeu a tempo; o pedido expirou",
            Reply::Cancelled => "A execução foi cancelada antes da resposta",
            _ => "O usuário recusou o pedido",
        }
    }
}

impl Core {
    /// Entrega a resposta do usuário ao pedido pendente.
    pub fn respond(&self, id: &str, reply: Reply) -> Result<()> {
        let (run, tx) = {
            let mut approvals = lock(&self.0.approvals);
            let (run, _) = approvals.get(id).context(
                "Pedido já resolvido ou indisponível nesta instância. Use a janela ou CLI que iniciou a tentativa.",
            )?;
            ensure!(
                lock(&self.0.jobs)
                    .get(run)
                    .is_some_and(|token| !token.is_cancelled()),
                "A tentativa está sendo encerrada"
            );
            if reply.allowed() {
                let attempt = self.run(run)?;
                self.require_epoch(&attempt.workspace, self.input(run)?.trust_epoch)?;
            }
            approvals.remove(id).unwrap()
        };
        let mut data = json!({"id":id,"allow":reply.allowed(),"state":reply.state()});
        if reply == Reply::AllowSession {
            data["scope"] = json!("session");
        }
        // Só os campos respondidos vão para o registro: o valor pode ser um
        // segredo e já segue ao agente pelo protocolo nativo.
        if let Reply::Answer(Value::Object(answer)) = &reply {
            data["fields"] = json!(answer.keys().collect::<Vec<_>>());
        }
        self.event(&run, "decision", data)?;
        tx.send(reply)
            .map_err(|_| anyhow::anyhow!("Pedido encerrado"))
    }
    pub fn approve(&self, id: &str, allow: bool) -> Result<()> {
        self.respond(id, if allow { Reply::Allow } else { Reply::Deny })
    }
}

impl Job {
    /// Publica o pedido, deixa a execução em `waiting` e espera a resposta.
    /// Nada é aprovado sozinho: sem resposta o pedido expira e conta como
    /// recusa, sempre registrado no log da execução.
    pub(crate) async fn interact(&self, request: Interaction) -> Result<Reply> {
        let id = uid();
        let limit = self.input.agent.interaction_timeout;
        let (tx, rx) = oneshot::channel();
        lock(&self.core.0.approvals).insert(id.clone(), (self.id.clone(), tx));
        self.update(|r| r.status = "waiting".into())?;
        self.event(
            "permission",
            json!({"id":id,"title":request.title,"request":request.payload,
                "kind":request.kind.as_str(),"options":request.options,
                "state":"pending","expires":now()+(limit as i64)*1000,"ownerPid":std::process::id()}),
        )?;
        let reply = tokio::select! {
            biased;
            _ = self.cancel.cancelled() => Reply::Cancelled,
            answer = tokio::time::timeout(Duration::from_secs(limit), rx) => match answer {
                Ok(Ok(reply)) => reply,
                // O remetente foi descartado sem resposta (ex.: encerramento).
                Ok(Err(_)) => Reply::Cancelled,
                Err(_) => Reply::Expired,
            },
        };
        // `respond` já registrou a decisão do usuário; os demais desfechos
        // (expiração e cancelamento) são registrados aqui.
        if lock(&self.core.0.approvals).remove(&id).is_some() {
            self.event(
                "decision",
                json!({"id":id,"allow":false,"state":reply.state(),"reason":reply.refusal()}),
            )?;
        }
        if reply.allowed() {
            self.core
                .require_epoch(&self.input.request.workspace, self.input.trust_epoch)?;
        }
        self.update(|r| r.status = "running".into())?;
        Ok(reply)
    }
    /// Atalho para quem só precisa de sim ou não.
    pub async fn permission(&self, title: &str, data: Value) -> Result<bool> {
        Ok(self
            .interact(Interaction::new(Kind::Approval, title, data))
            .await?
            .allowed())
    }
    /// Como `permission`, mas devolve erro com o motivo real da recusa.
    pub(crate) async fn require(&self, title: &str, data: Value) -> Result<()> {
        let reply = self
            .interact(Interaction::new(Kind::Approval, title, data))
            .await?;
        if !reply.allowed() {
            bail!("{}", reply.refusal());
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_outcome_has_one_state_and_only_user_answers_allow() {
        let cases = [
            (Reply::Allow, "approved", true),
            (Reply::AllowSession, "approved", true),
            (Reply::Answer(json!({"q":"x"})), "answered", true),
            (Reply::Deny, "denied", false),
            (Reply::Expired, "expired", false),
            (Reply::Cancelled, "cancelled", false),
        ];
        for (reply, state, allowed) in cases {
            assert_eq!(reply.state(), state);
            assert_eq!(reply.allowed(), allowed, "{state}");
        }
    }

    #[test]
    fn refusal_tells_the_real_cause() {
        assert!(Reply::Expired.refusal().contains("expirou"));
        assert!(Reply::Cancelled.refusal().contains("cancelada"));
        assert!(Reply::Deny.refusal().contains("recusou"));
    }
}
