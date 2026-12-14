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
    env["helper"] = [str(CLI)]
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
    text.write_text("const externa = 3\n")
    d.key("\ue009", "s")
    d.wait("!!document.querySelector('dialog[aria-label^=Conciliar]')")
    assert text.read_text() == "const externa = 3\n"
    assert file.read_text() == original
    d.capture("remote-conflict")
    print(
        "OK aba remota, Ctrl S, acompanhamento de alteração externa, colisão e preservação da pasta local"
    )


if __name__ == "__main__":
    with (
        tempfile.TemporaryDirectory(prefix="ade-remote-window-") as data,
        testing(Path(data)) as d,
    ):
        exercise(d, Path(data))
