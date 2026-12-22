use ade_core::{Core, default_home};
use anyhow::{Context, Result, bail};
use serde_json::{Value, json};
use std::{
    io::{self, Read, Write},
    sync::Arc,
};
use tokio::io::AsyncBufReadExt;

fn send(value: Value) {
    let mut out = io::stdout().lock();
    let _ = writeln!(out, "{value}");
    let _ = out.flush();
}

async fn serve(core: &Core) -> Result<()> {
    let mut stdin = tokio::io::BufReader::new(tokio::io::stdin()).lines();
    while let Some(line) = stdin.next_line().await? {
        let Ok(request) = serde_json::from_str::<Value>(&line) else {
            send(json!({"error":"JSON inválido"}));
            continue;
        };
        let core = core.clone();
        tokio::spawn(async move {
            let id = request["id"].clone();
            let method = request["method"].as_str().unwrap_or("");
            let answer = match core.dispatch(method, request["params"].clone()).await {
                Ok(value) => json!({"id":id,"result":value}),
                Err(e) => json!({"id":id,"error":format!("{e:#}")}),
            };
            send(answer);
        });
    }
    Ok(())
}

async fn eval_suite(args: impl Iterator<Item = String>) -> Result<()> {
    let mut network = false;
    let mut command = false;
    let report = match async {
        for flag in args {
            match flag.as_str() {
                "-" => {}
                "--allow-network" => network = true,
                "--allow-command" => command = true,
                _ => bail!("Use ade eval-suite - [--allow-network] [--allow-command]"),
            }
        }
        let mut input = Vec::new();
        const LIMIT: usize = 16 * 1024 * 1024;
        io::stdin().take((LIMIT + 1) as u64).read_to_end(&mut input)?;
        if input.len() > LIMIT {
            bail!("Suíte acima de 16 MiB");
        }
        let payload = serde_json::from_slice(&input).context("Suíte JSON inválida")?;
        let core = Core::new(&default_home()?, Arc::new(|_, _| {}))?;
        let result = tokio::select! {
            result = core.run_eval_suite(payload, network, command) => result,
            _ = tokio::signal::ctrl_c() => Ok(json!({
                "format":"ade.eval-report/1","status":"inconclusive","exitCode":3,"error":"Suíte cancelada"
            })),
        };
        core.close().await;
        result
    }.await {
        Ok(value) => value,
        Err(error) => json!({
            "format":"ade.eval-report/1","status":"infrastructureError","exitCode":2,
            "error":error.to_string().chars().take(500).collect::<String>()
        }),
    };
    let code = report["exitCode"].as_i64().unwrap_or(2) as i32;
    send(report);
    if code != 0 {
        std::process::exit(code);
    }
    Ok(())
}

#[tokio::main]
async fn main() -> Result<()> {
    let mut args = std::env::args().skip(1);
    let action = args.next().unwrap_or_default();
    if matches!(action.as_str(), "--version" | "-V") {
        println!("ADE {}", env!("CARGO_PKG_VERSION"));
        return Ok(());
    }
    if matches!(action.as_str(), "backup" | "restore") {
        let path = args.next().context("Informe o diretório do backup")?;
        anyhow::ensure!(args.next().is_none(), "Informe apenas um diretório");
        let path = std::path::Path::new(&path);
        let home = default_home()?;
        if action == "backup" {
            ade_core::backup::create(&home, path)?;
        } else {
            ade_core::backup::restore(path, &home)?;
        }
        return Ok(());
    }
    if action == "eval-suite" {
        return eval_suite(args).await;
    }
    if action == "helper" {
        let mut input = Vec::new();
        io::stdin()
            .take(32 * 1024 * 1024 + 1)
            .read_to_end(&mut input)?;
        if input.len() > 32 * 1024 * 1024 {
            bail!("Pedido acima de 32 MiB");
        }
        let request: Value = serde_json::from_slice(&input)?;
        match ade_core::helper(&request) {
            Ok(result) => send(result),
            Err(error) => {
                send(json!({"version":1,"id":request["id"],"error":format!("{error:#}")}))
            }
        }
        return Ok(());
    }
    if matches!(action.as_str(), "--help" | "-h" | "help" | "") {
        println!(
            "ADE {}\n\nade bootstrap\nade open '{{\"roots\":[\"/projeto\"]}}'\nade <comando> '<JSON>'\nade start -       lê a solicitação de stdin e aguarda o resultado\nade replay -      reproduz uma tentativa isolada\nade eval-suite -   avalia uma suíte JSON e publica o resultado\nade flowPreview - mostra as capacidades do fluxo\nade flowStart -   executa um fluxo sem interação\nade flowResume -  retoma uma execução interrompida\nade serve         comandos e eventos JSONL, incluindo flowTransferPreview e flowApprove\nade helper        auxiliar v1 limitado à pasta atual\n\nUse ADE_HOME para escolher o diretório de estado.",
            env!("CARGO_PKG_VERSION")
        );
        println!("ade --version             mostra a versão sem abrir o perfil");
        println!("ade backup <pasta nova>   cria uma cópia verificada do estado em ADE_HOME");
        println!("ade restore <backup>      restaura em um ADE_HOME novo");
        println!("ade flowTriggerSave -     ativa uma especificação de gatilho revisada");
        println!("ade flowTrigger -         recebe um evento e aguarda o fluxo");
        println!("ade flowTriggerList -     lista os gatilhos do workspace");
        println!("ade flowTriggerRevoke -   impede novos eventos do gatilho");
        return Ok(());
    }
    let stream = action == "serve";
    let core = Core::new(
        &default_home()?,
        Arc::new(move |event, data| {
            if stream {
                send(json!({"event":event,"data":data}));
            }
        }),
    )?;
    if stream {
        serve(&core).await?;
    } else {
        let mut input = args.next().unwrap_or_else(|| "{}".into());
        if input == "-" {
            input.clear();
            io::stdin().read_to_string(&mut input)?;
        }
        let payload: Value = serde_json::from_str(&input).context("Use JSON válido")?;
        let mut result = core.dispatch(&action, payload).await?;
        let duplicate = result["duplicate"] == true;
        if action == "flowTrigger" && duplicate && result["finished"].is_null() {
            send(result);
            core.close().await;
            return Ok(());
        }
        if matches!(action.as_str(), "flowStart" | "flowResume" | "flowTrigger") {
            let id = result["id"].as_str().context("ID ausente")?.to_owned();
            let ws = result["workspace"]
                .as_str()
                .context("Workspace ausente")?
                .to_owned();
            loop {
                result = core
                    .dispatch("flowState", json!({"id":id,"workspace":ws}))
                    .await?;
                if duplicate {
                    result["duplicate"] = json!(true);
                }
                if result["finished"].is_i64() {
                    if result["status"] != "completed" {
                        send(result);
                        core.close().await;
                        bail!("Fluxo encerrado sem sucesso");
                    }
                    break;
                }
                let waiting = result["nodes"].as_object().is_some_and(|nodes| {
                    nodes.values().any(|n| {
                        n["run"]
                            .as_str()
                            .is_some_and(|run| core.run(run).is_ok_and(|r| r.status == "waiting"))
                    })
                });
                if result["status"] == "waiting" || waiting {
                    eprintln!("O fluxo exige interação. Use a janela ou ade serve.");
                    let _ = core.cancel(&id);
                }
                tokio::select! {
                    _=tokio::signal::ctrl_c()=>{let _=core.cancel(&id);}
                    _=tokio::time::sleep(std::time::Duration::from_millis(120))=>()
                }
            }
        }
        if matches!(action.as_str(), "start" | "replay") {
            let id = result["id"].as_str().context("ID ausente")?.to_owned();
            loop {
                let run = core.run(&id)?;
                if !run.active() {
                    result = json!({"run":run,"result":core.result(&id)?});
                    if run.status != "completed" {
                        send(result);
                        bail!("Execução encerrada com estado {}", run.status);
                    }
                    break;
                }
                if run.status == "waiting" {
                    eprintln!(
                        "Uma ferramenta requer aprovação interativa. Use a janela ou ade serve."
                    );
                    core.cancel(&id)?;
                }
                tokio::select! {
                    _=tokio::signal::ctrl_c()=>{let _=core.cancel(&id);}
                    _=tokio::time::sleep(std::time::Duration::from_millis(60))=>()
                }
            }
        }
        send(result);
    }
    core.close().await;
    Ok(())
}
