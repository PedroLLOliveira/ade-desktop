use super::*;

fn put(root: &Path, path: &str, contents: &str) -> Result<()> {
    let dest = root.join(path);
    fs::create_dir_all(dest.parent().unwrap())?;
    fs::write(dest, contents)?;
    Ok(())
}

#[tokio::test]
async fn imports_generic_harness_and_preserves_local_edits() -> Result<()> {
    let home = tempfile::tempdir()?;
    let root = tempfile::tempdir()?;
    put(root.path(), "AGENTS.md", "Instrução canônica")?;
    put(
        root.path(),
        ".claude/skills/release/SKILL.md",
        "---\nname: Release\n---\nInstrução da skill",
    )?;
    put(
        root.path(),
        ".cursor/rules/global.mdc",
        "---\nalwaysApply: true\n---\nRegra Cursor global",
    )?;
    put(
        root.path(),
        ".cursor/rules/api.mdc",
        "---\nalwaysApply: false\n---\nRegra só da API",
    )?;
    let core = Core::silent(home.path())?;
    let workspace = core
        .dispatch("open", json!({"roots":[root.path()]}))
        .await?["id"]
        .clone();
    let before = core
        .dispatch("workspace", json!({"workspace": workspace}))
        .await?;
    let preview = core
        .dispatch("harnessPreview", json!({"workspace": workspace}))
        .await?;
    assert_eq!(preview["status"], "new");
    assert!(preview["discovery"]["documents"][".cursor/rules/api.mdc"].is_null());
    assert_eq!(
        before["config"],
        core.dispatch("workspace", json!({"workspace": workspace}))
            .await?["config"]
    );

    let request = json!({"workspace": workspace, "fingerprint": preview["fingerprint"], "environment":"local", "runtime":"codex"});
    let installed = core.dispatch("harnessApply", request.clone()).await?;
    assert_eq!(installed["flows"].as_array().unwrap().len(), 1);
    let flow = &installed["flows"][0];
    assert_eq!(flow["steps"][0]["task"]["runtime"], "codex");
    let mut config = installed["config"].clone();
    let profiles = config["profiles"].as_array_mut().unwrap();
    let general = profiles
        .iter_mut()
        .find(|p| p["id"] == "harness-0-project")
        .unwrap();
    assert_eq!(general["harnessRoot"], 0);
    assert!(
        general["instructions"]
            .as_str()
            .unwrap()
            .contains("Regra Cursor global")
    );
    general["instructions"] = json!("Edição feita na ADE");
    core.dispatch(
        "saveConfig",
        json!({"workspace": workspace, "config": config}),
    )
    .await?;
    put(root.path(), "AGENTS.md", "Nova revisão")?;
    assert!(core.dispatch("harnessApply", request).await.is_err());
    let changed = core
        .dispatch("harnessPreview", json!({"workspace": workspace}))
        .await?;
    assert_eq!(changed["status"], "changed");
    assert!(core.dispatch("harnessApply", json!({
        "workspace": workspace, "fingerprint": changed["fingerprint"], "environment":"local", "runtime":"codex"
    })).await.is_err());
    let removed = core
        .dispatch("harnessRemove", json!({"workspace": workspace}))
        .await?;
    assert!(removed["flows"].as_array().unwrap().is_empty());
    assert!(
        removed["config"]["profiles"]
            .as_array()
            .unwrap()
            .iter()
            .any(|p| p["instructions"] == "Edição feita na ADE")
    );
    Ok(())
}

#[test]
fn resolves_stack_docs_inheritance_and_required_route_files() -> Result<()> {
    let root = tempfile::tempdir()?;
    let root = root.path();
    put(
        root,
        ".agents/project.yaml",
        "project:\n  name: App\nstack_docs:\n  path: .agents/library\nprofiles: [child]\npaths:\n  rules: .agents/rules\n",
    )?;
    let shared = root.join(".agents/library/.agents");
    put(
        &shared,
        "manifest.yaml",
        r#"
schema_version: 1
kind: stack-docs-manifest
profiles:
  base: {file: base.yaml}
  child: {file: child.yaml, extends: [base]}
resources:
  workflows:
    feature: {file: feature.md}
  references:
    architecture:
      api: {file: api.md}
"#,
    )?;
    put(
        &shared,
        "base.yaml",
        "load:\n  always:\n    rules: [base.md]",
    )?;
    put(
        &shared,
        "child.yaml",
        "load:\n  always:\n    rules: [child.md]",
    )?;
    put(
        &shared,
        "routes.yaml",
        r#"
schema_version: 1
routes:
  feature:
    label: Implementação
    workflow: feature
    load:
      required:
        references: [architecture.api]
"#,
    )?;
    for (file, text) in [
        ("base.md", "base"),
        ("child.md", "filho"),
        ("feature.md", "workflow"),
        ("api.md", "referência"),
    ] {
        put(&shared, file, text)?;
    }
    put(root, ".agents/rules/local.md", "regra local")?;
    let plan = discover(root)?.unwrap();
    assert_eq!(plan.stack_profiles, ["base", "child"]);
    assert_eq!(
        plan.presets[1].files,
        [
            "Stack Docs · base.md",
            "Stack Docs · child.md",
            "Stack Docs · feature.md",
            "Stack Docs · api.md",
            ".agents/rules/local.md",
            ".agents/project.yaml · resumo",
        ]
    );
    assert_eq!(plan.presets[1].mode, "isolated");
    Ok(())
}
