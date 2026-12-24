use super::*;

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Definition {
    id: String,
    source: String,
    spec: Spec,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Trigger {
    definition: Definition,
    enabled: bool,
    trust_epoch: u64,
    executors: BTreeMap<String, String>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Event {
    pub id: String,
    pub source: String,
    pub event: String,
    pub received: i64,
    pub spec_hash: String,
    pub commits: BTreeMap<usize, Option<String>>,
    pub executors: BTreeMap<String, String>,
}

impl Core {
    pub(super) fn check_trigger_available(
        &self,
        ws: &str,
        id: &str,
        except: Option<&str>,
    ) -> Result<()> {
        for flow_id in self.0.db.trigger_flows(ws, id)? {
            let successor = self.0.db.flow_successor(ws, &flow_id)?;
            if except == Some(successor.as_str()) {
                continue;
            }
            let batch = self.batch(ws, &successor)?;
            ensure!(
                !batch.active() && !matches!(batch.status.as_str(), "uncertain" | "interrupted"),
                "O gatilho tem um fluxo ativo ou sem reconciliação. Aguarde, cancele ou reconcilie antes de reenviar o evento"
            );
        }
        Ok(())
    }

    pub(super) fn flow_trigger(&self, action: &str, v: &Value) -> Result<Value> {
        let ws = string(v, "workspace");
        let gate = self.trust_lock(ws)?;
        gate.lock_shared()?;
        let workspace = self.0.db.workspace(ws)?;
        if action != "flowTriggerList" {
            workspace.require_trust()?;
        }
        let mut triggers: Vec<Trigger> = self.0.db.get(ws, "flowTriggers")?;
        if action == "flowTriggerList" {
            return Ok(json!(triggers));
        }
        if action == "flowTriggerSave" {
            let definition: Definition = parse(&v["trigger"])?;
            valid_id(&definition.id)?;
            ensure!(
                !definition.source.trim().is_empty() && definition.source.len() <= 256,
                "Defina uma origem de até 256 bytes"
            );
            ensure!(
                definition.spec.version >= 2,
                "Gatilhos exigem fluxo v2 ou v3"
            );
            order(&definition.spec)?;
            let launch = self.flow_launch(ws, &json!({"spec": definition.spec}))?;
            let (preview, _) = launch.preview(self, ws)?;
            ensure!(
                preview["steps"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .all(|step| { step["blocked"].as_array().is_some_and(Vec::is_empty) }),
                "Resolva os bloqueios da prévia antes de ativar o gatilho"
            );
            let executors = self.flow_executors(ws, &definition.spec)?;
            let trigger = Trigger {
                definition,
                enabled: true,
                trust_epoch: workspace.trust_epoch,
                executors: executors
                    .into_iter()
                    .map(|(id, e)| (id, e.fingerprint))
                    .collect(),
            };
            let result = json!(trigger);
            triggers.retain(|t| t.definition.id != trigger.definition.id);
            triggers.push(trigger);
            self.0.db.put(ws, "flowTriggers", &triggers)?;
            return Ok(result);
        }
        let id = string(v, "id");
        let trigger = triggers
            .iter_mut()
            .find(|t| t.definition.id == id)
            .context("Gatilho não encontrado neste projeto")?;
        if action == "flowTriggerRevoke" {
            trigger.enabled = false;
            self.0.db.put(ws, "flowTriggers", &triggers)?;
            return Ok(json!({"id": id, "enabled": false}));
        }
        let event = string(v, "event");
        ensure!(
            !event.trim().is_empty() && event.len() <= 256,
            "Defina um evento de até 256 bytes"
        );
        let batch_id = sha(&serde_json::to_vec(&(ws, id, event))?);
        if self
            .0
            .db
            .get::<Option<Batch>>(ws, &format!("flow:{batch_id}"))?
            .is_some()
        {
            let mut result = json!(self.refresh_batch(ws, &batch_id)?);
            result["duplicate"] = json!(true);
            return Ok(result);
        }
        ensure!(trigger.enabled, "Gatilho revogado");
        ensure!(
            trigger.trust_epoch == workspace.trust_epoch,
            "A confiança mudou. Revise e salve o gatilho novamente"
        );
        let spec = &trigger.definition.spec;
        let executors = self.flow_executors(ws, spec)?;
        let current: BTreeMap<_, _> = executors
            .into_iter()
            .map(|(id, e)| (id, e.fingerprint))
            .collect();
        ensure!(
            current == trigger.executors,
            "A configuração ou política mudou. Revise e salve o gatilho novamente"
        );
        let mut commits = BTreeMap::new();
        for step in &spec.steps {
            let root = workspace.root(step.task.root)?;
            commits
                .entry(step.task.root)
                .or_insert_with(|| git::head(&root));
        }
        let origin = Event {
            id: id.into(),
            source: trigger.definition.source.clone(),
            event: event.into(),
            received: now(),
            spec_hash: sha(&serde_json::to_vec(spec)?),
            commits,
            executors: current,
        };
        self.start_flow(ws, &json!({"spec": spec}), Some((batch_id, origin)), None)
    }
}
