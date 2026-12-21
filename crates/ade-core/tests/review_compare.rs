#![cfg(unix)]
use ade_core::{Core, Mode, Request};
use anyhow::Result;
use serde_json::json;
use std::{fs, path::PathBuf, time::Duration};

async fn setup_workspace(git_repo: bool) -> Result<(tempfile::TempDir, Core, String, PathBuf)> {
    let tmp = tempfile::tempdir()?;
    let home = tmp.path().join("data");
    let root = tmp.path().join("app");
    fs::create_dir(&root)?;
    fs::write(root.join("app.txt"), "um\n2\n3\n4\n5\n6\n7\n8\n9\ndez\n")?;
    fs::write(root.join("obsolete.txt"), "apagar\n")?;
    if git_repo {
        for args in [
            vec!["init", "-q"],
            vec!["add", "."],
            vec!["commit", "-qm", "init"],
        ] {
            let out = std::process::Command::new("git")
                .current_dir(&root)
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
                .args(&args)
                .output()?;
            anyhow::ensure!(out.status.success(), "git failed");
        }
    }
    let core = Core::silent(&home)?;
    let ws = core.dispatch("open", json!({"roots": [root]})).await?;
    let ws_id = ws["id"].as_str().unwrap().to_string();
    core.dispatch("trust", json!({"workspace": ws_id, "trusted": true}))
        .await?;
    let cfg = json!({
        "adapters": [
            {
                "id": "round1",
                "name": "Round 1",
                "kind": "cli",
                "command": [
                    "node",
                    "-e",
                    "const fs=require('node:fs'); let t=fs.readFileSync('app.txt','utf8'); t=t.replace('um','UM').replace('dez','DEZ'); fs.writeFileSync('app.txt', t); fs.writeFileSync('extra.txt','v1\\n');"
                ]
            },
            {
                "id": "round2",
                "name": "Round 2",
                "kind": "cli",
                "command": [
                    "node",
                    "-e",
                    "const fs=require('node:fs'); let t=fs.readFileSync('app.txt','utf8'); t=t.replace('DEZ','DEZ_V2'); fs.writeFileSync('app.txt', t); fs.writeFileSync('extra.txt','v2\\n'); fs.unlinkSync('obsolete.txt');"
                ]
            },
            {
                "id": "direct",
                "name": "Direct",
                "kind": "cli",
                "command": ["node", "-e", "console.log('ok')"]
            }
        ]
    });
    core.dispatch("saveConfig", json!({"workspace": ws_id, "config": cfg}))
        .await?;
    Ok((tmp, core, ws_id, root))
}

#[tokio::test]
async fn compare_attempts_partial_hunk_apply_and_discard() -> Result<()> {
    let (_tmp, core, ws_id, root) = setup_workspace(true).await?;

    let mut req1 = Request {
        workspace: ws_id.clone(),
        runtime: "round1".into(),
        prompt: "Primeira rodada".into(),
        mode: Mode::Isolated,
        ..Request::default()
    };
    let r1 = core.start(req1.clone())?;
    let done1 = tokio::time::timeout(Duration::from_secs(10), core.wait(&r1.id)).await??;
    assert_eq!(done1.status, "completed");

    let check1 = core
        .dispatch("proposalCheck", json!({"workspace": ws_id, "id": r1.id}))
        .await?;
    assert_eq!(check1["available"], true);
    let ver1 = check1["version"].as_str().unwrap().to_string();

    req1.runtime = "round2".into();
    req1.prompt = "Segunda rodada".into();
    req1.proposal_from = Some(r1.id.clone());
    req1.proposal_version = Some(ver1);
    let r2 = core.start(req1)?;
    let done2 = tokio::time::timeout(Duration::from_secs(10), core.wait(&r2.id)).await??;
    assert_eq!(done2.status, "completed");

    // Compare round 2 against round 1
    let cmp_changes = core
        .dispatch("changes", json!({"id": r2.id, "compareTo": r1.id}))
        .await?;
    let items = cmp_changes.as_array().unwrap();
    assert_eq!(items.len(), 3);
    let paths: Vec<_> = items.iter().map(|i| i["path"].as_str().unwrap()).collect();
    assert_eq!(paths, vec!["app.txt", "extra.txt", "obsolete.txt"]);
    assert_eq!(items[2]["kind"], "deleted");

    let cmp_diff = core
        .dispatch(
            "diff",
            json!({"id": r2.id, "path": "app.txt", "compareTo": r1.id}),
        )
        .await?;
    assert_eq!(cmp_diff["hunks"].as_array().unwrap().len(), 1);
    assert!(cmp_diff["before"].as_str().unwrap().contains("DEZ"));
    assert!(cmp_diff["after"].as_str().unwrap().contains("DEZ_V2"));

    // Partial hunk apply from r2: only hunk 0 ("um" -> "UM"), leave hunk 1 ("dez") unapplied
    let base_diff = core
        .dispatch("diff", json!({"id": r2.id, "path": "app.txt"}))
        .await?;
    assert_eq!(base_diff["hunks"].as_array().unwrap().len(), 2);
    let ver = base_diff["version"].as_str().unwrap();
    let preview = core
        .dispatch(
            "review",
            json!({"id": r2.id, "path": "app.txt", "version": ver, "hunks": [0]}),
        )
        .await?;
    let token = preview["token"].as_str().unwrap();
    core.dispatch(
        "apply",
        json!({"id": r2.id, "path": "app.txt", "version": ver, "hunks": [0], "token": token}),
    )
    .await?;
    let disk = fs::read_to_string(root.join("app.txt"))?;
    assert!(disk.starts_with("UM\n"));
    assert!(disk.ends_with("\ndez\n"));
    assert!(root.join("obsolete.txt").exists());
    assert!(!root.join("extra.txt").exists());

    // Direct run cannot be discarded
    let r_direct = core.start(Request {
        workspace: ws_id.clone(),
        runtime: "direct".into(),
        prompt: "Leitura".into(),
        mode: Mode::Read,
        ..Request::default()
    })?;
    tokio::time::timeout(Duration::from_secs(10), core.wait(&r_direct.id)).await??;
    assert!(
        core.dispatch("discard", json!({"id": r_direct.id, "confirm": true}))
            .await
            .is_err()
    );

    // Discard r2 requires confirm: true
    assert!(
        core.dispatch("discard", json!({"id": r2.id, "confirm": false}))
            .await
            .is_err()
    );
    let discarded = core
        .dispatch("discard", json!({"id": r2.id, "confirm": true}))
        .await?;
    assert_eq!(discarded["discarded"], true);

    // History preserved, work copy gone, original files untouched
    let run_still_there = core.dispatch("run", json!({"id": r2.id})).await?;
    assert_eq!(run_still_there["id"], r2.id);
    assert!(
        core.dispatch("changes", json!({"id": r2.id}))
            .await
            .is_err()
    );
    let events = core.dispatch("events", json!({"id": r2.id})).await?;
    assert!(
        events
            .as_array()
            .unwrap()
            .iter()
            .any(|e| e["kind"] == "discarded")
    );
    let check2 = core
        .dispatch("proposalCheck", json!({"workspace": ws_id, "id": r2.id}))
        .await?;
    assert_eq!(check2["available"], false);
    assert_eq!(check2["expired"], true);
    assert!(root.join("obsolete.txt").exists());
    assert!(!root.join("extra.txt").exists());
    Ok(())
}
