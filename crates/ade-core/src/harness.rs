#[cfg(test)]
mod tests;

use crate::{Config, Core, Profile, api, files, git, sha, valid_id};
use anyhow::{Context, Result, ensure};
use serde::{Deserialize, Serialize, de::DeserializeOwned};
use serde_json::{Value, json};
use std::{
    collections::{BTreeMap, HashSet},
    fs::{self, File},
    io::{ErrorKind, Read},
    path::{Path, PathBuf},
};

const MAX_FILE: u64 = 96 * 1024;
const MAX_PROFILE: usize = 240 * 1024;
const MAX_ITEMS: usize = 64;
const SKILL_FOLDERS: &[&str] = &[
    ".agents/skills",
    ".claude/skills",
    ".github/skills",
    ".cursor/skills",
    ".opencode/skills",
];

#[derive(Deserialize)]
struct ProjectFile {
    stack_docs: Option<StackLink>,
    #[serde(default)]
    project: Project,
    #[serde(default)]
    profiles: Vec<String>,
    #[serde(default)]
    paths: BTreeMap<String, String>,
}
#[derive(Default, Deserialize)]
struct Project {
    name: Option<String>,
    description: Option<String>,
    local_environment: Option<String>,
}
#[derive(Deserialize)]
struct StackLink {
    path: Option<String>,
    link: Option<String>,
}
#[derive(Deserialize)]
struct Manifest {
    schema_version: u8,
    kind: String,
    #[serde(default)]
    profiles: BTreeMap<String, ProfileFile>,
    resources: BTreeMap<String, BTreeMap<String, Resource>>,
}
#[derive(Deserialize)]
struct ProfileFile {
    file: String,
    #[serde(default)]
    extends: Vec<String>,
}
#[derive(Deserialize)]
#[serde(untagged)]
enum Resource {
    File { file: String },
    Group(BTreeMap<String, Resource>),
}
#[derive(Deserialize)]
struct StackProfile {
    load: ProfileLoad,
}
#[derive(Deserialize)]
struct ProfileLoad {
    #[serde(default)]
    always: BTreeMap<String, Vec<String>>,
}
#[derive(Deserialize)]
struct Routes {
    schema_version: u8,
    routes: BTreeMap<String, Route>,
}
#[derive(Deserialize)]
struct Route {
    label: String,
    workflow: String,
    #[serde(default)]
    load: RouteLoad,
}
#[derive(Default, Deserialize)]
struct RouteLoad {
    #[serde(default)]
    required: BTreeMap<String, Vec<String>>,
}

#[derive(Default, Deserialize)]
#[serde(rename_all = "camelCase")]
struct FrontMatter {
    name: Option<String>,
    always_apply: Option<bool>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Discovery {
    name: String,
    source: Option<PathBuf>,
    environment_hint: Option<String>,
    runtime_hint: Option<&'static str>,
    stack_profiles: Vec<String>,
    documents: BTreeMap<String, String>,
    presets: Vec<Preset>,
}
#[derive(Serialize)]
struct Preset {
    id: String,
    name: String,
    files: Vec<String>,
    mode: &'static str,
}
#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Binding {
    pub profile: String,
    pub environment: String,
    pub runtime: String,
}
impl Binding {
    pub(crate) fn validate(&self, config: &Config) -> Result<()> {
        config.env(&self.environment)?;
        let runtime = self.runtime.as_str();
        ensure!(
            runtime.is_empty()
                || matches!(runtime, "claude" | "codex" | "opencode" | "builtin")
                || config.adapters.iter().any(|a| a.id == runtime
                    && !a.disabled
                    && matches!(a.kind.as_str(), "acp" | "cli" | "provider")),
            "Escolha um runtime disponível na ADE."
        );
        Ok(())
    }
}

#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Revision {
    source: PathBuf,
    commit: Option<String>,
    documents: BTreeMap<String, String>,
}

#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
pub(crate) struct Installed {
    pub fingerprint: String,
    pub binding: Binding,
    pub profiles: Vec<Value>,
    pub flows: Vec<Value>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    revision: Option<Revision>,
}

pub(crate) enum Change {
    Apply(Box<Installed>),
    Remove,
    Restore(String),
}

pub(crate) fn previous_key(root: usize) -> String {
    format!("harness-previous:{root}")
}

pub(crate) fn restore_token(active: &Installed, previous: &Installed) -> Result<String> {
    Ok(sha(&serde_json::to_vec(&(active, previous))?))
}

fn version_view(item: &Installed) -> Value {
    json!({
        "fingerprint": item.fingerprint,
        "source": item.revision.as_ref().map(|r| &r.source),
        "commit": item.revision.as_ref().and_then(|r| r.commit.as_ref()),
    })
}

fn document_changes(before: &Revision, after: &Revision) -> Value {
    let added: Vec<_> = after
        .documents
        .keys()
        .filter(|path| !before.documents.contains_key(*path))
        .collect();
    let removed: Vec<_> = before
        .documents
        .keys()
        .filter(|path| !after.documents.contains_key(*path))
        .collect();
    let modified: Vec<_> = after
        .documents
        .iter()
        .filter(|(path, hash)| before.documents.get(*path).is_some_and(|old| old != *hash))
        .map(|(path, _)| path)
        .collect();
    json!({"added": added, "modified": modified, "removed": removed})
}

pub(crate) fn bindings(state: &BTreeMap<usize, Installed>) -> BTreeMap<usize, Binding> {
    state
        .iter()
        .map(|(&root, entry)| (root, entry.binding.clone()))
        .collect()
}

fn text(root: &Path, rel: &str) -> Result<Option<String>> {
    let path = files::resolve(root, rel)?;
    let mut file = match File::open(&path) {
        Ok(file) => file,
        Err(error) if error.kind() == ErrorKind::NotFound => return Ok(None),
        Err(error) => return Err(error).with_context(|| format!("Não foi possível ler {rel}")),
    };
    ensure!(
        file.metadata()?.is_file(),
        "O recurso {rel} deve ser um arquivo."
    );
    let mut data = String::new();
    (&mut file)
        .take(MAX_FILE + 1)
        .read_to_string(&mut data)
        .with_context(|| format!("O recurso {rel} deve ser texto UTF-8."))?;
    ensure!(
        data.len() as u64 <= MAX_FILE,
        "O recurso {rel} passa de 96 KiB."
    );
    Ok(Some(data))
}

fn yaml<T: DeserializeOwned>(raw: &str, name: &str) -> Result<T> {
    serde_saphyr::from_str(raw)
        .map_err(|_| anyhow::anyhow!("YAML inválido ou incompatível em {name}."))
}
fn yaml_file<T: DeserializeOwned>(root: &Path, path: &str) -> Result<T> {
    yaml(
        &text(root, path)?.with_context(|| format!("Arquivo ausente: {path}"))?,
        path,
    )
}

fn entries(root: &Path, rel: &str) -> Result<Vec<String>> {
    let path = files::resolve(root, rel)?;
    let read = match fs::read_dir(path) {
        Ok(read) => read,
        Err(error) if error.kind() == ErrorKind::NotFound => return Ok(Vec::new()),
        Err(error) => return Err(error).with_context(|| format!("Não foi possível listar {rel}")),
    };
    let mut out = Vec::new();
    for row in read {
        let row = row?;
        if !row.file_type()?.is_symlink()
            && let Some(name) = row.file_name().to_str()
        {
            out.push(name.to_owned());
        }
        ensure!(
            out.len() <= 512,
            "A pasta de recursos {rel} contém mais de 512 entradas."
        );
    }
    out.sort();
    Ok(out)
}

fn front_matter(raw: &str) -> Option<FrontMatter> {
    let mut lines = raw.lines();
    if lines.next()?.trim() != "---" {
        return None;
    }
    let header = lines
        .take_while(|line| line.trim() != "---")
        .collect::<Vec<_>>()
        .join("\n");
    yaml(&header, "cabeçalho Markdown").ok()
}

fn resource<'a>(manifest: &'a Manifest, group: &str, id: &str) -> Result<&'a str> {
    let mut current = manifest.resources.get(group);
    let mut parts = id.split('.').peekable();
    while let Some(part) = parts.next() {
        match current.and_then(|items| items.get(part)) {
            Some(Resource::File { file }) if parts.peek().is_none() => return Ok(file),
            Some(Resource::Group(group)) => current = Some(group),
            _ => break,
        }
    }
    anyhow::bail!("Recurso {group}/{id} ausente no manifesto.");
}

fn shared_root(root: &Path, link: &StackLink) -> Result<PathBuf> {
    if let Some(path) = &link.path {
        let shared = files::resolve(root, &format!("{path}/.agents"))?;
        ensure!(
            shared.is_dir(),
            "O pacote Stack Docs não está disponível em {path}."
        );
        return Ok(shared);
    }
    let name = link.link.as_deref().unwrap_or(".agents/shared");
    ensure!(
        name == ".agents/shared",
        "O vínculo externo do Stack Docs deve ser .agents/shared."
    );
    let parent = files::resolve(root, ".agents")?;
    let shared = parent
        .join("shared")
        .canonicalize()
        .context("O vínculo .agents/shared não aponta para uma biblioteca disponível.")?;
    ensure!(
        shared.is_dir(),
        "O vínculo .agents/shared deve apontar para uma pasta."
    );
    Ok(shared)
}

fn profile_order(
    id: &str,
    table: &BTreeMap<String, ProfileFile>,
    active: &mut HashSet<String>,
    out: &mut Vec<String>,
) -> Result<()> {
    valid_id(id)?;
    if out.iter().any(|name| name == id) {
        return Ok(());
    }
    ensure!(
        active.len() + out.len() < MAX_ITEMS,
        "Há perfis demais no manifesto."
    );
    ensure!(active.insert(id.into()), "Herança circular no perfil {id}.");
    let profile = table
        .get(id)
        .with_context(|| format!("Perfil {id} ausente no manifesto."))?;
    for parent in &profile.extends {
        profile_order(parent, table, active, out)?;
    }
    active.remove(id);
    out.push(id.into());
    Ok(())
}

impl Discovery {
    fn add(&mut self, root: &Path, rel: &str, shared: bool) -> Result<String> {
        ensure!(
            rel.ends_with(".md") || rel.ends_with(".mdc") || rel.ends_with(".txt"),
            "Recurso de instruções incompatível: {rel}."
        );
        let origin = if shared {
            format!("Stack Docs · {rel}")
        } else {
            rel.to_owned()
        };
        if !self.documents.contains_key(&origin) {
            ensure!(
                self.documents.len() < 256,
                "O harness contém mais de 256 documentos usados."
            );
            let contents =
                text(root, rel)?.with_context(|| format!("Recurso ausente: {origin}"))?;
            ensure!(
                self.documents.values().map(String::len).sum::<usize>() + contents.len()
                    <= 2 * 1024 * 1024,
                "Os documentos do harness excedem 2 MiB."
            );
            self.documents.insert(origin.clone(), contents);
        }
        Ok(origin)
    }

    fn instructions(&self, paths: &[String]) -> Result<String> {
        let mut result = String::new();
        let mut seen = HashSet::new();
        if self.source.is_some() {
            result.push_str("Use os arquivos da aplicação para resolver conflitos com as instruções compartilhadas.\n");
        }
        for path in paths.iter().filter(|path| seen.insert(*path)) {
            result.push_str(&format!("\n## {path}\n{}\n", self.documents[path]));
            ensure!(
                result.len() <= MAX_PROFILE,
                "As instruções deste perfil excedem 240 KiB."
            );
        }
        Ok(result)
    }
}

fn discover(root: &Path) -> Result<Option<Discovery>> {
    let project_file = text(root, ".agents/project.yaml")?
        .map(|raw| yaml::<ProjectFile>(&raw, ".agents/project.yaml"))
        .transpose()?;
    let mut base = Vec::new();
    let mut discovery = Discovery {
        name: "Instruções do projeto".into(),
        source: None,
        environment_hint: None,
        runtime_hint: None,
        stack_profiles: Vec::new(),
        documents: BTreeMap::new(),
        presets: Vec::new(),
    };
    let project = project_file
        .as_ref()
        .filter(|project| project.stack_docs.is_some());
    if let Some(project) = project {
        let root = shared_root(root, project.stack_docs.as_ref().unwrap())?;
        let manifest: Manifest = yaml_file(&root, "manifest.yaml")?;
        ensure!(
            manifest.kind == "stack-docs-manifest" && manifest.schema_version == 1,
            "O manifesto compartilhado não declara o contrato Stack Docs v1."
        );
        let routes: Routes = yaml_file(&root, "routes.yaml")?;
        ensure!(
            routes.schema_version == 1 && routes.routes.len() <= MAX_ITEMS,
            "O catálogo de rotas Stack Docs é incompatível."
        );
        discovery.name = project
            .project
            .name
            .clone()
            .unwrap_or_else(|| "Stack Docs".into());
        discovery.environment_hint = project.project.local_environment.clone();
        discovery.source = Some(root.clone());

        let mut order = Vec::new();
        for id in std::iter::once("base").chain(project.profiles.iter().map(String::as_str)) {
            profile_order(id, &manifest.profiles, &mut HashSet::new(), &mut order)?;
        }
        for id in &order {
            let spec: StackProfile = yaml_file(&root, &manifest.profiles[id].file)?;
            for file in spec.load.always.values().flatten() {
                base.push(discovery.add(&root, file, true)?);
            }
        }
        discovery.stack_profiles = order;
        for (id, route) in routes.routes {
            valid_id(&id)?;
            let workflow = resource(&manifest, "workflows", &route.workflow)?;
            let mut used = vec![discovery.add(&root, workflow, true)?];
            for (group, resources) in &route.load.required {
                for id in resources {
                    used.push(discovery.add(&root, resource(&manifest, group, id)?, true)?);
                }
            }
            let mode = match route.workflow.as_str() {
                "triage" | "repository-discovery" | "review" | "testing" => "read",
                _ => "isolated",
            };
            discovery.presets.push(Preset {
                id,
                name: route.label,
                files: used,
                mode,
            });
        }
    }
    let mut local = Vec::new();
    for (entry, runtime) in [
        ("AGENTS.md", None),
        ("CLAUDE.md", Some("claude")),
        (".claude/CLAUDE.md", Some("claude")),
        ("GEMINI.md", None),
        (".github/copilot-instructions.md", None),
    ] {
        if text(root, entry)?.is_some() {
            local.push(discovery.add(root, entry, false)?);
            discovery.runtime_hint = runtime;
            break;
        }
    }
    if let Some(raw) = text(root, "opencode.json")?
        && let Ok(config) = serde_json::from_str::<Value>(&raw)
    {
        discovery.runtime_hint = discovery.runtime_hint.or(Some("opencode"));
        if let Some(paths) = config["instructions"].as_array() {
            for rel in paths.iter().filter_map(Value::as_str).filter(|path| {
                path.ends_with(".md")
                    && !path.contains(['*', '?', '[', ']'])
                    && files::resolve(root, path).is_ok_and(|file| file.is_file())
            }) {
                local.push(discovery.add(root, rel, false)?);
            }
        }
    }
    for name in entries(root, ".cursor/rules")? {
        if !name.ends_with(".mdc") {
            continue;
        }
        let path = format!(".cursor/rules/{name}");
        if let Some(raw) = text(root, &path)?
            && front_matter(&raw).and_then(|f| f.always_apply) == Some(true)
        {
            local.push(discovery.add(root, &path, false)?);
        }
    }
    if let Some(project) = project {
        let rules = project
            .paths
            .get("local_rules")
            .or_else(|| project.paths.get("rules"));
        if let Some(rules) = rules {
            for name in entries(root, rules)?
                .into_iter()
                .filter(|name| name.ends_with(".md"))
            {
                local.push(discovery.add(root, &format!("{rules}/{name}"), false)?);
            }
        }
        let description = project.project.description.as_deref().unwrap_or_default();
        let mut context = format!("Projeto: {}\n{}", discovery.name, description);
        if let Some(environment) = &discovery.environment_hint {
            context.push_str(&format!("\nAmbiente indicado: {environment}"));
        }
        discovery
            .documents
            .insert(".agents/project.yaml · resumo".into(), context);
        local.push(".agents/project.yaml · resumo".into());
    }
    let mut skills = HashSet::new();
    for folder in SKILL_FOLDERS {
        for name in entries(root, folder)? {
            let skill_dir = format!("{folder}/{name}");
            if !files::resolve(root, &skill_dir)?.is_dir() {
                continue;
            }
            let path = format!("{skill_dir}/SKILL.md");
            if let Some(raw) = text(root, &path)?
                && skills.insert(name.clone())
            {
                ensure!(
                    discovery.presets.len() < MAX_ITEMS,
                    "O harness contém mais de 64 rotas e skills."
                );
                let title = front_matter(&raw)
                    .and_then(|f| f.name)
                    .unwrap_or_else(|| name.clone());
                let id = format!("skill-{}", &sha(name.as_bytes())[..16]);
                let file = discovery.add(root, &path, false)?;
                discovery.presets.push(Preset {
                    id,
                    name: title,
                    files: vec![file],
                    mode: "isolated",
                });
            }
        }
    }
    if discovery.source.is_none() && local.is_empty() && discovery.presets.is_empty() {
        return Ok(None);
    }
    let general = base.iter().chain(&local).cloned().collect();
    for preset in &mut discovery.presets {
        let mut sources = base.clone();
        sources.append(&mut preset.files);
        sources.extend(local.iter().cloned());
        preset.files = sources;
    }
    discovery.presets.insert(
        0,
        Preset {
            id: "project".into(),
            name: "Projeto".into(),
            files: general,
            mode: "read",
        },
    );
    Ok(Some(discovery))
}

fn generated(
    discovery: &Discovery,
    root: usize,
    binding: &Binding,
    fingerprint: String,
) -> Result<Installed> {
    let mut profiles = Vec::new();
    let mut flows = Vec::new();
    for (i, preset) in discovery.presets.iter().enumerate() {
        let suffix: String = if i == 0 {
            "project".into()
        } else {
            sha(preset.id.as_bytes())[..16].into()
        };
        let id = format!("harness-{root}-{suffix}");
        let name = format!("{} · {}", discovery.name, preset.name);
        profiles.push(json!(Profile {
            id: id.clone(),
            name: name.clone(),
            instructions: discovery.instructions(&preset.files)?,
            harness_root: Some(root),
            ..Profile::default()
        }));
        if i > 0 {
            let flow = json!({
                "version": 2, "id": id, "name": name, "timeout": 1800, "maxCost": null,
                "steps": [{
                    "id": "tarefa", "name": preset.name, "after": [], "condition": "success",
                    "approval": false, "attempts": 1,
                    "task": {
                        "root": root, "profile": id, "mode": preset.mode, "environment": binding.environment,
                        "runtime": binding.runtime, "prompt": format!("Siga o procedimento do perfil {} para atender à instrução da tarefa.", preset.name),
                    },
                }],
            });
            crate::flow::validate_harness_flow(&flow)?;
            flows.push(flow);
        }
    }
    Ok(Installed {
        fingerprint,
        binding: binding.clone(),
        profiles,
        flows,
        revision: None,
    })
}

impl Core {
    pub(crate) fn harness(&self, action: &str, payload: &Value) -> Result<Value> {
        let workspace = self.0.db.workspace(api::string(payload, "workspace"))?;
        let index = api::number(payload, "root");
        let root = workspace.root(index)?;
        let state = self
            .0
            .db
            .get::<BTreeMap<usize, Installed>>(&workspace.id, "harness")?;
        let active = state.get(&index);

        match action {
            "harnessRemove" => {
                return self
                    .0
                    .db
                    .install_harness(&workspace.id, index, Change::Remove);
            }
            "harnessRestore" => {
                return self.0.db.install_harness(
                    &workspace.id,
                    index,
                    Change::Restore(api::string(payload, "restoreToken").to_owned()),
                );
            }
            _ => {}
        }
        let preview = action == "harnessPreview";
        let previous = if preview && active.is_some() {
            self.0
                .db
                .get::<Option<Installed>>(&workspace.id, &previous_key(index))?
        } else {
            None
        };
        let rollback = match (active, previous.as_ref()) {
            (Some(current), Some(previous)) => {
                json!({"version": version_view(previous), "token": restore_token(current, previous)?})
            }
            _ => Value::Null,
        };
        let detected = discover(&root).and_then(|detected| {
            if preview && let Some(discovery) = &detected {
                for preset in &discovery.presets {
                    discovery.instructions(&preset.files)?;
                }
            }
            Ok(detected)
        });
        let discovery = match detected {
            Ok(Some(discovery)) => discovery,
            Ok(None) if preview => {
                return Ok(active.map_or(Value::Null, |current| {
                    json!({"status": "missing", "activeVersion": version_view(current), "rollback": rollback})
                }));
            }
            Err(error) if preview && active.is_some() => {
                return Ok(json!({
                    "status": "missing", "problem": error.to_string(), "rollback": rollback,
                    "activeVersion": active.map(version_view),
                }));
            }
            Ok(None) => anyhow::bail!("O harness não está mais disponível."),
            Err(error) => return Err(error),
        };
        let fingerprint = sha(&serde_json::to_vec(&discovery)?);
        let source = discovery.source.as_deref().unwrap_or(&root);
        let revision = Revision {
            source: source.into(),
            commit: if workspace.trusted {
                git::head(source)
            } else {
                None
            },
            documents: discovery
                .documents
                .iter()
                .map(|(path, text)| (path.clone(), sha(text.as_bytes())))
                .collect(),
        };
        let review_token = sha(&serde_json::to_vec(&(&fingerprint, &revision))?);
        if preview {
            let current_revision = active.and_then(|entry| entry.revision.as_ref());
            let revision_changed = current_revision
                .and_then(|old| old.commit.as_ref().zip(revision.commit.as_ref()))
                .is_some_and(|(old, new)| old != new);
            let status = match active {
                None => "new",
                Some(entry)
                    if entry.fingerprint == fingerprint
                        && !revision_changed
                        && self
                            .0
                            .db
                            .config(&workspace.id)?
                            .profiles
                            .iter()
                            .any(|profile| profile.id == entry.binding.profile) =>
                {
                    "active"
                }
                _ => "changed",
            };
            return Ok(json!({
                "status": status, "fingerprint": fingerprint, "reviewToken": review_token, "discovery": discovery,
                "binding": active.map(|i| &i.binding), "activeVersion": active.map(version_view),
                "detectedVersion": {"source": revision.source, "commit": revision.commit, "fingerprint": fingerprint},
                "documentChanges": current_revision.map(|old| document_changes(old, &revision)),
                "rollback": rollback,
            }));
        }

        ensure!(
            fingerprint == api::string(payload, "fingerprint")
                && api::opt_str(payload, "reviewToken")?.is_none_or(|token| token == review_token),
            "O harness mudou. Abra a prévia novamente."
        );
        let binding = Binding {
            profile: format!("harness-{index}-project"),
            runtime: api::string(payload, "runtime").to_owned(),
            environment: api::string(payload, "environment").to_owned(),
        };
        let mut install = generated(&discovery, index, &binding, fingerprint)?;
        install.revision = Some(revision);
        self.0
            .db
            .install_harness(&workspace.id, index, Change::Apply(Box::new(install)))
    }
}
