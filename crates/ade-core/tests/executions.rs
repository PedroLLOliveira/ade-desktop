#![cfg(unix)]
use ade_core::{Core, Mode, Request, Run, TaskIntent, sha};
use anyhow::{Context, Result, ensure};
use serde_json::{Value, json};
use std::{fs, path::Path, process::Command, time::Duration};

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
struct Setup {
    _tmp: tempfile::TempDir,
    root: std::path::PathBuf,
    home: std::path::PathBuf,
    core: Core,
    workspace: String,
}
impl Setup {
    async fn new(git_repo: bool) -> Result<Self> {
        let temp = tempfile::tempdir()?;
        let home = temp.path().join("data");
        let root = temp.path().join("app");
        fs::create_dir(&root)?;
        fs::write(root.join("app.txt"), "um\n2\n3\n4\n5\n6\n7\n8\n9\ndez\n")?;
        fs::write(root.join("rules.md"), "Guarde a versão original")?;
        if git_repo {
            git(&root, &["init", "-q"])?;
            git(&root, &["add", "."])?;
            git(&root, &["commit", "-qm", "início"])?;
        }
        let core = Core::silent(&home)?;
        let w = core.dispatch("open", json!({"roots":[root]})).await?;
        let ws = w["id"].as_str().unwrap();
        core.dispatch("trust", json!({"workspace":ws,"trusted":true}))
            .await?;
        let cfg = json!({
            "profiles":[{"id":"team","name":"Equipe","instructions":"Revisar","sources":[{"root":0,"path":"rules.md"}]}],
            "adapters":[
                {"id":"a","name":"A","kind":"cli","command":["sh","-ec","cat >/dev/null; sleep 0.15; sed '1s/um/um alterado/' app.txt > app.tmp; mv app.tmp app.txt; echo novo > a.txt; echo Feito"]},
                {"id":"b","name":"B","kind":"cli","command":["sh","-ec","cat >/dev/null; sleep 0.15; sed '10s/dez/dez alterado/' app.txt > app.tmp; mv app.tmp app.txt; echo novo > b.txt; echo Feito"]},
                {"id":"slow","name":"Lento","kind":"cli","command":["sh","-c","cat >/dev/null; echo esperando; sleep 30"]},
                {"id":"error","name":"Falha","kind":"cli","command":["sh","-c","cat >/dev/null; echo falhou >&2; exit 3"]},
                {"id":"acp","name":"ACP","kind":"acp","command":["node",concat!(env!("CARGO_MANIFEST_DIR"),"/../../tests/fixtures/acp.mjs")]}
            ]
        });
        core.dispatch("saveConfig", json!({"workspace":ws,"config":cfg}))
            .await?;
        Ok(Self {
            _tmp: temp,
            root,
            home,
            core,
            workspace: ws.into(),
        })
    }
    fn request(&self, runtime: &str) -> Request {
        Request {
            workspace: self.workspace.clone(),
            runtime: runtime.into(),
            prompt: "Atualizar contrato".into(),
            profile: "team".into(),
            mode: Mode::Isolated,
            ..Request::default()
        }
    }
    async fn wait(&self, id: &str) -> Result<Run> {
        tokio::time::timeout(Duration::from_secs(10), self.core.wait(id)).await?
    }
}
#[tokio::test]
async fn sessions_keep_labels_search_and_limited_handoffs() -> Result<()> {
    let s = Setup::new(false).await?;
    let core = &s.core;
    let ws = &s.workspace;
    let first = core.start(s.request("a"))?;
    let r = s.wait(&first.id).await?;
    assert_eq!(r.status, "completed");
    let mut req = s.request("a");
    req.prompt = "Segunda análise".into();
    req.previous = first.id.clone();
    req.handoff = ade_core::Handoff::Answer;
    let preview = core.compose(req.clone())?;
    assert!(preview.composed.contains("Feito"));
    assert!(
        !preview.composed.contains("Atualizar contrato") && !preview.composed.contains("a.txt")
    );
    req.resume = true;
    assert!(core.compose(req.clone()).is_err());
    req.resume = false;
    let second = core.start(req)?;
    s.wait(&second.id).await?;
    let patch = json!({"workspace":ws,"id":second.id,"patch":{"title":"Avaliação de pagamentos","pinned":true}});
    core.dispatch("sessionEdit", patch).await?;
    let wrong = json!({"workspace":"other","id":second.id,"patch":{"archived":true}});
    assert!(core.dispatch("sessionEdit", wrong).await.is_err());
    let reopened = Core::silent(&s.home)?;
    let search = reopened
        .dispatch("sessions", json!({"workspace":ws,"query":"contrato"}))
        .await?;
    assert_eq!(search["sessions"][0]["run"]["id"], r.id);
    let pins = reopened
        .dispatch(
            "sessions",
            json!({"workspace":ws,"scope":"pinned","query":"AVALIAÇÃO"}),
        )
        .await?;
    assert_eq!(pins["count"], 1);
    assert_eq!(pins["sessions"][0]["total"], 2);
    assert_eq!(pins["sessions"][0]["run"]["id"], second.id);
    let edit = json!({"workspace":ws,"id":r.id,"patch":{"archived":true}});
    reopened.dispatch("sessionEdit", edit).await?;
    assert_eq!(
        core.dispatch("sessions", json!({"workspace":ws})).await?["count"],
        0
    );
    assert_eq!(
        core.dispatch("sessions", json!({"workspace":ws,"scope":"archived"}))
            .await?["count"],
        1
    );
    let mut again = s.request("a");
    again.previous = second.id;
    let third = core.start(again)?;
    let edit = json!({"workspace":ws,"id":r.id,"patch":{"archived":true}});
    assert!(core.dispatch("sessionEdit", edit).await.is_err());
    s.wait(&third.id).await?;
    assert_eq!(
        core.dispatch("sessions", json!({"workspace":ws})).await?["count"],
        1
    );
    Ok(())
}

#[tokio::test]
async fn composer_intents_cannot_escalate_read_only_access() -> Result<()> {
    let s = Setup::new(false).await?;
    let mut request = s.request("claude");
    for (intent, label) in [
        (TaskIntent::Ask, "Perguntar"),
        (TaskIntent::Plan, "Planejar"),
        (TaskIntent::Review, "Revisar"),
    ] {
        request.intent = Some(intent);
        request.mode = Mode::Read;
        let input = s.core.compose(request.clone())?;
        assert!(input.composed.contains(&format!("Modo {label}.")));
        assert!(!input.has("write") && !input.has("command"));
        request.mode = Mode::Direct;
        request.direct_approved = true;
        assert!(s.core.start(request.clone()).is_err());
        request.mode = Mode::Isolated;
        assert!(s.core.start(request.clone()).is_err());
    }
    request.intent = Some(TaskIntent::Implement);
    request.mode = Mode::Isolated;
    assert!(
        s.core
            .compose(request.clone())?
            .composed
            .contains("Modo Implementar.")
    );
    request.mode = Mode::Direct;
    request.direct_approved = false;
    let blocked = s.core.compose(request)?.blocked;
    assert!(
        blocked
            .iter()
            .any(|reason| reason == "Confirme o uso do checkout atual.")
    );
    Ok(())
}

#[tokio::test]
async fn editor_excerpt_is_frozen_and_read_only() -> Result<()> {
    let s = Setup::new(false).await?;
    let mut req = s.request("a");
    req.mode = Mode::Read;
    req.excerpt = Some(ade_core::EditorExcerpt {
        path: "app.txt".into(),
        text: "editado".into(),
        start: 4,
        line: 2,
        hash: sha(b"123\neditado"),
    });
    let input = s.core.compose(req.clone())?;
    assert!(input.composed.contains("editado"));
    assert!(!input.composed.contains("123\neditado"));
    assert!(!input.has("write"));
    req.mode = Mode::Isolated;
    assert!(s.core.compose(req.clone()).is_err());
    req.mode = Mode::Read;
    req.excerpt.as_mut().unwrap().path = "../outside".into();
    assert!(s.core.compose(req).is_err());
    Ok(())
}

#[tokio::test]
async fn parallel_worktrees_three_way_review_and_manual_change() -> Result<()> {
    let s = Setup::new(true).await?;
    let first = s.core.start(s.request("a"))?;
    let second = s.core.start(s.request("b"))?;
    let a = s.wait(&first.id).await?;
    let b = s.wait(&second.id).await?;
    assert_eq!(a.status, "completed", "{:?}", a.error);
    assert_eq!(b.status, "completed", "{:?}", b.error);
    assert_eq!(a.base, b.base);
    assert_eq!(git(&s.root, &["worktree", "list"])?.lines().count(), 3);
    let merged=s.core.dispatch("combine",json!({"workspace":s.workspace,"ids":[a.id,b.id],"command":"grep 'dez alterado' app.txt"})).await?;
    assert_eq!(merged["runs"][0]["status"], "completed", "{merged}");
    assert_eq!(merged["check"]["code"], 0);
    let changes = s
        .core
        .dispatch("changes", json!({"id":merged["runs"][0]["id"]}))
        .await?;
    assert_eq!(changes.as_array().unwrap().len(), 3);
    let original = fs::read_to_string(s.root.join("app.txt"))?;
    assert!(original.starts_with("um\n"));
    assert!(!s.root.join("a.txt").exists());
    let manual = original.replace("5\n", "intervenção manual\n");
    let info = s
        .core
        .dispatch("diff", json!({"id":a.id,"path":"app.txt"}))
        .await?;
    let mut sel = json!({"id":a.id,"path":"app.txt","hunks":[0],"version":info["version"],"buffer":manual,"bufferHash":sha(original.as_bytes())});
    let merged = s.core.dispatch("review", sel.clone()).await?;
    assert_eq!(merged["conflict"], false);
    sel["token"] = merged["token"].clone();
    let approved = s.core.dispatch("apply", sel).await?;
    assert_eq!(approved["bufferOnly"], true);
    assert_eq!(fs::read_to_string(s.root.join("app.txt"))?, original);
    let text = approved["merged"].as_str().unwrap();
    assert!(text.contains("intervenção manual") && text.contains("um alterado"));
    s.core.dispatch("write",json!({"workspace":s.workspace,"path":"app.txt","hash":sha(original.as_bytes()),"content":text})).await?;
    let diff = s
        .core
        .dispatch("diff", json!({"id":b.id,"path":"app.txt"}))
        .await?;
    let mut sel = json!({"id":b.id,"path":"app.txt","hunks":[0],"version":diff["version"]});
    let review = s.core.dispatch("review", sel.clone()).await?;
    assert_eq!(review["conflict"], false);
    sel["token"] = review["token"].clone();
    fs::write(
        s.root.join("app.txt"),
        text.replace("7\n", "outra alteração\n"),
    )?;
    assert!(s.core.dispatch("apply", sel.clone()).await.is_err());
    sel["token"] = s.core.dispatch("review", sel.clone()).await?["token"].clone();
    s.core.dispatch("apply", sel).await?;
    let final_text = fs::read_to_string(s.root.join("app.txt"))?;
    assert!(
        [
            "um alterado",
            "dez alterado",
            "outra alteração",
            "intervenção manual"
        ]
        .iter()
        .all(|w| final_text.contains(w))
    );
    let check = s.core.verify(&a.id, "grep 'um alterado' app.txt").await?;
    assert_eq!(check["code"], 0);
    let reopen = Core::silent(&s.home)?;
    let page = reopen.dispatch("checks", json!({"id":a.id})).await?;
    assert_eq!(page["check"]["operation"], check["operation"]);
    let failed = reopen.verify(&a.id, "grep missing app.txt").await?;
    assert_eq!(failed["code"], 1);
    let older = reopen
        .dispatch("checks", json!({"id":a.id,"offset":1}))
        .await?;
    assert_eq!(older["check"], check);
    assert_eq!(older["count"], 2);
    assert_eq!(reopen.run(&a.id)?.status, "completed");
    let handoff = reopen.compose(Request {
        previous: a.id.clone(),
        ..s.request("b")
    })?;
    assert!(handoff.composed.contains("um alterado") && handoff.composed.contains("grep"));
    Ok(())
}
#[tokio::test]
async fn active_owner_cancel_snapshot_and_failure() -> Result<()> {
    let s = Setup::new(false).await?;
    let run = s.core.start(s.request("slow"))?;
    tokio::time::timeout(Duration::from_secs(5), async {
        while s.core.run(&run.id).unwrap().pid.is_none() {
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    })
    .await?;
    fs::write(s.root.join("rules.md"), "Altere depois")?;
    let other = Core::silent(&s.home)?;
    assert_eq!(other.run(&run.id)?.status, "running");
    let (_, dir, work) = s.core.roots(&run)?;
    fs::write(work.join("parcial.txt"), "Apenas na cópia")?;
    let partial = s
        .core
        .dispatch("partialChanges", json!({"id":run.id}))
        .await?;
    assert_eq!(partial["total"], 1);
    assert_eq!(partial["files"][0]["path"], "parcial.txt");
    let diff = s
        .core
        .dispatch("partialChanges", json!({"id":run.id,"path":"parcial.txt"}))
        .await?;
    assert!(diff["hunks"].to_string().contains("Apenas na cópia"));
    assert!(!dir.join("changes.json").exists());
    assert!(!s.root.join("parcial.txt").exists());
    assert!(
        s.core
            .dispatch("changes", json!({"id":run.id}))
            .await
            .is_err()
    );
    assert!(
        s.core
            .dispatch("partialChanges", json!({"id":run.id,"path":"../fora"}))
            .await
            .is_err()
    );
    assert_eq!(
        other.input(&run.id)?.documents[0].text,
        "Guarde a versão original"
    );
    s.core.cancel(&run.id)?;
    let done = s.wait(&run.id).await?;
    assert_eq!(done.status, "cancelled");
    let another = s.core.start(s.request("error"))?;
    let done = s.wait(&another.id).await?;
    assert_eq!(done.status, "failed");
    assert_eq!(done.exit_code, Some(3));
    let blocked = s.core.start(Request {
        required: vec!["sandbox".into()],
        ..s.request("a")
    })?;
    assert_eq!(blocked.status, "blocked");
    assert!(blocked.pid.is_none());
    Ok(())
}

#[tokio::test]
async fn acp_negotiation_permission_child_and_native_resume() -> Result<()> {
    let s = Setup::new(false).await?;
    let run = s.core.start(Request {
        model: "example".into(),
        ..s.request("acp")
    })?;
    let id = &run.id;
    let request = tokio::time::timeout(Duration::from_secs(5), async {
        loop {
            let events = s.core.dispatch("events", json!({"id":id})).await.unwrap();
            if let Some(event) = events
                .as_array()
                .unwrap()
                .iter()
                .find(|v| v["kind"] == "permission")
            {
                return event["data"]["id"].clone();
            }
            if !s.core.run(id).unwrap().active() {
                panic!("Terminou cedo {events}");
            }
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    })
    .await?;
    s.core.approve(request.as_str().unwrap(), true)?;
    let done = s.wait(id).await?;
    assert_eq!(done.status, "completed", "{:?}", done.error);
    assert_eq!(done.native_id.as_deref(), Some("session-one"));
    assert_eq!(s.core.result(id)?, "ok");
    let events = s.core.dispatch("events", json!({"id":id})).await?;
    assert!(
        events
            .as_array()
            .unwrap()
            .iter()
            .any(|e| e["kind"] == "subagent")
    );
    let next = s.core.start(Request {
        previous: id.clone(),
        resume: true,
        ..s.request("acp")
    })?;
    assert_eq!(s.wait(&next.id).await?.status, "completed");
    assert_eq!(s.core.result(&next.id)?, "retomada");
    assert_eq!(
        s.core.dispatch("run", json!({"id":id})).await?["error"],
        Value::Null
    );
    Ok(())
}

async fn flow_state(s: &Setup, id: &str, expected: &str) -> Result<Value> {
    tokio::time::timeout(Duration::from_secs(10), async {
        loop {
            let result = s
                .core
                .dispatch("flowState", json!({"id":id,"workspace":s.workspace}))
                .await?;
            if result["status"] == expected {
                return Ok(result);
            }
            ensure!(
                result["status"] == "running" || result["status"] == "waiting",
                "{result}"
            );
            tokio::time::sleep(Duration::from_millis(70)).await;
        }
    })
    .await?
}

fn trigger_spec(s: &Setup, approval: bool) -> Value {
    json!({"id":"ci","name":"CI sintético","version":3,"timeout":25,
        "maxConcurrentSteps":1,"maxDelegationDepth":0,
        "steps":[{"id":"test","name":"Testar","after":[],"condition":"success",
            "approval":approval,"attempts":1,"task":s.request("a")}]})
}

async fn save_trigger(s: &Setup, spec: Value) -> Result<Value> {
    s.core
        .dispatch(
            "flowTriggerSave",
            json!({"workspace":s.workspace,
        "trigger":{"id":"ci","source":"github-actions:fixture","spec":spec}}),
        )
        .await
}

#[tokio::test]
async fn trigger_deduplicates_between_instances_and_after_restart() -> Result<()> {
    let s = Setup::new(true).await?;
    let spec = trigger_spec(&s, false);
    save_trigger(&s, spec.clone()).await?;
    let other = Core::silent(&s.home)?;
    let event = json!({"workspace":s.workspace,"id":"ci","event":"run:123/attempt:1"});
    let (left, right) = tokio::join!(
        s.core.dispatch("flowTrigger", event.clone()),
        other.dispatch("flowTrigger", event.clone()),
    );
    let left = left?;
    let right = right?;
    assert_eq!(left["id"], right["id"]);
    let id = left["id"].as_str().unwrap();
    let done = flow_state(&s, id, "completed").await?;
    assert_eq!(done["nodes"]["test"]["runs"].as_array().unwrap().len(), 1);
    assert_eq!(done["trigger"]["source"], "github-actions:fixture");
    assert_eq!(
        done["trigger"]["commits"]["0"],
        git(&s.root, &["rev-parse", "HEAD"])?.trim()
    );
    assert_eq!(
        done["trigger"]["executors"]["test"],
        done["nodes"]["test"]["executor"]["fingerprint"]
    );
    let count = s
        .core
        .dispatch("flowList", json!({"workspace":s.workspace}))
        .await?;
    assert_eq!(count.as_array().unwrap().len(), 1);
    other.close().await;
    s.core.close().await;
    let reopened = Core::silent(&s.home)?;
    let mut repeated = reopened.dispatch("flowTrigger", event).await?;
    assert_eq!(
        repeated.as_object_mut().unwrap().remove("duplicate"),
        Some(json!(true))
    );
    assert_eq!(repeated, done);
    let next = reopened
        .dispatch(
            "flowTrigger",
            json!({"workspace":s.workspace,"id":"ci","event":"run:124"}),
        )
        .await?;
    assert_ne!(next["id"], done["id"]);
    flow_state(&s, next["id"].as_str().unwrap(), "completed").await?;
    reopened.close().await;
    Ok(())
}

#[tokio::test]
async fn trigger_preserves_approvals_concurrency_cancellation_and_revocation() -> Result<()> {
    let s = Setup::new(false).await?;
    save_trigger(&s, trigger_spec(&s, true)).await?;
    let first = s
        .core
        .dispatch(
            "flowTrigger",
            json!({"workspace":s.workspace,"id":"ci","event":"one"}),
        )
        .await?;
    let id = first["id"].as_str().unwrap();
    let waiting = flow_state(&s, id, "waiting").await?;
    assert!(
        waiting["nodes"]["test"]["runs"]
            .as_array()
            .unwrap()
            .is_empty()
    );
    let other = Core::silent(&s.home)?;
    let next = json!({"workspace":s.workspace,"id":"ci","event":"two"});
    let blocked = other
        .dispatch("flowTrigger", next.clone())
        .await
        .unwrap_err();
    assert!(blocked.to_string().contains("fluxo ativo"));
    other
        .dispatch(
            "flowTriggerRevoke",
            json!({"workspace":s.workspace,"id":"ci"}),
        )
        .await?;
    let list = s
        .core
        .dispatch("flowTriggerList", json!({"workspace":s.workspace}))
        .await?;
    assert_eq!(list[0]["enabled"], false);
    assert!(s.core.dispatch("flowTrigger", next.clone()).await.is_err());
    let duplicate = other
        .dispatch(
            "flowTrigger",
            json!({"workspace":s.workspace,"id":"ci","event":"one"}),
        )
        .await?;
    assert_eq!(duplicate["id"], first["id"]);
    other
        .dispatch("flowCancel", json!({"workspace":s.workspace,"id":id}))
        .await?;
    flow_state(&s, id, "cancelled").await?;
    assert!(s.core.dispatch("flowTrigger", next.clone()).await.is_err());
    save_trigger(&s, trigger_spec(&s, false)).await?;
    let second = s.core.dispatch("flowTrigger", next).await?;
    flow_state(&s, second["id"].as_str().unwrap(), "completed").await?;
    other.close().await;
    s.core.close().await;
    Ok(())
}

#[tokio::test]
async fn trigger_excludes_resume_and_manual_rerun_of_an_older_event() -> Result<()> {
    let s = Setup::new(false).await?;
    let spec = trigger_spec(&s, true);
    save_trigger(&s, spec.clone()).await?;
    let event = |name: &str| json!({"workspace":s.workspace,"id":"ci","event":name});
    let first = s.core.dispatch("flowTrigger", event("one")).await?;
    let first_id = first["id"].as_str().unwrap();
    flow_state(&s, first_id, "waiting").await?;
    s.core
        .dispatch("flowCancel", json!({"workspace":s.workspace,"id":first_id}))
        .await?;
    flow_state(&s, first_id, "cancelled").await?;
    let second = s.core.dispatch("flowTrigger", event("two")).await?;
    let second_id = second["id"].as_str().unwrap();
    let waiting = flow_state(&s, second_id, "waiting").await?;
    let other = Core::silent(&s.home)?;
    let resume = json!({"workspace":s.workspace,"id":first_id});
    let rerun = json!({"workspace":s.workspace,"id":first_id,"step":"test","spec":spec});
    for (method, params) in [("flowResume", &resume), ("flowStart", &rerun)] {
        let error = other.dispatch(method, params.clone()).await.unwrap_err();
        assert!(error.to_string().contains("fluxo ativo"), "{error:#}");
    }
    assert_eq!(
        s.core
            .dispatch("flowState", json!({"workspace":s.workspace,"id":second_id}))
            .await?,
        waiting
    );
    assert_eq!(
        s.core
            .dispatch("flowList", json!({"workspace":s.workspace}))
            .await?
            .as_array()
            .unwrap()
            .len(),
        2
    );
    s.core
        .dispatch(
            "flowCancel",
            json!({"workspace":s.workspace,"id":second_id}),
        )
        .await?;
    flow_state(&s, second_id, "cancelled").await?;
    let (resumed, triggered) = tokio::join!(
        other.dispatch("flowResume", resume.clone()),
        s.core.dispatch("flowTrigger", event("three")),
    );
    assert_ne!(resumed.is_ok(), triggered.is_ok());
    let winner = resumed.or(triggered)?;
    let winner_id = winner["id"].as_str().unwrap();
    flow_state(&s, winner_id, "waiting").await?;
    s.core
        .dispatch(
            "flowCancel",
            json!({"workspace":s.workspace,"id":winner_id}),
        )
        .await?;
    flow_state(&s, winner_id, "cancelled").await?;
    let (rerun, triggered) = tokio::join!(
        other.dispatch("flowStart", rerun),
        s.core.dispatch("flowTrigger", event("four")),
    );
    assert_ne!(rerun.is_ok(), triggered.is_ok());
    let winner = rerun.or(triggered)?;
    let winner_id = winner["id"].as_str().unwrap();
    flow_state(&s, winner_id, "waiting").await?;
    assert!(other.dispatch("flowResume", resume).await.is_err());
    s.core
        .dispatch(
            "flowCancel",
            json!({"workspace":s.workspace,"id":winner_id}),
        )
        .await?;
    flow_state(&s, winner_id, "cancelled").await?;
    other.close().await;
    s.core.close().await;
    Ok(())
}

#[tokio::test]
async fn trigger_rejects_drift_untrusted_workspaces_and_invalid_configuration() -> Result<()> {
    let s = Setup::new(false).await?;
    let mut spec = trigger_spec(&s, false);
    spec["version"] = json!(1);
    assert!(save_trigger(&s, spec.clone()).await.is_err());
    spec["version"] = json!(3);
    spec["steps"][0]["requiredTools"] = json!(["missing"]);
    assert!(save_trigger(&s, spec).await.is_err());
    save_trigger(&s, trigger_spec(&s, false)).await?;
    for event in [json!(null), json!(""), json!(" "), json!("e".repeat(257))] {
        assert!(
            s.core
                .dispatch(
                    "flowTrigger",
                    json!({"workspace":s.workspace,"id":"ci","event":event})
                )
                .await
                .is_err()
        );
    }
    let mut cfg = s
        .core
        .dispatch("workspace", json!({"workspace":s.workspace}))
        .await?["config"]
        .clone();
    cfg["policy"]["concurrency"] = json!(1);
    s.core
        .dispatch("saveConfig", json!({"workspace":s.workspace,"config":cfg}))
        .await?;
    let event = json!({"workspace":s.workspace,"id":"ci","event":"change"});
    let error = s
        .core
        .dispatch("flowTrigger", event.clone())
        .await
        .unwrap_err();
    assert!(error.to_string().contains("política mudou"));
    save_trigger(&s, trigger_spec(&s, false)).await?;
    s.core
        .dispatch("trust", json!({"workspace":s.workspace,"trusted":false}))
        .await?;
    assert!(s.core.dispatch("flowTrigger", event.clone()).await.is_err());
    s.core
        .dispatch("trust", json!({"workspace":s.workspace,"trusted":true}))
        .await?;
    assert!(
        s.core
            .dispatch("flowTrigger", event.clone())
            .await
            .unwrap_err()
            .to_string()
            .contains("confiança mudou")
    );
    save_trigger(&s, trigger_spec(&s, false)).await?;
    let flow = s.core.dispatch("flowTrigger", event).await?;
    flow_state(&s, flow["id"].as_str().unwrap(), "completed").await?;
    s.core.close().await;
    Ok(())
}

#[tokio::test]
async fn trigger_keeps_step_limits_and_does_not_dispatch_dependents_on_cancel() -> Result<()> {
    let s = Setup::new(false).await?;
    let mut spec = trigger_spec(&s, false);
    spec["steps"][0]["task"]["runtime"] = json!("slow");
    let mut parallel = spec["steps"][0].clone();
    parallel["id"] = json!("parallel");
    spec["steps"].as_array_mut().unwrap().push(parallel);
    let mut dependent = spec["steps"][0].clone();
    dependent["id"] = json!("dependent");
    dependent["after"] = json!(["test"]);
    spec["steps"].as_array_mut().unwrap().push(dependent);
    save_trigger(&s, spec).await?;
    let first = s
        .core
        .dispatch(
            "flowTrigger",
            json!({"workspace":s.workspace,"id":"ci","event":"limits"}),
        )
        .await?;
    let id = first["id"].as_str().unwrap();
    tokio::time::timeout(Duration::from_secs(10), async {
        loop {
            let state = s
                .core
                .dispatch("flowState", json!({"workspace":s.workspace,"id":id}))
                .await?;
            let nodes = state["nodes"].as_object().unwrap();
            let running = nodes
                .values()
                .filter(|n| n["state"] == "running" || n["state"] == "dispatching")
                .count();
            assert!(running <= 1);
            if running == 1 {
                break;
            }
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
        anyhow::Ok(())
    })
    .await??;
    s.core
        .dispatch("flowCancel", json!({"workspace":s.workspace,"id":id}))
        .await?;
    let cancelled = flow_state(&s, id, "cancelled").await?;
    assert!(
        cancelled["nodes"]["dependent"]["runs"]
            .as_array()
            .unwrap()
            .is_empty()
    );
    for node in cancelled["nodes"].as_object().unwrap().values() {
        if let Some(run) = node["run"].as_str() {
            assert!(!s.core.run(run)?.active());
        }
    }
    s.core.close().await;
    Ok(())
}

#[tokio::test]
async fn graph_cycles_approvals_and_selective_reexecution() -> Result<()> {
    let s = Setup::new(false).await?;
    let step = |id: &str, after: Vec<&str>, approval: bool| json!({"id":id,"name":id,"task":s.request("a"),"after":after,"condition":"success","approval":approval,"attempts":1});
    let mut spec = json!({"id":"test","version":1,"name":"teste","timeout":25,"maxCost":null,"steps":[step("read",vec![],false),step("independent",vec![],false),step("write",vec!["read"],true)]});
    spec["steps"][2]["task"]["handoff"] = json!("answer");
    let mut cyclic = spec.clone();
    cyclic["steps"][0]["after"] = json!(["write"]);
    assert!(
        s.core
            .dispatch("flowStart", json!({"workspace":s.workspace,"spec":cyclic}))
            .await
            .is_err()
    );
    let start = s
        .core
        .dispatch("flowStart", json!({"workspace":s.workspace,"spec":spec}))
        .await?;
    let id = start["id"].as_str().unwrap();
    let waiting = flow_state(&s, id, "waiting").await?;
    assert_eq!(waiting["nodes"]["write"]["state"], "approval");
    let other = Core::silent(&s.home)?;
    let decision = json!({"workspace":s.workspace,"id":id,"step":"write",
        "approval":waiting["nodes"]["write"]["approvalId"],"allow":true});
    let (left, right) = tokio::join!(
        s.core.dispatch("flowApprove", decision.clone()),
        other.dispatch("flowApprove", decision),
    );
    assert_ne!(left.is_ok(), right.is_ok());
    let done = flow_state(&s, id, "completed").await?;
    let info = s
        .core
        .dispatch("details", json!({"id":done["nodes"]["write"]["run"]}))
        .await?;
    let received = info["input"]["composed"].as_str().unwrap();
    assert!(received.contains("Feito") && !received.contains("a.txt"));
    assert_eq!(info["input"]["request"]["handoff"], "answer");
    let retry = s
        .core
        .dispatch(
            "flowStart",
            json!({"workspace":s.workspace,"id":id,"step":"read","spec":spec}),
        )
        .await?;
    let next = flow_state(&s, retry["id"].as_str().unwrap(), "completed").await?;
    assert_ne!(next["nodes"]["read"]["run"], done["nodes"]["read"]["run"]);
    assert_eq!(next["nodes"]["independent"]["state"], "reused");
    assert_eq!(next["nodes"]["write"]["state"], "reused");
    spec["steps"][0]["task"]["runtime"] = json!("b");
    let retry = s
        .core
        .dispatch(
            "flowStart",
            json!({"workspace":s.workspace,"id":id,"step":"read","spec":spec}),
        )
        .await?;
    let changed = flow_state(&s, retry["id"].as_str().unwrap(), "waiting").await?;
    assert_eq!(changed["nodes"]["write"]["state"], "approval");
    assert_eq!(changed["nodes"]["independent"]["state"], "reused");
    s.core.cancel(retry["id"].as_str().unwrap())?;
    flow_state(&s, retry["id"].as_str().unwrap(), "cancelled").await?;
    fs::write(s.root.join("app.txt"), "nova base")?;
    let retry = s
        .core
        .dispatch(
            "flowStart",
            json!({"workspace":s.workspace,"id":id,"step":"read","spec":spec}),
        )
        .await?;
    let changed = flow_state(&s, retry["id"].as_str().unwrap(), "waiting").await?;
    let independent = changed["nodes"]["independent"]["run"]
        .as_str()
        .context("A etapa independente deveria ter uma execução após a mudança da raiz")?;
    assert_ne!(
        Some(independent),
        done["nodes"]["independent"]["run"].as_str(),
        "A etapa independente deve executar novamente quando a revisão da raiz muda"
    );
    assert_eq!(s.wait(independent).await?.status, "completed");
    s.core.cancel(retry["id"].as_str().unwrap())?;
    flow_state(&s, retry["id"].as_str().unwrap(), "cancelled").await?;
    Ok(())
}

#[tokio::test]
async fn flow_contract_validates_versions_and_executor_capabilities() -> Result<()> {
    let s = Setup::new(false).await?;
    let step = |id: &str, task: Request| json!({"id":id,"name":id,"task":task,"after":[],"condition":"success","approval":false,"attempts":1});
    let builtin = Request {
        model: "example".into(),
        provider: "local".into(),
        ..s.request("builtin")
    };
    let mut spec = json!({"id":"contract","version":1,"name":"Contrato","timeout":25,"steps":[
        step("cli", s.request("a")), step("ade", builtin), step("acp", s.request("acp"))
    ]});
    let validate = |spec: &Value| s.core.dispatch("validateFlow", json!({"spec":spec}));
    assert_eq!(validate(&spec).await?, json!(["cli", "ade", "acp"]));
    spec["version"] = json!(9);
    assert!(format!("{:#}", validate(&spec).await.unwrap_err()).contains("v1, v2 ou v3"));
    spec["version"] = json!(2);
    spec["steps"][0]["task"]["unknownField"] = json!(true);
    assert!(format!("{:#}", validate(&spec).await.unwrap_err()).contains("unknownField"));
    spec["steps"][0]["task"]
        .as_object_mut()
        .unwrap()
        .remove("unknownField");
    spec["steps"][0]["requiredTools"] = json!(["read"]);
    let payload = json!({"workspace":s.workspace,"spec":spec});
    let preview = s.core.dispatch("flowPreview", payload.clone()).await?;
    assert_eq!(preview["cli"]["capabilities"]["events"], false);
    assert_eq!(preview["cli"]["capabilities"]["interaction"], false);
    assert_eq!(
        preview["cli"]["blocked"],
        json!(["Ferramenta obrigatória indisponível: read"])
    );
    assert_eq!(preview["ade"]["provider"], "local");
    assert_eq!(preview["ade"]["capabilities"]["interaction"], true);
    assert_eq!(preview["acp"]["capabilities"]["resume"], Value::Null);
    assert_eq!(preview["acp"]["capabilities"]["model"], Value::Null);
    let error = s.core.dispatch("flowStart", payload).await.unwrap_err();
    assert!(error.to_string().contains("Etapa cli"));
    assert_eq!(
        s.core
            .dispatch("flowList", json!({"workspace":s.workspace}))
            .await?,
        json!([])
    );
    Ok(())
}

#[tokio::test]
async fn flow_contract_freezes_the_executor_and_rechecks_acp_before_prompt() -> Result<()> {
    let s = Setup::new(false).await?;
    let mut spec = json!({"id":"contract","version":2,"name":"Contrato","timeout":25,"steps":[
        {"id":"work","name":"Trabalho","task":s.request("a"),"after":[],"condition":"success","approval":true,"attempts":1}
    ]});
    let workspace = &s.workspace;
    let payload = |spec: &Value| json!({"workspace":workspace,"spec":spec});
    let start = s.core.dispatch("flowStart", payload(&spec)).await?;
    let id = start["id"].as_str().unwrap();
    let waiting = flow_state(&s, id, "waiting").await?;
    assert_eq!(waiting["nodes"]["work"]["executor"]["runtime"], "a");

    let mut config = s
        .core
        .dispatch("workspace", json!({"workspace":workspace}))
        .await?["config"]
        .clone();
    config["adapters"][0]["command"][2] = json!("echo Configuração alterada");
    config["adapters"]
        .as_array_mut()
        .unwrap()
        .iter_mut()
        .find(|a| a["id"] == "acp")
        .unwrap()["command"]
        .as_array_mut()
        .unwrap()
        .push(json!("--no-model"));
    s.core
        .dispatch("saveConfig", json!({"workspace":workspace,"config":config}))
        .await?;
    s.core
        .dispatch(
            "flowApprove",
            json!({"workspace":workspace,"id":id,"step":"work","approval":waiting["nodes"]["work"]["approvalId"],"allow":true}),
        )
        .await?;
    let stopped = flow_state(&s, id, "failed").await?;
    assert!(
        stopped["error"]
            .as_str()
            .unwrap()
            .contains("configuração da etapa work mudou")
    );
    assert_eq!(stopped["nodes"]["work"]["runs"], json!([]));

    spec["steps"][0]["approval"] = json!(false);
    spec["steps"][0]["task"]["runtime"] = json!("acp");
    spec["steps"][0]["task"]["model"] = json!("example");
    let start = s.core.dispatch("flowStart", payload(&spec)).await?;
    let failed = flow_state(&s, start["id"].as_str().unwrap(), "failed").await?;
    let node = &failed["nodes"]["work"];
    assert_eq!(node["executor"]["runtime"], "acp");
    assert_eq!(node["executor"]["capabilities"]["model"], Value::Null);
    let details = s
        .core
        .dispatch("details", json!({"id":node["run"]}))
        .await?;
    assert_eq!(details["input"]["capabilities"]["model"], false);
    assert_eq!(details["run"]["status"], "blocked");
    assert!(
        details["run"]["error"]
            .as_str()
            .unwrap()
            .contains("indisponível: model")
    );
    assert!(
        !details["events"]
            .as_array()
            .unwrap()
            .iter()
            .any(|e| e["kind"] == "delta")
    );

    spec["steps"][0]["task"]["runtime"] = json!("b");
    spec["steps"][0]["task"]["model"] = json!("");
    let start = s.core.dispatch("flowStart", payload(&spec)).await?;
    let id = start["id"].as_str().unwrap();
    let done = flow_state(&s, id, "completed").await?;
    let reopened = Core::silent(&s.home)?;
    let stored = reopened
        .dispatch("flowState", json!({"workspace":workspace,"id":id}))
        .await?;
    assert_eq!(stored["nodes"]["work"]["executor"]["runtime"], "b");
    assert_eq!(
        reopened
            .run(done["nodes"]["work"]["run"].as_str().unwrap())?
            .runtime,
        "b"
    );
    Ok(())
}

#[tokio::test]
async fn queued_flow_approval_cannot_authorize_a_different_checkout() -> Result<()> {
    let s = Setup::new(false).await?;
    let ws = &s.workspace;
    let core = &s.core;
    let mut cfg = core.dispatch("workspace", json!({"workspace":ws})).await?["config"].clone();
    cfg["policy"]["concurrency"] = json!(1);
    core.dispatch("saveConfig", json!({"workspace":ws,"config":cfg}))
        .await?;
    let occupying = core.start(s.request("slow"))?;
    let spec = json!({"id":"queue","version":2,"name":"Fila","timeout":25,"steps":[
        {"id":"work","name":"Trabalho","task":s.request("a"),"after":[],"condition":"success","approval":true,"attempts":1}
    ]});
    let flow = core
        .dispatch("flowStart", json!({"workspace":ws,"spec":spec}))
        .await?;
    let id = flow["id"].as_str().unwrap();
    let waiting = flow_state(&s, id, "waiting").await?;
    let approval = &waiting["nodes"]["work"]["approvalId"];
    core.dispatch(
        "flowApprove",
        json!({"workspace":ws,"id":id,"step":"work","approval":approval,"allow":true}),
    )
    .await?;
    let queued = flow_state(&s, id, "running").await?;
    assert_eq!(&queued["nodes"]["work"]["run"], approval);
    let run = approval.as_str().unwrap();
    assert_eq!(core.run(run)?.status, "queued");
    fs::write(s.root.join("app.txt"), "Alteração feita após a aprovação")?;
    core.cancel(&occupying.id)?;
    flow_state(&s, id, "failed").await?;
    let blocked = core.run(run)?;
    assert_eq!(blocked.status, "blocked");
    assert_eq!(blocked.dispatched, Some(false));
    assert!(blocked.error.unwrap().contains("checkout mudou"));
    Ok(())
}

#[tokio::test]
async fn replay_restores_exact_dirty_base_without_touching_checkout() -> Result<()> {
    let s = Setup::new(true).await?;
    std::os::unix::fs::symlink("/tmp", s.root.join("outside"))?;
    fs::write(s.root.join("unstaged.txt"), "estado original")?;
    fs::write(s.root.join("app.txt"), "um\nbase com alterações\n")?;
    let first = s.core.start(s.request("a"))?;
    let first = s.wait(&first.id).await?;
    assert_eq!(first.status, "completed", "{:?}", first.error);
    fs::write(s.root.join("unstaged.txt"), "outro estado")?;
    fs::write(s.root.join("app.txt"), "nova versão")?;
    fs::write(s.root.join("rules.md"), "outras regras")?;
    let next = s.core.dispatch("replay", json!({"id":first.id})).await?;
    let replay = s.wait(next["id"].as_str().unwrap()).await?;
    assert_eq!(replay.status, "completed", "{:?}", replay.error);
    assert_eq!(replay.fingerprint, first.fingerprint);
    assert_eq!(replay.replayed_from.as_deref(), Some(first.id.as_str()));
    assert_eq!(
        s.core.input(&replay.id)?.documents[0].text,
        "Guarde a versão original"
    );
    let work = s.home.join("runs").join(&replay.id).join("work");
    assert_eq!(
        fs::read_to_string(work.join("unstaged.txt"))?,
        "estado original"
    );
    assert_eq!(
        fs::read_to_string(work.join("app.txt"))?,
        "um alterado\nbase com alterações\n"
    );
    assert_eq!(fs::read_to_string(s.root.join("app.txt"))?, "nova versão");
    assert!(!work.join("outside").exists());
    let events = s.core.dispatch("events", json!({"id":replay.id})).await?;
    assert!(
        events
            .as_array()
            .unwrap()
            .iter()
            .any(|e| e["kind"] == "reconciled")
    );
    let cfg = s
        .core
        .dispatch("workspace", json!({"workspace":s.workspace}))
        .await?;
    let mut cfg = cfg["config"].clone();
    cfg["policy"]["write"] = json!(false);
    s.core
        .dispatch("saveConfig", json!({"workspace":s.workspace,"config":cfg}))
        .await?;
    assert!(
        s.core
            .dispatch("replay", json!({"id":first.id}))
            .await
            .is_err()
    );
    Ok(())
}
#[tokio::test]
async fn stages_exact_approved_index_and_disables_repository_hooks() -> Result<()> {
    use std::os::unix::fs::PermissionsExt;
    let s = Setup::new(true).await?;
    git(&s.root, &["config", "user.name", "Teste"])?;
    git(&s.root, &["config", "user.email", "teste@example.invalid"])?;
    let hook = s.root.join(".git/hooks/post-commit");
    fs::write(&hook, "#!/bin/sh\ntouch HOOK_EXECUTADO\n")?;
    fs::set_permissions(hook, fs::Permissions::from_mode(0o755))?;
    let op = |action: &str| json!({"workspace":s.workspace,"op":action,"path":"novo arquivo","message":"Alteração revisada"});
    fs::write(s.root.join("novo arquivo"), "conteúdo")?;
    assert!(
        s.core.dispatch("git", op("diff")).await?["text"]
            .as_str()
            .unwrap()
            .contains("conteúdo")
    );
    s.core.dispatch("git", op("stage")).await?;
    let preview = s.core.dispatch("git", op("preview")).await?;
    s.core.dispatch("git", op("unstage")).await?;
    let mut commit = op("commit");
    commit["token"] = preview["token"].clone();
    assert!(s.core.dispatch("git", commit.clone()).await.is_err());
    fs::write(s.root.join("novo arquivo"), "versão revisada")?;
    s.core.dispatch("git", op("stage")).await?;
    assert!(s.core.dispatch("git", commit.clone()).await.is_err());
    commit["token"] = s.core.dispatch("git", op("preview")).await?["token"].clone();
    fs::write(s.root.join("novo arquivo"), "mudança fora do índice")?;
    s.core.dispatch("git", commit).await?;
    assert_eq!(
        git(&s.root, &["show", "HEAD:novo arquivo"])?,
        "versão revisada"
    );
    assert!(!s.root.join("HOOK_EXECUTADO").exists());
    assert_eq!(
        fs::read_to_string(s.root.join("novo arquivo"))?,
        "mudança fora do índice"
    );
    Ok(())
}
#[tokio::test]
async fn interrupted_flow_and_orphaned_run_recover_without_an_automatic_retry() -> Result<()> {
    let s = Setup::new(false).await?;
    let r = s.core.start(s.request("a"))?;
    let mut run = s.wait(&r.id).await?;
    let step = json!({"id":"read","name":"ler","task":s.request("a"),"after":[],"condition":"success","approval":true,"attempts":1});
    let spec =
        json!({"id":"test","version":1,"name":"teste","timeout":25,"maxCost":null,"steps":[step]});
    let start = s
        .core
        .dispatch("flowStart", json!({"workspace":s.workspace,"spec":spec}))
        .await?;
    let id = start["id"].as_str().unwrap();
    let original = flow_state(&s, id, "waiting").await?;
    let other = Core::silent(&s.home)?;
    assert_eq!(
        other
            .dispatch("flowState", json!({"workspace":s.workspace,"id":id}))
            .await?["status"],
        "waiting"
    );
    s.core.cancel(id)?;
    flow_state(&s, id, "cancelled").await?;
    // Simulate the records left by a killed controller with no owner lock.
    let db = rusqlite::Connection::open(s.home.join("ade.sqlite3"))?;
    run.status = "running".into();
    run.pid = Some(std::process::id());
    run.finished = None;
    db.execute(
        "UPDATE runs SET data=?1,status='running' WHERE id=?2",
        rusqlite::params![json!(run).to_string(), run.id],
    )?;
    db.execute(
        "UPDATE state SET data=?1 WHERE key=?2",
        rusqlite::params![original.to_string(), format!("flow:{id}")],
    )?;
    let reopened = Core::silent(&s.home)?;
    assert_eq!(reopened.run(&run.id)?.status, "interrupted");
    let restored = reopened
        .dispatch("flowState", json!({"workspace":s.workspace,"id":id}))
        .await?;
    assert_eq!(restored["status"], "interrupted");
    assert_eq!(restored["nodes"]["read"]["state"], "interrupted");
    assert!(
        reopened
            .dispatch("replay", json!({"id":run.id}))
            .await
            .is_err()
    );
    assert_eq!(
        reopened
            .dispatch("runs", json!({"workspace":s.workspace}))
            .await?
            .as_array()
            .unwrap()
            .len(),
        1
    );
    Ok(())
}

#[tokio::test]
async fn checkpoints_keep_confirmed_outputs_and_require_reconciliation_before_replay() -> Result<()>
{
    let s = Setup::new(false).await?;
    let core = &s.core;
    let ws = &s.workspace;
    let effects = s.home.join("effect");
    let attempts = s.home.join("attempts");
    let mut cfg = core.dispatch("workspace", json!({"workspace":ws})).await?["config"].clone();
    cfg["adapters"].as_array_mut().unwrap().push(json!({
        "id":"effect","name":"Efeito simulado","kind":"cli","command":[
            "sh","-ec",
            "cat >/dev/null; printf '%s\\n' \"$ADE_OPERATION_ID\" >> \"$2\"; (set -C; printf '%s' \"$ADE_OPERATION_ID\" > \"$1\") 2>/dev/null || true; echo Confirmado",
            "effect",effects,attempts
        ]
    }));
    core.dispatch("saveConfig", json!({"workspace":ws,"config":cfg}))
        .await?;
    let step = |id: &str, runtime: &str, after: Vec<&str>, approval: bool| json!({"id":id,"name":id,"task":s.request(runtime),"after":after,"condition":"success","approval":approval,"attempts":1});
    let spec = json!({"id":"crash","version":2,"name":"Falhas de persistência","timeout":25,"steps":[
        step("sibling","a",vec![],false),step("effect","effect",vec![],false),
        step("before","b",vec![],true),step("consumer","a",vec!["effect","sibling"],true)
    ]});
    let started = core
        .dispatch("flowStart", json!({"workspace":ws,"spec":spec}))
        .await?;
    let id = started["id"].as_str().unwrap();
    let mut checkpoint = tokio::time::timeout(Duration::from_secs(10), async {
        loop {
            let b = flow_state(&s, id, "waiting").await?;
            if b["nodes"]["consumer"]["state"] == "approval" {
                break Ok::<_, anyhow::Error>(b);
            }
            tokio::time::sleep(Duration::from_millis(30)).await;
        }
    })
    .await??;
    let old_approval = checkpoint["nodes"]["consumer"]["approvalId"].clone();
    let original = checkpoint["nodes"]["sibling"]["run"]
        .as_str()
        .unwrap()
        .to_owned();
    let effect = fs::read_to_string(&effects)?;
    assert_eq!(checkpoint["nodes"]["effect"]["run"], effect);
    core.cancel(id)?;
    flow_state(&s, id, "cancelled").await?;
    core.close().await;

    // Leave the three records created by a crash before dispatch, after an effect,
    // and after the run was committed but before the graph consumed its result.
    let db = rusqlite::Connection::open(s.home.join("ade.sqlite3"))?;
    let mut interrupted = core.run(&effect)?;
    interrupted.status = "running".into();
    interrupted.pid = None;
    interrupted.finished = None;
    db.execute(
        "UPDATE runs SET data=?1,status='running' WHERE id=?2",
        rusqlite::params![json!(interrupted).to_string(), effect],
    )?;
    checkpoint["nodes"]["effect"]["state"] = json!("dispatching");
    checkpoint["nodes"]["sibling"]["state"] = json!("running");
    let intent = ade_core::uid();
    checkpoint["nodes"]["before"]["state"] = json!("dispatching");
    checkpoint["nodes"]["before"]["run"] = json!(intent);
    checkpoint["nodes"]["before"]["runs"] = json!([intent]);
    db.execute(
        "UPDATE state SET data=?1 WHERE workspace=?2 AND key=?3",
        rusqlite::params![checkpoint.to_string(), ws, format!("flow:{id}")],
    )?;

    let other = Core::silent(&s.home)?;
    let recovery = flow_state(&s, id, "interrupted").await?;
    assert_eq!(recovery["nodes"]["effect"]["state"], "uncertain");
    assert_eq!(recovery["nodes"]["sibling"]["state"], "completed");
    assert_eq!(recovery["nodes"]["before"]["state"], "interrupted");
    assert_eq!(fs::read_to_string(&attempts)?.lines().count(), 1);
    let request = json!({"workspace":ws,"id":id});
    assert!(core.dispatch("flowResume", request.clone()).await.is_err());
    assert!(
        core.dispatch(
            "flowStart",
            json!({"workspace":ws,"id":id,"step":"effect","spec":spec})
        )
        .await
        .is_err()
    );
    let before = other.dispatch("flowReconcile", request.clone()).await?;
    let stale = json!({"workspace":ws,"id":id,"decisions":{"effect":before["effect"]["token"]}});
    other
        .dispatch("trust", json!({"workspace":ws,"trusted":false}))
        .await?;
    assert!(core.dispatch("flowResume", stale.clone()).await.is_err());
    other
        .dispatch("trust", json!({"workspace":ws,"trusted":true}))
        .await?;
    assert!(core.dispatch("flowResume", stale).await.is_err());
    let reviews = other.dispatch("flowReconcile", request).await?;
    assert_ne!(before["effect"]["token"], reviews["effect"]["token"]);
    let reviewed =
        json!({"workspace":ws,"id":id,"decisions":{"effect":reviews["effect"]["token"]}});
    let (owner, competitor) = tokio::join!(
        core.dispatch("flowResume", reviewed.clone()),
        other.dispatch("flowResume", reviewed),
    );
    assert_ne!(owner.is_ok(), competitor.is_ok());
    let wait = tokio::time::timeout(Duration::from_secs(10), async {
        loop {
            let state = flow_state(&s, id, "waiting").await?;
            if state["nodes"]["consumer"]["state"] == "approval" {
                break Ok::<_, anyhow::Error>(state);
            }
            tokio::time::sleep(Duration::from_millis(30)).await;
        }
    })
    .await??;
    assert_eq!(wait["nodes"]["sibling"]["state"], "reused");
    assert_eq!(wait["nodes"]["sibling"]["run"], original);
    assert_eq!(fs::read_to_string(&effects)?, effect);
    assert_eq!(fs::read_to_string(&attempts)?.lines().count(), 2);
    assert!(other.dispatch("flowApprove", json!({"workspace":ws,"id":id,"step":"consumer","approval":old_approval,"allow":true})).await.is_err());
    for step in ["before", "consumer"] {
        core.dispatch(
            "flowApprove",
            json!({"workspace":ws,"id":id,"step":step,
            "approval":wait["nodes"][step]["approvalId"],"allow":true}),
        )
        .await?;
    }
    let done = flow_state(&s, id, "completed").await?;
    assert_eq!(done["nodes"]["before"]["runs"][0], intent);
    assert!(core.run(&intent).is_err());
    let mut broken = done.clone();
    broken["status"] = json!("interrupted");
    let changed = broken["nodes"]["effect"]["run"].as_str().unwrap();
    fs::remove_file(s.home.join("runs").join(changed).join("result.md"))?;
    db.execute(
        "UPDATE state SET data=?1 WHERE workspace=?2 AND key=?3",
        rusqlite::params![broken.to_string(), ws, format!("flow:{id}")],
    )?;
    core.dispatch("flowResume", json!({"workspace":ws,"id":id}))
        .await?;
    let failed = flow_state(&s, id, "failed").await?;
    assert_eq!(failed["nodes"]["effect"]["state"], "invalid");
    assert_eq!(failed["nodes"]["consumer"]["state"], "invalid");
    assert_eq!(failed["nodes"]["sibling"]["run"], original);
    Ok(())
}

#[tokio::test]
async fn separate_controllers_share_one_queue() -> Result<()> {
    let s = Setup::new(false).await?;
    let mut cfg = s
        .core
        .dispatch("workspace", json!({"workspace":s.workspace}))
        .await?["config"]
        .clone();
    cfg["policy"]["concurrency"] = json!(1);
    s.core
        .dispatch("saveConfig", json!({"workspace":s.workspace,"config":cfg}))
        .await?;
    let other = Core::silent(&s.home)?;
    let first = s.core.start(s.request("slow"))?;
    let next = other.start(s.request("b"))?;
    tokio::time::sleep(Duration::from_millis(300)).await;
    assert_eq!(s.core.run(&first.id)?.status, "running");
    assert_eq!(other.run(&next.id)?.status, "queued");
    s.core.cancel(&first.id)?;
    assert_eq!(s.wait(&next.id).await?.status, "completed");
    Ok(())
}

#[tokio::test]
async fn retention_never_removes_a_direct_linked_worktree() -> Result<()> {
    let s = Setup::new(true).await?;
    let checkout = s.root.parent().unwrap().join("linked");
    git(
        &s.root,
        &["worktree", "add", "--detach", checkout.to_str().unwrap()],
    )?;
    let workspace = s.core.dispatch("open", json!({"roots":[checkout]})).await?["id"]
        .as_str()
        .unwrap()
        .to_string();
    s.core
        .dispatch("trust", json!({"workspace":workspace,"trusted":true}))
        .await?;
    let config = s
        .core
        .dispatch("workspace", json!({"workspace":s.workspace}))
        .await?["config"]
        .clone();
    s.core
        .dispatch("saveConfig", json!({"workspace":workspace,"config":config}))
        .await?;
    let r = s.core.start(Request {
        workspace: workspace.clone(),
        mode: Mode::Direct,
        direct_approved: true,
        ..s.request("a")
    })?;
    let mut run = s.wait(&r.id).await?;
    assert_eq!(run.status, "completed");
    run.finished = Some(0);
    let db = rusqlite::Connection::open(s.home.join("ade.sqlite3"))?;
    db.execute(
        "UPDATE runs SET data=?1 WHERE id=?2",
        rusqlite::params![json!(run).to_string(), r.id],
    )?;
    let list = s
        .core
        .dispatch("purge", json!({"workspace":workspace,"confirm":true}))
        .await?;
    assert_eq!(list, json!([r.id]));
    assert!(s.core.run(&r.id).is_err());
    assert!(checkout.join(".git").is_file());
    assert!(checkout.join("a.txt").is_file());
    Ok(())
}

#[tokio::test]
async fn purge_preview_preserves_pins_checkpoints_and_other_workspaces() -> Result<()> {
    let s = Setup::new(true).await?;
    let core = &s.core;
    let ws = &s.workspace;
    let pinned = core.start(s.request("a"))?;
    let archived = core.start(s.request("b"))?;
    for run in [&pinned, &archived] {
        let result = s.wait(&run.id).await?;
        assert_eq!(result.status, "completed", "{:?}", result.error);
    }
    let transferred = core.start(Request {
        previous: pinned.id.clone(),
        handoff: ade_core::Handoff::Answer,
        ..s.request("b")
    })?;
    assert_eq!(s.wait(&transferred.id).await?.status, "completed");
    assert_ne!(transferred.session, pinned.session);
    assert_eq!(transferred.effective_task_id(), pinned.effective_task_id());
    core.dispatch(
        "sessionEdit",
        json!({"workspace":ws,"id":pinned.id,"patch":{"pinned":true,"title":"marcador fixado"}}),
    )
    .await?;
    core.dispatch("sessionEdit", json!({"workspace":ws,"id":archived.id,"patch":{"archived":true,"title":"marcador arquivado"}})).await?;
    let batch = core.dispatch("flowStart", json!({"workspace":ws,"spec":{
        "version":2,"id":"protected","name":"Checkpoint","timeout":15,
        "steps":[{"id":"step","name":"Etapa","task":s.request("a"),"after":[],"condition":"success","attempts":1,"approval":false}]
    }})).await?;
    let batch = flow_state(&s, batch["id"].as_str().unwrap(), "completed").await?;
    let referenced = batch["nodes"]["step"]["run"].as_str().unwrap();

    let other_root = s.root.parent().unwrap().join("other");
    fs::create_dir(&other_root)?;
    fs::write(other_root.join("app.txt"), "um\n")?;
    fs::write(other_root.join("rules.md"), "Outra política")?;
    let other = core.dispatch("open", json!({"roots":[other_root]})).await?;
    let other_ws = other["id"].as_str().unwrap();
    core.dispatch("trust", json!({"workspace":other_ws,"trusted":true}))
        .await?;
    let cfg = core.dispatch("workspace", json!({"workspace":ws})).await?["config"].clone();
    core.dispatch("saveConfig", json!({"workspace":other_ws,"config":cfg}))
        .await?;
    let other_run = core.start(Request {
        workspace: other_ws.into(),
        ..s.request("a")
    })?;
    assert_eq!(s.wait(&other_run.id).await?.status, "completed");

    let db = rusqlite::Connection::open(s.home.join("ade.sqlite3"))?;
    for id in [
        &pinned.id[..],
        &transferred.id,
        &archived.id,
        referenced,
        &other_run.id,
    ] {
        db.execute(
            "UPDATE runs SET data=json_set(data,'$.finished',0) WHERE id=?1",
            [id],
        )?;
    }
    let request = json!({"workspace":ws});
    let active = core.start(s.request("slow"))?;
    assert!(
        core.dispatch("purgePreview", request.clone())
            .await
            .is_err()
    );
    assert!(s.home.join("runs").join(&active.id).is_dir());
    core.cancel(&active.id)?;
    assert_eq!(s.wait(&active.id).await?.status, "cancelled");

    let preview = core.dispatch("purgePreview", request.clone()).await?;
    assert_eq!(preview["attempts"], json!([archived.id]));
    assert_eq!(preview["pinnedAttempts"], 2);
    assert_eq!(preview["flowAttempts"], 1);
    core.dispatch(
        "sessionEdit",
        json!({"workspace":ws,"id":archived.id,"patch":{"pinned":true}}),
    )
    .await?;
    assert!(
        core.dispatch(
            "purge",
            json!({"workspace":ws,"confirm":true,"token":preview["token"]})
        )
        .await
        .is_err()
    );
    assert!(core.run(&archived.id).is_ok());
    core.dispatch(
        "sessionEdit",
        json!({"workspace":ws,"id":archived.id,"patch":{"pinned":false}}),
    )
    .await?;
    let fresh = core.dispatch("purgePreview", request).await?;
    assert_eq!(
        core.dispatch(
            "purge",
            json!({"workspace":ws,"confirm":true,"token":fresh["token"]})
        )
        .await?,
        json!([archived.id])
    );
    assert!(core.run(&archived.id).is_err());
    assert!(!s.home.join("runs").join(&archived.id).exists());
    let labels: i64 = db.query_row(
        "SELECT count(*) FROM session_labels WHERE workspace=?1 AND session=?2",
        rusqlite::params![ws, archived.session],
        |row| row.get(0),
    )?;
    assert_eq!(labels, 0);
    for id in [
        &pinned.id[..],
        &transferred.id,
        referenced,
        &other_run.id,
        &active.id,
    ] {
        assert!(core.run(id).is_ok() && s.home.join("runs").join(id).is_dir());
    }
    assert!(fs::read_to_string(s.root.join("app.txt"))?.starts_with("um\n"));
    assert_eq!(fs::read_to_string(other_root.join("app.txt"))?, "um\n");
    Ok(())
}

#[tokio::test]
async fn revocation_waits_for_pending_approval_and_the_shared_queue() -> Result<()> {
    let s = Setup::new(false).await?;
    let ws = &s.workspace;
    let other = Core::silent(&s.home)?;
    let mut cfg = s
        .core
        .dispatch("workspace", json!({"workspace":ws}))
        .await?["config"]
        .clone();
    cfg["policy"]["concurrency"] = json!(1);
    s.core
        .dispatch("saveConfig", json!({"workspace":ws,"config":cfg}))
        .await?;
    let request = Request {
        runtime: "acp".into(),
        model: "example".into(),
        ..s.request("acp")
    };
    let first = s.core.start(request.clone())?;
    let approval = tokio::time::timeout(Duration::from_secs(8), async {
        loop {
            let events = other.dispatch("events", json!({"id":first.id})).await?;
            if let Some(event) = events
                .as_array()
                .unwrap()
                .iter()
                .find(|v| v["kind"] == "permission")
            {
                return Ok::<_, anyhow::Error>(event["data"]["id"].as_str().unwrap().to_owned());
            }
            tokio::time::sleep(Duration::from_millis(30)).await;
        }
    })
    .await??;
    let next = other.start(s.request("slow"))?;
    assert_eq!(other.run(&next.id)?.status, "queued");
    assert!(
        other
            .dispatch("trust", json!({"workspace":ws,"trusted":false}))
            .await
            .is_err()
    );
    assert!(other.approve(&approval, true).is_err());
    s.core.cancel(&first.id)?;
    assert!(s.core.approve(&approval, true).is_err());
    assert_eq!(s.wait(&first.id).await?.status, "cancelled");
    assert!(
        other
            .dispatch("trust", json!({"workspace":ws,"trusted":false}))
            .await
            .is_err()
    );
    other.cancel(&next.id)?;
    assert_eq!(s.wait(&next.id).await?.status, "cancelled");

    other
        .dispatch("trust", json!({"workspace":ws,"trusted":false}))
        .await?;
    let blocked = s.core.start(request.clone())?;
    assert_eq!(blocked.status, "blocked");
    assert_eq!(blocked.pid, None);
    other
        .dispatch("trust", json!({"workspace":ws,"trusted":true}))
        .await?;
    let fresh = s.core.start(request)?;
    assert!(s.core.approve(&approval, true).is_err());
    tokio::time::timeout(Duration::from_secs(8), async {
        loop {
            let events = other.dispatch("events", json!({"id":fresh.id})).await?;
            if let Some(event) = events
                .as_array()
                .unwrap()
                .iter()
                .find(|v| v["kind"] == "permission")
            {
                assert_ne!(event["data"]["id"], approval);
                break Ok::<_, anyhow::Error>(());
            }
            tokio::time::sleep(Duration::from_millis(30)).await;
        }
    })
    .await??;
    s.core.cancel(&fresh.id)?;
    assert_eq!(s.wait(&fresh.id).await?.status, "cancelled");
    Ok(())
}

#[tokio::test]
async fn revocation_retires_terminal_and_invalidates_checkout_approvals() -> Result<()> {
    let s = Setup::new(true).await?;
    let other = Core::silent(&s.home)?;
    let ws = &s.workspace;
    let term = s
        .core
        .dispatch(
            "ptyStart",
            json!({"workspace":ws,"id":"before","environment":"local","cols":80,"rows":24}),
        )
        .await?;
    let pid = term["pid"].as_u64().context("PID do terminal")? as i32;
    fs::write(s.root.join("staged.txt"), "alteração de teste")?;
    git(&s.root, &["add", "staged.txt"])?;
    let old = s
        .core
        .dispatch(
            "git",
            json!({"workspace":ws,"op":"preview","message":"teste"}),
        )
        .await?;
    other
        .dispatch("trust", json!({"workspace":ws,"trusted":false}))
        .await?;
    assert_eq!(
        s.core
            .dispatch("workspace", json!({"workspace":ws}))
            .await?["workspace"]["trusted"],
        false
    );
    assert!(
        s.core
            .dispatch("git", json!({"workspace":ws,"op":"status"}))
            .await
            .is_err()
    );
    assert_eq!(
        s.core
            .dispatch("read", json!({"workspace":ws,"path":"staged.txt"}))
            .await?["content"],
        "alteração de teste"
    );
    assert!(
        s.core
            .dispatch("ptyWrite", json!({"id":"before","data":"echo stale\n"}))
            .await
            .is_err()
    );
    let trusted = other
        .dispatch("trust", json!({"workspace":ws,"trusted":true}))
        .await?;
    tokio::time::timeout(Duration::from_secs(5), async {
        while unsafe { libc::kill(pid, 0) } == 0 {
            tokio::time::sleep(Duration::from_millis(30)).await;
        }
    })
    .await?;
    assert!(
        s.core
            .dispatch(
                "git",
                json!({"workspace":ws,"op":"commit","message":"teste","token":old["token"]})
            )
            .await
            .is_err()
    );
    let fresh = s
        .core
        .dispatch(
            "git",
            json!({"workspace":ws,"op":"preview","message":"teste"}),
        )
        .await?;
    assert_ne!(old["token"], fresh["token"]);

    let mut request = Request {
        mode: Mode::Direct,
        direct_approved: true,
        ..s.request("b")
    };
    assert_eq!(s.core.start(request.clone())?.status, "blocked");
    request.direct_trust_epoch = trusted["trustEpoch"].as_u64();
    let run = s.core.start(request)?;
    assert_eq!(s.wait(&run.id).await?.status, "completed");
    Ok(())
}

#[tokio::test]
async fn revocation_waits_for_a_workflow_approval() -> Result<()> {
    let s = Setup::new(false).await?;
    let ws = &s.workspace;
    let other = Core::silent(&s.home)?;
    let spec = json!({
        "id":"trust-test","version":1,"name":"Confiança","timeout":20,
        "steps":[{"id":"first","name":"Primeira","after":[],"condition":"success","attempts":1,"approval":true,"task":s.request("a")}]
    });
    let flow = s
        .core
        .dispatch("flowStart", json!({"workspace":ws,"spec":spec}))
        .await?;
    let id = flow["id"].as_str().unwrap();
    flow_state(&s, id, "waiting").await?;
    assert!(
        other
            .dispatch("trust", json!({"workspace":ws,"trusted":false}))
            .await
            .is_err()
    );
    s.core.cancel(id)?;
    flow_state(&s, id, "cancelled").await?;
    other
        .dispatch("trust", json!({"workspace":ws,"trusted":false}))
        .await?;
    other
        .dispatch("trust", json!({"workspace":ws,"trusted":true}))
        .await?;
    assert!(
        s.core
            .dispatch(
                "flowApprove",
                json!({"workspace":ws,"id":id,"step":"first","allow":true})
            )
            .await
            .is_err()
    );
    let flow = s
        .core
        .dispatch("flowStart", json!({"workspace":ws,"spec":spec}))
        .await?;
    let fresh = flow["id"].as_str().unwrap();
    flow_state(&s, fresh, "waiting").await?;
    s.core.cancel(fresh)?;
    flow_state(&s, fresh, "cancelled").await?;
    Ok(())
}
