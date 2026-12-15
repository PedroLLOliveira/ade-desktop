use crate::{jobs::Job, *};
use anyhow::{bail, ensure};
use std::fs;

pub(crate) fn checks_allowed(policy: &Policy) -> bool {
    policy.commands && !policy.offline && !policy.require_sandbox && !policy.deny_flow_transfers
}

impl Job {
    pub(crate) async fn verify_delivery(
        &self,
        source: &str,
        command: &str,
    ) -> Result<tempfile::TempDir> {
        let operation = uid();
        let started = now();
        let origin = self.core.run(source)?;
        let version = origin.delivery_version.as_deref();
        let delivery = json!({"attempt":source,"base":origin.base,"version":version});
        self.event(
            "checkStarted",
            json!({"operation":operation,"command":command,"delivery":delivery}),
        )?;
        let result = async {
            let version = version.context("Versão da entrega ausente")?;
            ensure!(
                origin.workspace == self.input.request.workspace
                    && origin.root == self.input.request.root
                    && origin.mode == Mode::Isolated
                    && origin.status == "completed",
                "Entrega fora da raiz ou indisponível"
            );
            let (_, source_dir, work) = self.core.roots(&origin)?;
            let base = snapshot::load(&source_dir)?;
            let base_revision = base.revision()?;
            ensure!(
                snapshot::load(&self.dir)?.revision()? == base_revision,
                "Base incompatível com a entrega"
            );
            let allowed = tokio::select! {
                _ = self.cancel.cancelled() => return Err(anyhow::anyhow!("Verificação cancelada")),
                allowed = self.permission("Executar verificação da entrega", json!({"command":command,"delivery":delivery})) => allowed?,
            };
            ensure!(allowed, "Verificação da entrega recusada");
            self.core.0.db.workspace(&origin.workspace)?.require_trust()?;
            ensure!(checks_allowed(&self.core.0.db.config(&origin.workspace)?.policy), "Verificação da entrega bloqueada pela política atual");
            ensure!(snapshot::fingerprint(&self.root)? == base_revision, "Base incompatível com a entrega");
            let (copy, delivered) = tokio::task::spawn_blocking({
                let work = work.clone();
                let dir = self.dir.clone();
                let base_revision = base_revision.clone();
                let version = version.to_owned();
                move || -> Result<_> {
                    let copy = tempfile::tempdir_in(dir)?;
                    let delivered = snapshot::prepare(&work, copy.path(), &Mode::Read)?;
                    ensure!(snapshot::delivery_version(&base_revision, &delivered.revision()?) == version, "A entrega foi alterada desde a implementação");
                    Ok((copy, delivered))
                }
            }).await??;
            let copy_path = copy.path().join("work");
            let args = shell_words::split(command)?;
            let spec = self.input.environment.build(&copy_path, &args, Default::default(), false, false)?;
            let timeout = self.input.agent.timeout.min(300);
            let (code, out, mut err) = tokio::select! {
                biased;
                _ = self.cancel.cancelled() => return Err(anyhow::anyhow!("Verificação cancelada")),
                process = process::capture(spec, b"", 1024 * 1024, timeout) => process?,
            };
            let stable = snapshot::fingerprint(&work).is_ok_and(|actual| snapshot::delivery_version(&base_revision, &actual) == version)
                && snapshot::fingerprint(&self.root).is_ok_and(|actual| actual == base_revision)
                && snapshot::same_delivery_files(&copy_path, &delivered)?;
            if !stable {
                err.push_str("\nA entrega mudou durante a verificação");
            }
            Ok::<_, anyhow::Error>((code, out, err, stable, copy))
        }.await;
        let (code, stdout, stderr, state, copy) = match result {
            Ok((code, out, err, stable, copy)) => (
                code,
                out,
                err,
                if code == 0 && stable {
                    "passed"
                } else {
                    "failed"
                },
                Some(copy),
            ),
            Err(error) => (
                -1,
                String::new(),
                format!("{error:#}"),
                if self.cancel.is_cancelled() {
                    "cancelled"
                } else {
                    "failed"
                },
                None,
            ),
        };
        let record = self.core.save_check(&self.id, json!({
            "operation":operation,"command":command,"started":started,"duration":now()-started,
            "code":code,"stdout":stdout,"stderr":stderr,"uncertain":false,
            "delivery":{"attempt":source,"base":origin.base,"version":version,"state":state,"evidence":[operation]}
        }))?;
        let hash = sha(&serde_json::to_vec(&record)?);
        self.update(|run| run.delivery_result_hash = Some(hash))?;
        if state != "passed" {
            bail!(
                "Verificação da entrega {}: {}",
                if state == "cancelled" {
                    "cancelada"
                } else {
                    "falhou"
                },
                clip(&stderr, 1500)
            );
        }
        copy.context("Cópia verificada indisponível")
    }
}

impl Core {
    pub(crate) fn delivery_result(&self, id: &str, run: &Run, command: &str) -> Result<Value> {
        let path = self.dir(id)?.join("checks.json");
        let checks: Vec<Value> = serde_json::from_reader(
            fs::File::open(path).context("Evidência da verificação indisponível")?,
        )?;
        checks
            .into_iter()
            .rev()
            .find(|check| {
                check["delivery"]["attempt"] == run.id
                    && check["delivery"]["version"].as_str() == run.delivery_version.as_deref()
                    && check["command"] == command
            })
            .context("Evidência da entrega verificada ausente")
    }

    pub(crate) fn delivery_approval(
        &self,
        run: &Run,
        root: &Path,
        dir: &Path,
        work: &Path,
    ) -> Result<String> {
        self.0.db.workspace(&run.workspace)?.require_trust()?;
        let version = run
            .delivery_version
            .as_deref()
            .context("Entrega finalizada indisponível")?;
        ensure!(
            run.status == "completed"
                && snapshot::delivery_version(
                    &snapshot::load(dir)?.revision()?,
                    &snapshot::fingerprint(work)?
                ) == version,
            "A entrega mudou desde a verificação"
        );
        let mut operations = vec![];
        for spec in self.delivery_checks(run)? {
            let id = spec
                .attempt
                .context("Verificação obrigatória da entrega pendente")?;
            ensure!(
                matches!(spec.state.as_str(), "completed" | "reused"),
                "Verificação obrigatória da entrega não foi concluída com sucesso"
            );
            let check = self.delivery_result(&id, run, &spec.command)?;
            let verifier = self.run(&id)?;
            let hash = sha(&serde_json::to_vec(&check)?);
            ensure!(
                verifier.delivery_result_hash.as_ref() == Some(&hash),
                "A evidência da verificação mudou"
            );
            ensure!(
                check["delivery"]["state"] == "passed" && check["code"] == 0,
                "Verificação obrigatória da entrega falhou"
            );
            operations.push((id, check["operation"].clone()));
        }
        snapshot::compatible_delivery_checkout(root, dir, work)?;
        Ok(sha(&serde_json::to_vec(&(version, operations))?))
    }
}
