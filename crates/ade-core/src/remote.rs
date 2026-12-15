//! Protocol v1 for the helper running in the selected remote directory.
//! The transport chooses the working directory. A request cannot change it.
use crate::{
    api::{flag, number, string},
    *,
};
use anyhow::{bail, ensure};
use std::collections::BTreeMap;

const METHODS: &[&str] = &[
    "hello", "list", "read", "write", "mkdir", "search", "watch", "state",
];

pub(super) fn destination_key(
    workspace: &Workspace,
    root: &Path,
    env: &Environment,
) -> Result<String> {
    if workspace.trust_epoch == 0 {
        return Ok(sha(&serde_json::to_vec(&(&workspace.id, root, env))?));
    }
    Ok(sha(&serde_json::to_vec(&(
        &workspace.id,
        workspace.trust_epoch,
        root,
        env,
    ))?))
}

pub fn helper(request: &Value) -> Result<Value> {
    ensure!(request["version"] == 1, "Versão de protocolo não suportada");
    let root = std::env::current_dir()?.canonicalize()?;
    let method = string(request, "method");
    let params = &request["params"];
    let path = string(params, "path");
    let result = match method {
        "hello" => {
            json!({"name":"ade","release":env!("CARGO_PKG_VERSION"),"root":root,"methods":METHODS})
        }
        "list" => json!(files::entries(&root, path)?),
        "read" if flag(params, "missingOk") && !files::resolve(&root, path)?.try_exists()? => {
            Value::Null
        }
        "read" => files::read(&root, path)?,
        "write" => files::write(
            &root,
            path,
            params["content"].as_str().context("Conteúdo ausente")?,
            params["hash"].as_str(),
        )?,
        "mkdir" => {
            std::fs::create_dir_all(files::resolve(&root, path)?)?;
            Value::Null
        }
        "search" => {
            let ws = Workspace {
                id: "remote".into(),
                name: "remote".into(),
                roots: vec![root],
                trusted: true,
                trust_epoch: 0,
                updated: 0,
            };
            files::search(
                &ws,
                string(params, "query"),
                flag(params, "names"),
                flag(params, "regex"),
                flag(params, "sensitive"),
                250,
            )?
        }
        "watch" => {
            let paths = params["paths"]
                .as_array()
                .context("Informe os arquivos em observação")?;
            ensure!(paths.len() <= 64, "Até 64 arquivos em observação");
            let mut hashes = BTreeMap::new();
            for path in paths {
                let rel = path.as_str().context("Caminho inválido")?;
                hashes.insert(rel, files::current_hash(&files::resolve(&root, rel)?)?);
            }
            json!(hashes)
        }
        "state" => snapshot::manifest(&root)?,
        _ => bail!("Método do auxiliar desconhecido"),
    };
    Ok(json!({"version":1,"id":request["id"],"result":result}))
}

impl Environment {
    pub fn remote(&self) -> bool {
        matches!(
            self.kind.as_str(),
            "ssh" | "wsl" | "devcontainer" | "extension"
        )
    }
    pub(super) async fn helper(&self, root: &Path, method: &str, params: Value) -> Result<Value> {
        ensure!(
            self.remote() && METHODS.contains(&method),
            "Ação do ambiente indisponível"
        );
        let mut argv = if self.helper.is_empty() {
            vec!["ade".into()]
        } else {
            self.helper.clone()
        };
        argv.push("helper".into());
        let spec = self.build(
            root,
            &argv,
            Default::default(),
            !matches!(method, "write" | "mkdir"),
            false,
        )?;
        let id = uid();
        let request =
            serde_json::to_vec(&json!({"version":1,"id":id,"method":method,"params":params}))?;
        ensure!(request.len() <= 32 * 1024 * 1024, "Requisição muito grande");
        let (status, text, err) = process::capture(spec, &request, 32 * 1024 * 1024, 90).await?;
        ensure!(
            status == 0,
            "Auxiliar ADE indisponível no ambiente {}. {}",
            self.name,
            err
        );
        let reply: Value = serde_json::from_str(&text).context("Resposta inválida do auxiliar")?;
        ensure!(
            reply["version"] == 1 && reply["id"] == id,
            "Resposta incompatível do auxiliar"
        );
        if let Some(error) = reply["error"].as_str() {
            bail!("{error}");
        }
        Ok(reply["result"].clone())
    }
}

impl Core {
    pub(super) async fn adapter_info(&self, params: &Value) -> Result<Value> {
        let workspace = string(params, "workspace");
        let _lease = self.trust_lease(workspace).await?;
        let ws = self.0.db.workspace(workspace)?;
        ws.require_trust()?;
        let cfg = self.0.db.config(&ws.id)?;
        let id = string(params, "id");
        let kind = string(params, "kind");
        let (mut args, disabled, name) = match kind {
            "environment" => {
                let item = cfg
                    .environments
                    .iter()
                    .find(|e| e.id == id && e.kind == "extension")
                    .context("Ambiente de extensão não registrado")?;
                (item.command.clone(), item.disabled, item.name.clone())
            }
            "provider" => {
                let item = cfg
                    .adapters
                    .iter()
                    .find(|a| a.id == id && a.kind == "provider")
                    .context("Provedor por processo não registrado")?;
                (item.command.clone(), item.disabled, item.name.clone())
            }
            _ => bail!("O registro v1 aceita ambiente ou provedor por processo"),
        };
        ensure!(!disabled, "Ative o adaptador antes de verificar");
        let selected = string(params, "environment");
        // An environment extension's launcher is a local executable; providers use the selected destination.
        let execution = if kind == "environment" {
            ensure!(
                matches!(selected, "" | "local"),
                "Consulte o adaptador de ambiente pelo host local"
            );
            Environment::local()
        } else {
            cfg.env(if selected.is_empty() {
                "local"
            } else {
                selected
            })?
        };
        ensure!(
            !cfg.policy.require_sandbox || execution.kind == "docker",
            "A política exige verificação em contêiner"
        );
        ensure!(
            !cfg.policy.offline || (execution.kind == "docker" && !execution.network),
            "A política exige verificação em contêiner sem rede"
        );
        let hash = sha(&serde_json::to_vec(&args)?);
        args.push("--ade-describe".into());
        let spec = execution
            .build(
                &ws.root(number(params, "root"))?,
                &args,
                Default::default(),
                true,
                false,
            )
            .map_err(|_| {
                anyhow::anyhow!(
                    "Não foi possível montar o comando no ambiente. Confira a configuração."
                )
            })?;
        let (code, text, _) = process::capture(spec, b"", 65536, 10)
            .await
            .map_err(|error| {
                if error
                    .downcast_ref::<std::io::Error>()
                    .is_some_and(|e| e.kind() == std::io::ErrorKind::NotFound)
                {
                    anyhow::anyhow!(
                        "Executável ausente no ambiente. Confira a instalação e o PATH."
                    )
                } else if error
                    .downcast_ref::<tokio::time::error::Elapsed>()
                    .is_some()
                {
                    anyhow::anyhow!(
                        "O adaptador não respondeu em 10 segundos. Confira o modo --ade-describe."
                    )
                } else {
                    anyhow::anyhow!(
                        "Falha ao iniciar ou ler o adaptador. Confira o executável e as permissões."
                    )
                }
            })?;
        ensure!(
            code == 0,
            "Falha ao consultar o adaptador. Confira o executável, os argumentos e o ambiente."
        );
        let info: Value = serde_json::from_str(&text).map_err(|_| {
            anyhow::anyhow!("Manifesto ausente ou inválido. Use o protocolo SDK v1.")
        })?;
        ensure!(
            info["version"] == 1
                && info["kind"] == kind
                && !string(&info, "name").trim().is_empty(),
            "Manifesto incompatível. Use um adaptador SDK v1 do tipo selecionado."
        );
        for k in ["capabilities", "access"] {
            ensure!(
                info[k].as_array().is_some_and(|v| v.len() <= 32
                    && v.iter().all(|value| {
                        value.as_str().is_some_and(|s| {
                            !s.is_empty()
                                && s.len() <= 64
                                && s.bytes()
                                    .all(|b| b.is_ascii_alphanumeric() || b"-_.:".contains(&b))
                        })
                    })),
                "Lista {k} inválida no manifesto"
            );
        }
        let summary = json!({
            "version": 1, "kind": kind, "name": name, "environment": execution.id,
            "capabilities": info["capabilities"], "access": info["access"],
        });
        self.0.db.put(
            &ws.id,
            &format!("manifest:{kind}:{id}"),
            &json!({
                "manifest": summary, "commandHash": hash, "environment": execution.id,
            }),
        )?;
        Ok(summary)
    }

    pub(super) async fn remote(&self, params: &Value) -> Result<Value> {
        let id = string(params, "workspace");
        let _lease = self.trust_lease(id).await?;
        let workspace = self.0.db.workspace(id)?;
        workspace.require_trust()?;
        let cfg = self.0.db.config(&workspace.id)?;
        let env = cfg.env(string(params, "environment"))?;
        let root = workspace.root(number(params, "root"))?;
        let method = string(params, "op");
        let key = destination_key(&workspace, &root, &env)?;
        if method == "hello" {
            let mut info = env.helper(&root, "hello", json!({})).await?;
            info["key"] = json!(key);
            return Ok(info);
        }
        ensure!(
            string(params, "remoteKey") == key,
            "O destino mudou. Reconecte o ambiente antes de abrir ou salvar arquivos."
        );
        let mut input = serde_json::Map::new();
        for name in [
            "path",
            "paths",
            "hash",
            "content",
            "missingOk",
            "query",
            "names",
            "regex",
            "sensitive",
        ] {
            if let Some(value) = params.get(name) {
                input.insert(name.into(), value.clone());
            }
        }
        env.helper(&root, method, Value::Object(input)).await
    }
}

pub(super) fn changes(before: &Value, after: &Value) -> Result<Vec<Value>> {
    let old = before["files"]
        .as_object()
        .context("Base remota inválida")?;
    let new = after["files"]
        .as_object()
        .context("Resultado remoto inválido")?;
    let paths = old
        .keys()
        .chain(new.keys())
        .collect::<std::collections::BTreeSet<_>>();
    Ok(paths.into_iter().filter(|path|old.get(*path)!=new.get(*path)).map(|path|json!({
        "path":path,"before":old.get(path),"after":new.get(path),
        "kind":if !old.contains_key(path){"added"}else if !new.contains_key(path){"deleted"}else{"modified"}
    })).collect())
}
