"""Edit through the native WebView using a separate environment directory."""

from desktop import CLI, Path, cli, tempfile, testing
from sdk import example


def exercise(d, base):
    ws = cli("sample")
    local = Path(ws["roots"][0])
    file = local / "src/orbita.mjs"
    original = file.read_text()
    remote = base / "remote"
    (remote / "src").mkdir(parents=True)
    text = remote / "src/orbita.mjs"
    text.write_text("const distancia = 1\n")
    env = example(remote)
    offline = base / "offline"
    launcher = base / "helper.py"
    launcher.write_text(
        "import os, pathlib, sys\n"
        "if pathlib.Path(sys.argv[1]).exists(): sys.exit('Conexão interrompida')\n"
        "os.execv(sys.argv[2], [sys.argv[2], 'helper'])\n"
    )
    env["helper"] = ["python3", str(launcher), str(offline), str(CLI), "helper"]
    cfg = cli("workspace", workspace=ws["id"])["config"]
    cfg["environments"].append(env)
    cli("saveConfig", workspace=ws["id"], config=cfg)
    cli("trust", workspace=ws["id"], trusted=True)
    cli(
        "saveState",
        workspace=ws["id"],
        key="layout",
        data={"environment": "other", "tabs": [{"root": 0, "path": "src/orbita.mjs"}]},
    )
    d.start()
    d.wait(
        "document.querySelector('.cm-content')?.innerText.includes('periodoOrbital')"
    )
    d.click(".remote-open")
    d.click(".remote-list button")
    d.wait(
        "document.querySelector('.remote-list button')?.innerText.includes('orbita.mjs')"
    )
    d.click(".remote-list button")
    d.wait("document.querySelector('.cm-content')?.innerText.includes('distancia')")
    d.wait("document.querySelectorAll('.file-tab').length===2")
    d.js("document.querySelector('.cm-content').focus()")
    d.key("\ue011")
    d.type_keys("//teste ")
    d.key("\ue009", "s")
    d.wait("!document.querySelector('.file-tab .dirty')")
    assert text.read_text().startswith("//teste "), text.read_text()
    assert file.read_text() == original
    text.write_text("const externa = 2\n")
    d.wait("document.querySelector('.cm-content').innerText.includes('externa')", 12)
    d.capture("remote-file")
    d.js("document.querySelector('.cm-content').focus()")
    d.key("\ue011")
    d.type_keys("//local ")
    offline.touch()
    d.wait(
        "document.querySelector('[role=status].remote-notice')?.innerText.includes('edição preservada')",
        12,
    )
    text.write_text("const externa = 3\n")
    d.key("\ue009", "s")
    assert text.read_text() == "const externa = 3\n"
    assert "//local " in d.js("return document.querySelector('.cm-content').innerText")
    offline.unlink()
    d.button("Reconectar ambiente")
    d.wait("!document.querySelector('.remote-notice[role=status]')")
    destination = d.wait("document.querySelector('.remote-destination')?.innerText")
    assert "Pasta à parte" in destination and str(text) in destination, destination
    d.js("document.querySelector('.cm-content').focus()")
    d.key("\ue009", "s")
    d.wait("!!document.querySelector('dialog[aria-label^=Conciliar]')")
    assert text.read_text() == "const externa = 3\n"
    assert file.read_text() == original
    d.capture("remote-conflict")
    d.button("Cancelar")
    d.wait("!document.querySelector('dialog[aria-label^=Conciliar]')")
    assert text.read_text() == "const externa = 3\n" and file.read_text() == original
    d.js("document.querySelector('.cm-content').focus()")
    d.key("\ue009", "s")
    d.wait("!!document.querySelector('dialog[aria-label^=Conciliar]')")
    d.text("dialog textarea", "//local const externa = 3\n")
    d.button("Voltar ao editor com o resultado")
    d.js("document.querySelector('.cm-content').focus()")
    d.key("\ue009", "s")
    d.wait("!document.querySelector('.file-tab .dirty')")
    assert text.read_text() == "//local const externa = 3\n"
    d.wait("!!document.querySelector('.file-tab.selected')")
    d.wait("document.querySelector('.cm-content')?.innerText.includes('//local')")
    # The saved layout restores the remote reference even while the helper is down.
    d.wait("!!document.querySelector('.file-tab[title=\"src/orbita.mjs\"]')")
    layout = d.call("workspace", workspace=ws["id"])["layout"]
    assert any(source.get("remote") == "other" for source in layout["tabs"]), layout
    d.close()
    offline.touch()
    d.start()
    d.wait("!!document.querySelector('.remote-notice[role=status]')")
    assert not d.js("return !!document.querySelector('.cm-content')")
    offline.unlink()
    d.button("Reconectar ambiente")
    d.wait("document.querySelector('.cm-content')?.innerText.includes('//local')")
    assert str(text) in d.js(
        "return document.querySelector('.remote-destination').innerText"
    )
    assert file.read_text() == original
    d.click('nav [title="Execuções"]')
    d.button("Nova tarefa")
    d.text('textarea[aria-label="Tarefa"]', "Compare os dois arquivos sem alterá-los.")
    for origin in ("Local", "Remoto"):
        d.button("Anexar")
        d.wait(
            f"[...document.querySelectorAll('.sheet-options button')].some(b => b.textContent.includes('{origin}'))"
        )
        d.js(
            """
            [...document.querySelectorAll('.sheet-options button')]
              .find(b => b.textContent.includes(arguments[0])).click()
            """,
            origin,
        )
    d.button("Ver contexto")
    d.wait("!!document.querySelector('.context-preview .text-preview')")
    preview = d.js("return document.querySelector('.context-preview').innerText")
    assert "Local · raiz 1" in preview and "Remoto · Pasta à parte" in preview, preview
    assert "periodoOrbital" in preview and "//local const externa = 3" in preview
    assert (
        d.js("return document.querySelectorAll('.context-preview code[title]').length")
        >= 2
    )
    assert file.read_text() == original and text.read_text().startswith("//local")
    print(
        "OK aba remota, Ctrl S, acompanhamento de alteração externa, desconexão, conflito, reabertura e preservação da pasta local"
    )


if __name__ == "__main__":
    with (
        tempfile.TemporaryDirectory(prefix="ade-remote-window-") as data,
        testing(Path(data)) as d,
    ):
        exercise(d, Path(data))
