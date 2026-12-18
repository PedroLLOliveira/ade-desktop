#![cfg(unix)]
use ade_core::{Core, Mode, ProposalConflictPolicy, Request, Run, sha};
use anyhow::{Context, Result, ensure};
use serde_json::{Value, json};
use std::{
    fs,
    os::unix::fs::PermissionsExt,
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

async fn spawn_mock_provider(
    recorded: Arc<Mutex<Vec<Value>>>,
) -> Result<(String, tokio::task::JoinHandle<()>)> {
    let listener = TcpListener::bind("127.0.0.1:0").await?;
    let addr = listener.local_addr()?;
    let handle = tokio::spawn(async move {
        let mut step = 0usize;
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

            let messages = body["messages"].as_array().cloned().unwrap_or_default();
            let last_tool = messages.iter().rev().find(|m| m["role"] == "tool");
            let reply = if step == 0 {
                step += 1;
                json!({
                    "choices": [{
                        "finish_reason": "tool_calls",
                        "message": {
                            "content": "",
                            "tool_calls": [
                                {
                                    "id": "call_read_limite",
                                    "type": "function",
                                    "function": {
                                        "name": "read_file",
                                        "arguments": "{\"path\":\"src/limite.mjs\"}"
                                    }
                                },
                                {
                                    "id": "call_list_root",
                                    "type": "function",
                                    "function": {
                                        "name": "list_files",
                                        "arguments": "{\"path\":\"\"}"
                                    }
                                }
                            ]
                        }
                    }],
                    "usage": {"prompt_tokens": 20, "completion_tokens": 10}
                })
            } else if step == 1 {
                step += 1;
                let tool_content = last_tool
                    .and_then(|m| m["content"].as_str())
                    .unwrap_or_default();
                // Extrai o hash retornado por read_file("src/limite.mjs")
                let read_msg = messages
                    .iter()
                    .find(|m| m["role"] == "tool" && m["tool_call_id"] == "call_read_limite")
                    .and_then(|m| m["content"].as_str())
                    .unwrap_or(tool_content);
                let parsed_read: Value = serde_json::from_str(read_msg).unwrap_or_default();
                let hash = parsed_read["hash"].as_str().unwrap_or_default().to_string();
                let updated = "export function validarAltitude(valor) {\n  return Number.isFinite(valor) && valor >= 0;\n}\n";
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
                                        "content": updated,
                                        "hash": hash,
                                    })).unwrap()
                                }
                            }]
                        }
                    }],
                    "usage": {"prompt_tokens": 25, "completion_tokens": 15}
                })
            } else {
                json!({
                    "choices": [{
                        "finish_reason": "stop",
                        "message": {
                            "content": "Atualizei src/limite.mjs após ler a proposta anterior."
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
async fn builtin_reads_src_limite_before_applying_and_child_keeps_full_change() -> Result<()> {
    let tmp = tempfile::tempdir()?;
    let home = tmp.path().join("data");
    let root = tmp.path().join("orbita");
    fs::create_dir_all(root.join("src"))?;
    fs::write(root.join("src/orbita.mjs"), "export const BASE = 1;\n")?;
    fs::write(root.join("obsoleto.txt"), "remover este arquivo\n")?;
    git(&root, &["init", "-q"])?;
    git(&root, &["add", "."])?;
    git(&root, &["commit", "-qm", "base"])?;

    let recorded = Arc::new(Mutex::new(Vec::new()));
    let (provider_url, server_handle) = spawn_mock_provider(recorded.clone()).await?;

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
                "const fs=require('fs'); fs.mkdirSync('src',{recursive:true}); fs.mkdirSync('bin',{recursive:true}); fs.writeFileSync('src/limite.mjs','export function limite(v){ return v > 0; }\\n'); fs.writeFileSync('src/orbita.mjs','export const BASE = 2;\\n'); fs.unlinkSync('obsoleto.txt'); fs.writeFileSync('bin/check.sh','#!/bin/sh\\nexit 0\\n'); fs.chmodSync('bin/check.sh', 0o755); console.log('Proposta 1 concluída');"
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

    // Tentativa 1: adiciona src/limite.mjs + bin/check.sh (0o755), edita src/orbita.mjs, exclui obsoleto.txt
    let run1 = core.start(Request {
        workspace: ws.clone(),
        runtime: "prop1".into(),
        prompt: "Criar validação inicial".into(),
        mode: Mode::Isolated,
        ..Request::default()
    })?;
    let run1 = wait_run(&core, &run1.id).await?;
    assert_eq!(run1.status, "completed", "{:?}", run1.error);

    // Original intacto antes da continuação e antes da aprovação
    assert!(!root.join("src/limite.mjs").exists());
    assert!(root.join("obsoleto.txt").exists());
    assert_eq!(
        fs::read_to_string(root.join("src/orbita.mjs"))?,
        "export const BASE = 1;\n"
    );

    let check = core
        .dispatch("proposalCheck", json!({"workspace": ws, "id": run1.id}))
        .await?;
    assert_eq!(check["available"], true);
    assert_eq!(check["expired"], false);
    assert_eq!(check["requiresDecision"], false);
    let version = check["version"].as_str().unwrap().to_string();

    // Tentativa 2 (filha da proposta): builtin lê src/limite.mjs via read_file e atualiza com write_file
    let run2 = core.start(Request {
        workspace: ws.clone(),
        agent: "luna".into(),
        runtime: "builtin".into(),
        provider: "sim-http".into(),
        model: "sim-1".into(),
        prompt: "Confira a revisão e corrija validarAltitude para aceitar zero e rejeitar NaN."
            .into(),
        previous: run1.id.clone(),
        proposal_from: Some(run1.id.clone()),
        proposal_version: Some(version),
        proposal_conflict: Some(ProposalConflictPolicy::Fail),
        mode: Mode::Isolated,
        ..Request::default()
    })?;
    let run2 = wait_run(&core, &run2.id).await?;
    assert_eq!(run2.status, "completed", "{:?}", run2.error);
    assert_eq!(run2.proposal_from.as_deref(), Some(run1.id.as_str()));
    assert_eq!(run1.effective_task_id(), run2.effective_task_id());

    // Conferir que read_file leu exatamente o src/limite.mjs da proposta 1
    let events2 = core
        .dispatch("events", json!({"id": run2.id, "limit": 100}))
        .await?;
    let read_result = events2
        .as_array()
        .unwrap()
        .iter()
        .find(|e| e["kind"] == "toolResult" && e["data"]["name"] == "read_file")
        .context("read_file deve ter sido chamado")?;
    let read_payload: Value =
        serde_json::from_str(read_result["data"]["result"].as_str().unwrap())?;
    assert_eq!(read_payload["path"], "src/limite.mjs");
    assert_eq!(
        read_payload["content"],
        "export function limite(v){ return v > 0; }\n"
    );
    let expected_hash = sha(b"export function limite(v){ return v > 0; }\n");
    assert_eq!(read_payload["hash"], expected_hash);

    // Original continua intacto até aprovação explícita
    assert!(!root.join("src/limite.mjs").exists());
    assert!(root.join("obsoleto.txt").exists());
    assert_eq!(
        fs::read_to_string(root.join("src/orbita.mjs"))?,
        "export const BASE = 1;\n"
    );

    // Tentativa pai permanece acessível e inalterada
    let diff1 = core
        .dispatch("diff", json!({"id": run1.id, "path": "src/limite.mjs"}))
        .await?;
    assert_eq!(
        diff1["after"],
        "export function limite(v){ return v > 0; }\n"
    );

    // Nova proposta filha inclui a mudança completa (adição atualizada, edição, exclusão, 0o755)
    let changes2 = core.dispatch("changes", json!({"id": run2.id})).await?;
    let list2 = changes2.as_array().unwrap();
    assert_eq!(list2.len(), 4, "{changes2}");
    let find_kind = |p: &str| {
        list2
            .iter()
            .find(|c| c["path"] == p)
            .and_then(|c| c["kind"].as_str())
            .map(str::to_string)
    };
    assert_eq!(find_kind("src/limite.mjs").as_deref(), Some("added"));
    assert_eq!(find_kind("src/orbita.mjs").as_deref(), Some("modified"));
    assert_eq!(find_kind("obsoleto.txt").as_deref(), Some("deleted"));
    assert_eq!(find_kind("bin/check.sh").as_deref(), Some("added"));

    let (_, _, work2) = core.roots(&run2)?;
    let bin_mode = fs::metadata(work2.join("bin/check.sh"))?
        .permissions()
        .mode()
        & 0o777;
    assert_eq!(bin_mode, 0o755);

    // Tarefa unificada preserva ambas as tentativas e contagens
    let task_ctx = core
        .dispatch(
            "task",
            json!({"workspace": ws, "id": run1.effective_task_id()}),
        )
        .await?;
    assert_eq!(task_ctx["runs"].as_array().unwrap().len(), 2);
    assert_eq!(task_ctx["fileCounts"][&run1.id], 4);
    assert_eq!(task_ctx["fileCounts"][&run2.id], 4);

    // Aprovar e aplicar todas as alterações da Tentativa 2 no original
    for item in list2 {
        let p = item["path"].as_str().unwrap();
        let diff = core
            .dispatch("diff", json!({"id": run2.id, "path": p}))
            .await?;
        let sel = json!({
            "id": run2.id,
            "path": p,
            "version": diff["version"],
            "hunks": diff["hunks"].as_array().unwrap().iter().map(|h| h["id"].clone()).collect::<Vec<_>>(),
        });
        let preview = core.dispatch("review", sel.clone()).await?;
        assert_eq!(preview["conflict"], false);
        let mut apply_req = sel;
        apply_req["token"] = preview["token"].clone();
        core.dispatch("apply", apply_req).await?;
    }

    assert!(!root.join("obsoleto.txt").exists());
    assert_eq!(
        fs::read_to_string(root.join("src/orbita.mjs"))?,
        "export const BASE = 2;\n"
    );
    let node_check = Command::new("node")
        .current_dir(&root)
        .args([
            "-e",
            "import('./src/limite.mjs').then(m => { if (!(m.validarAltitude(0)===true && m.validarAltitude(-1)===false && m.validarAltitude(NaN)===false && m.validarAltitude(Infinity)===false)) process.exit(1); })",
        ])
        .output()?;
    assert!(
        node_check.status.success(),
        "node check failed: {}",
        String::from_utf8_lossy(&node_check.stderr)
    );

    server_handle.abort();
    Ok(())
}

#[tokio::test]
async fn proposal_continuation_validates_roots_projects_conflicts_dirty_and_expiry() -> Result<()> {
    let tmp = tempfile::tempdir()?;
    let home = tmp.path().join("data");
    let root0 = tmp.path().join("root0");
    let root1 = tmp.path().join("root1");
    let other_root = tmp.path().join("other");
    fs::create_dir_all(root0.join("src"))?;
    fs::create_dir_all(&root1)?;
    fs::create_dir_all(&other_root)?;
    fs::write(root0.join("editar.txt"), "a\nb\nc\n")?;
    fs::write(root0.join("remover.txt"), "apagar\n")?;
    fs::write(root1.join("cliente.txt"), "raiz 1\n")?;
    fs::write(other_root.join("x.txt"), "outro projeto\n")?;

    let core = Core::silent(&home)?;
    let ws1 = core
        .dispatch("open", json!({"roots": [root0, root1]}))
        .await?["id"]
        .as_str()
        .unwrap()
        .to_string();
    let ws2 = core
        .dispatch("open", json!({"roots": [other_root]}))
        .await?["id"]
        .as_str()
        .unwrap()
        .to_string();
    core.dispatch("trust", json!({"workspace": ws1, "trusted": true}))
        .await?;
    core.dispatch("trust", json!({"workspace": ws2, "trusted": true}))
        .await?;

    let cfg = json!({
        "adapters": [
            {
                "id": "maker",
                "name": "Maker",
                "kind": "cli",
                "command": [
                    "node",
                    "-e",
                    "const fs=require('fs'); fs.mkdirSync('src',{recursive:true}); fs.writeFileSync('src/limite.mjs','export const v = 1;\\n'); fs.writeFileSync('editar.txt','a\\nb proposta\\nc\\n'); fs.unlinkSync('remover.txt'); console.log('ok1');"
                ]
            },
            {
                "id": "checker",
                "name": "Checker",
                "kind": "cli",
                "command": [
                    "node",
                    "-e",
                    "const fs=require('fs'); console.log('existe=' + fs.existsSync('src/limite.mjs'));"
                ]
            }
        ]
    });
    core.dispatch("saveConfig", json!({"workspace": ws1, "config": cfg}))
        .await?;
    core.dispatch("saveConfig", json!({"workspace": ws2, "config": cfg}))
        .await?;

    let r1 = core.start(Request {
        workspace: ws1.clone(),
        root: 0,
        runtime: "maker".into(),
        prompt: "Proposta inicial".into(),
        mode: Mode::Isolated,
        ..Request::default()
    })?;
    let r1 = wait_run(&core, &r1.id).await?;
    assert_eq!(r1.status, "completed");

    // Rejeitar tentativa de outra raiz (root 1)
    assert!(
        core.dispatch(
            "proposalCheck",
            json!({"workspace": ws1, "id": r1.id, "root": 1})
        )
        .await
        .is_err()
    );
    assert!(
        core.compose(Request {
            workspace: ws1.clone(),
            root: 1,
            runtime: "checker".into(),
            prompt: "Outra raiz".into(),
            proposal_from: Some(r1.id.clone()),
            mode: Mode::Isolated,
            ..Request::default()
        })
        .is_err()
    );

    // Rejeitar outro projeto (ws2)
    assert!(
        core.dispatch("proposalCheck", json!({"workspace": ws2, "id": r1.id}))
            .await
            .is_err()
    );
    assert!(
        core.compose(Request {
            workspace: ws2.clone(),
            root: 0,
            runtime: "checker".into(),
            prompt: "Outro projeto".into(),
            proposal_from: Some(r1.id.clone()),
            mode: Mode::Isolated,
            ..Request::default()
        })
        .is_err()
    );

    // Rejeitar modo direct e caminhos inválidos em dirtyPaths
    assert!(
        core.dispatch(
            "proposalCheck",
            json!({"workspace": ws1, "id": r1.id, "mode": "direct"})
        )
        .await
        .is_err()
    );
    assert!(
        core.dispatch(
            "proposalCheck",
            json!({"workspace": ws1, "id": r1.id, "dirtyPaths": ["../fora"]})
        )
        .await
        .is_err()
    );
    assert!(
        core.dispatch(
            "proposalCheck",
            json!({"workspace": ws1, "id": r1.id, "dirtyPaths": [".git/config"]})
        )
        .await
        .is_err()
    );

    // Buffer sujo reportado explicitamente sem sobrescrever nada
    let dirty_check = core
        .dispatch(
            "proposalCheck",
            json!({
                "workspace": ws1,
                "id": r1.id,
                "dirtyPaths": ["src/limite.mjs", "outro.txt"]
            }),
        )
        .await?;
    assert_eq!(dirty_check["dirtyConflicts"], json!(["src/limite.mjs"]));
    assert_eq!(dirty_check["dirtyOther"], json!(["outro.txt"]));
    assert_eq!(dirty_check["requiresDecision"], true);

    // Versão divergente rejeitada
    let mismatch = core
        .dispatch(
            "proposalCheck",
            json!({"workspace": ws1, "id": r1.id, "version": "versao-antiga"}),
        )
        .await?;
    assert_eq!(mismatch["versionMismatch"], true);
    assert_eq!(mismatch["requiresDecision"], true);

    // Conflito no original exige decisão
    fs::write(root0.join("editar.txt"), "a\nb original conflitante\nc\n")?;
    let conflict_check = core
        .dispatch("proposalCheck", json!({"workspace": ws1, "id": r1.id}))
        .await?;
    assert_eq!(conflict_check["requiresDecision"], true);
    assert_eq!(conflict_check["conflicts"][0]["path"], "editar.txt");

    // Política padrão (Fail) falha antes de sobrescrever
    assert!(
        core.compose(Request {
            workspace: ws1.clone(),
            root: 0,
            runtime: "checker".into(),
            prompt: "Sem decisão".into(),
            proposal_from: Some(r1.id.clone()),
            mode: Mode::Isolated,
            ..Request::default()
        })
        .is_err()
    );

    // KeepProposal preserva estado da proposta anterior e sinaliza conflito na revisão
    let keep_run = core.start(Request {
        workspace: ws1.clone(),
        root: 0,
        runtime: "checker".into(),
        prompt: "Manter proposta".into(),
        proposal_from: Some(r1.id.clone()),
        proposal_conflict: Some(ProposalConflictPolicy::KeepProposal),
        mode: Mode::Isolated,
        ..Request::default()
    })?;
    let keep_run = wait_run(&core, &keep_run.id).await?;
    assert_eq!(keep_run.status, "completed");
    let (_, _, keep_work) = core.roots(&keep_run)?;
    assert_eq!(
        fs::read_to_string(keep_work.join("editar.txt"))?,
        "a\nb proposta\nc\n"
    );
    let diff_keep = core
        .dispatch("diff", json!({"id": keep_run.id, "path": "editar.txt"}))
        .await?;
    let review_keep = core
        .dispatch(
            "review",
            json!({
                "id": keep_run.id,
                "path": "editar.txt",
                "version": diff_keep["version"],
                "hunks": [0],
            }),
        )
        .await?;
    assert_eq!(review_keep["conflict"], true);

    // PreferOriginal preserva original nos conflitos e mantém adição/exclusão
    let pref_run = core.start(Request {
        workspace: ws1.clone(),
        root: 0,
        runtime: "checker".into(),
        prompt: "Manter original".into(),
        proposal_from: Some(r1.id.clone()),
        proposal_conflict: Some(ProposalConflictPolicy::PreferOriginal),
        mode: Mode::Isolated,
        ..Request::default()
    })?;
    let pref_run = wait_run(&core, &pref_run.id).await?;
    assert_eq!(pref_run.status, "completed");
    let (_, _, pref_work) = core.roots(&pref_run)?;
    assert_eq!(
        fs::read_to_string(pref_work.join("editar.txt"))?,
        "a\nb original conflitante\nc\n"
    );
    assert!(pref_work.join("src/limite.mjs").exists());
    assert!(!pref_work.join("remover.txt").exists());

    // Aplicar com buffer sujo retorna bufferOnly sem alterar disco
    let disk_before = fs::read_to_string(root0.join("editar.txt"))?;
    let disk_hash = sha(disk_before.as_bytes());
    let diff_add = core
        .dispatch("diff", json!({"id": pref_run.id, "path": "src/limite.mjs"}))
        .await?;
    let preview_buf = core
        .dispatch(
            "review",
            json!({
                "id": pref_run.id,
                "path": "src/limite.mjs",
                "version": diff_add["version"],
                "hunks": [0],
                "buffer": "conteudo em aberto no editor\n",
                "bufferHash": null,
            }),
        )
        .await?;
    assert_eq!(preview_buf["bufferOnly"], true);
    assert_eq!(preview_buf["conflict"], true);
    // Original continua intacto
    assert!(!root0.join("src/limite.mjs").exists());
    assert_eq!(
        sha(fs::read_to_string(root0.join("editar.txt"))?.as_bytes()),
        disk_hash
    );

    // Política sem escrita bloqueia continuação isolada
    let mut ro_cfg = cfg.clone();
    ro_cfg["policy"] = json!({"write": false});
    core.dispatch("saveConfig", json!({"workspace": ws1, "config": ro_cfg}))
        .await?;
    assert!(
        core.dispatch("proposalCheck", json!({"workspace": ws1, "id": r1.id}))
            .await
            .is_err()
    );
    core.dispatch("saveConfig", json!({"workspace": ws1, "config": cfg}))
        .await?;

    // Cópia expirada (work removida) tratada de forma explícita
    let (_, _, work1) = core.roots(&r1)?;
    fs::remove_dir_all(&work1)?;
    let expired = core
        .dispatch("proposalCheck", json!({"workspace": ws1, "id": r1.id}))
        .await?;
    assert_eq!(expired["available"], false);
    assert_eq!(expired["expired"], true);
    assert_eq!(expired["requiresDecision"], true);
    assert!(
        core.compose(Request {
            workspace: ws1.clone(),
            root: 0,
            runtime: "checker".into(),
            prompt: "Após expirar".into(),
            proposal_from: Some(r1.id.clone()),
            mode: Mode::Isolated,
            ..Request::default()
        })
        .is_err()
    );

    // Workspace não confiável rejeitado
    core.dispatch("trust", json!({"workspace": ws1, "trusted": false}))
        .await?;
    assert!(
        core.dispatch("proposalCheck", json!({"workspace": ws1, "id": r1.id}))
            .await
            .is_err()
    );

    Ok(())
}
