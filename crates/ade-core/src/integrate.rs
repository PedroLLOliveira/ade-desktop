use crate::{jobs::Job, *};
use anyhow::{bail, ensure};
use std::{collections::BTreeMap, fs};

impl Core {
    pub(super) async fn combine(
        &self,
        workspace: &str,
        ids: Vec<String>,
        command: &str,
    ) -> Result<Value> {
        ensure!(
            (2..=32).contains(&ids.len()),
            "Escolha de 2 a 32 tentativas"
        );
        let _lease = self.trust_lease(workspace).await?;
        let ws = self.0.db.workspace(workspace)?;
        ws.require_trust()?;
        let cfg = self.0.db.config(workspace)?;
        ensure!(
            cfg.policy.write,
            "Integração requer autorização de escrita em cópia"
        );
        ensure!(
            command.trim().is_empty() || (!cfg.policy.require_sandbox && !cfg.policy.offline),
            "Verificação local bloqueada pela política"
        );
        let mut groups = BTreeMap::<usize, Vec<Run>>::new();
        for id in ids {
            let r = self.run(&id)?;
            ensure!(
                r.workspace == workspace && r.mode == Mode::Isolated && !r.active(),
                "A integração requer cópias isoladas encerradas no mesmo workspace"
            );
            ensure!(
                !r.delivery_managed,
                "Revise a entrega verificada no próprio fluxo"
            );
            groups.entry(r.root).or_default().push(r);
        }
        let core = self.clone();
        let group = uid();
        let base = self.0.home.join("integrations").join(&group);
        fs::create_dir_all(&base)?;
        let target = base.clone();
        let batch=tokio::task::spawn_blocking(move||->Result<Vec<Run>>{
            let _retention=core.retention_lock(&ws.id)?;
            let _guard=lock(&core.0.filesystem);
            let mut batch=vec![];
            for (idx,sources) in groups{
                let root=ws.root(idx)?;
                let id=uid();
                let dir=core.dir(&id)?;
                let work=target.join(format!("root-{idx}"));
                fs::create_dir_all(&dir)?;
                let owner=fs::File::create(dir.join("owner.lock"))?;owner.try_lock()?;
                let mut input=core.input(&sources[0].id)?;
                let request=Request{workspace:ws.id.clone(),root:idx,mode:Mode::Isolated,inputs:sources.iter().map(|r|r.id.clone()).collect(),
                    prompt:format!("Integração de {} tentativa(s) em {}",sources.len(),root.display()),runtime:"integrate".into(),..Request::default()};
                input.trust_epoch=ws.trust_epoch;
                input.request=request.clone();
                input.agent=Agent{id:"integration".into(),name:"Integração".into(),runtime:"integrate".into(),..Agent::default()};
                input.environment=Environment::local();input.provider=None;input.profile=None;input.adapter=None;
                input.reviewed_transfer=None;input.web_review=None;input.web_image_hash=None;input.acceptance.clear();input.documents.clear();input.mcp.clear();input.tools.clear();input.capabilities.clear();input.native_id=None;
                input.composed=format!("Entradas: {}",request.inputs.join(", "));
                fs::write(dir.join("input.json"),serde_json::to_vec_pretty(&input)?)?;
                let run=Run{id:id.clone(),session:group.clone(),workspace:ws.id.clone(),root:idx,mode:Mode::Isolated,
                    status:"running".into(),runtime:"integrate".into(),agent:input.agent.name.clone(),environment:"local".into(),
                    inputs:Some(request.inputs),prompt:request.prompt,created:now(),started:Some(now()),attempt:1,base:git::head(&root),..Run::default()};
                core.save(&run)?;
                let job=Job{core:core.clone(),id:id.clone(),input,run:Arc::new(Mutex::new(run)),root:root.clone(),dir:dir.clone(),work:work.clone(),cancel:CancellationToken::new(),depth:0,max_delegation_depth:3,rate_limit_retries:0,transfer:None,verification:None};
                let outcome=(||->Result<String>{
                    snapshot::prepare_at(&root,&dir,&work,&Mode::Isolated)?;
                    for src in &sources {
                        let (_,srcdir,srcwork)=core.roots(src)?;
                        let srcbase=snapshot::load(&srcdir)?;
                        let changes=snapshot::changes(&srcdir,&srcwork)?;
                        core.event(&id,"integrate",json!({"input":src.id,"fingerprint":src.fingerprint,"files":changes.len()}))?;
                        for change in changes{
                            let path=change["path"].as_str().context("Caminho ausente")?;
                            let old=snapshot::original(&srcdir,&srcbase,path)?;
                            let theirs=snapshot::current_text(&srcwork,path)?;
                            let ours=snapshot::current_text(&work,path)?;
                            if ours==theirs{continue;}
                            let next=if ours==old{theirs}
                            else if let (Some(old),Some(ours),Some(theirs))=(&old,&ours,&theirs){
                                let (text,conflict)=snapshot::merge(old,ours,theirs);
                                ensure!(!conflict,"Conflito em {} / {path}. Entrada {}",root.display(),src.id);
                                Some(text)
                            }else{bail!("Conflito de criação ou exclusão em {} / {path}",root.display())};
                            if let Some(data)=next{
                                files::write(&work,path,&data,ours.as_ref().map(|s|sha(s.as_bytes())).as_deref())?;
                            }else if ours.is_some(){fs::remove_file(files::resolve(&work,path)?)?;}
                        }
                    }
                    Ok(format!("{} alterações integradas nesta raiz.",snapshot::changes(&dir,&work)?.len()))
                })();
                if let Ok(text)=&outcome{fs::write(dir.join("result.md"),text)?;}
                job.finish(outcome)?;
                batch.push(core.run(&id)?);
            }
            Ok(batch)
        }).await??;
        let mut check = Value::Null;
        if batch.iter().all(|r| r.status == "completed") && !command.trim().is_empty() {
            let first = &batch[0];
            let directory = if batch.len() > 1 {
                base
            } else {
                self.roots(first)?.2
            };
            check = self
                .verify_at(&first.id, &Environment::local(), &directory, command)
                .await?;
            for run in &batch[1..] {
                fs::write(
                    self.dir(&run.id)?.join("checks.json"),
                    serde_json::to_vec(&vec![&check])?,
                )?;
                self.event(&run.id, "check", check.clone())?;
            }
        }
        Ok(json!({"runs":batch,"check":check,"group":batch[0].session}))
    }
}
