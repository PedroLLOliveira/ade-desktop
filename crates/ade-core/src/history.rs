use crate::{jobs::Origin, *};
use anyhow::ensure;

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
}
