"""Select code in a real editor, ask a local tool and edit the result before saving."""

from desktop import cli, testing, Path, tempfile


def exercise(d):
    sample = cli("sample")
    ws = sample["id"]
    root = Path(sample["roots"][0])
    source = root / "src/orbita.mjs"
    original = source.read_text()
    cli("trust", workspace=ws, trusted=True)
    cfg = cli("workspace", workspace=ws)["config"]
    cfg["adapters"] = [
        {
            "kind": "cli",
            "name": "Teste do editor",
            "id": "local-edit",
            "command": [
                "node",
                "-e",
                "let s='';process.stdin.on('data',c=>s+=c).on('end',()=>{if(!s.includes('<trecho>\\nconst\\n</trecho>')||s.includes('periodoOrbital'))process.exit(3); console.log('let')})",
            ],
        }
    ]
    cli("saveConfig", workspace=ws, config=cfg)
    cli(
        "saveState",
        workspace=ws,
        key="layout",
        data={
            "tabs": [{"root": 0, "path": "src/orbita.mjs"}],
            "defaults": {"runtime": "local-edit"},
            "explorer": ["0:src"],
        },
    )
    d.start()
    d.wait("!!document.querySelector('.cm-focused')")
    d.key("\ue009", "w")
    d.wait("!!document.querySelector('.editor-home')")
    d.key("\ue009", "\ue008", "t")
    d.wait("!!document.querySelector('.cm-focused')")
    d.screen(985, 690)
    d.js("document.querySelector('.cm-content').focus()")
    d.key("\ue009", "\ue011")
    for _ in range(5):
        d.key("\ue008", "\ue014")
    d.key("\ue009", "i")
    d.wait("document.querySelector('.excerpt pre')?.innerText==='const'")
    d.wait("document.activeElement?.getAttribute('aria-label')==='Tarefa'")
    d.text(
        '.assistant textarea[aria-label="Tarefa"]',
        "Troque a declaração por uma variável mutável.",
    )
    d.screen(1440, 900)
    d.capture("trecho")
    d.button("Executar")
    d.button("Comparar trecho")
    d.wait("!!document.querySelector('.excerpt-compare')")
    d.text(".excerpt-compare textarea:not([readonly])", "let")
    d.capture("proposta")
    d.button("Substituir no editor")
    d.wait("!!document.querySelector('.file-tab .dirty')")
    d.wait("document.querySelector('.cm-content')?.innerText.startsWith('let ')")
    assert source.read_text() == original
    d.key("\ue009", "\ue008", "s")
    d.wait("!document.querySelector('.file-tab .dirty')")
    assert source.read_text() == "let" + original[5:]
    d.key("\ue009", "\ue00a", "l")
    d.wait("!document.querySelector('.assistant')")
    d.key("\ue009", "\ue00a", "l")
    d.wait("!!document.querySelector('.assistant .thread')")
    d.button("Comparar trecho")
    d.button("Substituir no editor")
    d.wait("document.querySelector('dialog [role=alert]')?.innerText.includes('mudou')")
    assert source.read_text() == "let" + original[5:]
    print(
        "OK seleção, proposta editável, confirmação, escrita explícita e rejeição de resposta antiga"
    )


if __name__ == "__main__":
    with (
        tempfile.TemporaryDirectory(prefix="ade-edits-") as data,
        testing(Path(data)) as driver,
    ):
        exercise(driver)
