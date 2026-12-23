use super::*;
use serde_json::{Value, json};

#[derive(Deserialize)]
struct Pull {
    head: Head,
}

#[derive(Deserialize)]
struct Head {
    sha: String,
}

#[derive(Deserialize)]
struct CheckList {
    total_count: usize,
    check_runs: Vec<Check>,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all(serialize = "camelCase"))]
struct Check {
    id: u64,
    name: String,
    status: String,
    conclusion: Option<String>,
}

impl Core {
    pub(crate) async fn github_checks(&self, value: &Value) -> Result<Value> {
        let url = self.github_item(value).await?;
        let item = reference(&url)?;
        ensure!(
            item.kind == "pull",
            "Informe o link de um pull request para ver os checks."
        );
        let github = self.github_remote(value).await?;
        let pull: Pull = github
            .get(github.repository(item.owner, item.repo, &["pulls", &item.number.to_string()]))
            .await?;
        let sha = &pull.head.sha;
        ensure!(
            sha.len() == 40 && sha.bytes().all(|b| b.is_ascii_hexdigit()),
            "Commit inválido no GitHub."
        );
        if let Some(check_id) = value["checkId"].as_u64() {
            ensure!(
                value["commit"].as_str() == Some(sha),
                "O commit do PR mudou. Atualize os checks."
            );
            let data: Value = github
                .get(github.repository(
                    item.owner,
                    item.repo,
                    &["check-runs", &check_id.to_string()],
                ))
                .await?;
            ensure!(
                data["id"].as_u64() == Some(check_id) && data["head_sha"].as_str() == Some(sha),
                "O check não pertence ao commit atual do pull request."
            );
            ensure!(
                matches!(
                    data["conclusion"].as_str(),
                    Some(
                        "failure"
                            | "timed_out"
                            | "cancelled"
                            | "action_required"
                            | "startup_failure"
                    )
                ),
                "O check selecionado não está com falha."
            );
            return Ok(json!({
                "name": data["name"],
                "conclusion": data["conclusion"],
                "summary": crate::clip(data["output"]["summary"].as_str().unwrap_or_default(), 32 * 1024)
            }));
        }
        let mut url = github.repository(item.owner, item.repo, &["commits", sha, "check-runs"]);
        url.query_pairs_mut()
            .append_pair("per_page", "100")
            .append_pair("filter", "latest");
        let data: CheckList = github.get(url).await?;
        Ok(json!({"commit": sha, "total": data.total_count, "checks": data.check_runs}))
    }
}
