//! User-initiated downloads only. No local project data, credentials or arbitrary URLs.
use crate::sha;
use anyhow::{Context, Result, bail, ensure};
use reqwest::{Client, Response, Url, redirect};
use semver::Version;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{io, path::Path, time::Duration};
use tokio::io::AsyncWriteExt;

const API: &str = "https://api.github.com/repos/PedroLLOliveira/ade-desktop";
const DOWNLOAD: &str = "https://github.com/PedroLLOliveira/ade-desktop/releases/download";
const MIB: u64 = 1024 * 1024;
const NETWORK: &str = "Falha de rede ao consultar o GitHub. Confira a conexão e tente novamente.";
const PARTIAL: &str = "Transferência incompleta. Baixe novamente antes de instalar.";
const CHANGED: &str = "A publicação mudou. Consulte a versão e revise as notas novamente.";

fn destination() -> Result<(&'static str, &'static str)> {
    match (std::env::consts::OS, std::env::consts::ARCH) {
        ("linux", "x86_64") => Ok(("linux-x64", "amd64.deb")),
        ("windows", "x86_64") => Ok(("windows-x64", "x64-setup.exe")),
        ("macos", "aarch64") => Ok(("macos-arm64", "aarch64.dmg")),
        _ => bail!("A ADE não distribui instalador para esta plataforma."),
    }
}

fn allowed(url: &Url) -> bool {
    url.scheme() == "https"
        && url.port_or_known_default() == Some(443)
        && url.username().is_empty()
        && url.password().is_none()
        && matches!(
            url.host_str(),
            Some(
                "github.com"
                    | "api.github.com"
                    | "release-assets.githubusercontent.com"
                    | "objects.githubusercontent.com"
            )
        )
}

fn client() -> Result<Client> {
    Ok(Client::builder()
        .https_only(true)
        .user_agent(concat!("ADE-Desktop/", env!("CARGO_PKG_VERSION")))
        .connect_timeout(Duration::from_secs(10))
        .timeout(Duration::from_secs(120))
        .redirect(redirect::Policy::custom(|attempt| {
            if attempt.previous().len() < 4 && allowed(attempt.url()) {
                attempt.follow()
            } else {
                attempt.stop()
            }
        }))
        .build()?)
}

async fn request(client: &Client, url: String, limit: u64) -> Result<Response> {
    let mut call = client.get(url);
    if limit <= 4 * MIB {
        call = call.timeout(Duration::from_secs(25));
    }
    let res = call.send().await.map_err(|_| anyhow::anyhow!(NETWORK))?;
    match res.status().as_u16() {
        200 => (),
        403 | 429 => bail!("O GitHub limitou a consulta. Aguarde e tente novamente."),
        other => bail!(
            "O GitHub não disponibilizou o arquivo (HTTP {other}). Tente novamente mais tarde."
        ),
    }
    ensure!(
        res.content_length().is_none_or(|size| size <= limit),
        "Tamanho da resposta inválido."
    );
    Ok(res)
}

async fn read(client: &Client, url: String, cap: u64) -> Result<Vec<u8>> {
    let mut response = request(client, url, cap).await?;
    let mut bytes = Vec::new();
    while let Some(chunk) = response
        .chunk()
        .await
        .map_err(|_| anyhow::anyhow!(PARTIAL))?
    {
        ensure!(
            bytes.len() + chunk.len() <= cap as usize,
            "Resposta maior que o permitido."
        );
        bytes.extend_from_slice(&chunk);
    }
    Ok(bytes)
}

fn latest<'a>(
    releases: &'a Value,
    preview: bool,
    recovery: Option<(&Version, &str)>,
) -> Result<Option<(Version, &'a Value)>> {
    Ok(releases
        .as_array()
        .context("Catálogo do GitHub inválido.")?
        .iter()
        .filter_map(|release| {
            let v = Version::parse(release["tag_name"].as_str()?.strip_prefix('v')?).ok()?;
            let pre = !v.pre.is_empty();
            if release["draft"] != false
                || release["prerelease"] != pre
                || !v.build.is_empty()
                || (pre && !preview)
            {
                return None;
            }
            if pre {
                let (name, number) = v.pre.as_str().split_once('.')?;
                if !matches!(name, "alpha" | "beta" | "rc") || number.parse::<u64>().is_err() {
                    return None;
                }
            }
            if let Some((installed, suffix)) = recovery {
                if &v >= installed {
                    return None;
                }
                let assets = release["assets"].as_array()?;
                let contains = |name: &str| assets.iter().any(|item| item["name"] == name);
                if !contains("distribution.json")
                    || !contains("SHA256SUMS")
                    || !assets.iter().any(|item| {
                        item["name"]
                            .as_str()
                            .is_some_and(|name| name.ends_with(suffix))
                    })
                {
                    return None;
                }
            }
            Some((v, release))
        })
        .max_by(|a, b| a.0.cmp(&b.0)))
}

fn asset<'a>(release: &'a Value, name: &str, limit: u64) -> Result<(&'a str, u64)> {
    let mut found = release["assets"]
        .as_array()
        .context("Catálogo sem arquivos.")?
        .iter()
        .filter(|a| a["name"] == name);
    let item = found
        .next()
        .with_context(|| format!("Publicação sem {name}. Confira as notas oficiais."))?;
    let size = item["size"].as_u64().context("Tamanho ausente.")?;
    let digest = item["digest"]
        .as_str()
        .and_then(|s| s.strip_prefix("sha256:"))
        .context("O GitHub não informou o SHA-256 do arquivo.")?;
    ensure!(
        found.next().is_none()
            && item["state"] == "uploaded"
            && (1..=limit).contains(&size)
            && digest.len() == 64
            && digest.bytes().all(|b| b.is_ascii_hexdigit()),
        "Arquivo inválido ou duplicado."
    );
    Ok((digest, size))
}

async fn metadata(client: &Client, release: &Value, tag: &str, name: &str) -> Result<Vec<u8>> {
    let (digest, size) = asset(release, name, 2 * MIB)?;
    let bytes = read(client, format!("{DOWNLOAD}/{tag}/{name}"), size).await?;
    ensure!(
        bytes.len() as u64 == size && sha(&bytes) == digest,
        "SHA-256 ou tamanho divergente em {name}."
    );
    Ok(bytes)
}

fn validate(
    release: &Value,
    version: &Version,
    reference: &Value,
    manifest: &[u8],
    sums: &[u8],
) -> Result<Value> {
    let (platform, suffix) = destination()?;
    let name = format!("ADE_{version}_{suffix}");
    let (digest, size) = asset(release, &name, 128 * MIB)?;
    let tag = format!("v{version}");
    let commit = reference["object"]["sha"]
        .as_str()
        .context("Tag sem revisão.")?;
    ensure!(
        reference["ref"] == format!("refs/tags/{tag}")
            && reference["object"]["type"] == "commit"
            && commit.len() == 40
            && commit.bytes().all(|b| b.is_ascii_hexdigit()),
        "Tag de publicação inválida."
    );
    let dist: Value = serde_json::from_slice(manifest).context("Manifesto inválido.")?;
    let build = &dist["builds"][platform];
    let native = match platform {
        "linux-x64" => build["os"] == "Linux" && build["architecture"] == "x86_64",
        "windows-x64" => build["os"] == "Windows" && build["architecture"] == "AMD64",
        "macos-arm64" => build["os"] == "Darwin" && build["architecture"] == "arm64",
        _ => false,
    };
    ensure!(
        native
            && dist["format"] == 1
            && dist["tag"] == tag
            && dist["commit"] == commit
            && build["platform"] == platform
            && build["commit"] == commit
            && build["installer"]["name"] == name
            && build["installer"]["sha256"] == digest
            && dist["sha256"][&name] == digest,
        "Versão, plataforma ou hash divergente no manifesto."
    );
    let checks = std::str::from_utf8(sums).context("Arquivo SHA256SUMS inválido.")?;
    for (file, hash) in [
        (name.as_str(), digest),
        ("distribution.json", &sha(manifest)),
    ] {
        let mut matches = checks
            .lines()
            .filter_map(|line| line.split_once("  "))
            .filter(|(_, item)| *item == file);
        ensure!(
            matches.next() == Some((hash, file)) && matches.next().is_none(),
            "SHA256SUMS não confirma o arquivo {file}."
        );
    }
    Ok(json!({
        "version": version.to_string(), "platform": platform, "name": name, "size": size,
        "sha256": digest, "commit": commit, "notes": release["body"].as_str().unwrap_or_default(),
        "prerelease": !version.pre.is_empty()
    }))
}

async fn check(client: &Client, preview: bool, recovery: bool, current: &Version) -> Result<Value> {
    let (platform, suffix) = destination()?;
    let releases: Value = if preview || recovery {
        serde_json::from_slice(
            &read(client, format!("{API}/releases?per_page=30"), 4 * MIB).await?,
        )?
    } else {
        let stable: Value = serde_json::from_slice(
            &read(client, format!("{API}/releases/latest"), 2 * MIB).await?,
        )?;
        json!([stable])
    };
    let selected = latest(&releases, preview, recovery.then_some((current, suffix)))?;
    let mut result = json!({"current": current.to_string(), "platform": platform});
    let Some((version, release)) = selected else {
        ensure!(recovery, "Nenhuma versão publicada para o canal escolhido.");
        return Ok(result);
    };
    result["latest"] = json!(version.to_string());
    if !recovery && &version <= current {
        return Ok(result);
    }
    let tag = format!("v{version}");
    let (tag_info, manifest, sums) = tokio::try_join!(
        read(client, format!("{API}/git/ref/tags/{tag}"), MIB),
        metadata(client, release, &tag, "distribution.json"),
        metadata(client, release, &tag, "SHA256SUMS"),
    )?;
    let reference = serde_json::from_slice(&tag_info).context("Tag inválida.")?;
    let update = validate(release, &version, &reference, &manifest, &sums)?;
    result["review"] = json!(sha(&serde_json::to_vec(&(
        preview,
        recovery,
        current.to_string(),
        &update
    ))?));
    result["update"] = update;
    Ok(result)
}

fn disk_error(e: io::Error) -> anyhow::Error {
    match e.kind() {
        io::ErrorKind::StorageFull | io::ErrorKind::QuotaExceeded => anyhow::anyhow!(
            "Faltou espaço para salvar o pacote. Libere espaço ou escolha outra pasta."
        ),
        io::ErrorKind::AlreadyExists => {
            anyhow::anyhow!("O pacote já existe. Escolha outra pasta para manter a cópia anterior.")
        }
        _ => anyhow::anyhow!(
            "Não foi possível salvar o pacote. Confira a permissão e o espaço na pasta."
        ),
    }
}

async fn save(mut response: Response, folder: &Path, update: &Value) -> Result<Value> {
    let size = update["size"].as_u64().context(CHANGED)?;
    let name = update["name"].as_str().context(CHANGED)?;
    let dest = folder.join(name);
    ensure!(
        !dest.try_exists().map_err(disk_error)?,
        "O pacote já existe. Escolha outra pasta."
    );
    let temp = tempfile::Builder::new()
        .prefix(".ade-")
        .suffix(".part")
        .tempfile_in(folder)
        .map_err(disk_error)?;
    let (file, pending) = temp.into_parts();
    let mut output = tokio::fs::File::from_std(file);
    let mut hash = Sha256::new();
    let mut written = 0;
    while let Some(chunk) = response
        .chunk()
        .await
        .map_err(|_| anyhow::anyhow!(PARTIAL))?
    {
        written += chunk.len() as u64;
        ensure!(written <= size, "O instalador excedeu o tamanho anunciado.");
        hash.update(&chunk);
        output.write_all(&chunk).await.map_err(disk_error)?;
    }
    ensure!(written == size, PARTIAL);
    ensure!(
        update["sha256"] == format!("{:x}", hash.finalize()),
        "O SHA-256 do instalador diverge. Download descartado."
    );
    output.flush().await.map_err(disk_error)?;
    output.sync_all().await.map_err(disk_error)?;
    drop(output);
    pending
        .persist_noclobber(&dest)
        .map_err(|error| disk_error(error.error))?;
    Ok(json!({"file": dest, "sha256": update["sha256"]}))
}

fn approved<'a>(params: &Value, result: &'a Value) -> Result<&'a Value> {
    ensure!(
        params["confirm"] == true,
        "Confirme o download após revisar as notas."
    );
    ensure!(
        result["review"].is_string()
            && params["review"] == result["review"]
            && result["update"].is_object(),
        CHANGED
    );
    Ok(&result["update"])
}

pub(super) async fn handle(action: &str, params: &Value) -> Result<Value> {
    let preview = match params["channel"].as_str() {
        Some("stable") => false,
        Some("preview") => true,
        _ => bail!(
            "Escolha o canal estável ou de pré-lançamentos. Para instalações gerenciadas, use o canal da sua organização."
        ),
    };
    if action == "updateDownload" {
        ensure!(
            params["confirm"] == true && params["review"].is_string(),
            "Revise a versão antes de baixar."
        );
    }
    let client = client()?;
    let current = Version::parse(env!("CARGO_PKG_VERSION"))?;
    let result = check(&client, preview, params["recovery"] == true, &current).await?;
    if action == "updateCheck" {
        return Ok(result);
    }
    download(&client, params, &result).await
}

async fn download(client: &Client, params: &Value, result: &Value) -> Result<Value> {
    let update = approved(params, result)?;
    let dir = Path::new(
        params["directory"]
            .as_str()
            .context("Escolha a pasta de destino.")?,
    );
    ensure!(
        dir.is_absolute() && dir.is_dir(),
        "Escolha uma pasta existente."
    );
    let dir = dir.canonicalize().map_err(disk_error)?;
    let name = update["name"].as_str().context(CHANGED)?;
    let size = update["size"].as_u64().context(CHANGED)?;
    let version = update["version"].as_str().context(CHANGED)?;
    let response = request(client, format!("{DOWNLOAD}/v{version}/{name}"), size).await?;
    save(response, &dir, update).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn channels_respect_semver_visibility_and_local_consent() {
        let mut catalog = json!([]);
        for (tag, draft, pre) in [
            ("v1.3.0", true, false),
            ("v1.6.0-rc.1", false, false),
            ("v1.1.0-rc.10", false, true),
            ("v1.1.0-rc.2", false, true),
            ("v1.0.2", false, false),
            ("v1.0.11", false, false),
            ("v2.1.0+other", false, false),
            ("v1.0.0/other", false, false),
        ] {
            catalog
                .as_array_mut()
                .unwrap()
                .push(json!({"tag_name":tag, "draft":draft,"prerelease":pre}));
        }
        assert_eq!(
            latest(&catalog, true, None).unwrap().unwrap().0.to_string(),
            "1.1.0-rc.10"
        );
        assert_eq!(
            latest(&catalog, false, None)
                .unwrap()
                .unwrap()
                .0
                .to_string(),
            "1.0.11"
        );
        let result = json!({"review": "v2", "update": {"name":"ADE"}});
        let mut approval = json!({"review":"v1", "confirm":true});
        assert!(approved(&approval, &result).is_err());
        approval["review"] = json!("v2");
        assert!(approved(&approval, &result).is_ok());
        approval["confirm"] = json!(false);
        assert!(approved(&approval, &result).is_err());
        for url in [
            "http://github.com/",
            "https://github.com.invalid/",
            "https://github.com:3000/",
            "https://127.0.0.1/",
            "https://github.com@localhost/",
        ] {
            assert!(!allowed(&url.parse().unwrap()));
        }
        assert!(allowed(
            &"https://release-assets.githubusercontent.com/download"
                .parse()
                .unwrap()
        ));
    }

    #[test]
    fn recovery_requires_an_older_release_in_the_channel_with_the_platform_assets() -> Result<()> {
        let assets =
            json!([{"name":"distribution.json"},{"name":"SHA256SUMS"},{"name":"ADE_amd64.deb"}]);
        let release = |tag: &str, pre: bool, draft: bool, assets: &Value| json!({"tag_name":tag,"prerelease":pre,"draft":draft,"assets":assets});
        let releases = json!([
            release("v1.5.0", false, false, &assets),
            release("v1.4.0", false, false, &assets),
            release("v1.3.0", false, true, &assets),
            release("v1.2.5", false, false, &json!([{"name":"ADE_amd64.deb"}])),
            release("v1.2.0-rc.3", true, false, &assets),
            release("v1.1.0", false, false, &assets),
        ]);
        let current = Version::new(1, 4, 0);
        let earlier = Some((&current, "amd64.deb"));
        assert_eq!(
            latest(&releases, true, earlier)?.unwrap().0.to_string(),
            "1.2.0-rc.3"
        );
        assert_eq!(
            latest(&releases, false, earlier)?.unwrap().0.to_string(),
            "1.1.0"
        );
        assert!(latest(&releases, true, Some((&current, "arm64.dmg")))?.is_none());
        Ok(())
    }

    #[test]
    fn binds_tag_installer_and_manifest_to_the_same_commit_and_platform() {
        let Ok((platform, suffix)) = destination() else {
            return;
        };
        let (os, arch) = match platform {
            "linux-x64" => ("Linux", "x86_64"),
            "windows-x64" => ("Windows", "AMD64"),
            _ => ("Darwin", "arm64"),
        };
        let name = format!("ADE_1.2.0_{suffix}");
        let digest = sha(b"test");
        let commit = "a".repeat(40);
        let version = Version::new(1, 2, 0);
        let reference = json!({"ref":"refs/tags/v1.2.0","object":{"type":"commit","sha":commit}});
        let release = json!({"assets":[{"name":name,"size":4,"state":"uploaded","digest":format!("sha256:{digest}")}]});
        let manifest = json!({"format":1, "commit":commit, "tag":"v1.2.0","sha256":{&name:digest},
            "builds":{platform:{"platform":platform, "os":os,"architecture":arch,"commit":commit,
            "installer":{"name":name, "sha256":digest}}}});
        let verify = |dist: &Value, extra: &str| {
            let data = serde_json::to_vec(dist).unwrap();
            let sums = format!(
                "{digest}  {name}\n{}  distribution.json\n{extra}",
                sha(&data)
            );
            validate(&release, &version, &reference, &data, sums.as_bytes())
        };
        assert_eq!(verify(&manifest, "").unwrap()["name"], name);
        assert!(verify(&manifest, &format!("{digest}  {name}\n")).is_err());
        for path in [
            "/tag".to_owned(),
            "/commit".into(),
            format!("/builds/{platform}/architecture"),
            format!("/builds/{platform}/installer/name"),
            format!("/sha256/{name}"),
        ] {
            let mut changed = manifest.clone();
            *changed.pointer_mut(&path).unwrap() = json!("different");
            assert!(verify(&changed, "").is_err());
        }
    }

    #[tokio::test]
    async fn only_complete_verified_files_can_appear_and_existing_files_survive() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("ade.deb");
        let update = json!({"size":4,"sha256":sha(b"test"),"name":"ade.deb"});
        let response = |body: &'static str| Response::from(hyper::Response::new(body));
        for body in ["tes", "tests", "oops"] {
            assert!(save(response(body), dir.path(), &update).await.is_err());
            assert!(dir.path().read_dir().unwrap().next().is_none());
        }
        let failure = futures_util::stream::iter([
            Ok("te"),
            Err(io::Error::from(io::ErrorKind::ConnectionReset)),
        ]);
        let interrupted = Response::from(hyper::Response::new(reqwest::Body::wrap_stream(failure)));
        assert!(save(interrupted, dir.path(), &update).await.is_err());
        assert!(dir.path().read_dir().unwrap().next().is_none());
        save(response("test"), dir.path(), &update).await.unwrap();
        assert_eq!(std::fs::read(&file).unwrap(), b"test");
        std::fs::write(&file, "existing").unwrap();
        assert!(save(response("test"), dir.path(), &update).await.is_err());
        assert_eq!(std::fs::read(&file).unwrap(), b"existing");
        assert!(
            disk_error(io::ErrorKind::StorageFull.into())
                .to_string()
                .contains("espaço")
        );
        assert!(
            handle("updateCheck", &json!({"channel":"managed"}))
                .await
                .is_err()
        );
        assert!(
            handle("updateDownload", &json!({"channel":"preview"}))
                .await
                .is_err()
        );
    }

    #[tokio::test]
    #[ignore = "uses the official public GitHub release, without credentials"]
    async fn published_installer() -> Result<()> {
        let http = client()?;
        let release = check(&http, true, false, &Version::new(0, 5, 0)).await?;
        let update = &release["update"];
        let dir = tempfile::tempdir()?;
        let version = update["version"].as_str().context("Versão ausente")?;
        let name = update["name"].as_str().context("Arquivo ausente")?;
        let url = format!("{DOWNLOAD}/v{version}/{name}");
        let response = request(&http, url, update["size"].as_u64().unwrap()).await?;
        save(response, dir.path(), update).await?;
        assert_eq!(
            sha(&std::fs::read(dir.path().join(name))?),
            update["sha256"]
        );
        println!("OK {name} {}", update["commit"]);
        Ok(())
    }

    #[tokio::test]
    #[ignore = "downloads an earlier installer from the official public GitHub release"]
    async fn published_recovery_installer() -> Result<()> {
        let http = client()?;
        let current = Version::parse("1.0.0-rc.2")?;
        let release = check(&http, true, true, &current).await?;
        let dir = tempfile::tempdir()?;
        let downloaded = download(
            &http,
            &json!({
                "confirm": true,
                "review": release["review"], "directory": dir.path(),
            }),
            &release,
        )
        .await?;
        assert_eq!(release["update"]["version"], "1.0.0-rc.1");
        assert_eq!(downloaded["sha256"], release["update"]["sha256"]);
        println!("OK recuperação {}", release["update"]["name"]);
        Ok(())
    }
}
