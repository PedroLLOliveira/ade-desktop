mod checks;
mod draft;

use crate::{Core, api, git};
use anyhow::{Context, Result, bail, ensure};
use reqwest::{Client, RequestBuilder, Response, Url, redirect};
use serde::{Deserialize, Serialize};
use std::{
    path::{Path, PathBuf},
    time::Duration,
};

const INVALID_URL: &str = "Informe uma URL HTTPS de issue ou pull request do github.com.";
const MAX_RESPONSE: usize = 1024 * 1024;
const MAX_PROMPT: usize = 256 * 1024;

#[derive(Debug, PartialEq, Eq)]
struct Reference<'a> {
    owner: &'a str,
    repo: &'a str,
    kind: &'a str,
    number: u64,
}

fn valid_slug(value: &str) -> bool {
    !value.is_empty()
        && !matches!(value, "." | "..")
        && value
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'.' | b'_' | b'-'))
}

fn reference(url: &Url) -> Result<Reference<'_>> {
    ensure!(
        url.scheme() == "https"
            && url.host_str() == Some("github.com")
            && url.username().is_empty()
            && url.password().is_none()
            && url.port().is_none(),
        INVALID_URL
    );
    let path = url.path().trim_end_matches('/');
    let path = path.strip_prefix('/').context(INVALID_URL)?;
    let mut segments = path.splitn(4, '/');
    let owner = segments.next().context(INVALID_URL)?;
    let repo = segments.next().context(INVALID_URL)?;
    ensure!(valid_slug(owner) && valid_slug(repo), INVALID_URL);
    let kind = segments
        .next()
        .filter(|s| matches!(*s, "issues" | "pull"))
        .context(INVALID_URL)?;
    let target = segments.next().context(INVALID_URL)?;
    let number = match target.split_once('/') {
        Some((number, "files" | "changes" | "commits" | "checks")) if kind == "pull" => number,
        Some(_) => bail!(INVALID_URL),
        None => target,
    }
    .parse::<u64>()
    .ok()
    .filter(|n| *n > 0)
    .context(INVALID_URL)?;
    Ok(Reference {
        owner,
        repo,
        kind,
        number,
    })
}

impl Reference<'_> {
    fn url(&self) -> String {
        format!(
            "https://github.com/{}/{}/{}/{}",
            self.owner, self.repo, self.kind, self.number
        )
    }
}

pub(crate) fn canonical_url(url: &str) -> Result<String> {
    let parsed = Url::parse(url).context(INVALID_URL)?;
    Ok(reference(&parsed)?.url())
}

fn remote_repository(remote: &str) -> Option<(String, String)> {
    let parsed;
    let path = if let Some(path) = remote.strip_prefix("git@github.com:") {
        path
    } else {
        parsed = Url::parse(remote).ok()?;
        if !matches!(parsed.scheme(), "https" | "ssh" | "git")
            || parsed.host_str() != Some("github.com")
            || parsed.port().is_some()
        {
            return None;
        }
        parsed.path().strip_prefix('/')?
    };
    let path = path.trim_end_matches('/');
    let (owner, repo) = path.strip_suffix(".git").unwrap_or(path).split_once('/')?;
    (valid_slug(owner) && valid_slug(repo))
        .then(|| (owner.to_ascii_lowercase(), repo.to_ascii_lowercase()))
}

pub(crate) fn validate_origin(root: &Path, url: &str) -> Result<()> {
    let url = Url::parse(url).context(INVALID_URL)?;
    let item = reference(&url)?;
    ensure!(
        git::is_root(root),
        "Selecione a raiz de um repositório Git."
    );
    let remotes = git::run(root, &["remote"])?;
    let expected = (
        item.owner.to_ascii_lowercase(),
        item.repo.to_ascii_lowercase(),
    );
    ensure!(
        remotes
            .lines()
            .filter_map(|name| git::run(root, &["remote", "get-url", "--all", "--", name]).ok())
            .any(|urls| urls
                .lines()
                .filter_map(remote_repository)
                .any(|remote| remote == expected)),
        "A raiz selecionada não tem um remoto GitHub para {}/{}. Selecione a raiz correspondente.",
        item.owner,
        item.repo
    );
    Ok(())
}

#[derive(Deserialize)]
struct ApiItem {
    number: u64,
    title: String,
    body: Option<String>,
    pull_request: Option<serde_json::Value>,
}

#[derive(Serialize)]
struct Preview {
    url: String,
    title: String,
    body: String,
}

const ENDPOINT: &str = "https://api.github.com";

fn credential(workspace: &str) -> Result<keyring::Entry> {
    api::secret_key(
        &format!("github-{}", crate::sha(workspace.as_bytes())),
        ENDPOINT,
    )
}

fn credential_error(error: keyring::Error) -> anyhow::Error {
    anyhow::anyhow!(
        "O cofre do sistema está indisponível para o GitHub: {}",
        match error {
            keyring::Error::NoEntry => "nenhum token salvo para este workspace",
            _ => "confira se o cofre está desbloqueado",
        }
    )
}

struct GitHub {
    client: Client,
    token: Option<String>,
    endpoint: Url,
}

impl GitHub {
    async fn new(workspace: &str, authenticated: bool) -> Result<Self> {
        let token = if authenticated {
            let workspace = workspace.to_owned();
            Some(
                tokio::task::spawn_blocking(move || {
                    credential(&workspace)?
                        .get_password()
                        .map_err(credential_error)
                })
                .await??,
            )
        } else {
            None
        };
        Ok(Self {
            client: Client::builder()
                .redirect(redirect::Policy::none())
                .timeout(Duration::from_secs(15))
                .user_agent("ADE-Desktop")
                .build()?,
            token,
            endpoint: Url::parse(ENDPOINT)?,
        })
    }

    fn repository(&self, owner: &str, repo: &str, segments: &[&str]) -> Url {
        let mut url = self.endpoint.clone();
        url.path_segments_mut()
            .expect("a API do GitHub usa URL hierárquica")
            .clear()
            .extend(["repos", owner, repo])
            .extend(segments.iter().copied());
        url
    }

    async fn request(&self, request: RequestBuilder, accept: &str) -> Result<Response> {
        let request = request.header("Accept", accept);
        let request = if let Some(token) = &self.token {
            request.bearer_auth(token)
        } else {
            request
        };
        request
            .send()
            .await
            .context("Não foi possível conectar ao GitHub.")
    }

    async fn get<T: serde::de::DeserializeOwned>(&self, url: Url) -> Result<T> {
        let response = self
            .request(self.client.get(url), "application/vnd.github+json")
            .await?;
        read_json(response).await
    }
}

fn check_status(response: &Response) -> Result<()> {
    match response.status().as_u16() {
        200..=299 => Ok(()),
        404 => bail!("O item não foi encontrado ou exige acesso a um repositório privado."),
        403 if response
            .headers()
            .get("x-ratelimit-remaining")
            .is_some_and(|v| v == "0") =>
        {
            bail!("O GitHub limitou as consultas. Aguarde e tente novamente.")
        }
        401 | 403 => bail!("O GitHub negou acesso. Confira as permissões do token."),
        429 => bail!("O GitHub limitou as consultas. Aguarde e tente novamente."),
        status => {
            bail!("O GitHub não retornou o item (HTTP {status}). Confira a URL e tente novamente.")
        }
    }
}

async fn read_body(mut response: Response, limit: usize) -> Result<Vec<u8>> {
    check_status(&response)?;
    let mut bytes = Vec::new();
    while let Some(chunk) = response
        .chunk()
        .await
        .context("A leitura da resposta do GitHub falhou.")?
    {
        ensure!(
            bytes.len() + chunk.len() <= limit,
            "A resposta do GitHub é grande demais."
        );
        bytes.extend_from_slice(&chunk);
    }
    Ok(bytes)
}

async fn read_json<T: serde::de::DeserializeOwned>(response: Response) -> Result<T> {
    serde_json::from_slice(&read_body(response, MAX_RESPONSE).await?)
        .context("A resposta do GitHub é inválida.")
}

async fn fetch(github: &GitHub, item: Reference<'_>) -> Result<Preview> {
    let url = github.repository(item.owner, item.repo, &["issues", &item.number.to_string()]);
    let data: ApiItem = github.get(url).await?;
    ensure!(
        data.number == item.number && data.pull_request.is_some() == (item.kind == "pull"),
        "A URL não corresponde ao tipo do item. Confira o link da issue ou do pull request."
    );
    let body = data.body.unwrap_or_default();
    ensure!(
        data.title.len() + body.len() + 2 <= MAX_PROMPT,
        "O conteúdo do GitHub é grande demais para importar."
    );
    Ok(Preview {
        url: item.url(),
        title: data.title,
        body,
    })
}

impl Core {
    async fn github_root(&self, value: &serde_json::Value) -> Result<(std::fs::File, PathBuf)> {
        let workspace_id = api::string(value, "workspace");
        let lease = self.trust_lease(workspace_id).await?;
        let workspace = self.0.db.workspace(workspace_id)?;
        workspace.require_trust()?;
        ensure!(
            !self.0.db.config(workspace_id)?.policy.offline,
            "O projeto está em modo offline."
        );
        Ok((lease, workspace.root(api::number(value, "root"))?))
    }

    async fn github_remote(&self, value: &serde_json::Value) -> Result<GitHub> {
        GitHub::new(
            api::string(value, "workspace"),
            api::flag(value, "authenticated"),
        )
        .await
    }

    async fn github_item(&self, value: &serde_json::Value) -> Result<Url> {
        let url = Url::parse(api::string(value, "url").trim()).context(INVALID_URL)?;
        reference(&url)?;
        let (lease, root) = self.github_root(value).await?;
        let check = url.clone();
        tokio::task::spawn_blocking(move || validate_origin(&root, check.as_str())).await??;
        drop(lease);
        Ok(url)
    }

    pub(crate) async fn github_preview(
        &self,
        value: &serde_json::Value,
    ) -> Result<serde_json::Value> {
        let url = self.github_item(value).await?;
        let github = self.github_remote(value).await?;
        Ok(serde_json::to_value(
            fetch(&github, reference(&url)?).await?,
        )?)
    }

    pub(crate) fn github_credential(&self, value: &serde_json::Value) -> Result<serde_json::Value> {
        let workspace = api::string(value, "workspace");
        self.0.db.workspace(workspace)?;
        let entry = credential(workspace)?;
        match api::string(value, "op") {
            "status" => match entry.get_password() {
                Ok(_) => Ok(serde_json::json!(true)),
                Err(keyring::Error::NoEntry) => Ok(serde_json::json!(false)),
                Err(error) => Err(credential_error(error)),
            },
            "save" => {
                let token = api::string(value, "token").trim();
                ensure!(
                    !token.is_empty()
                        && token.len() <= 1024
                        && token.bytes().all(|b| b.is_ascii_graphic()),
                    "Informe um token do GitHub válido."
                );
                entry.set_password(token).map_err(credential_error)?;
                Ok(serde_json::json!(true))
            }
            "revoke" => match entry.delete_credential() {
                Ok(()) | Err(keyring::Error::NoEntry) => Ok(serde_json::json!(false)),
                Err(error) => Err(credential_error(error)),
            },
            _ => bail!("Operação de credencial inválida."),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn recognizes_github_item_urls() -> Result<()> {
        for url in [
            "http://github.com/Owner/Repo/issues/42",
            "https://github.com.example.org/Owner/Repo/issues/42",
            "https://user@github.com/Owner/Repo/pull/42",
            "https://github.com/Owner/Repo/issues/0",
            "https://github.com/Owner/Repo/releases/42",
            "https://github.com/Owner/Repo/issues/42/files",
        ] {
            assert!(canonical_url(url).is_err(), "{url}");
        }
        assert_eq!(
            canonical_url("https://github.com/Owner/Repo/issues/42?x=1#issuecomment-1")?,
            "https://github.com/Owner/Repo/issues/42"
        );
        assert_eq!(
            canonical_url("https://github.com/Owner/Repo/pull/42/files")?,
            "https://github.com/Owner/Repo/pull/42"
        );
        Ok(())
    }

    #[test]
    fn matches_checkout_remotes_including_fork_upstream() -> Result<()> {
        let root = tempfile::tempdir()?;
        let root = root.path();
        git::run(root, &["init"])?;
        git::run(
            root,
            &["remote", "add", "origin", "git@github.com:works/fork.git"],
        )?;
        git::run(
            root,
            &[
                "remote",
                "add",
                "upstream",
                "https://github.com/Owner/Repo.git",
            ],
        )?;
        validate_origin(root, "https://github.com/owner/repo/issues/42")?;
        validate_origin(root, "https://github.com/WORKS/fork/pull/1")?;
        assert!(validate_origin(root, "https://github.com/Owner/Another/issues/42").is_err());
        git::run(root, &["remote", "remove", "upstream"])?;
        assert!(validate_origin(root, "https://github.com/owner/repo/issues/42").is_err());
        Ok(())
    }
}
