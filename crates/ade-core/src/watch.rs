//! Workspace file notifications. Linux registers one inotify watch per directory.
use crate::*;
use notify::{
    Event, EventKind, RecommendedWatcher, RecursiveMode, Watcher,
    event::{AccessKind, AccessMode},
};
use std::{
    collections::BTreeSet,
    sync::{
        atomic::{AtomicBool, Ordering},
        mpsc::{self, RecvTimeoutError, TrySendError},
    },
    thread::{self, JoinHandle},
    time::{Duration, Instant},
};

const MAX_PENDING: usize = 4096;
const MAX_BATCH_PATHS: usize = 1000;
const BATCH: Duration = Duration::from_millis(150);

fn excluded(path: &Path) -> bool {
    path.components()
        .any(|part| files::skip(&part.as_os_str().to_string_lossy()))
}

struct DirectoryWatch {
    native: RecommendedWatcher,
    #[cfg(target_os = "linux")]
    directories: BTreeSet<PathBuf>,
}

impl DirectoryWatch {
    #[cfg(target_os = "linux")]
    fn add(&mut self, path: &Path) -> Result<()> {
        let mut pending = vec![path.to_path_buf()];
        while let Some(dir) = pending.pop() {
            if !dir.symlink_metadata().is_ok_and(|entry| entry.is_dir()) {
                continue;
            }
            let listing = match std::fs::read_dir(&dir) {
                Ok(listing) => listing,
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => continue,
                Err(e) => return Err(e.into()),
            };
            match self.native.watch(&dir, RecursiveMode::NonRecursive) {
                Ok(()) => {
                    self.directories.insert(dir);
                }
                Err(e) if matches!(e.kind, notify::ErrorKind::PathNotFound) => continue,
                Err(e) => return Err(e.into()),
            }
            for entry in listing {
                let entry = entry?;
                if entry.file_type()?.is_dir() && !excluded(Path::new(&entry.file_name())) {
                    pending.push(entry.path());
                }
            }
        }
        Ok(())
    }

    #[cfg(not(target_os = "linux"))]
    fn add(&mut self, path: &Path) -> Result<()> {
        Ok(self.native.watch(path, RecursiveMode::Recursive)?)
    }

    #[cfg(target_os = "linux")]
    fn update(&mut self, root: &Path, kind: EventKind, path: &Path, rel: &str) -> Result<()> {
        use notify::event::{CreateKind, ModifyKind, RemoveKind, RenameMode};
        match kind {
            // inotify sends From and To before the combined Both event.
            EventKind::Create(CreateKind::File)
            | EventKind::Remove(RemoveKind::File)
            | EventKind::Modify(ModifyKind::Name(RenameMode::Both)) => (),
            EventKind::Create(_)
            | EventKind::Remove(_)
            | EventKind::Modify(ModifyKind::Name(_)) => {
                // Rebind watches in case an inode was replaced at the same path.
                let old: Vec<_> = self
                    .directories
                    .range(path.to_path_buf()..)
                    .take_while(|dir| dir.starts_with(path))
                    .cloned()
                    .collect();
                for dir in old {
                    self.directories.remove(&dir);
                    match self.native.unwatch(&dir) {
                        Ok(()) => (),
                        Err(e) if matches!(e.kind, notify::ErrorKind::WatchNotFound) => (),
                        Err(e) => return Err(e.into()),
                    }
                }
                if path.symlink_metadata().is_ok_and(|m| m.is_dir())
                    && files::resolve(root, rel).is_ok()
                {
                    self.add(path)?;
                }
            }
            _ => (),
        }
        Ok(())
    }

    #[cfg(not(target_os = "linux"))]
    fn update(&mut self, _: &Path, _: EventKind, _: &Path, _: &str) -> Result<()> {
        Ok(())
    }
}

pub(super) struct RootWatch {
    stop: Arc<AtomicBool>,
    sender: mpsc::SyncSender<notify::Result<Event>>,
    worker: Option<JoinHandle<()>>,
    healthy: Arc<AtomicBool>,
}

impl Drop for RootWatch {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::Relaxed);
        let _ = self.sender.try_send(Ok(Event::new(EventKind::Any)));
        if let Some(worker) = self.worker.take() {
            let _ = worker.join();
        }
    }
}

impl RootWatch {
    fn start(
        root: PathBuf,
        workspace: String,
        number: usize,
        index: Arc<index::Index>,
        emit: Emit,
    ) -> Result<Self> {
        let (sender, receiver) = mpsc::sync_channel(MAX_PENDING);
        let overflow = Arc::new(AtomicBool::new(false));
        let callback = {
            let sender = sender.clone();
            let overflow = overflow.clone();
            let root = root.clone();
            move |result: notify::Result<Event>| {
                let result = result.map(|mut event| {
                    event
                        .paths
                        .retain(|path| path.strip_prefix(&root).is_ok_and(|rel| !excluded(rel)));
                    event
                });
                if let Ok(event) = &result {
                    let read = event.kind.is_access()
                        && event.kind != EventKind::Access(AccessKind::Close(AccessMode::Write));
                    if !event.need_rescan() && (read || event.paths.is_empty()) {
                        return;
                    }
                }
                if matches!(sender.try_send(result), Err(TrySendError::Full(_))) {
                    overflow.store(true, Ordering::Relaxed);
                }
            }
        };
        let native = RecommendedWatcher::new(
            callback,
            notify::Config::default().with_follow_symlinks(false),
        )?;
        let mut watch = DirectoryWatch {
            native,
            #[cfg(target_os = "linux")]
            directories: BTreeSet::new(),
        };
        watch.add(&root)?;
        let stop = Arc::new(AtomicBool::new(false));
        let healthy = Arc::new(AtomicBool::new(true));
        let worker = {
            let stop = stop.clone();
            let healthy = healthy.clone();
            thread::Builder::new().name("ade-watch".into()).spawn(move || {
                let report = |paths: &BTreeSet<String>, rescan| {
                    index.invalidate(&workspace);
                    emit("files", json!({"workspace":workspace,"root":number,"paths":paths,"rescan":rescan}));
                };
                while let Ok(first) = receiver.recv() {
                    let deadline = Instant::now() + BATCH;
                    let mut paths = BTreeSet::new();
                    let mut next = first;
                    let mut rescan = false;
                    let batch = loop {
                        if stop.load(Ordering::Relaxed) {
                            return;
                        }
                        if overflow.load(Ordering::Relaxed) {
                            break Err(anyhow::anyhow!("fila de eventos cheia"));
                        }
                        let update = next.map_err(anyhow::Error::from).and_then(|event| {
                            anyhow::ensure!(!event.need_rescan(), "o sistema perdeu eventos");
                            for path in event.paths {
                                let Ok(rel) = files::relative(&root, &path) else {
                                    continue;
                                };
                                if rel.is_empty() && !root.is_dir() {
                                    anyhow::bail!("raiz movida ou indisponível");
                                }
                                watch.update(&root, event.kind, &path, &rel)?;
                                if paths.len() < MAX_BATCH_PATHS {
                                    paths.insert(rel);
                                } else {
                                    rescan = true;
                                }
                            }
                            Ok(())
                        });
                        if update.is_err() {
                            break update;
                        }
                        if Instant::now() >= deadline {
                            break Ok(());
                        }
                        match receiver.recv_timeout(deadline.saturating_duration_since(Instant::now())) {
                            Ok(event) => next = event,
                            Err(RecvTimeoutError::Timeout) => break Ok(()),
                            Err(RecvTimeoutError::Disconnected) => return,
                        }
                    };
                    if stop.load(Ordering::Relaxed) {
                        return;
                    }
                    if let Err(error) = batch {
                        healthy.store(false, Ordering::Relaxed);
                        report(&paths, true);
                        warn(&emit, &workspace, number, &error);
                        return;
                    }
                    if !paths.is_empty() {
                        report(&paths, rescan);
                    }
                }
            })?
        };
        Ok(Self {
            stop,
            sender,
            worker: Some(worker),
            healthy,
        })
    }
}

fn warn(emit: &Emit, workspace: &str, root: usize, error: &anyhow::Error) {
    let limit = error
        .downcast_ref::<notify::Error>()
        .is_some_and(|error| matches!(error.kind, notify::ErrorKind::MaxFilesWatch));
    let reason = if limit {
        "limite de observadores do sistema atingido".into()
    } else {
        error.to_string()
    };
    emit(
        "watchError",
        json!({
            "workspace":workspace,"root":root,
            "message":format!("Observação da raiz {} interrompida: {reason}. Arquivos locais abertos continuam sendo verificados. Reabra o workspace para tentar novamente.", root + 1)
        }),
    );
}

#[derive(serde::Deserialize)]
pub(super) struct OpenFile {
    root: usize,
    path: String,
    hash: String,
}

impl Core {
    pub(super) fn watch(&self, ws: Workspace) -> Result<()> {
        let mut watchers = lock(&self.0.watchers);
        if self.0.db.get::<String>("", "active")? != ws.id {
            return Ok(());
        }
        watchers.clear();
        self.0.index.clear();
        for number in 0..ws.roots.len() {
            match ws.root(number).and_then(|root| {
                RootWatch::start(
                    root,
                    ws.id.clone(),
                    number,
                    self.0.index.clone(),
                    self.0.emit.clone(),
                )
            }) {
                Ok(watch) => {
                    watchers.insert((ws.id.clone(), number), watch);
                }
                Err(error) => warn(&self.0.emit, &ws.id, number, &error),
            }
        }
        Ok(())
    }

    pub(super) fn changed_open_files(&self, ws: &Workspace, open: Vec<OpenFile>) -> Vec<Source> {
        let open: Vec<_> = {
            let watchers = lock(&self.0.watchers);
            open.into_iter()
                .filter(|file| {
                    excluded(Path::new(&file.path))
                        || !watchers
                            .get(&(ws.id.clone(), file.root))
                            .is_some_and(|watch| watch.healthy.load(Ordering::Relaxed))
                })
                .collect()
        };
        open.into_iter()
            .filter_map(|file| {
                let hash = ws
                    .root(file.root)
                    .and_then(|root| files::resolve(&root, &file.path))
                    .and_then(|path| files::current_hash(&path))
                    .ok()
                    .flatten();
                (hash.as_deref() != Some(&file.hash)).then_some(Source {
                    root: file.root,
                    path: file.path,
                    ..Source::default()
                })
            })
            .collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn wait_for(rx: &mpsc::Receiver<(String, Value)>, expected: &[(usize, &str)]) {
        let deadline = Instant::now() + Duration::from_secs(5);
        let mut pending = expected.to_vec();
        while !pending.is_empty() {
            let (name, event) = rx
                .recv_timeout(deadline.saturating_duration_since(Instant::now()))
                .unwrap_or_else(|_| panic!("eventos ausentes: {pending:?}"));
            assert_ne!(name, "watchError", "{event}");
            if name == "files" {
                let paths = event["paths"].as_array().unwrap();
                pending
                    .retain(|(root, path)| event["root"] != *root || !paths.contains(&json!(path)));
            }
        }
    }

    #[tokio::test]
    async fn follows_new_and_moved_directories_in_multiple_roots() -> Result<()> {
        let tmp = tempfile::tempdir()?;
        let first = tmp.path().join("first");
        let second = tmp.path().join("dist");
        std::fs::create_dir_all(first.join("target/output"))?;
        std::fs::create_dir(&second)?;
        let (tx, rx) = mpsc::channel();
        let core = Core::new(
            &tmp.path().join("state"),
            Arc::new(move |name, event| {
                let _ = tx.send((name.to_owned(), event));
            }),
        )?;
        let ws = core
            .dispatch("open", json!({"roots":[first,second]}))
            .await?;
        let id = &ws["id"];
        core.dispatch("watch", json!({"workspace":id})).await?;
        std::fs::write(first.join("indexed.txt"), "visible")?;
        wait_for(&rx, &[(0, "indexed.txt")]);
        let indexed = core
            .dispatch("index", json!({"workspace":id,"enabled":true}))
            .await?;
        assert_eq!(indexed["count"], 1);
        std::fs::write(first.join("target/output/ignored"), "ignored")?;
        assert!(matches!(
            rx.recv_timeout(Duration::from_millis(350)),
            Err(RecvTimeoutError::Timeout)
        ));

        let indexed = core.dispatch("index", json!({"workspace":id})).await?;
        assert_eq!(indexed["count"], 1);

        std::fs::create_dir_all(first.join("source/nested"))?;
        std::fs::write(first.join("source/nested/a.txt"), "original")?;
        wait_for(&rx, &[(0, "source")]);
        let search = core
            .dispatch(
                "search",
                json!({"workspace":id,"query":"a.txt","names":true}),
            )
            .await?;
        assert_eq!(search["results"][0]["path"], "source/nested/a.txt");
        std::fs::write(first.join("source/nested/a.txt"), "changed")?;
        wait_for(&rx, &[(0, "source/nested/a.txt")]);
        std::fs::rename(first.join("source"), second.join("moved"))?;
        wait_for(&rx, &[(0, "source"), (1, "moved")]);
        std::fs::write(second.join("moved/nested/a.txt"), "after move")?;
        wait_for(&rx, &[(1, "moved/nested/a.txt")]);
        std::fs::remove_file(second.join("moved/nested/a.txt"))?;
        wait_for(&rx, &[(1, "moved/nested/a.txt")]);

        let changed = core
            .dispatch(
                "watchOpen",
                json!({"workspace":id,"files":[
                    {"root":0,"path":"target/output/ignored","hash":sha(b"old")},
                    {"root":1,"path":"moved/nested/a.txt","hash":sha(b"old")}
                ]}),
            )
            .await?;
        assert_eq!(changed, json!([{"root":0,"path":"target/output/ignored"}]));
        Ok(())
    }

    #[test]
    fn describes_observer_limit() {
        let emit: Emit = Arc::new(|event, value| {
            assert_eq!(event, "watchError");
            assert_eq!(value["root"], 1);
            assert!(
                value["message"]
                    .as_str()
                    .unwrap()
                    .contains("limite de observadores")
            );
        });
        warn(
            &emit,
            "test",
            1,
            &notify::Error::new(notify::ErrorKind::MaxFilesWatch).into(),
        );
    }
}
