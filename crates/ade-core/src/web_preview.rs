use crate::{api::string, *};
use anyhow::{Context, ensure};
use http_body_util::Full;
use hyper::{
    Method, Request as HttpRequest, Response, StatusCode,
    body::{Bytes, Incoming},
    header,
    server::conn::http1,
    service::service_fn,
};
use hyper_util::rt::TokioIo;
use std::{
    convert::Infallible,
    fs,
    net::{Ipv4Addr, SocketAddrV4},
    sync::Weak,
    time::Duration,
};

pub(super) struct Preview {
    id: String,
    workspace: String,
    address: SocketAddrV4,
    folder: String,
    cancel: CancellationToken,
}
impl Preview {
    pub(crate) fn url(&self) -> String {
        format!("http://{}/", self.address)
    }
    fn describe(&self, run: &Run) -> Value {
        json!({"previewId":self.id,"workspace":self.workspace,"id":run.id,
            "root":run.root,"folder":self.folder,"url":self.url()})
    }
}
impl Drop for Preview {
    fn drop(&mut self) {
        self.cancel.cancel();
    }
}

fn page(root: &Path, uri: &str) -> Result<(PathBuf, &'static str)> {
    let decoded = percent_encoding::percent_decode_str(uri).decode_utf8()?;
    let relative = decoded.strip_prefix('/').context("Caminho inválido")?;
    ensure!(
        relative.split('/').all(|part| !part.starts_with('.')),
        "Arquivos ocultos ficam fora do preview"
    );
    let mut file = files::resolve(root, relative)?;
    if file.is_dir() {
        file = files::resolve(root, &files::relative(root, &file.join("index.html"))?)?;
    }
    let mime = match file
        .extension()
        .and_then(|ext| ext.to_str())
        .unwrap_or_default()
    {
        "html" => "text/html; charset=utf-8",
        "css" => "text/css; charset=utf-8",
        "js" | "mjs" => "text/javascript; charset=utf-8",
        "json" | "map" => "application/json",
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "ico" => "image/x-icon",
        "webp" => "image/webp",
        "gif" => "image/gif",
        "svg" => "image/svg+xml",
        "woff" => "font/woff",
        "woff2" => "font/woff2",
        "wasm" => "application/wasm",
        "txt" => "text/plain; charset=utf-8",
        _ => anyhow::bail!("Tipo de arquivo fora do preview"),
    };
    let metadata = file.symlink_metadata()?;
    ensure!(
        metadata.is_file() && metadata.len() <= 16 * 1024 * 1024,
        "Arquivo indisponível"
    );
    Ok((file, mime))
}

async fn respond(
    inner: Weak<Inner>,
    workspace: String,
    root: PathBuf,
    host: String,
    request: HttpRequest<Incoming>,
) -> Result<Response<Full<Bytes>>, Infallible> {
    let method = request.method();
    let capture = request
        .headers()
        .get("x-ade-capture")
        .is_some_and(|value| value == "1");
    let trusted_host = request
        .headers()
        .get(header::HOST)
        .is_some_and(|value| value == host.as_str())
        && request
            .headers()
            .get("sec-fetch-site")
            .is_none_or(|value| value != "cross-site");
    let (status, mime, bytes) = if !trusted_host {
        (StatusCode::FORBIDDEN, "text/plain", Bytes::new())
    } else if method != Method::GET && method != Method::HEAD {
        (StatusCode::METHOD_NOT_ALLOWED, "text/plain", Bytes::new())
    } else {
        let uri = request.uri().path().to_owned();
        let response = tokio::task::spawn_blocking(move || -> Result<_> {
            let inner = inner.upgrade().context("Preview encerrado")?;
            inner.db.workspace(&workspace)?.require_trust()?;
            let policy = inner.db.config(&workspace)?.policy;
            ensure!(
                !policy.offline && !policy.require_sandbox,
                "Preview bloqueado pela política"
            );
            ensure!(root.canonicalize()? == root, "A pasta do preview mudou");
            let (file, mime) = page(&root, &uri)?;
            use std::io::Read;
            let mut body = Vec::new();
            fs::File::open(file)?
                .take(16 * 1024 * 1024 + 1)
                .read_to_end(&mut body)?;
            ensure!(body.len() <= 16 * 1024 * 1024, "Arquivo grande demais");
            Ok((mime, Bytes::from(body)))
        })
        .await;
        match response {
            Ok(Ok((mime, body))) => (StatusCode::OK, mime, body),
            _ => (
                StatusCode::NOT_FOUND,
                "text/plain",
                Bytes::from_static(b"Arquivo indisponivel"),
            ),
        }
    };
    let mut response = Response::builder()
        .status(status)
        .header(header::CONTENT_TYPE, mime)
        .header(header::CONTENT_LENGTH, bytes.len())
        .header(header::CACHE_CONTROL, "no-store")
        .header("x-content-type-options", "nosniff")
        .header("cross-origin-resource-policy", "same-origin");
    if capture {
        response = response.header("content-security-policy",
            "sandbox allow-scripts allow-same-origin; default-src 'self' data: blob:; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; connect-src 'self'; object-src 'none'; worker-src 'none'; frame-src 'none'; form-action 'none'; base-uri 'self'");
    }
    let response = response
        .body(Full::new(if method == Method::HEAD {
            Bytes::new()
        } else {
            bytes
        }))
        .expect("Cabeçalhos fixos");
    Ok(response)
}

impl Core {
    pub(crate) fn web_preview_run(&self, workspace: &str, id: &str) -> Result<Run> {
        self.0.db.workspace(workspace)?.require_trust()?;
        let run = self.run(id)?;
        ensure!(
            run.workspace == workspace
                && run.mode == Mode::Isolated
                && matches!(run.status.as_str(), "completed" | "failed"),
            "O preview exige uma tentativa local finalizada em cópia isolada"
        );
        ensure!(
            self.input(id)?.environment.kind == "local",
            "Preview disponível para ambiente Local"
        );
        let policy = self.0.db.config(workspace)?.policy;
        ensure!(
            !policy.offline && !policy.require_sandbox,
            "Preview bloqueado pela política do workspace"
        );
        Ok(run)
    }

    pub(super) fn web_preview(&self, action: &str, value: &Value) -> Result<Value> {
        let id = string(value, "id");
        let ws = string(value, "workspace");
        if action == "webPreviewStop" {
            let mut previews = lock(&self.0.web_previews);
            if previews
                .get(id)
                .is_some_and(|p| p.workspace == ws && p.id == string(value, "previewId"))
            {
                previews.remove(id);
            }
            return Ok(Value::Null);
        }
        let _retention = self.locked("purge")?;
        let run = self.web_preview_run(ws, id)?;
        let mut previews = lock(&self.0.web_previews);
        if action == "webPreviewOpen" {
            let p = previews
                .get(id)
                .filter(|p| p.id == string(value, "previewId"))
                .context("O preview mudou ou foi encerrado. Abra a tentativa novamente.")?;
            return Ok(p.describe(&run));
        }
        ensure!(
            previews.len() < 8,
            "Encerre outro preview antes de abrir este"
        );
        ensure!(
            !previews.contains_key(id),
            "Encerre o preview atual antes de trocar a porta ou a pasta"
        );
        let (_, _, work) = self.roots(&run)?;
        let port = if value["port"].is_null() {
            0
        } else {
            u16::try_from(value["port"].as_u64().context("Porta inválida")?)?
        };
        let preview = self.serve_web_preview(ws, &work, string(value, "folder"), port)?;
        let summary = preview.describe(&run);
        previews.insert(id.into(), preview);
        Ok(summary)
    }

    pub(crate) fn serve_web_preview(
        &self,
        ws: &str,
        work: &Path,
        folder: &str,
        port: u16,
    ) -> Result<Preview> {
        let folder = folder.trim();
        ensure!(
            !folder.is_empty(),
            "Informe a pasta pública ou use . para a raiz"
        );
        let folder = if folder == "." { "" } else { folder };
        ensure!(
            folder.split('/').all(|part| !part.starts_with('.')),
            "Escolha uma pasta pública da cópia"
        );
        let root = files::resolve(work, folder)?;
        page(&root, "/").context("Escolha a pasta que contém index.html na cópia isolada")?;
        let socket = std::net::TcpListener::bind((Ipv4Addr::LOCALHOST, port))
            .context("Porta indisponível. Escolha outra porta ou use a seleção automática")?;
        let std::net::SocketAddr::V4(address) = socket.local_addr()? else {
            unreachable!("Listener IPv4");
        };
        socket.set_nonblocking(true)?;
        let listener = tokio::net::TcpListener::from_std(socket)?;
        let preview = Preview {
            id: uid(),
            workspace: ws.into(),
            address,
            folder: if folder.is_empty() {
                ".".into()
            } else {
                folder.into()
            },
            cancel: CancellationToken::new(),
        };
        let host = address.to_string();
        let workspace = ws.to_owned();
        let inner = Arc::downgrade(&self.0);
        let cancel = preview.cancel.clone();
        tokio::spawn(async move {
            let limit = Arc::new(tokio::sync::Semaphore::new(16));
            loop {
                let socket = tokio::select! {
                    _ = cancel.cancelled() => break,
                    next = listener.accept() => match next { Ok((socket, _)) => socket, Err(_) => break },
                };
                let Ok(slot) = limit.clone().try_acquire_owned() else {
                    continue;
                };
                let (inner, workspace, root, host, cancel) = (
                    inner.clone(),
                    workspace.clone(),
                    root.clone(),
                    host.clone(),
                    cancel.clone(),
                );
                tokio::spawn(async move {
                    let _slot = slot;
                    let connection = http1::Builder::new().keep_alive(false).serve_connection(
                        TokioIo::new(socket),
                        service_fn(move |request| {
                            respond(
                                inner.clone(),
                                workspace.clone(),
                                root.clone(),
                                host.clone(),
                                request,
                            )
                        }),
                    );
                    tokio::select! {
                        _ = cancel.cancelled() => (),
                        _ = tokio::time::timeout(Duration::from_secs(10), connection) => (),
                    }
                });
            }
        });
        Ok(preview)
    }

    pub(super) async fn verify_web_preview(&self, value: &Value) -> Result<Value> {
        let summary = self.web_preview("webPreviewOpen", value)?;
        let observation = string(value, "observation").trim();
        ensure!(observation.len() <= 4096, "Observação acima de 4 KiB");
        let outcome = string(value, "outcome");
        ensure!(
            matches!(outcome, "passed" | "failed"),
            "Escolha o resultado da navegação"
        );
        let started = now();
        let client = reqwest::Client::builder()
            .no_proxy()
            .redirect(reqwest::redirect::Policy::none())
            .timeout(Duration::from_secs(3))
            .build()?;
        let capture_id = value["capture"].as_str();
        let capture = capture_id
            .map(|capture| {
                self.saved_web_capture(string(value, "workspace"), string(value, "id"), capture)
            })
            .transpose()?;
        if let Some(capture) = &capture {
            ensure!(
                capture.preview == string(value, "previewId")
                    && reqwest::Url::parse(&capture.url)?.origin()
                        == reqwest::Url::parse(string(&summary, "url"))?.origin(),
                "A captura pertence a outro preview"
            );
        }
        let requested = capture
            .as_ref()
            .map_or_else(|| string(&summary, "url"), |c| c.url.as_str());
        let (status, error) = match client.get(requested).send().await {
            Ok(response) => (Some(response.status().as_u16()), None),
            Err(err) => (
                None,
                Some(format!(
                    "Preview indisponível. Confira a porta e recarregue. {err}"
                )),
            ),
        };
        let _retention = self.locked("purge")?;
        let id = string(value, "id");
        let run = self.web_preview_run(string(value, "workspace"), id)?;
        let previews = lock(&self.0.web_previews);
        ensure!(
            previews
                .get(id)
                .is_some_and(|p| p.id == string(value, "previewId")),
            "O destino mudou durante a verificação. Reabra o preview."
        );
        let code = u8::from(
            status != Some(200)
                || outcome == "failed"
                || capture
                    .as_ref()
                    .is_some_and(|c| !(200..300).contains(&c.status)),
        );
        let mut web = json!({"url":requested,"status":status,"root":run.root,"attempt":run.id,
            "base":run.base,"folder":summary["folder"],"outcome":outcome});
        if let Some(id) = capture_id {
            web["capture"] = json!(id);
        }
        self.save_check(
            id,
            json!({
                "operation":uid(), "command":"Verificação web", "started":started,
                "duration":now()-started, "code":code, "uncertain":false,
                "stdout":observation, "stderr":error.unwrap_or_default(), "web":web
            }),
        )
    }
}
