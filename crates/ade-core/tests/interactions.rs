//! Pedidos que dependem do usuário, de ponta a ponta, com um `codex app-server`
//! falso: o agente pede, a conversa fica pendente e a resposta chega ao agente.
#![cfg(unix)]
use ade_core::{Core, Mode, Request};
use anyhow::Result;
use serde_json::{Value, json};
use std::{fs, os::unix::fs::PermissionsExt, sync::Once, time::Duration};

static PATH: Once = Once::new();

/// Coloca um `codex` e um `claude` falsos à frente do PATH deste binário de testes.
fn fake_cli() {
    PATH.call_once(|| {
        let dir = std::env::temp_dir().join(format!("ade-fake-codex-{}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        for (name, fixture) in [("codex", "codex-app-server"), ("claude", "claude-stream")] {
            let script = dir.join(name);
            fs::write(
                &script,
                format!(
                    "#!/bin/sh\nexec node {}/../../tests/fixtures/{fixture}.mjs \"$@\"\n",
                    env!("CARGO_MANIFEST_DIR")
                ),
            )
            .unwrap();
            fs::set_permissions(&script, fs::Permissions::from_mode(0o755)).unwrap();
        }
        let path = std::env::var_os("PATH").unwrap_or_default();
        let mut paths = vec![dir];
        paths.extend(std::env::split_paths(&path));
        // SAFETY: executado uma única vez, antes de qualquer processo filho.
        unsafe { std::env::set_var("PATH", std::env::join_paths(paths).unwrap()) };
    });
}

struct Setup {
    _tmp: tempfile::TempDir,
    core: Core,
    workspace: String,
    runtime: String,
}
impl Setup {
    async fn new(interaction_timeout: u64) -> Result<Self> {
        Self::with("codex", interaction_timeout).await
    }
    async fn with(runtime: &str, interaction_timeout: u64) -> Result<Self> {
        fake_cli();
        let tmp = tempfile::tempdir()?;
        let root = tmp.path().join("app");
        fs::create_dir(&root)?;
        fs::write(root.join("app.txt"), "um\n")?;
        let core = Core::silent(&tmp.path().join("data"))?;
        let w = core.dispatch("open", json!({"roots":[root]})).await?;
        let ws = w["id"].as_str().unwrap().to_string();
        core.dispatch("trust", json!({"workspace":ws,"trusted":true}))
            .await?;
        let config = json!({"agents":[{"id":"agent","name":"Agente","runtime":runtime,
            "interactionTimeout":interaction_timeout}]});
        core.dispatch("saveConfig", json!({"workspace":ws,"config":config}))
            .await?;
        Ok(Self {
            _tmp: tmp,
            core,
            workspace: ws,
            runtime: runtime.into(),
        })
    }
    fn start(&self, prompt: &str) -> Result<String> {
        Ok(self
            .core
            .start(Request {
                workspace: self.workspace.clone(),
                agent: "agent".into(),
                runtime: self.runtime.clone(),
                prompt: prompt.into(),
                mode: Mode::Isolated,
                ..Request::default()
            })?
            .id)
    }
    async fn events(&self, id: &str) -> Result<Vec<Value>> {
        Ok(self
            .core
            .dispatch("events", json!({"id":id}))
            .await?
            .as_array()
            .cloned()
            .unwrap_or_default())
    }
    /// Espera o pedido pendente e o devolve.
    async fn pending(&self, id: &str) -> Result<Value> {
        tokio::time::timeout(Duration::from_secs(10), async {
            loop {
                let events = self.events(id).await.unwrap();
                if let Some(e) = events.iter().find(|e| e["kind"] == "permission") {
                    return e["data"].clone();
                }
                if !self.core.run(id).unwrap().active() {
                    panic!("terminou sem pedir: {events:?} {:?}", self.core.run(id));
                }
                tokio::time::sleep(Duration::from_millis(20)).await;
            }
        })
        .await
        .map_err(Into::into)
    }
    async fn finish(&self, id: &str) -> Result<String> {
        let run = tokio::time::timeout(Duration::from_secs(15), self.core.wait(id)).await??;
        assert_eq!(run.status, "completed", "{:?}", run.error);
        self.core.result(id)
    }
    async fn decision(&self, id: &str) -> Result<Value> {
        Ok(self
            .events(id)
            .await?
            .into_iter()
            .find(|e| e["kind"] == "decision")
            .map(|e| e["data"].clone())
            .expect("decisão registrada"))
    }
}

#[tokio::test]
async fn command_approval_in_conversation_runs_the_action() -> Result<()> {
    let s = Setup::new(300).await?;
    let id = s.start("criar issue: comando")?;
    let ask = s.pending(&id).await?;
    assert_eq!(ask["kind"], "approval");
    assert_eq!(ask["state"], "pending");
    assert_eq!(ask["request"]["command"], "gh issue create");
    assert_eq!(s.core.run(&id)?.status, "waiting");
    s.core
        .dispatch("respond", json!({"id":ask["id"],"allow":true}))
        .await?;
    assert!(s.finish(&id).await?.starts_with("decisao:accept"));
    assert_eq!(s.decision(&id).await?["state"], "approved");
    Ok(())
}

#[tokio::test]
async fn denied_command_reaches_the_agent_as_decline() -> Result<()> {
    let s = Setup::new(300).await?;
    let id = s.start("criar issue: comando")?;
    let ask = s.pending(&id).await?;
    s.core
        .dispatch("respond", json!({"id":ask["id"],"allow":false}))
        .await?;
    assert!(s.finish(&id).await?.starts_with("decisao:decline"));
    assert_eq!(s.decision(&id).await?["state"], "denied");
    Ok(())
}

#[tokio::test]
async fn unanswered_request_expires_visibly_and_tells_the_agent() -> Result<()> {
    let s = Setup::new(1).await?;
    let id = s.start("criar issue: comando")?;
    s.pending(&id).await?;
    let answer = s.finish(&id).await?;
    assert!(answer.starts_with("decisao:decline"), "{answer}");
    assert!(answer.contains("expirou"), "o agente deve saber: {answer}");
    let decision = s.decision(&id).await?;
    assert_eq!(decision["state"], "expired");
    assert_eq!(decision["allow"], false);
    Ok(())
}

#[tokio::test]
async fn question_answer_goes_back_without_being_logged() -> Result<()> {
    let s = Setup::new(300).await?;
    let id = s.start("perguntar: pergunta")?;
    let ask = s.pending(&id).await?;
    assert_eq!(ask["kind"], "question");
    assert_eq!(ask["request"]["questions"][0]["id"], "q1");
    s.core
        .dispatch(
            "respond",
            json!({"id":ask["id"],"answer":{"q1":"segredo-do-usuario"}}),
        )
        .await?;
    assert_eq!(s.finish(&id).await?, "resposta:segredo-do-usuario");
    let decision = s.decision(&id).await?;
    assert_eq!(decision["state"], "answered");
    assert_eq!(decision["fields"], json!(["q1"]));
    assert!(!decision.to_string().contains("segredo-do-usuario"));
    Ok(())
}

#[tokio::test]
async fn connector_confirmation_and_external_authorization() -> Result<()> {
    let s = Setup::new(300).await?;
    let id = s.start("conector github: conector")?;
    let ask = s.pending(&id).await?;
    assert_eq!(ask["kind"], "elicitation");
    s.core
        .dispatch("respond", json!({"id":ask["id"],"allow":true}))
        .await?;
    assert!(s.finish(&id).await?.starts_with("acao:accept conteudo:{}"));

    let id = s.start("entrar: autorizar")?;
    let ask = s.pending(&id).await?;
    assert_eq!(ask["kind"], "authorization");
    assert_eq!(ask["request"]["url"], "https://example.invalid/auth");
    s.core
        .dispatch("respond", json!({"id":ask["id"],"allow":false}))
        .await?;
    assert!(s.finish(&id).await?.starts_with("acao:decline"));
    Ok(())
}

#[tokio::test]
async fn unsupported_request_is_reported_instead_of_hanging() -> Result<()> {
    let s = Setup::new(300).await?;
    let id = s.start("algo: dinamica")?;
    let answer = s.finish(&id).await?;
    assert!(answer.contains("sem suporte na ADE"), "{answer}");
    let events = s.events(&id).await?;
    assert!(events.iter().any(|e| e["kind"] == "interactionError"));
    Ok(())
}

#[tokio::test]
async fn cancelling_while_waiting_closes_the_request() -> Result<()> {
    let s = Setup::new(300).await?;
    let id = s.start("criar issue: comando")?;
    s.pending(&id).await?;
    s.core.cancel(&id)?;
    let run = tokio::time::timeout(Duration::from_secs(10), s.core.wait(&id)).await??;
    assert_ne!(run.status, "completed");
    // O registro do cancelamento acontece logo após o fim da execução.
    let decision = tokio::time::timeout(Duration::from_secs(5), async {
        loop {
            if let Some(e) = s
                .events(&id)
                .await
                .unwrap()
                .iter()
                .find(|e| e["kind"] == "decision")
            {
                return e["data"].clone();
            }
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    })
    .await?;
    assert_eq!(decision["state"], "cancelled");
    Ok(())
}

#[tokio::test]
async fn claude_tool_permission_and_question_use_the_same_contract() -> Result<()> {
    let s = Setup::with("claude", 300).await?;
    let id = s.start("criar issue")?;
    let ask = s.pending(&id).await?;
    assert_eq!(ask["kind"], "approval");
    assert_eq!(ask["request"]["tool"], "Bash");
    s.core
        .dispatch("respond", json!({"id":ask["id"],"allow":true}))
        .await?;
    assert_eq!(s.finish(&id).await?, "comando executado");

    let id = s.start("pergunta")?;
    let ask = s.pending(&id).await?;
    assert_eq!(ask["kind"], "question");
    s.core
        .dispatch("respond", json!({"id":ask["id"],"answer":{"q0":"Azul"}}))
        .await?;
    assert_eq!(s.finish(&id).await?, "resposta:Azul");
    Ok(())
}

#[tokio::test]
async fn claude_refusal_and_expiry_tell_the_agent_why() -> Result<()> {
    let s = Setup::with("claude", 300).await?;
    let id = s.start("criar issue")?;
    let ask = s.pending(&id).await?;
    s.core
        .dispatch("respond", json!({"id":ask["id"],"allow":false}))
        .await?;
    let answer = s.finish(&id).await?;
    assert!(
        answer.starts_with("negado:") && answer.contains("recusou"),
        "{answer}"
    );

    let s = Setup::with("claude", 1).await?;
    let id = s.start("criar issue")?;
    s.pending(&id).await?;
    let answer = s.finish(&id).await?;
    assert!(answer.contains("expirou"), "{answer}");
    assert_eq!(s.decision(&id).await?["state"], "expired");
    Ok(())
}

#[tokio::test]
async fn codex_session_approval_is_offered_and_sent_natively() -> Result<()> {
    let s = Setup::new(300).await?;
    let id = s.start("criar issue: comando")?;
    let ask = s.pending(&id).await?;
    assert_eq!(ask["options"][0]["id"], "session");
    s.core
        .dispatch(
            "respond",
            json!({"id":ask["id"],"allow":true,"scope":"session"}),
        )
        .await?;
    assert!(s.finish(&id).await?.starts_with("decisao:acceptForSession"));
    let decision = s.decision(&id).await?;
    assert_eq!(decision["state"], "approved");
    assert_eq!(decision["scope"], "session");
    Ok(())
}

#[tokio::test]
async fn claude_session_approval_and_multiple_choice() -> Result<()> {
    let s = Setup::with("claude", 300).await?;
    let id = s.start("criar issue")?;
    let ask = s.pending(&id).await?;
    assert_eq!(ask["options"][0]["id"], "session");
    s.core
        .dispatch(
            "respond",
            json!({"id":ask["id"],"allow":true,"scope":"session"}),
        )
        .await?;
    // A regra vale só para a sessão, nunca para o arquivo de configuração.
    assert_eq!(s.finish(&id).await?, "comando executado sessao:session");

    let id = s.start("multipla")?;
    let ask = s.pending(&id).await?;
    assert_eq!(ask["request"]["questions"][0]["multiSelect"], true);
    s.core
        .dispatch(
            "respond",
            json!({"id":ask["id"],"answer":{"q0":["Azul","Verde"]}}),
        )
        .await?;
    assert_eq!(s.finish(&id).await?, "resposta:Azul, Verde");
    Ok(())
}
