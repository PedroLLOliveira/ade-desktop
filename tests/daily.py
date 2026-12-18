import tempfile
import time
from pathlib import Path

from desktop import cli, testing


def setup():
    w = cli("sample")
    ws = w["id"]
    root = Path(w["roots"][0])
    cli("trust", workspace=ws, trusted=True)
    cfg = cli("workspace", workspace=ws)["config"]
    cfg["adapters"] = [
        {
            "kind": "cli",
            "id": "demo",
            "name": "Executor local",
            "command": [
                "sh",
                "-c",
                "cat >/dev/null; sed -i 's/Aurora/Alvorada/' src/orbita.mjs; printf 'Revisão concluída.\\n'",
            ],
        }
    ]
    cfg["agents"] = [{"id": "a", "name": "Revisor", "runtime": "demo"}]
    cli("saveConfig", workspace=ws, config=cfg)
    cli(
        "saveState",
        workspace=ws,
        key="layout",
        data={
            "tabs": [{"root": 0, "path": "src/orbita.mjs"}],
            "explorer": ["0:src", "0:docs"],
            "defaults": {"runtime": "demo", "agent": "a"},
        },
    )
    return root, ws


def daily(driver):
    root, ws = setup()
    path = root / "src/orbita.mjs"
    driver.start()
    driver.wait("!!document.querySelector('.cm-content')")
    driver.screen(1000, 680)
    driver.capture("compact")
    driver.screen(1440, 900)
    driver.js("document.querySelector('.cm-content').focus()")
    driver.type_keys("// edit")
    driver.key("\ue007")
    driver.wait("document.querySelector('.cm-content').innerText.includes('// edit')")
    driver.key("\ue009", "s")
    driver.wait("document.querySelector('.dirty')===null")
    assert path.read_text().startswith("// edit"), path.read_text()[:100]
    driver.click('button[title="Abrir terminal"]')
    driver.wait("!!document.querySelector('.xterm-helper-textarea')")
    time.sleep(0.8)
    driver.js("document.querySelector('.xterm-helper-textarea').focus()")
    driver.type_keys("node --test")
    driver.key("\ue007")
    time.sleep(1)
    driver.capture("terminal")
    driver.click('button[title="Ocultar painel"]')
    driver.text('select[aria-label="Modo da tarefa"]', "implement")
    driver.text(
        'textarea[aria-label="Tarefa"]',
        "Renomeie o satélite Aurora para Alvorada e confira os testes.",
    )
    driver.button("Ver contexto")
    driver.wait("!!document.querySelector('.context-preview')")
    driver.capture("context")
    driver.button("Voltar")
    driver.click("button.send")
    driver.wait("!!document.querySelector('.thread .status.completed')")
    driver.capture("thread")
    driver.button("Revisar")
    driver.wait("!!document.querySelector('.diff-row.plus')")
    driver.capture("review")
    driver.text(".checks input", "node --test")
    driver.button("Verificar")
    driver.wait("!!document.querySelector('.checks summary.positive')")
    driver.click(".diff-tools .primary")
    driver.wait("!!document.querySelector('.versions')")
    driver.wait(
        "Array.from(document.querySelectorAll('.versions pre')).every(el=>{const y=el.querySelector('mark').getBoundingClientRect().y;const r=el.getBoundingClientRect();return y>=r.y&&y<r.bottom})"
    )
    driver.capture("apply")
    driver.button("Aprovar e gravar")
    driver.wait("!document.querySelector('.versions')")
    assert "Alvorada" in path.read_text()
    driver.click('nav [title="Explorador"]')
    driver.wait("document.querySelector('.cm-content').innerText.includes('Alvorada')")
    driver.click('nav [title="Agentes"]')
    driver.wait("!!document.querySelector('.config-edit')")
    driver.capture("agent-form")
    driver.button("JSON")
    driver.wait("!!document.querySelector('.raw-area textarea')")
    assert "Executor" not in driver.js(
        "return document.querySelector('.raw-area textarea').value"
    )
    driver.click('nav [title="Buscar no projeto"]')
    driver.text(".search-box input", "Alvorada")
    driver.wait("!!document.querySelector('.search-result')")
    driver.click(".search-result")
    driver.wait("!!document.querySelector('.cm-focused')")
    driver.capture("search")
    assert driver.call("runs", workspace=ws)[0]["status"] == "completed"
    driver.close()
    time.sleep(0.3)
    driver.start()
    driver.wait("document.querySelector('.cm-content')?.innerText.includes('Alvorada')")
    assert driver.call("runs", workspace=ws)[0]["status"] == "completed"
    print("OK edição, gravação, execução, verificação, aplicação, busca e restauração")


if __name__ == "__main__":
    with (
        tempfile.TemporaryDirectory(prefix="ade-daily-") as tmp,
        testing(Path(tmp)) as d,
    ):
        try:
            daily(d)
        except Exception:
            if d.session:
                d.capture("daily-error")
                print(d.js("return document.body.innerText")[-1400:])
            raise
