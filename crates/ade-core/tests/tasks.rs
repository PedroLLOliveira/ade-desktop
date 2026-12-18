#![cfg(unix)]
use ade_core::{Core, Mode, Request, Run};
use anyhow::Result;
use serde_json::{Value, json};
use std::{fs, time::Duration};

async fn setup_workspace() -> Result<(tempfile::TempDir, std::path::PathBuf, Core, String)> {
    let temp = tempfile::tempdir()?;
    let home = temp.path().join("data");
    let root = temp.path().join("repo");
    fs::create_dir(&root)?;
    fs::write(root.join("app.txt"), "linha 1\nlinha 2\n")?;
    let core = Core::silent(&home)?;
    let ws = core.dispatch("open", json!({ "roots": [root] })).await?;
    let ws_id = ws["id"].as_str().unwrap().to_string();
    core.dispatch("trust", json!({ "workspace": ws_id, "trusted": true }))
        .await?;
    let cfg = json!({
        "adapters": [
            {
                "id": "sim-a",
                "name": "Simulador A",
                "kind": "cli",
                "command": ["sh", "-ec", "cat >/dev/null; echo modificacao_a > a.txt; echo Resposta A"]
            },
            {
                "id": "sim-b",
                "name": "Simulador B",
                "kind": "cli",
                "command": ["sh", "-ec", "cat >/dev/null; echo modificacao_b > b.txt; echo Resposta B"]
            }
        ]
    });
    core.dispatch("saveConfig", json!({ "workspace": ws_id, "config": cfg }))
        .await?;
    Ok((temp, home, core, ws_id))
}

async fn wait_run(core: &Core, id: &str) -> Result<Run> {
    tokio::time::timeout(Duration::from_secs(10), core.wait(id)).await?
}

#[tokio::test]
async fn two_tasks_with_multiple_attempts_flow_and_reopen_never_mix() -> Result<()> {
    let (_tmp, home, core, ws) = setup_workspace().await?;

    // Tarefa 1: tentativa 1 (sim-a, isolada) + tentativa 2 (troca para sim-b, isolada) + check + comentário + fluxo vinculado
    let t1_r1 = core.start(Request {
        workspace: ws.clone(),
        runtime: "sim-a".into(),
        prompt: "Implementar módulo orbital".into(),
        mode: Mode::Isolated,
        ..Request::default()
    })?;
    let t1_r1 = wait_run(&core, &t1_r1.id).await?;
    assert_eq!(t1_r1.status, "completed");

    let t1_r2 = core.start(Request {
        workspace: ws.clone(),
        runtime: "sim-b".into(),
        prompt: "Validar limites negativos".into(),
        previous: t1_r1.id.clone(),
        mode: Mode::Isolated,
        ..Request::default()
    })?;
    let t1_r2 = wait_run(&core, &t1_r2.id).await?;
    assert_eq!(t1_r2.status, "completed");
    assert_ne!(
        t1_r1.session, t1_r2.session,
        "troca de runtime mantém session distinta"
    );
    assert_eq!(t1_r1.effective_task_id(), t1_r2.effective_task_id());

    let diff = core
        .dispatch("diff", json!({ "id": t1_r2.id, "path": "b.txt" }))
        .await?;
    core.dispatch(
        "comment",
        json!({
            "id": t1_r2.id,
            "path": "b.txt",
            "version": diff["version"],
            "line": 1,
            "text": "Conferir saída b.txt"
        }),
    )
    .await?;
    let check = core.verify(&t1_r2.id, "test -f b.txt").await?;
    assert_eq!(check["code"], 0);

    // Vincular um fluxo à Tarefa 1 via sourceRun
    let spec = json!({
        "id": "fluxo-t1",
        "version": 1,
        "name": "Fluxo da Tarefa 1",
        "timeout": 30,
        "maxCost": null,
        "steps": [
            {
                "id": "revisar",
                "name": "Revisão automática",
                "after": [],
                "condition": "success",
                "approval": false,
                "attempts": 1,
                "task": {
                    "runtime": "sim-a",
                    "mode": "read",
                    "root": 0,
                    "environment": "local",
                    "prompt": "Auditar mudanças"
                }
            }
        ]
    });
    let flow = core
        .dispatch(
            "flowStart",
            json!({ "workspace": ws, "spec": spec, "sourceRun": t1_r2.id }),
        )
        .await?;
    let flow_id = flow["id"].as_str().unwrap().to_string();
    loop {
        let state = core
            .dispatch("flowState", json!({ "workspace": ws, "id": flow_id }))
            .await?;
        if state["status"] == "completed" {
            break;
        }
        assert_ne!(state["status"], "failed", "{state}");
        tokio::time::sleep(Duration::from_millis(50)).await;
    }

    // Tarefa 2: 2 tentativas independentes (sem mistura com Tarefa 1)
    let t2_r1 = core.start(Request {
        workspace: ws.clone(),
        runtime: "sim-a".into(),
        prompt: "Documentar API pública".into(),
        mode: Mode::Read,
        ..Request::default()
    })?;
    let t2_r1 = wait_run(&core, &t2_r1.id).await?;
    let t2_r2 = core.start(Request {
        workspace: ws.clone(),
        runtime: "sim-a".into(),
        prompt: "Adicionar exemplos de CLI".into(),
        previous: t2_r1.id.clone(),
        mode: Mode::Read,
        ..Request::default()
    })?;
    let t2_r2 = wait_run(&core, &t2_r2.id).await?;
    assert_ne!(t1_r1.effective_task_id(), t2_r1.effective_task_id());

    drop(core);

    // Reabrir banco e verificar contexto unificado de cada tarefa sem mistura
    let reopened = Core::silent(&home)?;
    let sessions = reopened
        .dispatch("sessions", json!({ "workspace": ws }))
        .await?;
    assert_eq!(sessions["count"], 2, "{sessions}");

    let ctx1 = reopened
        .dispatch(
            "task",
            json!({ "workspace": ws, "id": t1_r1.effective_task_id() }),
        )
        .await?;
    assert_eq!(ctx1["objective"], "Implementar módulo orbital");
    assert_eq!(ctx1["runs"].as_array().unwrap().len(), 3); // t1_r1, t1_r2 e etapa do fluxo
    assert_eq!(ctx1["flows"].as_array().unwrap().len(), 1);
    assert_eq!(ctx1["flows"][0]["id"], flow_id);
    assert_eq!(ctx1["flows"][0]["sourceRun"], t1_r2.id);
    assert_eq!(ctx1["comments"].as_array().unwrap().len(), 1);
    assert_eq!(ctx1["comments"][0]["text"], "Conferir saída b.txt");
    assert_eq!(ctx1["checksSummary"]["total"], 1);
    assert_eq!(ctx1["checksSummary"]["passed"], 1);
    assert!(
        ctx1["files"]
            .as_array()
            .unwrap()
            .iter()
            .any(|f| f["path"] == "b.txt")
    );
    assert_eq!(ctx1["metrics"]["cost"], Value::Null);
    assert_eq!(ctx1["metrics"]["tokens"], Value::Null);
    assert!(ctx1["metrics"]["durationMs"].as_i64().is_some());

    let ctx2 = reopened
        .dispatch("task", json!({ "workspace": ws, "id": t2_r2.id }))
        .await?;
    assert_eq!(ctx2["objective"], "Documentar API pública");
    assert_eq!(ctx2["runs"].as_array().unwrap().len(), 2);
    assert_eq!(ctx2["flows"].as_array().unwrap().len(), 0);
    assert_eq!(ctx2["comments"].as_array().unwrap().len(), 0);
    assert_eq!(ctx2["checksSummary"]["total"], 0);
    assert_eq!(ctx2["files"].as_array().unwrap().len(), 0);

    // Filtro de runs por taskId
    let runs_t1 = reopened
        .dispatch(
            "runs",
            json!({ "workspace": ws, "taskId": t1_r1.effective_task_id() }),
        )
        .await?;
    assert_eq!(runs_t1.as_array().unwrap().len(), 3);
    Ok(())
}

#[tokio::test]
async fn migrates_legacy_v0_and_v1_databases_in_temporary_copies() -> Result<()> {
    for legacy_version in [0u32, 1u32] {
        let temp = tempfile::tempdir()?;
        let home = temp.path().join(format!("legacy-v{legacy_version}"));
        let root = temp.path().join("repo");
        fs::create_dir_all(home.join("runs"))?;
        fs::create_dir(&root)?;
        let root_canon = root.canonicalize()?;

        let db_path = home.join("ade.sqlite3");
        {
            let db = rusqlite::Connection::open(&db_path)?;
            db.execute_batch(
                "
                CREATE TABLE workspaces (id TEXT PRIMARY KEY, updated INTEGER NOT NULL, data TEXT NOT NULL);
                CREATE TABLE state (workspace TEXT NOT NULL, key TEXT NOT NULL, data TEXT NOT NULL, PRIMARY KEY(workspace,key));
                CREATE TABLE runs (id TEXT PRIMARY KEY, workspace TEXT NOT NULL, session TEXT NOT NULL, status TEXT NOT NULL, created INTEGER NOT NULL, data TEXT NOT NULL);
                CREATE TABLE events (seq INTEGER PRIMARY KEY AUTOINCREMENT, run TEXT NOT NULL, ts INTEGER NOT NULL, kind TEXT NOT NULL, payload TEXT NOT NULL);
                CREATE TABLE comments (run TEXT NOT NULL, path TEXT NOT NULL, version TEXT NOT NULL, line INTEGER NOT NULL, text TEXT NOT NULL, ts INTEGER NOT NULL);
                ",
            )?;
            if legacy_version >= 1 {
                db.execute_batch(
                    "
                    CREATE TABLE session_labels (
                        workspace TEXT NOT NULL,
                        session TEXT NOT NULL,
                        title TEXT NOT NULL DEFAULT '',
                        pinned INTEGER NOT NULL DEFAULT 0,
                        archived INTEGER NOT NULL DEFAULT 0,
                        PRIMARY KEY (workspace,session)
                    );
                    ",
                )?;
            }
            let ws_json = json!({
                "id": "ws-legado",
                "name": "Projeto Legado",
                "roots": [root_canon],
                "updated": 1000,
                "trusted": true
            });
            db.execute(
                "INSERT INTO workspaces VALUES (?1, ?2, ?3)",
                rusqlite::params!["ws-legado", 1000i64, ws_json.to_string()],
            )?;
            // Run 1 e Run 2: mesma sessão; Run 3: troca de runtime com previous = run-2 (sessão distinta!)
            let r1 = json!({
                "revision": 1, "id": "run-1", "session": "sess-a", "workspace": "ws-legado",
                "root": 0, "prompt": "Pedido legado inicial", "agent": "Assistente", "runtime": "claude",
                "model": "", "environment": "local", "profile": "", "mode": "read", "status": "completed",
                "created": 100, "started": 110, "finished": 210, "attempt": 1, "toolCalls": 1, "summary": "Ok 1"
            });
            let r2 = json!({
                "revision": 1, "id": "run-2", "session": "sess-a", "workspace": "ws-legado",
                "root": 0, "prompt": "Segunda tentativa legado", "agent": "Assistente", "runtime": "claude",
                "model": "", "environment": "local", "profile": "", "mode": "read", "status": "completed",
                "created": 200, "started": 210, "finished": 360, "attempt": 2, "previous": "run-1", "toolCalls": 0, "summary": "Ok 2"
            });
            let r3 = json!({
                "revision": 1, "id": "run-3", "session": "sess-b", "workspace": "ws-legado",
                "root": 0, "prompt": "Troca de runtime legado", "agent": "Guia", "runtime": "codex",
                "model": "", "environment": "local", "profile": "", "mode": "read", "status": "completed",
                "created": 300, "started": 310, "finished": 410, "attempt": 3, "previous": "run-2", "toolCalls": 2, "summary": "Ok 3"
            });
            for (id, sess, created, data) in [
                ("run-1", "sess-a", 100i64, r1),
                ("run-2", "sess-a", 200i64, r2),
                ("run-3", "sess-b", 300i64, r3),
            ] {
                db.execute(
                    "INSERT INTO runs VALUES (?1, 'ws-legado', ?2, 'completed', ?3, ?4)",
                    rusqlite::params![id, sess, created, data.to_string()],
                )?;
            }
            db.execute(
                "INSERT INTO comments VALUES ('run-2', 'src/main.rs', 'v1', 5, 'Comentário legado', 250)",
                [],
            )?;
            if legacy_version >= 1 {
                db.execute(
                    "INSERT INTO session_labels(workspace, session, title, pinned, archived) VALUES ('ws-legado', 'sess-b', 'Título legado', 1, 0)",
                    [],
                )?;
            }
            db.pragma_update(None, "user_version", legacy_version)?;
        }

        // Abrir no Core atual (migração automática)
        let core = Core::silent(&home)?;
        let sessions = core
            .dispatch("sessions", json!({ "workspace": "ws-legado" }))
            .await?;
        assert_eq!(sessions["count"], 1, "v{legacy_version}: {sessions}");
        assert_eq!(sessions["sessions"][0]["total"], 3);
        assert_eq!(sessions["sessions"][0]["taskId"], "sess-a");
        if legacy_version >= 1 {
            assert_eq!(sessions["sessions"][0]["title"], "Título legado");
            assert_eq!(sessions["sessions"][0]["pinned"], true);
        }

        let ctx = core
            .dispatch("task", json!({ "workspace": "ws-legado", "id": "run-3" }))
            .await?;
        assert_eq!(ctx["taskId"], "sess-a");
        assert_eq!(ctx["objective"], "Pedido legado inicial");
        assert_eq!(ctx["runs"].as_array().unwrap().len(), 3);
        assert_eq!(ctx["comments"].as_array().unwrap().len(), 1);
        assert!(
            ctx["comments"][0]["id"]
                .as_str()
                .is_some_and(|s| !s.is_empty())
        );
        assert!(ctx["comments"][0]["side"].is_null());
        assert_eq!(ctx["metrics"]["durationMs"], 350); // 100 + 150 + 100
        assert_eq!(ctx["metrics"]["toolCalls"], 3);

        // Conferir user_version == 3 e idempotência ao reabrir
        drop(core);
        {
            let db = rusqlite::Connection::open(&db_path)?;
            let v: u32 = db.query_row("PRAGMA user_version", [], |r| r.get(0))?;
            assert_eq!(v, 3);
        }
        let reopened = Core::silent(&home)?;
        let ctx_again = reopened
            .dispatch("task", json!({ "workspace": "ws-legado", "id": "sess-b" }))
            .await?;
        assert_eq!(ctx_again["taskId"], "sess-a");
        assert_eq!(ctx_again["runs"].as_array().unwrap().len(), 3);
    }
    Ok(())
}

#[tokio::test]
async fn rejects_cross_workspace_task_and_links() -> Result<()> {
    let (_tmp, _home, core, ws_a) = setup_workspace().await?;
    let tmp_b = tempfile::tempdir()?;
    let ws_b = core
        .dispatch("open", json!({ "roots": [tmp_b.path()] }))
        .await?["id"]
        .as_str()
        .unwrap()
        .to_string();
    core.dispatch("trust", json!({ "workspace": ws_b, "trusted": true }))
        .await?;

    let run_a = core.start(Request {
        workspace: ws_a.clone(),
        runtime: "sim-a".into(),
        prompt: "Tarefa exclusiva de A".into(),
        mode: Mode::Read,
        ..Request::default()
    })?;
    let run_a = wait_run(&core, &run_a.id).await?;

    assert!(
        core.dispatch("task", json!({ "workspace": ws_b, "id": run_a.id }))
            .await
            .is_err()
    );
    assert!(
        core.start(Request {
            workspace: ws_b.clone(),
            runtime: "sim-a".into(),
            prompt: "Tentativa cruzada".into(),
            previous: run_a.id.clone(),
            ..Request::default()
        })
        .is_err()
    );
    let spec = json!({
        "id": "f-cruzado",
        "version": 1,
        "name": "Fluxo",
        "timeout": 10,
        "maxCost": null,
        "steps": [{
            "id": "s1",
            "name": "Etapa",
            "after": [],
            "condition": "success",
            "approval": false,
            "attempts": 1,
            "task": { "runtime": "sim-a", "mode": "read", "root": 0, "environment": "local", "prompt": "Teste" }
        }]
    });
    assert!(
        core.dispatch(
            "flowStart",
            json!({ "workspace": ws_b, "spec": spec, "sourceRun": run_a.id }),
        )
        .await
        .is_err()
    );
    Ok(())
}

#[tokio::test]
async fn saved_flow_requires_confirmation_for_the_current_selection() -> Result<()> {
    let (_tmp, _home, core, ws) = setup_workspace().await?;
    let spec = json!({
        "id": "planejamento", "name": "Planejamento", "version": 1, "timeout": 30,
        "steps": [{
            "id": "inicio", "name": "Início", "after": [], "condition": "success",
            "approval": true, "attempts": 1,
            "task": {"mode": "isolated", "runtime": "sim-a", "prompt": "Planejar"}
        }]
    });
    core.dispatch(
        "saveState",
        json!({"workspace": ws, "key": "flows", "data": [spec]}),
    )
    .await?;
    let mut params = json!({
        "workspace": ws, "specId": "planejamento",
        "context": {"sources": [{"root": 0, "path": "app.txt"}]}
    });
    let preview = core.dispatch("flowPreview", params.clone()).await?;
    assert!(
        preview["steps"][0]["composed"]
            .as_str()
            .unwrap()
            .contains("linha 1")
    );
    assert!(core.dispatch("flowStart", params.clone()).await.is_err());
    params["token"] = preview["token"].clone();
    let project = core.dispatch("workspace", json!({"workspace": ws})).await?;
    let roots = project["workspace"]["roots"]
        .as_array()
        .expect("workspace roots");
    fs::write(
        std::path::Path::new(roots[0].as_str().unwrap()).join("app.txt"),
        "nova nota",
    )?;
    let error = core
        .dispatch("flowStart", params.clone())
        .await
        .unwrap_err();
    assert!(error.to_string().contains("mudou"));
    assert_eq!(
        core.dispatch("flowList", json!({"workspace": ws})).await?,
        json!([])
    );
    let updated = core.dispatch("flowPreview", params.clone()).await?;
    params["token"] = updated["token"].clone();
    let batch = core.dispatch("flowStart", params).await?;
    assert_eq!(batch["taskId"], batch["id"]);
    assert!(batch["sourceRun"].is_null());
    assert_eq!(batch["nodes"]["inicio"]["run"], Value::Null);
    let id = batch["id"].as_str().unwrap();
    core.dispatch("cancel", json!({"id": id})).await?;
    Ok(())
}
