use ade_core::Core;
use anyhow::Result;
use serde_json::{Value, json};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpListener;

const KEY: &str = "chave-de-teste-123";

/// Local provider: 200 for the right key and model, 401 otherwise. The body always echoes the key.
async fn serve() -> Result<String> {
    let listener = TcpListener::bind("127.0.0.1:0").await?;
    let url = format!("http://{}/v1", listener.local_addr()?);
    tokio::spawn(async move {
        loop {
            let Ok((mut socket, _)) = listener.accept().await else {
                return;
            };
            tokio::spawn(async move {
                let mut buf = vec![0u8; 8192];
                let n = socket.read(&mut buf).await.unwrap_or(0);
                let text = String::from_utf8_lossy(&buf[..n]).to_string();
                let authorized = text.contains(&format!("authorization: Bearer {KEY}"))
                    || text.contains(&format!("Authorization: Bearer {KEY}"));
                let status = match (authorized, text.contains("\"model\":\"existe\"")) {
                    (false, _) => "401 Unauthorized",
                    (true, false) => "404 Not Found",
                    (true, true) => "200 OK",
                };
                let body = format!("{{\"echo\":\"{KEY}\"}}");
                let reply = format!(
                    "HTTP/1.1 {status}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                    body.len()
                );
                let _ = socket.write_all(reply.as_bytes()).await;
            });
        }
    });
    Ok(url)
}

async fn setup(core: &Core, url: &str) -> Result<Value> {
    let w = core.dispatch("sample", json!({})).await?;
    let mut config = core
        .dispatch("workspace", json!({"workspace":w["id"]}))
        .await?["config"]
        .clone();
    config["providers"] = json!([{"id":"local","name":"Local","url":url,"credential":"",
        "models":["existe"],"inputPrice":null,"outputPrice":null}]);
    core.dispatch("saveConfig", json!({"workspace":w["id"],"config":config}))
        .await?;
    Ok(w["id"].clone())
}

#[tokio::test]
async fn provider_test_reports_category_without_exposing_the_key() -> Result<()> {
    let home = tempfile::tempdir()?;
    let core = Core::silent(home.path())?;
    let ws = setup(&core, &serve().await?).await?;
    let run = |model: &str, value: &str| {
        core.dispatch(
            "testProvider",
            json!({"workspace":ws,"id":"local","model":model,"value":value}),
        )
    };
    let ok = run("existe", KEY).await?;
    assert_eq!(
        (ok["ok"].clone(), ok["kind"].clone()),
        (json!(true), json!("ok"))
    );
    let refused = run("existe", "outra-chave").await?;
    assert_eq!(
        (
            refused["ok"].clone(),
            refused["kind"].clone(),
            refused["status"].clone()
        ),
        (json!(false), json!("key"), json!(401))
    );
    let missing = run("inexistente", KEY).await?;
    assert_eq!(missing["kind"], "model");
    for reply in [&ok, &refused, &missing] {
        let text = reply.to_string();
        assert!(
            !text.contains(KEY) && !text.contains("outra-chave"),
            "{text}"
        );
    }
    assert!(run("  ", KEY).await.is_err());
    assert!(
        core.dispatch(
            "testProvider",
            json!({"workspace":ws,"id":"nao-existe","model":"existe"})
        )
        .await
        .is_err()
    );
    Ok(())
}

#[tokio::test]
async fn provider_test_reports_unreachable_endpoint() -> Result<()> {
    let home = tempfile::tempdir()?;
    let core = Core::silent(home.path())?;
    let closed = TcpListener::bind("127.0.0.1:0").await?;
    let url = format!("http://{}/v1", closed.local_addr()?);
    drop(closed);
    let ws = setup(&core, &url).await?;
    let reply = core
        .dispatch(
            "testProvider",
            json!({"workspace":ws,"id":"local","model":"existe"}),
        )
        .await?;
    assert_eq!(
        (reply["ok"].clone(), reply["kind"].clone()),
        (json!(false), json!("network"))
    );
    Ok(())
}
