//! Optional file-name index. A workspace remembers the preference.
//! Only file names are cached, and only while the workspace is open.
use crate::*;
use anyhow::ensure;
use std::sync::atomic::{AtomicU64, Ordering};

type Entries = Arc<Vec<(usize, String)>>;
#[derive(Default)]
pub(super) struct Index {
    revision: AtomicU64,
    names: Mutex<HashMap<String, Entries>>,
    building: Mutex<()>,
}

impl Index {
    pub fn invalidate(&self, workspace: &str) {
        self.revision.fetch_add(1, Ordering::Release);
        lock(&self.names).remove(workspace);
    }
    pub fn clear(&self) {
        self.revision.fetch_add(1, Ordering::Release);
        lock(&self.names).clear();
    }
    fn entries(&self, w: &Workspace) -> Result<Entries> {
        if let Some(entries) = lock(&self.names).get(&w.id) {
            return Ok(entries.clone());
        }
        let _guard = lock(&self.building);
        if let Some(entries) = lock(&self.names).get(&w.id) {
            return Ok(entries.clone());
        }
        let generation = self.revision.load(Ordering::Acquire);
        let mut items = Vec::new();
        for idx in 0..w.roots.len() {
            let root = w.root(idx)?;
            for file in files::walk(&root) {
                if let Ok(path) = files::relative(&root, &file) {
                    items.push((idx, path));
                    ensure!(
                        items.len() <= 250_000,
                        "Índice acima de 250 mil nomes. Escolha uma raiz menor."
                    );
                }
            }
        }
        items.sort_unstable();
        let rows = Arc::new(items);
        let mut cache = lock(&self.names);
        if self.revision.load(Ordering::Acquire) == generation {
            cache.insert(w.id.clone(), rows.clone());
        }
        Ok(rows)
    }
    pub fn search(
        &self,
        w: &Workspace,
        query: &str,
        regex: bool,
        sensitive: bool,
        limit: usize,
    ) -> Result<Value> {
        let names = self.entries(w)?;
        let re = files::expression(query, regex, sensitive)?;
        let limit = limit.clamp(1, 2000);
        let mut rows = names
            .iter()
            .filter(|(_, name)| re.is_match(name))
            .take(limit + 1)
            .map(|(root, path)| json!({"root":root,"path":path,"line":1,"column":1}))
            .collect::<Vec<_>>();
        let truncated = rows.len() > limit;
        rows.truncate(limit);
        Ok(json!({"results":rows,"truncated":truncated,"indexed":true}))
    }
}

impl Core {
    pub(super) fn index_settings(&self, ws: &str, enabled: Option<bool>) -> Result<Value> {
        let w = self.0.db.workspace(ws)?;
        let idx = &self.0.index;
        if let Some(choice) = enabled {
            idx.invalidate(ws);
            if choice {
                idx.entries(&w)?;
            }
            self.0.db.put(ws, "indexEnabled", &choice)?;
        }
        let enabled = self.0.db.get::<bool>(ws, "indexEnabled")?;
        let count = lock(&idx.names).get(ws).map(|v| v.len());
        Ok(json!({"enabled":enabled,"count":count}))
    }
}
