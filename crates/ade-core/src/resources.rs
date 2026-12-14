use crate::*;

#[cfg(target_os = "linux")]
fn inspect(
    pid: u32,
    parent: &str,
    labels: &HashMap<u32, String>,
    seen: &mut std::collections::HashSet<u32>,
    output: &mut Vec<Value>,
) {
    use std::fs;
    if !seen.insert(pid) || seen.len() > 512 {
        return;
    }
    let dir = PathBuf::from(format!("/proc/{pid}"));
    let Ok(name) = fs::read_to_string(dir.join("comm")) else {
        return;
    };
    let name = name.trim();
    let kind = labels.get(&pid).map(String::as_str).unwrap_or_else(|| {
        if name.contains("WebKit") || name == "bwrap" {
            "webview"
        } else if parent == "desktop" {
            "auxiliary"
        } else {
            parent
        }
    });
    let pss = fs::read_to_string(dir.join("smaps_rollup"))
        .ok()
        .and_then(|data| {
            data.lines()
                .find(|l| l.starts_with("Pss:"))
                .and_then(|l| l.split_whitespace().nth(1)?.parse::<u64>().ok())
        });
    output.push(json!({"pid":pid,"name":name,"kind":kind,"pssKiB":pss}));
    if let Ok(tasks) = fs::read_dir(dir.join("task")) {
        for task in tasks.flatten() {
            if let Ok(children) = fs::read_to_string(task.path().join("children")) {
                for child in children
                    .split_whitespace()
                    .filter_map(|v| v.parse::<u32>().ok())
                {
                    inspect(child, kind, labels, seen, output);
                }
            }
        }
    }
}

impl Core {
    pub(super) async fn sample_resources(&self) -> Result<Value> {
        let c = self.clone();
        let mut info = tokio::task::spawn_blocking(move || c.resources()).await??;
        let mut names = process::containers();
        names.extend(
            lock(&self.0.terminals)
                .values()
                .filter_map(|t| t.container.clone()),
        );
        let mut containers = vec![];
        if !names.is_empty() {
            let mut command = ["docker", "stats", "--no-stream", "--format", "{{json .}}"]
                .map(String::from)
                .to_vec();
            command.extend(names.iter().cloned());
            let spec = Environment::local().build(
                &self.0.home,
                &command,
                Default::default(),
                true,
                false,
            )?;
            if let Ok((0, data, _)) = process::capture(spec, b"", 1024 * 1024, 8).await {
                for v in data
                    .lines()
                    .filter_map(|s| serde_json::from_str::<Value>(s).ok())
                {
                    if let Some(name) = v["Name"].as_str().filter(|n| names.remove(*n)) {
                        containers
                            .push(json!({"name":name,"memory":v["MemUsage"],"cpu":v["CPUPerc"]}));
                    }
                }
            }
        }
        for name in names {
            containers.push(json!({"name":name,"memory":null,"cpu":null}));
        }
        info["containers"] = json!(containers);
        Ok(info)
    }
    fn resources(&self) -> Result<Value> {
        #[cfg(target_os = "linux")]
        {
            use std::collections::HashSet;
            let mut labels = HashMap::<u32, String>::new();
            let own = std::process::id();
            labels.insert(own, "desktop".into());
            for server in lock(&self.0.protocols).values() {
                if let Some(pid) = server.pid {
                    labels.insert(pid, "language/debug".into());
                }
            }
            for terminal in lock(&self.0.terminals).values() {
                if let Some(pid) = terminal.pid {
                    labels.insert(pid, "terminal".into());
                }
            }
            for r in self.0.db.all_active("")? {
                if let Some(pid) = r.pid {
                    labels.insert(pid, format!("agent:{}", r.runtime));
                }
            }
            let mut rows = vec![];
            inspect(own, "desktop", &labels, &mut HashSet::new(), &mut rows);
            let mut total = 0;
            let mut app = 0;
            for row in &rows {
                let size = row["pssKiB"].as_u64().unwrap_or(0);
                total += size;
                if matches!(
                    row["kind"].as_str(),
                    Some("desktop" | "webview" | "auxiliary")
                ) {
                    app += size;
                }
            }
            Ok(
                json!({"platform":"linux","processes":rows,"appKiB":app,"totalKiB":total,"sampled":now()}),
            )
        }
        #[cfg(not(target_os = "linux"))]
        {
            Ok(
                json!({"platform":std::env::consts::OS,"processes":[],"appKiB":null,"totalKiB":null,"sampled":now()}),
            )
        }
    }
}
