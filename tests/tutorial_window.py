"""Run the Órbita guide from an empty Tauri profile, including refusal and recovery."""

import json
import shlex
import shutil
import subprocess
import tempfile
import time
from pathlib import Path

import desktop
from desktop import Driver, cli, testing

ENTER, ESC = "\ue007", "\ue00c"


def next_step(d, title):
    d.button("Avançar no roteiro")
    d.wait("document.querySelector('.orbita-guide [role=status]').textContent.includes(%s)" % json.dumps(title))


def preview(d):
    d.button("Ver contexto")
    d.wait("document.querySelector('.context-preview')?.innerText.includes('docs/contrato.md')")
    d.wait("document.querySelector('.preview-access')?.innerText.includes('cópia para revisão')")


def execute(d):
    d.button("Executar tarefa")
    allow_check(d)


def allow_check(d):
    d.wait("document.querySelector('.approval')?.innerText.includes('node --test')")
    d.wait("!!document.querySelector('.approval[role=group] [role=status]')?.innerText.trim()")
    assert d.js("""
        const box = document.querySelector('.approval')
        return box.querySelector('[role=status]').id === box.getAttribute('aria-labelledby')
    """)
    d.button("Permitir uma vez")
    d.wait("!document.querySelector('.approval')")


def wait_run(ws, count):
    for _ in range(40):
        runs = cli("runs", workspace=ws)
        if len(runs) == count and runs[0]["status"] == "completed":
            return runs[0]
        if len(runs) == count and runs[0]["status"] in ("blocked", "failed", "cancelled"):
            raise AssertionError(runs[0])
        time.sleep(0.15)
    raise AssertionError(runs)


def prepare(d, node_calls):
    d.start()
    d.screen(1280, 720)
    d.wait("!!document.querySelector('.example-link')")
    assert cli("bootstrap")["recent"] == []
    for label in ("Abrir projeto existente", "Experimentar o ADE sem chave", "Configurar minha IA", "Pular introdução"):
        assert label in d.js("return document.body.innerText")
    d.capture("inc017-welcome-1280")
    d.focus(".example-link")
    d.key(ENTER)
    d.wait("document.querySelector('.cm-content')?.innerText.includes('periodoOrbital')")
    d.wait("document.querySelector('.orbita-guide [role=status]')?.textContent.includes('Conhecer o editor')")
    ws = cli("bootstrap")["active"]
    state = cli("workspace", workspace=ws)
    root = Path(state["workspace"]["roots"][0])
    destination = root / "tests/limites.test.mjs"
    assert not state["workspace"]["trusted"]
    assert [agent["id"] for agent in state["config"]["agents"]] == ["limites"]
    assert [flow["id"] for flow in state["flows"]] == ["canteiro-orbita"]
    assert not cli("runs", workspace=ws)
    assert not destination.exists() and not node_calls.exists()
    next_step(d, "Executar uma tarefa local")

    d.button("Preparar tarefa local")
    d.screen(1000, 680)
    d.wait("document.querySelector('.assistant textarea[aria-label=\"Tarefa\"]')?.value.includes('altitude negativa')")
    assert d.js("return document.documentElement.scrollWidth <= window.innerWidth")
    for composing, code in [(True, 13), (False, 229)]:
        assert d.js("""
            return document.querySelector('.assistant textarea[aria-label="Tarefa"]').dispatchEvent(
                new KeyboardEvent('keydown', {key: 'Enter', ctrlKey: true, isComposing: arguments[0],
                    keyCode: arguments[1], bubbles: true, cancelable: true}))
        """, composing, code)
    assert d.js("return !document.querySelector('dialog[open]')")
    preview(d)
    d.button("Revisar confiança do projeto")
    d.button("Cancelar autorização")
    assert not cli("workspace", workspace=ws)["workspace"]["trusted"]
    assert d.js("return document.querySelector('dialog footer button.primary').disabled")
    assert not cli("runs", workspace=ws) and not node_calls.exists()
    d.capture("inc017-restricted-1000")
    d.key(ESC)
    for _ in range(30):
        state = cli("workspace", workspace=ws)
        if state["layout"].get("orbitaStep") == 1 and state["draft"]:
            break
        time.sleep(0.1)
    else:
        raise AssertionError("Roteiro ou rascunho não foram persistidos")
    return ws, root


def complete(d, ws, root, node_calls):
    destination = root / "tests/limites.test.mjs"
    d.start()
    d.screen(1280, 720)
    d.wait("document.querySelector('.orbita-guide [role=status]')?.textContent.includes('Executar uma tarefa local')")
    d.wait("document.querySelector('.assistant textarea[aria-label=\"Tarefa\"]')?.value.includes('altitude negativa')")
    preview(d)
    d.button("Revisar confiança do projeto")
    d.button("Autorizar projeto")
    d.wait("!document.querySelector('dialog footer button.primary')?.disabled")
    assert not cli("runs", workspace=ws) and not node_calls.exists()
    execute(d)
    first = wait_run(ws, 1)
    assert first["profile"] == "contrato" and first["mode"] == "isolated" and first["environment"] == "local"
    assert not destination.exists()

    next_step(d, "Acompanhar o agente")
    d.button("Abrir execução")
    d.wait("document.body.innerText.includes('Criei testes para altitude negativa e zero')")
    d.capture("inc017-execution-1280")
    next_step(d, "Pedir ajuste")
    d.button("Pedir ajuste")
    d.wait("document.querySelector('dialog')?.innerText.includes('Você pode preparar uma nova tentativa')")
    d.text("dialog textarea", "Inclua um teste para altitude infinita")
    d.button("Preparar nova tentativa")
    d.button("Voltar ao editor")
    preview(d)
    execute(d)
    adjusted = wait_run(ws, 2)
    assert adjusted["proposalFrom"] == first["id"] and not destination.exists()

    next_step(d, "Revisar alterações")
    d.button("Abrir proposta")
    d.wait("document.querySelector('.diff-scroll')?.innerText.includes('altitude infinita')")
    d.text('select[aria-label="Comparar com"]', first["id"])
    d.wait("document.querySelector('.review-compare-bar')?.innerText.includes('somente leitura')")
    d.button("Voltar à base original")
    next_step(d, "Comentar uma linha")
    d.click('.diff-line-btn[data-side="new"][data-line="1"]')
    d.button("Comentar seleção")
    d.text("dialog[open] textarea", "Cubra altitude NaN")
    d.button("Confirmar")
    d.wait("!!document.querySelector('.inline-comment-row .comment-card')")
    d.click('.inline-comment-row input[type="checkbox"]')
    d.button("Finalizar revisão (1)")
    d.wait("document.querySelector('dialog[open]')?.innerText.includes('Cubra altitude NaN')")
    d.button("Confirmar e enviar ajustes")
    allow_check(d)
    corrected = wait_run(ws, 3)
    assert corrected["proposalFrom"] == adjusted["id"] and not destination.exists()

    next_step(d, "Aprovar a implementação")
    d.button("Abrir proposta")
    d.wait("document.querySelector('.diff-scroll')?.innerText.includes('altitude NaN')")
    d.wait("document.querySelector('.checks pre')?.innerText.includes('altitude NaN')")
    d.text(".checks input", "node --version")
    d.button("Verificar")
    d.wait("document.querySelector('.checks summary.positive')?.innerText.includes('node --version')")
    d.button("Anterior")
    d.wait("document.querySelector('.checks pre')?.innerText.includes('altitude NaN')")
    d.button("Próxima")
    d.wait("document.querySelector('.checks summary.positive')?.innerText.includes('node --version')")
    d.capture("inc017-review-1280")
    d.click(".diff-tools .primary")
    d.button("Aprovar e gravar")
    d.wait("!document.querySelector('dialog[open]')")
    assert destination.is_file() and "RangeError" in destination.read_text()

    next_step(d, "Executar os testes")
    d.button("Abrir terminal do Órbita")
    d.wait("!!document.querySelector('.xterm-rows')?.innerText.trim()")
    d.focus(".xterm-helper-textarea")
    d.type_keys("node --test")
    d.key(ENTER)
    d.wait("document.querySelector('.xterm-rows')?.innerText.replace(/\\s+/g, ' ').includes('pass 6')")
    d.button("Concluir roteiro")
    d.wait("document.querySelector('.orbita-guide [role=status]').textContent === 'Roteiro concluído'")
    assert node_calls.is_file()
    result = subprocess.run(["node", "--test"], cwd=root, check=True, capture_output=True, text=True)
    assert "pass 6" in result.stdout, result.stdout
    d.capture("inc017-complete-1280")


def missing_node(d, missing_bin):
    d.start()
    d.button("Pular introdução")
    d.wait("!document.querySelector('.welcome-hero')")
    d.click(".example-link")
    d.wait("!!document.querySelector('.orbita-guide')")
    next_step(d, "Executar uma tarefa local")
    d.wait("document.querySelector('.orbita-guide [role=alert]')?.innerText.includes('Node.js não foi encontrado')")
    d.button("Verificar Node.js novamente")
    d.wait("[...document.querySelectorAll('.orbita-guide button')].some(b=>b.textContent==='Preparar tarefa local' && b.disabled)")
    assert not cli("runs", workspace=cli("bootstrap")["active"])
    d.capture("inc017-node-missing")
    (missing_bin / "node").symlink_to(shutil.which("node"))
    d.button("Verificar Node.js novamente")
    d.wait("[...document.querySelectorAll('.orbita-guide button')].some(b=>b.textContent==='Preparar tarefa local' && !b.disabled)")


def existing_project(d):
    # Preserve an older configuration until the user reviews the optional import.
    ws = cli("sample")["id"]
    state = cli("workspace", workspace=ws)
    config = state["config"]
    config["adapters"][0]["command"] = ["node", ".ade/demo.mjs"]
    cli("saveConfig", workspace=ws, config=config)
    cli("saveState", workspace=ws, key="layout", data={"orbitaStep": 1})
    d.start()
    d.button("Importar e revisar roteiro")
    d.wait("document.querySelector('dialog .config-review')?.innerText.includes('node .ade/tutorial.mjs')")
    assert d.js("return document.querySelector('dialog footer .primary').disabled")
    d.button("Cancelar")
    assert cli("workspace", workspace=ws)["config"]["adapters"][0]["command"] == ["node", ".ade/demo.mjs"]
    d.button("Importar e revisar roteiro")
    d.wait("!!document.querySelector('dialog .config-review input[type=checkbox]:enabled')")
    d.capture("inc017-import-1280")
    d.click("dialog .config-review input[type=checkbox]")
    d.button("Importar configuração")
    d.wait("!document.querySelector('dialog')")
    assert cli("workspace", workspace=ws)["config"]["adapters"][0]["command"] == ["node", ".ade/tutorial.mjs"]
    assert not cli("runs", workspace=ws)


def exercise_tutorial(driver_class=Driver, after_completion=None):
    with tempfile.TemporaryDirectory(prefix="ade-guide-") as data:
        root = Path(data)
        bin_dir = root / "bin"
        bin_dir.mkdir()
        node_shim = bin_dir / "node"
        node_calls = root / "node-calls"
        node_shim.write_text(
            "#!/bin/sh\nprintf 'node\\n' >> " + shlex.quote(str(node_calls))
            + "\nexec " + shlex.quote(shutil.which("node")) + ' "$@"\n'
        )
        node_shim.chmod(0o700)
        app = desktop.APP
        launcher = root / "ade-test"
        launcher.write_text(
            f'#!/bin/sh\nSHELL=/bin/sh PS1="Órbita $ " PATH={shlex.quote(str(bin_dir))}:"$PATH" exec {shlex.quote(str(app))}\n'
        )
        launcher.chmod(0o700)
        desktop.APP = launcher
        profile = root / "profile"
        profile.mkdir()
        with testing(profile, driver_class) as driver:
            ws, project = prepare(driver, node_calls)
        with testing(profile, driver_class) as driver:
            complete(driver, ws, project, node_calls)
            if after_completion:
                after_completion(driver)
        previous = root / "previous"
        previous.mkdir()
        with testing(previous, driver_class) as driver:
            existing_project(driver)
        missing_bin = root / "missing-bin"
        missing_bin.mkdir()
        # The desktop launcher otherwise adds Node installations found under the user's home.
        launcher.write_text(
            f"#!/bin/sh\nexec /usr/bin/env -u HOME PATH={shlex.quote(str(missing_bin))} {shlex.quote(str(app))}\n"
        )
        no_node = root / "no-node"
        no_node.mkdir()
        with testing(no_node, driver_class) as driver:
            missing_node(driver, missing_bin)
        print("OK oito etapas, retomada, confiança explícita, teste local e recuperação sem Node.js")


if __name__ == "__main__":
    exercise_tutorial()
