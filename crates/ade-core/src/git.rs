use crate::{clip, files, sha};
use anyhow::{Result, bail, ensure};
use serde_json::{Value, json};
use std::{
    path::Path,
    process::{Command, Stdio},
};

fn command(dir: &Path) -> Command {
    let mut cmd = Command::new("git");
    let hooks = if cfg!(windows) {
        "core.hooksPath=NUL"
    } else {
        "core.hooksPath=/dev/null"
    };
    cmd.current_dir(dir)
        .args([
            "--no-pager",
            "--literal-pathspecs",
            "-c",
            hooks,
            "-c",
            "core.fsmonitor=false",
            "-c",
            "core.quotePath=false",
            "-c",
            "commit.gpgsign=false",
        ])
        .env("GIT_TERMINAL_PROMPT", "0")
        .env("GIT_OPTIONAL_LOCKS", "0")
        .stdin(Stdio::null());
    for key in [
        "GIT_DIR",
        "GIT_WORK_TREE",
        "GIT_INDEX_FILE",
        "GIT_COMMON_DIR",
        "GIT_EXTERNAL_DIFF",
    ] {
        cmd.env_remove(key);
    }
    cmd
}
pub fn run(dir: &Path, args: &[&str]) -> Result<String> {
    let out = command(dir).args(args).output()?;
    ensure!(
        out.status.success(),
        "Git: {}",
        clip(String::from_utf8_lossy(&out.stderr).trim(), 4096)
    );
    Ok(String::from_utf8(out.stdout)?)
}
pub(crate) async fn push_commit(dir: &Path, commit: &str, branch: &str) -> Result<()> {
    let refspec = format!("{commit}:refs/heads/{branch}");
    let mut command = tokio::process::Command::from(command(dir));
    command
        .args([
            "-c",
            "remote.origin.mirror=false",
            "-c",
            "http.followRedirects=false",
            "push",
            "--no-force",
            "--no-follow-tags",
            "--recurse-submodules=no",
            "--",
            "origin",
            &refspec,
        ])
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .kill_on_drop(true);
    let result = tokio::time::timeout(std::time::Duration::from_secs(60), command.status())
        .await
        .map_err(|_| anyhow::anyhow!("Tempo limite no envio da branch."))??;
    ensure!(
        result.success(),
        "O Git recusou o envio. Confira as credenciais do remoto e se o commit pode avançar a branch sem sobrescrever histórico."
    );
    Ok(())
}

pub fn head(dir: &Path) -> Option<String> {
    run(dir, &["rev-parse", "--verify", "HEAD"])
        .ok()
        .map(|v| v.trim().to_owned())
}
pub fn is_root(dir: &Path) -> bool {
    dir.join(".git").exists()
        && run(dir, &["rev-parse", "--show-prefix"]).is_ok_and(|s| s.trim().is_empty())
}
pub fn preview(root: &Path, message: &str, epoch: u64) -> Result<Value> {
    ensure!(is_root(root), "Abra a raiz do repositório");
    let tree = run(root, &["write-tree"])?;
    let tree = tree.trim();
    let head = head(root);
    let base = match &head {
        Some(id) => id.clone(),
        None => run(root, &["hash-object", "-t", "tree", "--stdin", "-w"])?
            .trim()
            .to_owned(),
    };
    let diff = run(
        root,
        &[
            "diff",
            "--no-ext-diff",
            "--no-textconv",
            "--no-color",
            &base,
            tree,
            "--",
        ],
    )?;
    ensure!(!diff.is_empty(), "Sem alterações no índice");
    ensure!(
        diff.len() <= 4 * 1024 * 1024,
        "Diff muito grande para aprovação"
    );
    Ok(
        json!({"text":diff,"token":commit_token(tree,head.as_deref(),message,epoch),"tree":tree,"head":head}),
    )
}
pub fn status(dir: &Path) -> Result<Value> {
    if !is_root(dir) {
        return Ok(json!({"git":false,"files":[]}));
    }
    let rows = run(
        dir,
        &[
            "status",
            "--porcelain=v1",
            "-z",
            "--no-renames",
            "--untracked-files=all",
        ],
    )?;
    let files = rows
        .split('\0')
        .filter_map(|r| {
            if r.len() < 4 {
                return None;
            }
            Some(json!({"index":&r[..1],"working":&r[1..2],"path":&r[3..]}))
        })
        .collect::<Vec<_>>();
    let branch = run(dir, &["symbolic-ref", "--short", "HEAD"]).unwrap_or_else(|_| "HEAD".into());
    let history = run(dir, &["log", "-8", "--format=%h %s"]).unwrap_or_default();
    Ok(
        json!({"git":true,"branch":branch.trim(),"head":head(dir),"files":files,"history":history.lines().collect::<Vec<_>>()}),
    )
}
pub fn operation(
    root: &Path,
    op: &str,
    path: &str,
    message: &str,
    approved: &str,
    epoch: u64,
) -> Result<Value> {
    ensure!(is_root(root), "Abra a raiz do repositório");
    if op != "commit" {
        ensure!(!path.is_empty(), "Informe o arquivo");
        files::resolve(root, path)?;
    }
    match op {
        "stage" => {
            run(root, &["add", "--", path])?;
        }
        "unstage" if head(root).is_some() => {
            run(root, &["restore", "--staged", "--", path])?;
        }
        "unstage" => {
            run(root, &["rm", "--cached", "--", path])?;
        }
        "diff" | "staged" => {
            let mut args = vec!["diff", "--no-color", "--no-ext-diff", "--no-textconv"];
            if op == "staged" {
                args.push("--cached");
            }
            args.extend(["--", path]);
            let mut diff = run(root, &args)?;
            if diff.is_empty() && op == "diff" && run(root, &["ls-files", "--", path])?.is_empty() {
                let text = files::text(&files::resolve(root, path)?)?;
                diff = similar::TextDiff::from_lines("", &text)
                    .unified_diff()
                    .header("/dev/null", path)
                    .to_string();
            }
            return Ok(json!({"text":clip(&diff,1024*1024)}));
        }
        "commit" => {
            ensure!(
                !message.trim().is_empty() && message.len() < 4096,
                "Mensagem inválida"
            );
            // Commit exactly the approved tree, even if the index changes concurrently.
            let tree = run(root, &["write-tree"])?;
            let tree = tree.trim();
            let previous = head(root);
            ensure!(
                approved == commit_token(tree, previous.as_deref(), message, epoch),
                "O índice ou a mensagem mudou. Revise e aprove novamente."
            );
            let mut args = vec!["commit-tree", tree, "-m", message];
            if let Some(base) = previous.as_deref() {
                ensure!(
                    run(root, &["rev-parse", "HEAD^{tree}"])?.trim() != tree,
                    "Sem alterações no índice"
                );
                args.extend(["-p", base]);
            }
            let commit = run(root, &args)?;
            run(
                root,
                &[
                    "update-ref",
                    "-m",
                    "commit via ADE",
                    "HEAD",
                    commit.trim(),
                    previous.as_deref().unwrap_or(""),
                ],
            )?;
        }
        _ => bail!("Operação Git inválida"),
    }
    status(root)
}
pub fn commit_token(tree: &str, head: Option<&str>, message: &str, epoch: u64) -> String {
    sha(format!("{epoch}\0{tree}\0{}\0{message}", head.unwrap_or("")).as_bytes())
}
