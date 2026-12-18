#![cfg(unix)]
use ade_core::{Core, Mode, Request, Run};
use anyhow::{Context, Result, ensure};
use serde_json::{Value, json};
use std::{
    fs,
    path::Path,
    process::Command,
    sync::{Arc, Mutex},
    time::Duration,
};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::TcpListener,
};

fn git(root: &Path, args: &[&str]) -> Result<String> {
    let out = Command::new("git")
        .current_dir(root)
        .args([
            "-c",
            "user.name=Teste",
            "-c",
            "user.email=t@example.invalid",
            "-c",
            "core.hooksPath=/dev/null",
            "-c",
            "commit.gpgSign=false",
        ])
        .args(args)
        .output()?;
    ensure!(
        out.status.success(),
        "git: {}",
        String::from_utf8_lossy(&out.stderr)
    );
    Ok(String::from_utf8(out.stdout)?)
}

async fn wait_run(core: &Core, id: &str) -> Result<Run> {
    tokio::time::timeout(Duration::from_secs(15), core.wait(id)).await?
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum ProviderBehavior {
    Fail500,
    Slow,
    Success,
}

async fn spawn_review_provider(
    recorded: Arc<Mutex<Vec<Value>>>,
    behavior: Arc<Mutex<ProviderBehavior>>,
) -> Result<(String, tokio::task::JoinHandle<()>)> {
    let listener = TcpListener::bind("127.0.0.1:0").await?;
    let addr = listener.local_addr()?;
    let handle = tokio::spawn(async move {
        let mut success_step = 0usize;
        while let Ok((mut socket, _)) = listener.accept().await {
            let mut buf = Vec::new();
            let mut header_end = None;
            let mut tmp = [0u8; 4096];
            while let Ok(n) = socket.read(&mut tmp).await {
                if n == 0 {
                    break;
                }
                buf.extend_from_slice(&tmp[..n]);
                if let Some(pos) = buf.windows(4).position(|w| w == b"\r\n\r\n") {
                    header_end = Some(pos + 4);
                    break;
                }
            }
            let Some(hend) = header_end else {
                continue;
            };
            let headers = String::from_utf8_lossy(&buf[..hend]);
            let content_len = headers
                .lines()
                .find_map(|l| {
                    let (k, v) = l.split_once(':')?;
                    k.eq_ignore_ascii_case("content-length")
                        .then(|| v.trim().parse::<usize>().ok())
                        .flatten()
                })
                .unwrap_or(0);
            while buf.len() < hend + content_len {
                let Ok(n) = socket.read(&mut tmp).await else {
                    break;
                };
                if n == 0 {
                    break;
                }
                buf.extend_from_slice(&tmp[..n]);
            }
            let body: Value = serde_json::from_slice(&buf[hend..hend + content_len]).unwrap();
            recorded.lock().unwrap().push(body.clone());

            let current_behavior = *behavior.lock().unwrap();
            if current_behavior == ProviderBehavior::Fail500 {
                let msg = b"{\"error\":{\"message\":\"Falha simulada HTTP 500\"}}";
                let resp = format!(
                    "HTTP/1.1 500 Internal Server Error\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                    msg.len()
                );
                let _ = socket.write_all(resp.as_bytes()).await;
                let _ = socket.write_all(msg).await;
                continue;
            }
            if current_behavior == ProviderBehavior::Slow {
                tokio::time::sleep(Duration::from_secs(2)).await;
                let payload = serde_json::to_vec(&json!({
                    "choices": [{"finish_reason": "stop", "message": {"content": "Atrasado"}}],
                    "usage": {"prompt_tokens": 5, "completion_tokens": 2}
                }))
                .unwrap();
                let resp = format!(
                    "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                    payload.len()
                );
                let _ = socket.write_all(resp.as_bytes()).await;
                let _ = socket.write_all(&payload).await;
                continue;
            }

            let messages = body["messages"].as_array().cloned().unwrap_or_default();
            let reply = if success_step == 0 {
                success_step += 1;
                json!({
                    "choices": [{
                        "finish_reason": "tool_calls",
                        "message": {
                            "content": "",
                            "tool_calls": [{
                                "id": "call_read_limite",
                                "type": "function",
                                "function": {
                                    "name": "read_file",
                                    "arguments": "{\"path\":\"src/limite.mjs\"}"
                                }
                            }]
                        }
                    }],
                    "usage": {"prompt_tokens": 20, "completion_tokens": 10}
                })
            } else if success_step == 1 {
                success_step += 1;
                let read_msg = messages
                    .iter()
                    .find(|m| m["role"] == "tool" && m["tool_call_id"] == "call_read_limite")
                    .and_then(|m| m["content"].as_str())
                    .unwrap_or("{}");
                let parsed: Value = serde_json::from_str(read_msg).unwrap_or_default();
                let hash = parsed["hash"].as_str().unwrap_or_default().to_string();
                let content = "export function validarAltitude(valor) {\n  return Number.isFinite(valor) && valor >= 0;\n}\n";
                json!({
                    "choices": [{
                        "finish_reason": "tool_calls",
                        "message": {
                            "content": "",
                            "tool_calls": [{
                                "id": "call_write_limite",
                                "type": "function",
                                "function": {
                                    "name": "write_file",
                                    "arguments": serde_json::to_string(&json!({
                                        "path": "src/limite.mjs",
                                        "content": content,
                                        "hash": hash,
                                    })).unwrap()
                                }
                            }]
                        }
                    }],
                    "usage": {"prompt_tokens": 25, "completion_tokens": 12}
                })
            } else {
                json!({
                    "choices": [{
                        "finish_reason": "stop",
                        "message": {
                            "content": "Ajustes REV621 e REV622 aplicados em src/limite.mjs."
                        }
                    }],
                    "usage": {"prompt_tokens": 30, "completion_tokens": 12}
                })
            };
            let payload = serde_json::to_vec(&reply).unwrap();
            let resp = format!(
                "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                payload.len()
            );
            let _ = socket.write_all(resp.as_bytes()).await;
            let _ = socket.write_all(&payload).await;
        }
    });
    Ok((format!("http://{addr}"), handle))
}

#[tokio::test]
async fn review_adjustments_capture_fail_cancel_repeat_and_separate_delivery_from_resolution()
-> Result<()> {
    let tmp = tempfile::tempdir()?;
    let home = tmp.path().join("data");
    let root = tmp.path().join("orbita");
    fs::create_dir_all(root.join("src"))?;
    fs::write(root.join("src/orbita.mjs"), "export const BASE = 1;\n")?;
    git(&root, &["init", "-q"])?;
    git(&root, &["add", "."])?;
    git(&root, &["commit", "-qm", "base"])?;

    let recorded = Arc::new(Mutex::new(Vec::new()));
    let behavior = Arc::new(Mutex::new(ProviderBehavior::Fail500));
    let (provider_url, server_handle) =
        spawn_review_provider(recorded.clone(), behavior.clone()).await?;

    let core = Core::silent(&home)?;
    let ws = core.dispatch("open", json!({"roots": [root]})).await?["id"]
        .as_str()
        .unwrap()
        .to_string();
    core.dispatch("trust", json!({"workspace": ws, "trusted": true}))
        .await?;

    let cfg = json!({
        "providers": [{
            "id": "sim-http",
            "name": "Simulador HTTP",
            "url": provider_url,
            "credential": "",
            "models": ["sim-1"],
            "inputPrice": 0.0,
            "outputPrice": 0.0
        }],
        "adapters": [{
            "id": "prop1",
            "name": "Proposta 1",
            "kind": "cli",
            "command": [
                "node",
                "-e",
                r"const fs=require('fs'); fs.mkdirSync('src',{recursive:true}); fs.writeFileSync('src/limite.mjs','export function limite(v) {\n  return v > 0;\n}\n'); console.log('Proposta 1 pronta');"
            ]
        }],
        "agents": [{
            "id": "luna",
            "name": "Luna",
            "runtime": "builtin",
            "provider": "sim-http",
            "model": "sim-1",
            "tools": ["read", "write", "search"]
        }]
    });
    core.dispatch("saveConfig", json!({"workspace": ws, "config": cfg}))
        .await?;

    let prop1 = core.start(Request {
        workspace: ws.clone(),
        runtime: "prop1".into(),
        prompt: "Criar src/limite.mjs".into(),
        mode: Mode::Isolated,
        ..Request::default()
    })?;
    let prop1 = wait_run(&core, &prop1.id).await?;
    assert_eq!(prop1.status, "completed");
    assert!(!root.join("src/limite.mjs").exists());

    let diff1 = core
        .dispatch("diff", json!({"id": prop1.id, "path": "src/limite.mjs"}))
        .await?;
    let v1 = diff1["version"].as_str().unwrap().to_string();
    assert_eq!(diff1["after"].as_str().unwrap().lines().count(), 3);
    let proposal_version = core
        .dispatch("proposalCheck", json!({"workspace": ws, "id": prop1.id}))
        .await?["version"]
        .as_str()
        .context("versão da proposta ausente")?
        .to_string();

    let after_c1 = core
        .dispatch(
            "comment",
            json!({
                "id": prop1.id,
                "path": "src/limite.mjs",
                "version": v1,
                "scope": "line",
                "side": "new",
                "line": 1,
                "snippet": "1: export function limite(v) {",
                "text": "REV621 Renomear limite para validarAltitude"
            }),
        )
        .await?;
    let rev621 = after_c1.as_array().unwrap()[0]["id"]
        .as_str()
        .unwrap()
        .to_string();

    let after_c2 = core
        .dispatch(
            "comment",
            json!({
                "id": prop1.id,
                "path": "src/limite.mjs",
                "version": v1,
                "scope": "line",
                "side": "new",
                "line": 2,
                "snippet": "2:   return v > 0;",
                "text": "REV622 Validar NaN e infinito e aceitar zero"
            }),
        )
        .await?;
    let rev622 = after_c2.as_array().unwrap()[1]["id"]
        .as_str()
        .unwrap()
        .to_string();

    let after_c3 = core
        .dispatch(
            "comment",
            json!({
                "id": prop1.id,
                "path": "src/limite.mjs",
                "version": v1,
                "scope": "file",
                "text": "NOTA_PRIVADA Conferir estilo depois"
            }),
        )
        .await?;
    let private_id = after_c3.as_array().unwrap()[2]["id"]
        .as_str()
        .unwrap()
        .to_string();

    let make_req = |ids: Vec<String>| Request {
        workspace: ws.clone(),
        root: 0,
        task_id: prop1.task_id.clone(),
        agent: "luna".into(),
        runtime: "builtin".into(),
        provider: "sim-http".into(),
        model: "sim-1".into(),
        mode: Mode::Isolated,
        previous: prop1.id.clone(),
        proposal_from: Some(prop1.id.clone()),
        proposal_version: Some(proposal_version.clone()),
        review_comments: ids,
        prompt: "Aplique os ajustes selecionados.".into(),
        ..Request::default()
    };

    // 1. Simular falha (HTTP 500): comentarios permanecem pending/open
    let failed_run = core.start(make_req(vec![rev621.clone(), rev622.clone()]))?;
    let failed_run = wait_run(&core, &failed_run.id).await?;
    assert_eq!(failed_run.status, "failed");

    let list_after_fail = core
        .dispatch("reviewComments", json!({"id": prop1.id}))
        .await?;
    for c in list_after_fail.as_array().unwrap() {
        assert_eq!(c["delivery"], "pending");
        assert_eq!(c["resolution"], "open");
        assert!(c["sentRunId"].is_null());
    }

    // 2. Simular cancelamento durante execucao + bloqueio de envio simultaneo duplicado
    *behavior.lock().unwrap() = ProviderBehavior::Slow;
    let slow_run = core.start(make_req(vec![rev621.clone(), rev622.clone()]))?;
    // Aguardar o turno iniciar
    for _ in 0..80 {
        let cur = core.run(&slow_run.id)?;
        if cur.status == "running" {
            break;
        }
        tokio::time::sleep(Duration::from_millis(25)).await;
    }
    let in_flight_list = core
        .dispatch("reviewComments", json!({"id": prop1.id}))
        .await?;
    assert_eq!(in_flight_list[0]["inFlightRunId"], slow_run.id);
    assert_eq!(in_flight_list[1]["inFlightRunId"], slow_run.id);
    assert!(in_flight_list[2]["inFlightRunId"].is_null());

    // Tentativa concorrente duplicada deve ser bloqueada
    let dup_err = core.start(make_req(vec![rev621.clone()])).unwrap_err();
    assert!(
        dup_err.to_string().contains("já estão sendo processados"),
        "{dup_err}"
    );

    core.cancel(&slow_run.id)?;
    let cancelled_run = wait_run(&core, &slow_run.id).await?;
    assert_eq!(cancelled_run.status, "cancelled");

    let list_after_cancel = core
        .dispatch("reviewComments", json!({"id": prop1.id}))
        .await?;
    for c in list_after_cancel.as_array().unwrap() {
        assert_eq!(c["delivery"], "pending");
        assert_eq!(c["resolution"], "open");
    }

    // 3. Repetir envio com sucesso: capturar requisicao HTTP e validar nova versao
    recorded.lock().unwrap().clear();
    *behavior.lock().unwrap() = ProviderBehavior::Success;
    let ok_run = core.start(make_req(vec![rev621.clone(), rev622.clone()]))?;
    let ok_run = wait_run(&core, &ok_run.id).await?;
    assert_eq!(ok_run.status, "completed");
    assert_eq!(ok_run.proposal_from.as_deref(), Some(prop1.id.as_str()));

    let reqs = recorded.lock().unwrap().clone();
    assert!(reqs.len() >= 3, "esperava turnos de ferramenta + resposta");
    let prompt_sent = reqs[0]["messages"][0]["content"]
        .as_str()
        .context("prompt ausente")?;
    assert_eq!(prompt_sent.matches("REV621").count(), 1, "{prompt_sent}");
    assert_eq!(prompt_sent.matches("REV622").count(), 1, "{prompt_sent}");
    assert!(
        !prompt_sent.contains("NOTA_PRIVADA"),
        "nota excluida chegou ao provedor: {prompt_sent}"
    );
    assert!(prompt_sent.contains("Arquivo: src/limite.mjs"));
    assert!(prompt_sent.contains(&v1));
    assert!(prompt_sent.contains("Lado: Proposta"));
    assert!(prompt_sent.contains("Linhas: L1"));
    assert!(prompt_sent.contains("Linhas: L2"));
    assert!(prompt_sent.contains("1: export function limite(v) {"));

    // Separacao entre envio e resolucao
    let list_after_ok = core
        .dispatch("reviewComments", json!({"id": prop1.id}))
        .await?;
    let items = list_after_ok.as_array().unwrap();
    let item621 = items.iter().find(|c| c["id"] == rev621).unwrap();
    let item622 = items.iter().find(|c| c["id"] == rev622).unwrap();
    let item_priv = items.iter().find(|c| c["id"] == private_id).unwrap();
    assert_eq!(item621["delivery"], "sent");
    assert_eq!(item621["sentRunId"], ok_run.id);
    assert_eq!(item621["resolution"], "open");
    assert_eq!(item622["delivery"], "sent");
    assert_eq!(item622["sentRunId"], ok_run.id);
    assert_eq!(item622["resolution"], "open");
    assert_eq!(item_priv["delivery"], "pending");
    assert!(item_priv["sentRunId"].is_null());
    assert_eq!(item_priv["resolution"], "open");

    // Nova versao na tentativa filha, pai preservado e original intocado
    let diff2 = core
        .dispatch("diff", json!({"id": ok_run.id, "path": "src/limite.mjs"}))
        .await?;
    let v2 = diff2["version"].as_str().unwrap();
    assert_ne!(v1, v2);
    assert!(diff2["after"].as_str().unwrap().contains("validarAltitude"));
    let diff1_still = core
        .dispatch("diff", json!({"id": prop1.id, "path": "src/limite.mjs"}))
        .await?;
    assert_eq!(diff1_still["version"], v1);
    assert!(!root.join("src/limite.mjs").exists());

    server_handle.abort();
    Ok(())
}

#[tokio::test]
async fn review_adjustments_prevent_duplicates_outdated_resolved_and_support_multifile_cli()
-> Result<()> {
    let tmp = tempfile::tempdir()?;
    let home = tmp.path().join("data");
    let root = tmp.path().join("repo");
    fs::create_dir_all(&root)?;
    fs::write(root.join("a.txt"), "um\ndois\n")?;
    fs::write(root.join("b.txt"), "alpha\nbeta\n")?;
    let captured_stdin = tmp.path().join("cli_stdin.txt");

    let core = Core::silent(&home)?;
    let ws = core.dispatch("open", json!({"roots": [root]})).await?["id"]
        .as_str()
        .unwrap()
        .to_string();
    core.dispatch("trust", json!({"workspace": ws, "trusted": true}))
        .await?;

    let captured_str = captured_stdin.display().to_string();
    let cfg = json!({
        "adapters": [
            {
                "id": "make-prop",
                "name": "Prop",
                "kind": "cli",
                "command": [
                    "sh",
                    "-ec",
                    "cat >/dev/null; printf 'um\\ndois-prop\\n' > a.txt; printf 'alpha-prop\\nbeta\\n' > b.txt; echo prop"
                ]
            },
            {
                "id": "capture-cli",
                "name": "Captura CLI",
                "kind": "cli",
                "command": [
                    "node",
                    "-e",
                    format!("const fs=require('fs'); const data=fs.readFileSync(0,'utf8'); fs.writeFileSync({:?}, data); fs.writeFileSync('a.txt','um\\ndois-v2\\n'); console.log('ok');", captured_str)
                ]
            }
        ]
    });
    core.dispatch("saveConfig", json!({"workspace": ws, "config": cfg}))
        .await?;

    let prop = core.start(Request {
        workspace: ws.clone(),
        runtime: "make-prop".into(),
        prompt: "Alterar a e b".into(),
        mode: Mode::Isolated,
        ..Request::default()
    })?;
    let prop = wait_run(&core, &prop.id).await?;
    assert_eq!(prop.status, "completed");

    let va = core
        .dispatch("diff", json!({"id": prop.id, "path": "a.txt"}))
        .await?["version"]
        .as_str()
        .unwrap()
        .to_string();
    let vb = core
        .dispatch("diff", json!({"id": prop.id, "path": "b.txt"}))
        .await?["version"]
        .as_str()
        .unwrap()
        .to_string();

    let ca = core
        .dispatch(
            "comment",
            json!({
                "id": prop.id,
                "path": "a.txt",
                "version": va,
                "scope": "line",
                "side": "old",
                "line": 2,
                "text": "COMENT_A_ANTIGO"
            }),
        )
        .await?[0]["id"]
        .as_str()
        .unwrap()
        .to_string();
    let cb = core
        .dispatch(
            "comment",
            json!({
                "id": prop.id,
                "path": "b.txt",
                "version": vb,
                "scope": "line",
                "side": "new",
                "line": 1,
                "text": "COMENT_B_NOVO"
            }),
        )
        .await?[0]["id"]
        .as_str()
        .unwrap()
        .to_string();
    let c_resolved = core
        .dispatch(
            "comment",
            json!({
                "id": prop.id,
                "path": "a.txt",
                "version": va,
                "scope": "file",
                "text": "COMENT_RESOLVIDO"
            }),
        )
        .await?[1]["id"]
        .as_str()
        .unwrap()
        .to_string();
    core.dispatch(
        "commentStatus",
        json!({"id": prop.id, "commentId": c_resolved, "resolution": "resolved"}),
    )
    .await?;

    let c_outdated = core
        .dispatch(
            "comment",
            json!({
                "id": prop.id,
                "path": "a.txt",
                "version": "versao-obsoleta-0000",
                "scope": "file",
                "text": "COMENT_OBSOLETO"
            }),
        )
        .await?[2]["id"]
        .as_str()
        .unwrap()
        .to_string();

    // Resolvido e obsoleto devem ser rejeitados
    let err_res = core
        .start(Request {
            workspace: ws.clone(),
            runtime: "capture-cli".into(),
            mode: Mode::Isolated,
            proposal_from: Some(prop.id.clone()),
            review_comments: vec![c_resolved.clone()],
            prompt: "Ajustar".into(),
            ..Request::default()
        })
        .unwrap_err();
    assert!(err_res.to_string().contains("resolvido"), "{err_res}");

    let err_out = core
        .start(Request {
            workspace: ws.clone(),
            runtime: "capture-cli".into(),
            mode: Mode::Isolated,
            proposal_from: Some(prop.id.clone()),
            review_comments: vec![c_outdated],
            prompt: "Ajustar".into(),
            ..Request::default()
        })
        .unwrap_err();
    assert!(err_out.to_string().contains("obsoleto"), "{err_out}");

    // Envio multi-arquivo (com ID repetido na entrada para checar deduplicacao)
    let child = core.start(Request {
        workspace: ws.clone(),
        runtime: "capture-cli".into(),
        mode: Mode::Isolated,
        previous: prop.id.clone(),
        proposal_from: Some(prop.id.clone()),
        review_comments: vec![ca.clone(), ca.clone(), cb.clone()],
        prompt: "Aplicar ajustes nos dois arquivos".into(),
        ..Request::default()
    })?;
    let child = wait_run(&core, &child.id).await?;
    assert_eq!(child.status, "completed");

    let stdin_body = fs::read_to_string(&captured_stdin)?;
    assert_eq!(stdin_body.matches("COMENT_A_ANTIGO").count(), 1);
    assert_eq!(stdin_body.matches("COMENT_B_NOVO").count(), 1);
    assert!(!stdin_body.contains("COMENT_RESOLVIDO"));
    assert!(stdin_body.contains("Arquivo: a.txt"));
    assert!(stdin_body.contains("Lado: Anterior | Linhas: L2"));
    assert!(stdin_body.contains("2: dois"));
    assert!(stdin_body.contains("Arquivo: b.txt"));
    assert!(stdin_body.contains("Lado: Proposta | Linhas: L1"));
    assert!(stdin_body.contains("1: alpha-prop"));

    // Reenviar comentario ja enviado deve ser bloqueado
    let err_dup = core
        .start(Request {
            workspace: ws.clone(),
            runtime: "capture-cli".into(),
            mode: Mode::Isolated,
            proposal_from: Some(prop.id.clone()),
            review_comments: vec![ca],
            prompt: "Repetir".into(),
            ..Request::default()
        })
        .unwrap_err();
    assert!(err_dup.to_string().contains("já enviado"), "{err_dup}");

    // Original preservado
    assert_eq!(fs::read_to_string(root.join("a.txt"))?, "um\ndois\n");
    Ok(())
}
