use ade_core::{Core, sha};
use anyhow::Result;
use serde_json::json;
use std::{fs, sync::Arc, time::Duration};

#[tokio::test]
async fn multi_root_search_without_agents_and_restore() -> Result<()> {
    let tmp = tempfile::tempdir()?;
    let home = tmp.path().join("state");
    let a = tmp.path().join("api");
    let b = tmp.path().join("web");
    fs::create_dir(&a)?;
    fs::create_dir(&b)?;
    fs::write(a.join("file.txt"), "Contrato")?;
    fs::write(b.join("readme.md"), "teste\ncontrato")?;
    let core = Core::silent(&home)?;
    let w = core.dispatch("open", json!({"roots":[a,b]})).await?;
    let id = &w["id"];
    assert_eq!(w["trusted"], false);
    let rows = core
        .dispatch("search", json!({"workspace":id,"query":"contrato"}))
        .await?;
    assert_eq!(rows["results"].as_array().unwrap().len(), 2);
    assert_eq!(rows["results"][1]["line"], 2);
    assert_eq!(
        core.dispatch("index", json!({"workspace":id})).await?["enabled"],
        false
    );
    assert_eq!(
        core.dispatch("index", json!({"workspace":id,"enabled":true}))
            .await?["count"],
        2
    );
    let names = core
        .dispatch(
            "search",
            json!({"workspace":id,"query":"readme","names":true}),
        )
        .await?;
    assert_eq!(names["indexed"], true);
    assert_eq!(names["results"][0]["root"], 1);
    core.dispatch(
        "write",
        json!({"workspace":id,"path":"new.md","content":"texto"}),
    )
    .await?;
    let names = core
        .dispatch("search", json!({"workspace":id,"query":"new","names":true}))
        .await?;
    assert_eq!(names["results"][0]["path"], "new.md");
    let read = core
        .dispatch("read", json!({"workspace":id,"root":0,"path":"file.txt"}))
        .await?;
    assert_eq!(read["hash"], sha(b"Contrato"));
    core.dispatch(
        "saveState",
        json!({"workspace":id,"key":"layout","data":{"split":true}}),
    )
    .await?;
    drop(core);
    let reopened = Core::silent(&home)?;
    let info = reopened
        .dispatch("workspace", json!({"workspace":id}))
        .await?;
    assert_eq!(info["layout"]["split"], true);
    assert_eq!(info["config"]["agents"], json!([]));
    Ok(())
}

#[cfg(unix)]
#[tokio::test]
async fn real_pty_needs_trust_supports_resize_and_closes() -> Result<()> {
    let home = tempfile::tempdir()?;
    let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel();
    let core = Core::new(
        home.path(),
        Arc::new(move |event, v| {
            if event == "pty" || event == "ptyExit" {
                let _ = tx.send(v);
            }
        }),
    )?;
    let w = core.dispatch("sample", json!({})).await?;
    let params =
        json!({"workspace":w["id"],"id":"console","environment":"local","cols":94,"rows":31});
    assert!(core.dispatch("ptyStart", params.clone()).await.is_err());
    core.dispatch("trust", json!({"workspace":w["id"],"trusted":true}))
        .await?;
    core.dispatch("ptyStart", params).await?;
    core.dispatch("ptyResize", json!({"id":"console","cols":96,"rows":33}))
        .await?;
    core.dispatch(
        "ptyWrite",
        json!({"id":"console","data":"stty size; test -t 0 && printf 'PTY_%s\\n' OK\r"}),
    )
    .await?;
    let mut bytes = vec![];
    tokio::time::timeout(Duration::from_secs(10), async {
        while let Some(message) = rx.recv().await {
            if let Some(values) = message["bytes"].as_array() {
                bytes.extend(values.iter().map(|n| n.as_u64().unwrap() as u8));
                let s = String::from_utf8_lossy(&bytes);
                if s.contains("33 96") && s.contains("PTY_OK") {
                    return;
                }
            }
        }
        panic!("Terminal finalizado antes da resposta")
    })
    .await?;
    core.dispatch("ptyClose", json!({"id":"console"})).await?;
    assert!(
        core.dispatch("ptyWrite", json!({"id":"console","data":"exit\r"}))
            .await
            .is_err()
    );
    Ok(())
}

#[tokio::test]
async fn draft_state_persists_per_workspace_and_stays_isolated() -> Result<()> {
    let tmp = tempfile::tempdir()?;
    let home = tmp.path().join("state");
    let a = tmp.path().join("alpha");
    let b = tmp.path().join("beta");
    fs::create_dir(&a)?;
    fs::create_dir(&b)?;

    let core = Core::silent(&home)?;
    let ws_a = core.dispatch("open", json!({"roots":[a]})).await?;
    let ws_b = core.dispatch("open", json!({"roots":[b]})).await?;
    let id_a = ws_a["id"].as_str().unwrap().to_string();
    let id_b = ws_b["id"].as_str().unwrap().to_string();

    let draft_payload = json!({
        "version": 1,
        "task": {
            "prompt": "Rascunho isolado do projeto Alpha",
            "agent": "",
            "profile": "",
            "runtime": "claude",
            "provider": "",
            "model": "",
            "mode": "isolated",
            "environment": "local",
            "root": 0,
            "previous": "",
            "resume": false,
            "handoff": "full",
            "inputs": [],
            "required": ["history"],
            "sources": [{"root": 0, "path": "src/main.ts"}]
        },
        "recoverable": null,
        "replies": {"run-1": "Continuar ajuste"},
        "open": true,
        "updated": 123456
    });

    core.dispatch(
        "saveState",
        json!({"workspace": &id_a, "key": "draft", "data": draft_payload}),
    )
    .await?;

    assert!(
        core.dispatch(
            "saveState",
            json!({"workspace": &id_a, "key": "unknown", "data": {}}),
        )
        .await
        .is_err()
    );

    drop(core);

    let reopened = Core::silent(&home)?;
    let info_a = reopened
        .dispatch("workspace", json!({"workspace": &id_a}))
        .await?;
    let info_b = reopened
        .dispatch("workspace", json!({"workspace": &id_b}))
        .await?;

    assert_eq!(info_a["draft"], draft_payload);
    assert_eq!(info_b["draft"], serde_json::Value::Null);
    Ok(())
}
