use crate::{jobs::Job, *};
use anyhow::{bail, ensure};
use serde::{Deserialize, Serialize};
use std::fs;

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct BrowserPlan {
    pub folder: String,
    #[serde(default)]
    pub path: String,
    pub steps: Vec<BrowserStep>,
    #[serde(default)]
    pub screenshot: bool,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(tag = "action", rename_all = "camelCase", deny_unknown_fields)]
pub(crate) enum BrowserStep {
    Click { selector: String },
    Fill { selector: String, value: String },
    AssertText { selector: String, value: String },
}

impl BrowserPlan {
    pub(crate) fn validate(&self) -> Result<()> {
        ensure!(
            !self.folder.trim().is_empty() && self.folder.len() <= 1024,
            "Defina a pasta pública do navegador"
        );
        let folder = self.folder.trim();
        ensure!(
            folder == "."
                || !Path::new(folder).is_absolute()
                    && folder.split(['/', '\\']).all(|p| !p.starts_with('.')),
            "Escolha uma pasta pública da cópia"
        );
        crate::web_evidence::address("http://127.0.0.1:1/", &self.path)?;
        ensure!(
            !self.steps.is_empty() && self.steps.len() <= 20,
            "Use de 1 a 20 ações de navegador"
        );
        for step in &self.steps {
            let (selector, value) = match step {
                BrowserStep::Click { selector } => (selector, ""),
                BrowserStep::Fill { selector, value }
                | BrowserStep::AssertText { selector, value } => (selector, value.as_str()),
            };
            ensure!(
                !matches!(step, BrowserStep::AssertText { value, .. } if value.is_empty()),
                "Informe o texto esperado"
            );
            ensure!(
                !selector.trim().is_empty() && selector.len() <= 256 && value.len() <= 4096,
                "Seletor ou valor inválido no roteiro do navegador"
            );
        }
        ensure!(
            self.steps
                .iter()
                .any(|step| matches!(step, BrowserStep::AssertText { .. })),
            "Inclua uma conferência de texto no roteiro"
        );
        Ok(())
    }
}

pub(crate) fn checks_allowed(policy: &Policy) -> bool {
    policy.commands && !policy.offline && !policy.require_sandbox && !policy.deny_flow_transfers
}

impl Job {
    pub(crate) async fn verify_delivery(
        &self,
        source: &str,
        command: &str,
        browser: Option<&BrowserPlan>,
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
        let mut browser_result = Value::Null;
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
                allowed = self.permission("Executar verificação da entrega", json!({"command":command,"delivery":delivery,"browser":browser})) => allowed?,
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
            let (mut code, out, mut err) = tokio::select! {
                biased;
                _ = self.cancel.cancelled() => return Err(anyhow::anyhow!("Verificação cancelada")),
                process = process::capture(spec, b"", 1024 * 1024, timeout) => process?,
            };
            if code == 0 && let Some(plan) = browser {
                plan.validate()?;
                let preview = self.core.serve_web_preview(&origin.workspace, &copy_path, &plan.folder, 0)?;
                let url = crate::web_evidence::address(&preview.url(), &plan.path)?;
                browser_result = json!({"capture":{"url":url.as_str(),"status":null,"browser":"Chrome/Chromium","image":null,"element":null,"logs":[],"error":"Roteiro não concluído"},"plan":plan,"captured":now()});
                self.event("browserStarted", json!({"url":url.as_str(),"delivery":delivery}))?;
                let captured = tokio::select! {
                    biased;
                    _ = self.cancel.cancelled() => return Err(anyhow::anyhow!("Verificação cancelada")),
                    captured = self.core.run_browser(json!({"url":url.as_str(),"selector":"","screenshot":plan.screenshot,"consoleErrors":true,"steps":plan.steps})) => captured?,
                };
                let passed = captured["error"].is_null() && captured["status"].as_u64().is_some_and(|s| (200..300).contains(&s));
                browser_result = json!({"capture":captured,"plan":plan,"captured":now()});
                if !passed {
                    code = 1;
                    err.push_str("\nO roteiro do navegador falhou. Confira a evidência da entrega.");
                }
            }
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
            "code":code,"stdout":stdout,"stderr":stderr,"uncertain":false,"browser":browser_result,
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
