use crate::{jobs::Origin, *};
use anyhow::{Context, ensure};
use std::collections::{BTreeMap, HashMap, HashSet};

fn pid_exists(#[allow(unused_variables)] pid: Option<u32>) -> Option<bool> {
    #[cfg(unix)]
    return pid.map(|pid| {
        pid > 1
            && pid < i32::MAX as u32
            && (unsafe { libc::kill(pid as i32, 0) } == 0
                || std::io::Error::last_os_error().raw_os_error() == Some(libc::EPERM))
    });
    #[cfg(not(unix))]
    return None;
}

impl Core {
    pub(super) fn lineage(&self, ws: &str, id: &str) -> Result<Value> {
        let db = &self.0.db;
        let run = db.run(id)?;
        ensure!(run.workspace == ws, "Tentativa fora do workspace");
        let input = self.input(id).ok();
        let mut links = vec![];
        let forward = [
            ("origin", run.parent.as_deref()),
            ("previous", run.previous.as_deref()),
            (
                "retryOf",
                run.supersedes.as_deref().or(run.replayed_from.as_deref()),
            ),
        ];
        let inputs = run
            .inputs
            .as_deref()
            .or_else(|| input.as_ref().map(|i| i.request.inputs.as_slice()))
            .unwrap_or_default();
        for (role, source) in forward
            .into_iter()
            .filter_map(|(role, id)| Some((role, id?)))
            .chain(inputs.iter().map(|id| {
                (
                    if run.runtime == "integrate" {
                        "integrationInput"
                    } else {
                        "input"
                    },
                    id.as_str(),
                )
            }))
        {
            let source_run = db.find_run(source)?.filter(|r| r.workspace == ws);
            let role = if role == "previous"
                && source_run
                    .as_ref()
                    .is_some_and(|p| p.runtime != run.runtime)
            {
                "continuedFrom"
            } else {
                role
            };
            links.push(json!({"role":role,"id":source,"run":source_run}));
        }
        for child in db.linked_runs(ws, id)? {
            let role = if child.parent.as_deref() == Some(id) {
                "child"
            } else if child.supersedes.as_deref() == Some(id)
                || child.replayed_from.as_deref() == Some(id)
            {
                "retriedAs"
            } else if child.previous.as_deref() == Some(id) {
                if child.runtime != run.runtime {
                    "continuedIn"
                } else {
                    "next"
                }
            } else if child.runtime == "integrate" {
                "integratedReview"
            } else {
                "receivedBy"
            };
            links.push(json!({"role":role,"id":child.id,"run":child}));
        }
        let items =
            run.transfer
                .as_ref()
                .map(|record| {
                    record.items.iter().map(|item| {
                Ok(json!({"item":item,"availability":self.transfer_availability(item)?}))
            }).collect::<Result<Vec<_>>>()
                })
                .transpose()?;
        let mode = if run.runtime == "integrate" {
            "integration"
        } else if input.as_ref().and_then(|i| i.reviewed_transfer) == Some(true)
            || run.transfer.is_some()
        {
            "reviewed"
        } else if input.as_ref().and_then(|i| i.reviewed_transfer) == Some(false) {
            "noSelection"
        } else if input
            .as_ref()
            .is_some_and(|i| i.request.web_evidence.is_some())
        {
            "webEvidence"
        } else if input.as_ref().is_some_and(|i| i.request.resume) {
            "native"
        } else if run.previous.is_some() || !inputs.is_empty() {
            match input.as_ref().map(|i| &i.request.handoff) {
                Some(Handoff::Full) => "full",
                Some(Handoff::Answer) => "answer",
                Some(Handoff::ResultAndChecks) => "resultAndChecks",
                None => "unavailable",
            }
        } else {
            "none"
        };
        let mut documents = input
            .iter()
            .flat_map(|i| &i.documents)
            .map(|doc| json!({"path":doc.source.path,"version":doc.hash,"revision":doc.revision}))
            .collect::<Vec<_>>();
        if mode == "full" {
            for source in inputs
                .iter()
                .map(String::as_str)
                .chain(run.previous.as_deref())
            {
                if let Ok(prior) = self.input(source)
                    && prior.request.workspace == ws
                {
                    documents.extend(prior.documents.iter().map(|doc| {
                        json!({"path":doc.source.path,"version":doc.hash,"revision":doc.revision,"run":source})
                    }));
                }
            }
        }
        Ok(
            json!({"links":links,"mode":mode,"record":run.transfer,"items":items,"documents":documents}),
        )
    }

    pub(super) fn reconcile(&self, run: &Run) -> Result<Value> {
        let gate = self.trust_lock(&run.workspace)?;
        gate.lock_shared()?;
        let (root, dir, work) = self.roots(run)?;
        self.0.db.workspace(&run.workspace)?.require_trust()?;
        let live = pid_exists(run.pid);
        let head = |p: &Path| git::is_root(p).then(|| git::head(p)).flatten();
        let remote = dir.join("remote-base.json").exists();
        let remote_end = std::fs::read(dir.join("remote-end.json"))
            .ok()
            .and_then(|raw| serde_json::from_slice::<Value>(&raw).ok());
        let changes = if remote {
            std::fs::read(dir.join("changes.json"))
                .ok()
                .and_then(|raw| serde_json::from_slice(&raw).ok())
        } else if work.exists() && dir.join("base.json").exists() {
            Some(snapshot::changes(&dir, &work)?)
        } else {
            None
        };
        let operations=self.0.db.events(&run.id,0,0,500)?.into_iter().filter(|v|matches!(api::string(v,"kind"),"process"|"check"|"checkStarted"|"applied"|"decision"|"tool"|"turn"|"remoteError")).map(|v|json!({"seq":v["seq"],"ts":v["ts"],"kind":v["kind"],"operation":v["data"]["operation"],"path":v["data"]["path"]})).collect::<Vec<_>>();
        let children = self.0.db.descendants(&run.id)?.into_iter().map(|child| {
            json!({"id":child.id,"status":child.status,"active":child.active(),"pid":child.pid,"pidExists":pid_exists(child.pid)})
        }).collect::<Vec<_>>();
        Ok(
            json!({"id":run.id,"pid":run.pid,"pidExists":live,"base":run.base,"remote":remote,
            "head":if remote{None}else{head(&root)},"workHead":if remote{remote_end.as_ref().map(|s|s["head"].clone())}else{Some(json!(head(&work)))},"changes":changes,"operations":operations,"children":children}),
        )
    }
    pub(super) fn before_retry(&self, run: &Run) -> Result<Value> {
        ensure!(
            !run.active(),
            "A tentativa anterior ainda está em andamento"
        );
        let mut state = self.reconcile(run)?;
        ensure!(
            run.status != "interrupted" || state["pidExists"] != true,
            "O PID da execução interrompida ainda está ativo. Verifique o processo antes de repetir."
        );
        if let Some(changes) = state["changes"].as_array() {
            state["changes"] =
                json!({"count":changes.len(),"hash":sha(&serde_json::to_vec(changes)?)});
        }
        Ok(state)
    }
    /// Reuse immutable inputs in a fresh work area. Never reissue a previous tool decision.
    pub(super) fn replay(&self, id: &str) -> Result<Run> {
        let _guard = self.locked("purge")?;
        let run = self.run(id)?;
        ensure!(
            !run.active() && run.mode != Mode::Direct && run.runtime != "integrate",
            "Escolha uma execução isolada ou de leitura já encerrada"
        );
        ensure!(
            run.flow.is_none()
                || !run.dispatched.unwrap_or(run.started.is_some())
                || !run.remote_unconfirmed
                    && (run.status == "completed"
                        || run.status == "blocked"
                        || (run.status == "failed" && run.exit_code.is_some())),
            "O efeito desta tentativa de fluxo precisa ser reconciliado na tela Fluxos"
        );
        let input = self.input(id)?;
        ensure!(
            input.native_id.is_none() && input.blocked.is_empty(),
            "Uma sessão nativa ou bloqueada requer uma nova tarefa"
        );
        ensure!(
            input.reviewed_transfer != Some(true)
                && input.request.web_evidence.is_none()
                && !run.delivery_managed,
            "Revise o contexto em uma nova tarefa ou reexecute a etapa do fluxo para revisar a transferência ou a entrega"
        );
        let ws = self.0.db.workspace(&run.workspace)?;
        ws.require_trust()?;
        let cfg = self.0.db.config(&ws.id)?;
        cfg.validate()?;
        let same = |a: &Adapter| {
            cfg.adapters
                .iter()
                .any(|current| json!(current) == json!(a))
        };
        ensure!(
            cfg.policy == input.policy
                && json!(cfg.env(&run.environment)?) == json!(input.environment),
            "Política ou ambiente mudou. Confira a composição de uma nova tarefa."
        );
        ensure!(
            input
                .provider
                .as_ref()
                .is_none_or(|p| cfg.providers.iter().any(|other| json!(p) == json!(other)))
                && input.adapter.as_ref().is_none_or(&same)
                && input.mcp.iter().all(&same),
            "A integração mudou. Crie uma nova tarefa."
        );
        ensure!(
            input.request.workspace == ws.id
                && input.request.mode == run.mode
                && input.request.root == run.root,
            "Metadados da tentativa inconsistentes"
        );
        snapshot::load(&self.dir(id)?)?;
        self.enqueue(
            input,
            Origin {
                replay: Some(id.into()),
                ..Origin::default()
            },
        )
    }
    pub(super) fn task_context(&self, ws: &str, id: &str) -> Result<Value> {
        self.0.db.workspace(ws)?;
        ensure!(!id.trim().is_empty(), "Identificador de tarefa ausente");
        let task_id = match self.0.db.resolve_task_id(ws, id)? {
            Some(tid) => tid,
            None => self
                .batch_task_id(ws, id)?
                .context("Tarefa não encontrada")?,
        };
        let runs = self.0.db.runs(ws, "", &task_id, false, 500, 0)?;
        let (custom_title, pinned, archived) = self.0.db.session_label(ws, &task_id)?;
        let run_flows: HashSet<String> = runs.iter().filter_map(|r| r.flow.clone()).collect();
        let flows = self.task_flows(ws, &task_id, &run_flows)?;
        ensure!(
            !runs.is_empty() || !flows.is_empty(),
            "Tarefa não encontrada"
        );
        let root_run = runs
            .iter()
            .rev()
            .find(|r| {
                r.previous.is_none()
                    && r.parent.is_none()
                    && r.replayed_from.is_none()
                    && r.proposal_from.is_none()
            })
            .or_else(|| runs.last());
        let objective = root_run
            .and_then(|r| {
                self.input(&r.id)
                    .ok()
                    .map(|i| i.request.prompt)
                    .filter(|p| !p.trim().is_empty())
                    .or_else(|| Some(r.prompt.clone()))
            })
            .or_else(|| {
                flows
                    .last()
                    .and_then(|f| f["name"].as_str().map(str::to_string))
            })
            .unwrap_or_default();
        let first_line = objective
            .lines()
            .find(|line| !line.trim().is_empty())
            .unwrap_or(&objective)
            .trim();
        let title = if !custom_title.is_empty() {
            custom_title
        } else {
            clip(first_line, 100)
        };
        let mut agent_counts = BTreeMap::<(String, String, String), usize>::new();
        let mut sessions = Vec::<String>::new();
        for r in &runs {
            *agent_counts
                .entry((r.agent.clone(), r.runtime.clone(), r.model.clone()))
                .or_insert(0) += 1;
            if !sessions.contains(&r.session) {
                sessions.push(r.session.clone());
            }
        }
        let agents: Vec<Value> = agent_counts
            .into_iter()
            .map(|((agent, runtime, model), count)| {
                json!({
                    "agent": agent,
                    "runtime": runtime,
                    "model": model,
                    "runs": count,
                })
            })
            .collect();
        let mut plan = Value::Null;
        for r in &runs {
            let events = self.0.db.events_for_run_kinds(&r.id, &["plan"], 20)?;
            if let Some(last_plan) = events.last() {
                plan = json!({
                    "runId": r.id,
                    "ts": last_plan["ts"],
                    "steps": last_plan["data"]["steps"],
                });
                break;
            }
        }
        let mut latest_isolated_run_id: Option<String> = None;
        let mut files = Vec::<Value>::new();
        let mut file_counts = serde_json::Map::new();
        for r in &runs {
            if r.mode != Mode::Isolated || r.active() || r.started.is_none() {
                continue;
            }
            let Ok(dir) = self.dir(&r.id) else {
                continue;
            };
            let changes_path = dir.join("changes.json");
            let parsed_changes: Option<Vec<Value>> = if changes_path.is_file() {
                std::fs::read(&changes_path)
                    .ok()
                    .and_then(|bytes| serde_json::from_slice(&bytes).ok())
            } else if dir.join("base.json").is_file() {
                self.roots(r)
                    .ok()
                    .filter(|(_, _, work)| work.exists())
                    .and_then(|(_, d, work)| snapshot::changes(&d, &work).ok())
            } else {
                None
            };
            if let Some(list) = parsed_changes {
                file_counts.insert(r.id.clone(), json!(list.len()));
                if latest_isolated_run_id.is_none() {
                    latest_isolated_run_id = Some(r.id.clone());
                    for item in list {
                        files.push(json!({
                            "runId": r.id,
                            "path": item["path"],
                            "kind": item["kind"],
                            "before": item["before"],
                            "after": item["after"],
                        }));
                    }
                }
            }
        }
        let mut all_checks = Vec::<Value>::new();
        for r in &runs {
            let Ok(dir) = self.dir(&r.id) else {
                continue;
            };
            let checks_path = dir.join("checks.json");
            if !checks_path.is_file() {
                continue;
            }
            let Ok(bytes) = std::fs::read(&checks_path) else {
                continue;
            };
            let Ok(items) = serde_json::from_slice::<Vec<Value>>(&bytes) else {
                continue;
            };
            for mut item in items {
                if let Some(obj) = item.as_object_mut() {
                    obj.insert("runId".into(), json!(r.id));
                }
                all_checks.push(item);
            }
        }
        all_checks.sort_by(|a, b| {
            b["started"]
                .as_i64()
                .unwrap_or(0)
                .cmp(&a["started"].as_i64().unwrap_or(0))
        });
        let mut passed = 0usize;
        let mut failed = 0usize;
        let mut uncertain = 0usize;
        for c in &all_checks {
            let is_uncertain = c["uncertain"].as_bool().unwrap_or(false);
            let code = c["code"].as_i64().unwrap_or(-1);
            if is_uncertain {
                uncertain += 1;
            } else if code == 0 {
                passed += 1;
            } else {
                failed += 1;
            }
        }
        let checks_summary = json!({
            "total": all_checks.len(),
            "passed": passed,
            "failed": failed,
            "uncertain": uncertain,
        });
        all_checks.truncate(100);
        let mut approvals = Vec::<Value>::new();
        for r in &runs {
            let events = self
                .0
                .db
                .events_for_run_kinds(&r.id, &["permission", "decision"], 200)?;
            let mut decisions = HashMap::<String, Value>::new();
            for ev in &events {
                if ev["kind"] == "decision"
                    && let Some(pid) = ev["data"]["id"].as_str()
                {
                    decisions.insert(pid.to_string(), ev.clone());
                }
            }
            let last_perm_id = events
                .iter()
                .rev()
                .find(|ev| ev["kind"] == "permission")
                .and_then(|ev| ev["data"]["id"].as_str())
                .map(str::to_string);
            for ev in &events {
                if ev["kind"] != "permission" {
                    continue;
                }
                let pid = ev["data"]["id"].as_str().unwrap_or_default().to_string();
                let decision = decisions.get(&pid);
                let (state, reason, resolved_ts) = if let Some(d) = decision {
                    (
                        d["data"]["state"].as_str().unwrap_or("decided").to_string(),
                        d["data"]["reason"].as_str().map(str::to_string),
                        d["ts"].as_i64(),
                    )
                } else if r.status == "waiting" && last_perm_id.as_deref() == Some(pid.as_str()) {
                    ("pending".to_string(), None, None)
                } else {
                    ("closed".to_string(), None, None)
                };
                approvals.push(json!({
                    "id": pid,
                    "runId": r.id,
                    "agent": r.agent,
                    "kind": ev["data"]["kind"].as_str().unwrap_or("approval"),
                    "title": ev["data"]["title"].as_str().unwrap_or("Autorização"),
                    "state": state,
                    "reason": reason,
                    "ts": ev["ts"],
                    "resolvedTs": resolved_ts,
                    "flowId": r.flow,
                    "stepId": r.step,
                }));
            }
        }
        for f in &flows {
            let flow_id = f["id"].as_str().unwrap_or_default();
            let flow_ts = f["started"].as_i64().unwrap_or(0);
            if let Some(steps) = f["steps"].as_array() {
                for step in steps {
                    if step["state"].as_str() == Some("approval") {
                        let step_id = step["id"].as_str().unwrap_or_default();
                        approvals.push(json!({
                            "id": format!("flow:{flow_id}:{step_id}"),
                            "runId": step["run"],
                            "agent": step["name"],
                            "kind": "flowApproval",
                            "title": format!("Aprovar etapa {}", step["name"].as_str().unwrap_or(step_id)),
                            "state": "pending",
                            "reason": Value::Null,
                            "ts": flow_ts,
                            "resolvedTs": Value::Null,
                            "flowId": flow_id,
                            "stepId": step_id,
                        }));
                    }
                }
            }
        }
        approvals.sort_by(|a, b| {
            b["ts"]
                .as_i64()
                .unwrap_or(0)
                .cmp(&a["ts"].as_i64().unwrap_or(0))
        });
        let run_ids: Vec<String> = runs.iter().map(|r| r.id.clone()).collect();
        let comments = self.0.db.comments_for_runs(&run_ids)?;
        let now_ms = now();
        let mut started_runs = 0usize;
        let mut duration_sum = 0i64;
        let mut tokens_known = false;
        let mut tokens_sum = 0u64;
        let mut cost_known_runs = 0usize;
        let mut cost_sum = 0.0f64;
        let mut tool_calls = 0u32;
        for r in &runs {
            if let Some(started) = r.started {
                started_runs += 1;
                duration_sum += (r.finished.unwrap_or(now_ms) - started).max(0);
            }
            if let Some(tokens) = r.tokens {
                tokens_known = true;
                tokens_sum += tokens;
            }
            if let Some(cost) = r.cost {
                cost_known_runs += 1;
                cost_sum += cost;
            }
            tool_calls += r.tool_calls;
        }
        let pending_approvals = approvals
            .iter()
            .filter(|a| a["state"].as_str() == Some("pending"))
            .count();
        let active_run_id = runs
            .iter()
            .find(|r| r.status == "waiting")
            .or_else(|| runs.iter().find(|r| r.active()))
            .or_else(|| runs.first())
            .map(|r| r.id.clone());
        let status = if runs.iter().any(|r| r.status == "waiting")
            || flows
                .iter()
                .any(|f| f["status"].as_str() == Some("waiting"))
        {
            "waiting"
        } else if runs.iter().any(Run::active)
            || flows
                .iter()
                .any(|f| f["status"].as_str() == Some("running"))
        {
            "running"
        } else {
            runs.first()
                .map(|r| r.status.as_str())
                .or_else(|| flows.first().and_then(|f| f["status"].as_str()))
                .unwrap_or("completed")
        };
        let latest_flow_id = flows
            .first()
            .and_then(|f| f["id"].as_str().map(str::to_string));
        Ok(json!({
            "taskId": task_id,
            "workspace": ws,
            "title": title,
            "objective": objective,
            "pinned": pinned,
            "archived": archived,
            "status": status,
            "activeRunId": active_run_id,
            "latestFlowId": latest_flow_id,
            "latestIsolatedRunId": latest_isolated_run_id,
            "sessions": sessions,
            "agents": agents,
            "plan": plan,
            "flows": flows,
            "runs": runs,
            "files": files,
            "fileCounts": file_counts,
            "checks": all_checks,
            "checksSummary": checks_summary,
            "approvals": approvals,
            "comments": comments,
            "metrics": {
                "durationMs": (started_runs > 0).then_some(duration_sum),
                "startedRuns": started_runs,
                "tokens": tokens_known.then_some(tokens_sum),
                "cost": (cost_known_runs > 0).then_some(cost_sum),
                "costKnownRuns": cost_known_runs,
                "toolCalls": tool_calls,
                "attempts": runs.len(),
                "pendingApprovals": pending_approvals,
            }
        }))
    }
    pub(super) fn proposal_check(&self, v: &Value) -> Result<Value> {
        let ws = api::string(v, "workspace");
        let w = self.0.db.workspace(ws)?;
        w.require_trust()?;
        let id = api::string(v, "id");
        valid_id(id)?;
        let source = self.run(id)?;
        ensure!(
            source.workspace == ws,
            "Proposta de origem pertence a outro projeto"
        );
        if let Some(requested_root) = v.get("root").and_then(Value::as_u64) {
            ensure!(
                requested_root as usize == source.root,
                "A proposta selecionada pertence a outra raiz do projeto"
            );
        }
        let root_path = w.root(source.root)?;
        let mode_str = v.get("mode").and_then(Value::as_str).unwrap_or("isolated");
        ensure!(
            matches!(mode_str, "isolated" | "read"),
            "Continuar a partir da proposta exige cópia isolada ou somente leitura"
        );
        if mode_str == "isolated" {
            ensure!(
                self.0.db.config(ws)?.policy.write,
                "Escrita desativada neste workspace"
            );
        }
        ensure!(
            source.mode == Mode::Isolated && !source.active() && source.started.is_some(),
            "Selecione uma proposta isolada já encerrada"
        );
        let raw_dirty: Vec<String> = v
            .get("dirtyPaths")
            .filter(|d| !d.is_null())
            .map(|d| serde_json::from_value(d.clone()))
            .transpose()?
            .unwrap_or_default();
        let mut dirty_paths = Vec::new();
        for p in raw_dirty {
            files::resolve(&root_path, &p)?;
            if !dirty_paths.contains(&p) {
                dirty_paths.push(p);
            }
        }
        let (_, src_dir, src_work) = self.roots(&source)?;
        if src_dir.join("remote-base.json").exists() {
            return Ok(json!({
                "runId": source.id,
                "taskId": source.effective_task_id(),
                "workspace": ws,
                "root": source.root,
                "available": false,
                "expired": false,
                "reason": "A proposta de origem é remota e não possui cópia isolada local.",
                "version": "",
                "versionMismatch": false,
                "baseHead": Value::Null,
                "currentHead": Value::Null,
                "changes": [],
                "conflicts": [],
                "autoMerged": [],
                "alreadyApplied": [],
                "dirtyConflicts": [],
                "dirtyOther": dirty_paths,
                "requiresDecision": true,
            }));
        }
        let inspect = snapshot::inspect_proposal(&root_path, &src_dir, &src_work)?;
        let expected_version = v
            .get("version")
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty());
        let version_mismatch = inspect.available
            && expected_version.is_some_and(|expected| expected != inspect.version);
        let changed_paths: HashSet<&str> = inspect
            .changes
            .iter()
            .filter_map(|c| c["path"].as_str())
            .collect();
        let mut dirty_conflicts = Vec::new();
        let mut dirty_other = Vec::new();
        for p in dirty_paths {
            if changed_paths.contains(p.as_str()) {
                dirty_conflicts.push(p);
            } else {
                dirty_other.push(p);
            }
        }
        let requires_decision = inspect.expired
            || !inspect.available
            || version_mismatch
            || !inspect.conflicts.is_empty()
            || !dirty_conflicts.is_empty()
            || !dirty_other.is_empty();
        Ok(json!({
            "runId": source.id,
            "taskId": source.effective_task_id(),
            "workspace": ws,
            "root": source.root,
            "available": inspect.available,
            "expired": inspect.expired,
            "reason": inspect.reason,
            "version": inspect.version,
            "versionMismatch": version_mismatch,
            "baseHead": inspect.base_head,
            "currentHead": inspect.current_head,
            "changes": inspect.changes,
            "conflicts": inspect.conflicts,
            "autoMerged": inspect.auto_merged,
            "alreadyApplied": inspect.already_applied,
            "dirtyConflicts": dirty_conflicts,
            "dirtyOther": dirty_other,
            "requiresDecision": requires_decision,
        }))
    }
}
