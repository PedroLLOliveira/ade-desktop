#![cfg(unix)]
use ade_core::{Core, Mode, Request, Run};
use anyhow::Result;
use serde_json::{Value, json};
use std::{fs, time::Duration};

async fn setup_isolated_run() -> Result<(
    tempfile::TempDir,
    std::path::PathBuf,
    Core,
    String,
    Run,
    String,
)> {
    let temp = tempfile::tempdir()?;
    let home = temp.path().join("data");
    let root = temp.path().join("repo");
    fs::create_dir(&root)?;
    fs::write(
        root.join("limite.mjs"),
        "export function limite(x) {\n  return x > 0\n}\n",
    )?;
    let core = Core::silent(&home)?;
    let ws = core.dispatch("open", json!({ "roots": [root] })).await?;
    let ws_id = ws["id"].as_str().unwrap().to_string();
    core.dispatch("trust", json!({ "workspace": ws_id, "trusted": true }))
        .await?;
    let cfg = json!({
        "adapters": [
            {
                "id": "editor-sim",
                "name": "Simulador Edição",
                "kind": "cli",
                "command": [
                    "sh",
                    "-ec",
                    "cat >/dev/null; printf 'export function validar(x) {\\n  return x >= 0\\n}\\n// extra\\n' > limite.mjs; echo Atualizado"
                ]
            }
        ]
    });
    core.dispatch("saveConfig", json!({ "workspace": ws_id, "config": cfg }))
        .await?;
    let run = core.start(Request {
        workspace: ws_id.clone(),
        runtime: "editor-sim".into(),
        prompt: "Ajustar limite".into(),
        mode: Mode::Isolated,
        ..Request::default()
    })?;
    let run = tokio::time::timeout(Duration::from_secs(10), core.wait(&run.id)).await??;
    assert_eq!(run.status, "completed");
    let diff = core
        .dispatch("diff", json!({ "id": run.id, "path": "limite.mjs" }))
        .await?;
    let version = diff["version"].as_str().unwrap().to_string();
    Ok((temp, home, core, ws_id, run, version))
}

#[tokio::test]
async fn two_lines_same_number_opposite_sides_range_and_file_without_l0() -> Result<()> {
    let (_tmp, home, core, ws_id, run, version) = setup_isolated_run().await?;

    // L2 no lado antigo
    let after_old = core
        .dispatch(
            "comment",
            json!({
                "id": run.id,
                "path": "limite.mjs",
                "version": version,
                "scope": "line",
                "side": "old",
                "line": 2,
                "author": "João",
                "text": "Linha 2 antiga"
            }),
        )
        .await?;
    let list = after_old.as_array().unwrap();
    assert_eq!(list.len(), 1);
    assert_eq!(list[0]["side"], "old");
    assert_eq!(list[0]["line"], 2);
    assert_eq!(list[0]["scope"], "line");
    assert_eq!(list[0]["author"], "João");

    // L2 no lado novo (mesmo número de linha em lado oposto)
    core.dispatch(
        "comment",
        json!({
            "id": run.id,
            "path": "limite.mjs",
            "version": version,
            "scope": "line",
            "side": "new",
            "line": 2,
            "text": "Linha 2 nova"
        }),
    )
    .await?;

    // Intervalo L1-L3 no lado novo
    core.dispatch(
        "comment",
        json!({
            "id": run.id,
            "path": "limite.mjs",
            "version": version,
            "scope": "range",
            "side": "new",
            "line": 1,
            "endLine": 3,
            "snippet": "1: export function validar(x) {",
            "text": "Intervalo L1-L3"
        }),
    )
    .await?;

    // Arquivo inteiro (sem L0: line e side null)
    let after_file = core
        .dispatch(
            "comment",
            json!({
                "id": run.id,
                "path": "limite.mjs",
                "version": version,
                "scope": "file",
                "text": "Comentário no arquivo inteiro"
            }),
        )
        .await?;
    let all = after_file.as_array().unwrap();
    assert_eq!(all.len(), 4);
    assert_eq!(all[0]["side"], "old");
    assert_eq!(all[0]["line"], 2);
    assert_eq!(all[1]["side"], "new");
    assert_eq!(all[1]["line"], 2);
    assert_eq!(all[2]["scope"], "range");
    assert_eq!(all[2]["side"], "new");
    assert_eq!(all[2]["line"], 1);
    assert_eq!(all[2]["endLine"], 3);
    assert_eq!(all[3]["scope"], "file");
    assert!(all[3]["side"].is_null());
    assert!(all[3]["line"].is_null());
    assert!(all[3]["endLine"].is_null());

    // Reinício: reabrir Core e conferir diff e task
    drop(core);
    let reopened = Core::silent(&home)?;
    let diff = reopened
        .dispatch("diff", json!({ "id": run.id, "path": "limite.mjs" }))
        .await?;
    let reloaded = diff["comments"].as_array().unwrap();
    assert_eq!(reloaded.len(), 4);
    assert_eq!(reloaded[0]["side"], "old");
    assert_eq!(reloaded[1]["side"], "new");
    assert_eq!(reloaded[2]["scope"], "range");
    assert_eq!(reloaded[3]["scope"], "file");
    assert!(reloaded[3]["line"].is_null());

    let ctx = reopened
        .dispatch("task", json!({ "workspace": ws_id, "id": run.id }))
        .await?;
    assert_eq!(ctx["comments"].as_array().unwrap().len(), 4);
    Ok(())
}

#[tokio::test]
async fn comment_lifecycle_edit_reply_resolve_reopen_and_delivery() -> Result<()> {
    let (_tmp, home, core, _ws_id, run, version) = setup_isolated_run().await?;

    let created = core
        .dispatch(
            "comment",
            json!({
                "id": run.id,
                "path": "limite.mjs",
                "version": version,
                "scope": "line",
                "side": "new",
                "line": 1,
                "text": "Texto inicial"
            }),
        )
        .await?;
    let cid = created[0]["id"].as_str().unwrap().to_string();
    assert_eq!(created[0]["delivery"], "pending");
    assert_eq!(created[0]["resolution"], "open");
    assert_eq!(created[0]["status"], "pending");

    // Editar
    let edited = core
        .dispatch(
            "commentEdit",
            json!({
                "id": run.id,
                "commentId": cid,
                "currentVersion": version,
                "text": "Texto editado"
            }),
        )
        .await?;
    assert_eq!(edited[0]["text"], "Texto editado");
    assert!(edited[0]["updatedAt"].as_i64().is_some());

    // Responder
    let replied = core
        .dispatch(
            "commentReply",
            json!({
                "id": run.id,
                "commentId": cid,
                "currentVersion": version,
                "author": "Órbita",
                "authorKind": "agent",
                "text": "Vou corrigir no próximo ciclo"
            }),
        )
        .await?;
    let replies = replied[0]["replies"].as_array().unwrap();
    assert_eq!(replies.len(), 1);
    assert_eq!(replies[0]["author"], "Órbita");
    assert_eq!(replies[0]["authorKind"], "agent");
    assert_eq!(replies[0]["text"], "Vou corrigir no próximo ciclo");

    // Marcar envio preservando resolução aberta
    let sent = core
        .dispatch(
            "commentStatus",
            json!({
                "id": run.id,
                "commentId": cid,
                "currentVersion": version,
                "delivery": "sent",
                "sentRunId": run.id
            }),
        )
        .await?;
    assert_eq!(sent[0]["delivery"], "sent");
    assert_eq!(sent[0]["sentRunId"], run.id);
    assert_eq!(sent[0]["resolution"], "open");
    assert_eq!(sent[0]["status"], "sent");

    // Resolver preservando estado de envio
    let resolved = core
        .dispatch(
            "commentStatus",
            json!({
                "id": run.id,
                "commentId": cid,
                "currentVersion": version,
                "resolution": "resolved",
                "actor": "Maria"
            }),
        )
        .await?;
    assert_eq!(resolved[0]["resolution"], "resolved");
    assert_eq!(resolved[0]["resolvedBy"], "Maria");
    assert!(resolved[0]["resolvedAt"].as_i64().is_some());
    assert_eq!(resolved[0]["delivery"], "sent");
    assert_eq!(resolved[0]["status"], "resolved");

    // Reabrir mantendo histórico de envio
    let reopened_status = core
        .dispatch(
            "commentStatus",
            json!({
                "id": run.id,
                "commentId": cid,
                "currentVersion": version,
                "resolution": "open"
            }),
        )
        .await?;
    assert_eq!(reopened_status[0]["resolution"], "open");
    assert!(reopened_status[0]["resolvedAt"].is_null());
    assert_eq!(reopened_status[0]["delivery"], "sent");
    assert_eq!(reopened_status[0]["status"], "sent");

    // Reinício preserva ciclo completo
    drop(core);
    let reopened = Core::silent(&home)?;
    let diff = reopened
        .dispatch("diff", json!({ "id": run.id, "path": "limite.mjs" }))
        .await?;
    assert_eq!(diff["comments"][0]["text"], "Texto editado");
    assert_eq!(diff["comments"][0]["replies"].as_array().unwrap().len(), 1);
    assert_eq!(diff["comments"][0]["delivery"], "sent");
    assert_eq!(diff["comments"][0]["resolution"], "open");
    Ok(())
}

#[tokio::test]
async fn outdated_version_comments() -> Result<()> {
    let (_tmp, home, core, _ws_id, run, version_v1) = setup_isolated_run().await?;

    core.dispatch(
        "comment",
        json!({
            "id": run.id,
            "path": "limite.mjs",
            "version": version_v1,
            "scope": "line",
            "side": "new",
            "line": 2,
            "text": "Comentário da v1"
        }),
    )
    .await?;

    // Simular nova versão na cópia isolada da tentativa
    let work_file = home
        .join("runs")
        .join(&run.id)
        .join("work")
        .join("limite.mjs");
    fs::write(
        &work_file,
        "export function validar(x) {\n  return Number.isFinite(x) && x >= 0\n}\n",
    )?;

    let diff_v2 = core
        .dispatch("diff", json!({ "id": run.id, "path": "limite.mjs" }))
        .await?;
    let version_v2 = diff_v2["version"].as_str().unwrap().to_string();
    assert_ne!(version_v1, version_v2);
    assert_eq!(diff_v2["comments"].as_array().unwrap().len(), 1);
    assert_eq!(diff_v2["comments"][0]["outdated"], true);

    let after_new = core
        .dispatch(
            "comment",
            json!({
                "id": run.id,
                "path": "limite.mjs",
                "version": version_v2,
                "scope": "line",
                "side": "new",
                "line": 2,
                "text": "Comentário da v2"
            }),
        )
        .await?;
    assert_eq!(after_new[0]["outdated"], true);
    assert_eq!(after_new[1]["outdated"], false);
    Ok(())
}

#[tokio::test]
async fn migrates_legacy_databases_v0_v1_v2_without_inventing_side() -> Result<()> {
    for legacy_version in [0u32, 1u32, 2u32] {
        let temp = tempfile::tempdir()?;
        let home = temp.path().join(format!("legacy-v{legacy_version}"));
        let root = temp.path().join("repo");
        fs::create_dir_all(home.join("runs"))?;
        fs::create_dir(&root)?;
        fs::write(root.join("app.mjs"), "const a = 1\nconst b = 2\n")?;
        let root_canon = root.canonicalize()?;

        let db_path = home.join("ade.sqlite3");
        {
            let db = rusqlite::Connection::open(&db_path)?;
            if legacy_version < 2 {
                db.execute_batch(
                    "
                    CREATE TABLE workspaces (id TEXT PRIMARY KEY, updated INTEGER NOT NULL, data TEXT NOT NULL);
                    CREATE TABLE state (workspace TEXT NOT NULL, key TEXT NOT NULL, data TEXT NOT NULL, PRIMARY KEY(workspace,key));
                    CREATE TABLE runs (id TEXT PRIMARY KEY, workspace TEXT NOT NULL, session TEXT NOT NULL, status TEXT NOT NULL, created INTEGER NOT NULL, data TEXT NOT NULL);
                    CREATE TABLE events (seq INTEGER PRIMARY KEY AUTOINCREMENT, run TEXT NOT NULL, ts INTEGER NOT NULL, kind TEXT NOT NULL, payload TEXT NOT NULL);
                    CREATE TABLE comments (run TEXT NOT NULL, path TEXT NOT NULL, version TEXT NOT NULL, line INTEGER NOT NULL, text TEXT NOT NULL, ts INTEGER NOT NULL);
                    ",
                )?;
            } else {
                db.execute_batch(
                    "
                    CREATE TABLE workspaces (id TEXT PRIMARY KEY, updated INTEGER NOT NULL, data TEXT NOT NULL);
                    CREATE TABLE state (workspace TEXT NOT NULL, key TEXT NOT NULL, data TEXT NOT NULL, PRIMARY KEY(workspace,key));
                    CREATE TABLE runs (id TEXT PRIMARY KEY, workspace TEXT NOT NULL, session TEXT NOT NULL, status TEXT NOT NULL, created INTEGER NOT NULL, data TEXT NOT NULL, task_id TEXT NOT NULL DEFAULT '');
                    CREATE TABLE events (seq INTEGER PRIMARY KEY AUTOINCREMENT, run TEXT NOT NULL, ts INTEGER NOT NULL, kind TEXT NOT NULL, payload TEXT NOT NULL);
                    CREATE TABLE comments (run TEXT NOT NULL, path TEXT NOT NULL, version TEXT NOT NULL, line INTEGER NOT NULL, text TEXT NOT NULL, ts INTEGER NOT NULL);
                    CREATE TABLE session_labels (workspace TEXT NOT NULL, session TEXT NOT NULL, title TEXT NOT NULL DEFAULT '', pinned INTEGER NOT NULL DEFAULT 0, archived INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (workspace,session));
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
            let run_json = json!({
                "revision": 1, "id": "run-legado", "session": "sess-legado", "workspace": "ws-legado",
                "root": 0, "prompt": "Alteração legada", "agent": "Guia", "runtime": "claude",
                "model": "", "environment": "local", "profile": "", "mode": "isolated", "status": "completed",
                "created": 100, "started": 110, "finished": 210, "attempt": 1, "toolCalls": 0, "summary": "Ok"
            });
            if legacy_version < 2 {
                db.execute(
                    "INSERT INTO runs VALUES ('run-legado', 'ws-legado', 'sess-legado', 'completed', 100, ?1)",
                    [run_json.to_string()],
                )?;
            } else {
                db.execute(
                    "INSERT INTO runs VALUES ('run-legado', 'ws-legado', 'sess-legado', 'completed', 100, ?1, 'sess-legado')",
                    [run_json.to_string()],
                )?;
            }
            db.execute(
                "INSERT INTO comments VALUES ('run-legado', 'app.mjs', 'v-old', 0, 'Geral legado', 150)",
                [],
            )?;
            db.execute(
                "INSERT INTO comments VALUES ('run-legado', 'app.mjs', 'v-old', 5, 'Linha legado sem lado', 200)",
                [],
            )?;
            db.pragma_update(None, "user_version", legacy_version)?;
        }

        // Criar work/base isolados para diff também poder ser consultado se necessário
        let run_dir = home.join("runs").join("run-legado");
        fs::create_dir_all(run_dir.join("work"))?;
        fs::create_dir_all(run_dir.join("blobs"))?;
        fs::write(
            run_dir.join("work").join("app.mjs"),
            "const a = 1\nconst b = 3\n",
        )?;
        fs::write(
            run_dir.join("base.json"),
            json!({"head": null, "worktree": false, "files": {}, "excluded": [], "modes": {}})
                .to_string(),
        )?;

        let core = Core::silent(&home)?;
        let ctx = core
            .dispatch(
                "task",
                json!({ "workspace": "ws-legado", "id": "run-legado" }),
            )
            .await?;
        let comments = ctx["comments"].as_array().unwrap();
        assert_eq!(comments.len(), 2, "v{legacy_version}: {comments:?}");

        // line=0 virou scope="file", line=null, side=null
        assert_eq!(comments[0]["scope"], "file");
        assert!(comments[0]["line"].is_null());
        assert!(comments[0]["side"].is_null());
        assert_eq!(comments[0]["legacy"], true);

        // line=5 virou scope="line", line=5, side=null (NÃO inventa lado!)
        assert_eq!(comments[1]["scope"], "line");
        assert_eq!(comments[1]["line"], 5);
        assert!(comments[1]["side"].is_null());
        assert_eq!(comments[1]["legacy"], true);

        // Operar ciclo de vida em comentário legado preserva side=null
        let legacy_id = comments[1]["id"].as_str().unwrap().to_string();
        core.dispatch(
            "commentEdit",
            json!({ "id": "run-legado", "commentId": legacy_id, "text": "Linha legado editada" }),
        )
        .await?;
        core.dispatch(
            "commentReply",
            json!({ "id": "run-legado", "commentId": legacy_id, "text": "Resposta legado" }),
        )
        .await?;
        let resolved = core
            .dispatch(
                "commentStatus",
                json!({ "id": "run-legado", "commentId": legacy_id, "resolution": "resolved" }),
            )
            .await?;
        assert!(resolved[1]["side"].is_null());
        assert_eq!(resolved[1]["resolution"], "resolved");
        assert_eq!(resolved[1]["replies"].as_array().unwrap().len(), 1);

        drop(core);
        {
            let db = rusqlite::Connection::open(&db_path)?;
            let v: u32 = db.query_row("PRAGMA user_version", [], |r| r.get(0))?;
            assert_eq!(v, 3);
        }
        // Reabrir para provar idempotência
        let reopened = Core::silent(&home)?;
        let ctx_again = reopened
            .dispatch(
                "task",
                json!({ "workspace": "ws-legado", "id": "run-legado" }),
            )
            .await?;
        assert_eq!(ctx_again["comments"].as_array().unwrap().len(), 2);
        assert!(ctx_again["comments"][1]["side"].is_null());
    }
    Ok(())
}

#[tokio::test]
async fn validates_limits_and_rejects_invalid_inputs() -> Result<()> {
    let (tmp, _home, core, ws_id, run, version) = setup_isolated_run().await?;

    // Outro workspace para testar fronteira de sentRunId
    let other_root = tmp.path().join("other-repo");
    fs::create_dir(&other_root)?;
    let other_ws = core
        .dispatch("open", json!({ "roots": [other_root] }))
        .await?;
    let other_ws_id = other_ws["id"].as_str().unwrap().to_string();
    core.dispatch(
        "trust",
        json!({ "workspace": other_ws_id, "trusted": true }),
    )
    .await?;
    let other_cfg = json!({
        "adapters": [{ "id": "ok", "name": "Ok", "kind": "cli", "command": ["sh", "-c", "cat >/dev/null; echo ok"] }]
    });
    core.dispatch(
        "saveConfig",
        json!({ "workspace": other_ws_id, "config": other_cfg }),
    )
    .await?;
    let other_run = core.start(Request {
        workspace: other_ws_id,
        runtime: "ok".into(),
        prompt: "Outro projeto".into(),
        mode: Mode::Read,
        ..Request::default()
    })?;
    let other_run =
        tokio::time::timeout(Duration::from_secs(10), core.wait(&other_run.id)).await??;
    assert_ne!(ws_id, other_run.workspace);

    let invalid_payloads: Vec<(&str, Value)> = vec![
        (
            "comment",
            json!({ "id": run.id, "path": "limite.mjs", "version": version, "scope": "file", "text": "   " }),
        ),
        (
            "comment",
            json!({ "id": run.id, "path": "limite.mjs", "version": version, "scope": "file", "text": "x".repeat(8193) }),
        ),
        (
            "comment",
            json!({ "id": run.id, "path": "limite.mjs", "version": version, "scope": "invalid", "text": "ok" }),
        ),
        (
            "comment",
            json!({ "id": run.id, "path": "limite.mjs", "version": version, "scope": "line", "side": "both", "line": 1, "text": "ok" }),
        ),
        (
            "comment",
            json!({ "id": run.id, "path": "limite.mjs", "version": version, "scope": "file", "line": 2, "text": "ok" }),
        ),
        (
            "comment",
            json!({ "id": run.id, "path": "limite.mjs", "version": version, "scope": "file", "side": "new", "text": "ok" }),
        ),
        (
            "comment",
            json!({ "id": run.id, "path": "limite.mjs", "version": version, "scope": "line", "side": "new", "line": -1, "text": "ok" }),
        ),
        (
            "comment",
            json!({ "id": run.id, "path": "limite.mjs", "version": version, "scope": "range", "line": 1, "endLine": 3, "text": "ok" }),
        ),
        (
            "comment",
            json!({ "id": run.id, "path": "limite.mjs", "version": version, "scope": "range", "side": "new", "line": 4, "endLine": 2, "text": "ok" }),
        ),
        (
            "comment",
            json!({ "id": run.id, "path": "limite.mjs", "version": version, "scope": "range", "side": "new", "line": 1, "endLine": 10005, "text": "ok" }),
        ),
        (
            "comment",
            json!({ "id": run.id, "path": "limite.mjs", "version": version, "scope": "file", "author": "a".repeat(81), "text": "ok" }),
        ),
        (
            "comment",
            json!({ "id": run.id, "path": "limite.mjs", "version": version, "scope": "file", "author": "João\nSilva", "text": "ok" }),
        ),
        (
            "comment",
            json!({ "id": run.id, "path": "limite.mjs", "version": version, "scope": "file", "authorKind": "root", "text": "ok" }),
        ),
        (
            "comment",
            json!({ "id": run.id, "path": "limite.mjs", "version": version, "scope": "file", "snippet": "s".repeat(1025), "text": "ok" }),
        ),
        (
            "commentEdit",
            json!({ "id": run.id, "commentId": "inexistente-1", "text": "ok" }),
        ),
        (
            "commentReply",
            json!({ "id": run.id, "commentId": "inexistente-1", "text": "ok" }),
        ),
    ];
    for (action, payload) in invalid_payloads {
        assert!(
            core.dispatch(action, payload.clone()).await.is_err(),
            "esperava erro para {action}: {payload}"
        );
    }

    // Criar comentário válido para testar limites de status, replies e contagem por arquivo
    let created = core
        .dispatch(
            "comment",
            json!({
                "id": run.id,
                "path": "limite.mjs",
                "version": version,
                "scope": "file",
                "text": "Base de validação"
            }),
        )
        .await?;
    let cid = created[0]["id"].as_str().unwrap().to_string();

    // sentRunId de outro workspace deve falhar; commentId em outra run deve falhar
    assert!(
        core.dispatch(
            "commentStatus",
            json!({ "id": run.id, "commentId": cid, "delivery": "sent", "sentRunId": other_run.id }),
        )
        .await
        .is_err()
    );
    assert!(
        core.dispatch(
            "commentEdit",
            json!({ "id": other_run.id, "commentId": cid, "text": "Tentativa cruzada" }),
        )
        .await
        .is_err()
    );
    assert!(
        core.dispatch(
            "commentStatus",
            json!({ "id": run.id, "commentId": cid, "resolution": "closed" }),
        )
        .await
        .is_err()
    );

    // Limite de 200 respostas por comentário
    for i in 0..200 {
        core.dispatch(
            "commentReply",
            json!({ "id": run.id, "commentId": cid, "text": format!("Resposta {i}") }),
        )
        .await?;
    }
    assert!(
        core.dispatch(
            "commentReply",
            json!({ "id": run.id, "commentId": cid, "text": "Resposta 201" }),
        )
        .await
        .is_err()
    );

    // Limite de 500 comentários por arquivo (já existe 1)
    for i in 1..500 {
        core.dispatch(
            "comment",
            json!({
                "id": run.id,
                "path": "limite.mjs",
                "version": version,
                "scope": "file",
                "text": format!("Nota {i}")
            }),
        )
        .await?;
    }
    assert!(
        core.dispatch(
            "comment",
            json!({
                "id": run.id,
                "path": "limite.mjs",
                "version": version,
                "scope": "file",
                "text": "Excedente 501"
            }),
        )
        .await
        .is_err()
    );
    Ok(())
}
