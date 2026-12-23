use super::*;
use serde_json::{Value, json};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Draft {
    workspace: String,
    root: usize,
    #[serde(default)]
    base: String,
    title: String,
    #[serde(default)]
    body: String,
    #[serde(default)]
    approval: String,
    #[serde(default)]
    authenticated: bool,
    #[serde(default)]
    push: bool,
}

#[derive(Debug, Deserialize, Serialize)]
struct ExistingPull {
    number: u64,
    draft: bool,
}

#[derive(Deserialize)]
struct Repository {
    default_branch: String,
}

#[derive(Deserialize)]
struct Branch {
    commit: Commit,
}

#[derive(Deserialize)]
struct Commit {
    sha: String,
}

#[derive(PartialEq, Eq)]
struct Checkout {
    owner: String,
    repo: String,
    branch: String,
    head: String,
}

fn checkout(path: &Path, requested_base: &str) -> Result<Checkout> {
    ensure!(
        git::is_root(path),
        "Selecione a raiz de um repositório Git."
    );
    if !requested_base.is_empty() {
        git::run(
            path,
            &["check-ref-format", &format!("refs/heads/{requested_base}")],
        )
        .context("Branch-base inválida.")?;
    }
    let origin = git::run(path, &["remote", "get-url", "--all", "--", "origin"])
        .context("Configure um remoto origin do GitHub para esta raiz.")?;
    let mut remotes = origin.lines();
    let (owner, repo) = remotes
        .next()
        .and_then(remote_repository)
        .filter(|_| remotes.next().is_none())
        .context("O remoto origin deve apontar para um único repositório no github.com.")?;
    let branch = git::run(path, &["symbolic-ref", "--quiet", "HEAD"])
        .context("Selecione uma branch local para abrir o pull request.")?;
    Ok(Checkout {
        owner,
        repo,
        branch: branch
            .trim()
            .strip_prefix("refs/heads/")
            .context("A referência atual não é uma branch local.")?
            .to_owned(),
        head: git::head(path).context("A branch local ainda não tem nenhum commit.")?,
    })
}

impl Checkout {
    fn item_url(&self, number: u64) -> String {
        format!(
            "https://github.com/{}/{}/pull/{number}",
            self.owner, self.repo
        )
    }

    async fn existing(&self, github: &GitHub, base: &str) -> Result<Option<ExistingPull>> {
        let mut url = github.repository(&self.owner, &self.repo, &["pulls"]);
        url.query_pairs_mut()
            .append_pair("state", "open")
            .append_pair("head", &format!("{}:{}", self.owner, self.branch))
            .append_pair("base", base)
            .append_pair("per_page", "1");
        let items: Vec<ExistingPull> = github.get(url).await?;
        Ok(items.into_iter().next())
    }

    async fn revision(&self, github: &GitHub, branch: &str) -> Result<Option<String>> {
        let url = github.repository(&self.owner, &self.repo, &["branches", branch]);
        let response = github
            .request(github.client.get(url), "application/vnd.github+json")
            .await?;
        if response.status().as_u16() == 404 {
            return Ok(None);
        }
        let data: Branch = read_json(response).await?;
        let sha = data.commit.sha;
        ensure!(
            sha.len() == 40 && sha.bytes().all(|b| b.is_ascii_hexdigit()),
            "Commit inválido no GitHub."
        );
        Ok(Some(sha))
    }

    async fn remote_diff(&self, github: &GitHub, base_sha: &str) -> Result<String> {
        let head_sha = &self.head;
        let url = github.repository(
            &self.owner,
            &self.repo,
            &["compare", &format!("{base_sha}...{head_sha}")],
        );
        let response = github
            .request(github.client.get(url), "application/vnd.github.diff")
            .await?;
        let diff = String::from_utf8(read_body(response, MAX_RESPONSE).await?)
            .context("A comparação do GitHub não retornou um diff de texto válido.")?;
        ensure!(!diff.trim().is_empty(), "Sem alterações entre as branches.");
        ensure!(
            diff.starts_with("diff --git "),
            "O GitHub não retornou uma comparação no formato diff."
        );
        Ok(diff)
    }

    async fn submit(&self, github: &GitHub, base: &str, draft: &Draft) -> Result<ExistingPull> {
        let url = github.repository(&self.owner, &self.repo, &["pulls"]);
        let request = github.client.post(url).json(&json!({
            "base": base, "head": self.branch, "title": draft.title.trim(), "body": draft.body,
            "draft": true,
        }));
        let result = match github.request(request, "application/vnd.github+json").await {
            Ok(response) if response.status().as_u16() == 422 => Err(anyhow::anyhow!(
                "O GitHub recusou o rascunho. Confira as branches e as permissões do token."
            )),
            Ok(response) => read_json(response).await,
            Err(error) => Err(error),
        };
        match result {
            Ok(pull) => Ok(pull),
            Err(error) => match self.existing(github, base).await {
                Ok(Some(pull)) => Ok(pull),
                _ => Err(error.context("O rascunho não foi confirmado. Volte à prévia para conferir se ele existe antes de repetir.")),
            },
        }
    }
}

fn validate_push_destination(root: &Path, target: &Checkout) -> Result<()> {
    let configured = git::run(
        root,
        &["remote", "get-url", "--push", "--all", "--", "origin"],
    )?;
    let mut urls = configured.lines();
    let remote = urls
        .next()
        .context("O remoto origin não tem destino para envio.")?;
    let secure = remote.starts_with("git@github.com:")
        || Url::parse(remote).is_ok_and(|url| {
            (url.scheme() == "https" && url.username().is_empty()
                || url.scheme() == "ssh" && url.username() == "git")
                && url.password().is_none()
                && url.query().is_none()
                && url.fragment().is_none()
        });
    ensure!(
        secure
            && urls.next().is_none()
            && remote_repository(remote)
                .is_some_and(|(owner, repo)| owner == target.owner && repo == target.repo),
        "O destino de envio do origin deve ser um único endereço HTTPS ou SSH para o mesmo repositório no GitHub."
    );
    Ok(())
}

fn local_diff(root: &Path, base_sha: &str, head_sha: &str) -> Result<String> {
    let diff = git::run(root, &[
        "diff", "--no-ext-diff", "--no-textconv", "--no-color",
        &format!("{base_sha}...{head_sha}"), "--",
    ]).context("A base do GitHub ou o ancestral comum não está disponível localmente. Atualize a branch-base e, se necessário, o histórico do clone.")?;
    ensure!(!diff.trim().is_empty(), "Sem alterações entre as branches.");
    ensure!(
        diff.len() <= MAX_RESPONSE,
        "O diff da branch é grande demais para a prévia."
    );
    Ok(diff)
}

impl Core {
    pub(crate) async fn github_draft(&self, action: &str, value: &Value) -> Result<Value> {
        let draft: Draft = api::parse(value)?;
        ensure!(
            !draft.title.trim().is_empty() && draft.title.len() <= 1024,
            "Informe um título de até 1 KiB."
        );
        ensure!(
            draft.body.len() <= 64 * 1024,
            "A descrição deve ter até 64 KiB."
        );
        let (lease, root) = self.github_root(value).await?;
        let create = action == "githubDraftCreate";
        let guard = if create {
            let key = format!("github-draft-{}-{}", draft.workspace, draft.root);
            Some(
                tokio::task::spawn_blocking({
                    let core = self.clone();
                    move || core.locked(&key)
                })
                .await??,
            )
        } else {
            None
        };
        let check = root.clone();
        let base = draft.base.trim().to_owned();
        let target = tokio::task::spawn_blocking(move || checkout(&check, &base)).await??;
        let github = GitHub::new(&draft.workspace, create || draft.authenticated).await?;
        let base = if draft.base.trim().is_empty() {
            let data: Repository = github
                .get(github.repository(&target.owner, &target.repo, &[]))
                .await?;
            data.default_branch
        } else {
            draft.base.trim().to_owned()
        };
        ensure!(
            base != target.branch,
            "Escolha uma branch-base diferente da branch de origem."
        );
        let existing = target.existing(&github, &base).await?;
        if let Some(pull) = existing {
            return Ok(
                json!({"url": target.item_url(pull.number), "draft": pull.draft, "existing": true}),
            );
        }
        let base_sha = target
            .revision(&github, &base)
            .await?
            .context("A branch-base não foi encontrada no GitHub.")?;
        let remote_head = target.revision(&github, &target.branch).await?;
        let needs_push = remote_head.as_deref() != Some(&target.head);
        let push = if create { draft.push } else { needs_push };
        ensure!(
            !needs_push || push,
            "A branch de origem mudou. Gere uma nova prévia."
        );

        let diff = if push {
            let path = root.clone();
            let base = base_sha.clone();
            let head = target.head.clone();
            if needs_push {
                validate_push_destination(&root, &target)?;
            }
            tokio::task::spawn_blocking(move || local_diff(&path, &base, &head)).await??
        } else {
            target.remote_diff(&github, &base_sha).await?
        };
        let approval = crate::sha(&serde_json::to_vec(&json!([
            draft.workspace,
            draft.root,
            root,
            target.owner,
            target.repo,
            target.branch,
            target.head,
            base,
            base_sha,
            push,
            draft.title.trim(),
            draft.body,
            diff
        ]))?);
        if !create {
            return Ok(json!({
                "repository": format!("{}/{}", target.owner, target.repo),
                "base": base, "head": target.branch, "commit": target.head, "diff": diff, "approval": approval, "needsPush": needs_push
            }));
        }
        ensure!(
            approval == draft.approval,
            "As branches ou o texto mudaram. Gere uma nova prévia."
        );
        let check = root.clone();
        let current = tokio::task::spawn_blocking(move || checkout(&check, "")).await??;
        ensure!(
            current == target,
            "A branch local mudou. Gere uma nova prévia."
        );
        ensure!(
            target.revision(&github, &base).await?.as_deref() == Some(&base_sha),
            "A branch-base mudou no GitHub. Gere uma nova prévia."
        );

        if needs_push {
            validate_push_destination(&root, &target)?;
            let sent = git::push_commit(&root, &target.head, &target.branch).await;
            let received = target.revision(&github, &target.branch).await;
            if received.as_ref().ok().and_then(|sha| sha.as_deref()) != Some(target.head.as_str()) {
                sent.context("O envio não foi confirmado. Abra a prévia novamente para conferir o estado da branch.")?;
                let message = "O Git aceitou o envio, mas o commit ainda não foi confirmado pelo GitHub. Abra a prévia novamente para continuar.";
                received.context(message)?;
                bail!(message);
            }
        } else {
            ensure!(
                target.revision(&github, &target.branch).await?.as_deref() == Some(&target.head),
                "A branch de origem mudou no GitHub. Gere uma nova prévia."
            );
        }
        let result = target.submit(&github, &base, &draft).await;
        let pull = if needs_push {
            result.context(
                "A branch foi enviada. Abra a prévia novamente para localizar ou criar o rascunho.",
            )?
        } else {
            result?
        };
        drop(guard);
        drop(lease);
        Ok(json!({"url": target.item_url(pull.number), "draft": pull.draft}))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use http_body_util::{BodyExt, Full};
    use hyper::{
        Request,
        body::{Bytes, Incoming},
        server::conn::http1,
        service::service_fn,
    };
    use hyper_util::rt::TokioIo;
    use std::convert::Infallible;

    #[tokio::test]
    async fn preview_and_push_only_the_reviewed_commit() -> Result<()> {
        let temp = tempfile::tempdir()?;
        let local = temp.path().join("local");
        let remote = temp.path().join("remote");
        std::fs::create_dir(&local)?;
        std::fs::create_dir(&remote)?;
        git::run(&local, &["init", "-b", "topic"])?;
        git::run(&remote, &["init", "--bare"])?;
        git::run(&local, &["config", "user.name", "Test Fixture"])?;
        git::run(&local, &["config", "user.email", "fixture@example.invalid"])?;
        git::run(&local, &["config", "push.followTags", "true"])?;
        git::run(
            &local,
            &["remote", "add", "origin", remote.to_str().unwrap()],
        )?;
        git::run(&local, &["commit", "--allow-empty", "-m", "base"])?;
        let base = git::head(&local).unwrap();
        let file = local.join("change.txt");
        std::fs::write(&file, "texto revisado\n")?;
        git::run(&local, &["add", "change.txt"])?;
        git::run(&local, &["commit", "-m", "reviewed"])?;
        let reviewed = git::head(&local).unwrap();
        git::run(&local, &["tag", "-a", "local-only", "-m", "local only"])?;
        std::fs::write(&file, "edicao ainda local\n")?;
        let diff = local_diff(&local, &base, &reviewed)?;
        assert!(diff.contains("+texto revisado") && !diff.contains("edicao ainda local"));

        git::push_commit(&local, &reviewed, "topic").await?;
        git::push_commit(&local, &reviewed, "topic").await?;
        assert_eq!(
            git::run(&remote, &["rev-parse", "refs/heads/topic"])?.trim(),
            reviewed
        );
        assert!(git::run(&remote, &["tag"])?.is_empty());
        assert!(git::push_commit(&local, &base, "topic").await.is_err());
        assert_eq!(
            git::run(&remote, &["rev-parse", "refs/heads/topic"])?.trim(),
            reviewed
        );
        assert_eq!(std::fs::read_to_string(file)?, "edicao ainda local\n");
        Ok(())
    }

    #[test]
    fn refuses_push_destination_different_from_preview() -> Result<()> {
        let temp = tempfile::tempdir()?;
        let path = temp.path();
        git::run(path, &["init"])?;
        git::run(
            path,
            &[
                "remote",
                "add",
                "origin",
                "https://github.com/owner/repo.git",
            ],
        )?;
        let target = Checkout {
            owner: "owner".into(),
            repo: "repo".into(),
            branch: "topic".into(),
            head: "fixture".into(),
        };
        validate_push_destination(path, &target)?;
        git::run(
            path,
            &[
                "remote",
                "set-url",
                "--push",
                "origin",
                "git@github.com:other/repo.git",
            ],
        )?;
        assert!(validate_push_destination(path, &target).is_err());
        git::run(
            path,
            &[
                "remote",
                "set-url",
                "--push",
                "origin",
                "git@github.com:owner/repo.git",
            ],
        )?;
        validate_push_destination(path, &target)?;
        git::run(
            path,
            &[
                "remote",
                "set-url",
                "--add",
                "--push",
                "origin",
                "https://github.com/owner/repo.git",
            ],
        )?;
        assert!(validate_push_destination(path, &target).is_err());
        Ok(())
    }

    #[tokio::test]
    async fn finds_draft_after_git_hub_reports_partial_failure() -> Result<()> {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await?;
        let address = listener.local_addr()?;
        let server = tokio::spawn(async move {
            for expected_method in ["POST", "GET"] {
                let (socket, _) = listener.accept().await.unwrap();
                http1::Builder::new()
                    .serve_connection(
                        TokioIo::new(socket),
                        service_fn(|request: Request<Incoming>| async move {
                            assert_eq!(request.method().as_str(), expected_method);
                            assert_eq!(request.uri().path(), "/repos/owner/repo/pulls");
                            assert_eq!(
                                request.headers()["authorization"],
                                "Bearer synthetic-token"
                            );
                            let (status, body) = if expected_method == "POST" {
                                let raw = request.into_body().collect().await.unwrap().to_bytes();
                                let sent: Value = serde_json::from_slice(&raw).unwrap();
                                assert_eq!(
                                    sent,
                                    json!({
                                        "base": "main", "head": "topic", "title": "Revisar mudança",
                                        "body": "Descrição revisada", "draft": true
                                    })
                                );
                                (422, "{}")
                            } else {
                                assert_eq!(
                                    request.uri().query(),
                                    Some("state=open&head=owner%3Atopic&base=main&per_page=1")
                                );
                                (200, r#"[{"number":42,"draft":true}]"#)
                            };
                            Ok::<_, Infallible>(
                                hyper::Response::builder()
                                    .status(status)
                                    .header("connection", "close")
                                    .body(Full::new(Bytes::from_static(body.as_bytes())))
                                    .unwrap(),
                            )
                        }),
                    )
                    .await
                    .unwrap();
            }
        });
        let github = GitHub {
            client: Client::new(),
            token: Some("synthetic-token".into()),
            endpoint: Url::parse(&format!("http://{address}"))?,
        };
        let checkout = Checkout {
            owner: "owner".into(),
            repo: "repo".into(),
            branch: "topic".into(),
            head: "fixture".into(),
        };
        let draft = Draft {
            workspace: "fixture".into(),
            root: 0,
            base: "main".into(),
            title: "Revisar mudança".into(),
            body: "Descrição revisada".into(),
            approval: "fixture".into(),
            authenticated: true,
            push: false,
        };
        let result = checkout.submit(&github, "main", &draft).await?;
        assert!(result.draft);
        assert_eq!(result.number, 42);
        server.await?;
        Ok(())
    }
}
