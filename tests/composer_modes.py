"""Verify the five composer modes in Tauri with a loopback model and synthetic data."""

from unittest.mock import patch

from desktop import Path, cli, tempfile, testing
from models import AGENTS, endpoint, provider, tool

PROMPT = '.assistant textarea[aria-label="Tarefa"]'
MODE = '.assistant select[aria-label="Modo da tarefa"]'
MODEL = '.assistant select[aria-label="Modelo"]'
ACCESS = '.assistant select[aria-label="Acesso"]'
PREVIEW = "!!document.querySelector('dialog[open] .context-preview')"
CTRL = "\ue009"
ESC = "\ue00c"


def attach(d, path="docs/contrato.md"):
    d.button("Anexar")
    d.click(".sheet-options button:last-child")
    d.text("dialog input", path)
    d.click("dialog footer button:last-child")
    d.wait(f"!!document.querySelector('[aria-label=\"Remover anexo {path}\"]')")


def enter_model(d, model, confirm=True):
    d.button("Informar ID do modelo…")
    d.wait("!!document.querySelector('dialog[open] input')")
    d.text("dialog[open] input", model)
    d.button("Confirmar" if confirm else "Cancelar")


def exercise(d, server, requests):
    project = cli("sample")
    ws = project["id"]
    root = Path(project["roots"][0])
    config = cli("workspace", workspace=ws)["config"]
    config["providers"] = [{**provider(server), "models": ["atlas-leitura", "luna"]}]
    config["agents"] = [{**AGENTS[0], "tools": ["read", "search", "write", "command"]}]
    config["policy"]["commands"] = True
    config["profiles"] = [{
        "id": "verify", "name": "Verificação de exemplo", "checks": ["node --version"],
    }]
    cli("saveConfig", workspace=ws, config=config)
    cli("saveState", workspace=ws, key="layout", data={
        "assistant": True, "tabs": [{"root": 0, "path": "src/orbita.mjs"}],
        "active": "0:src/orbita.mjs",
    })
    cli("saveState", workspace=ws, key="flows", data=[{
        "id": "orbita", "name": "Validar Órbita", "version": 1, "timeout": 45,
        "steps": [{
            "id": "analisar", "name": "Ler contrato", "after": [],
            "condition": "success", "approval": False, "attempts": 1, "task": {
                "agent": "atlas", "prompt": "Confira o contrato.", "mode": "read",
            },
        }],
    }])
    d.start()
    d.screen(1280, 720)
    d.wait(f"!!document.querySelector('{PROMPT}') && !!document.querySelector('.cm-content')")
    assert d.js(f"return !document.querySelector('{MODE}').hasAttribute('title')")
    assert d.js("return document.querySelectorAll('.assistant .composer-submit button:disabled').length") == 1
    assert d.js("return document.querySelector('.assistant .send .sr-only').textContent === 'Executar' && "
                "!!document.querySelector('.assistant .send svg')")
    assert not d.js("return [...document.querySelectorAll('.assistant button')].some(b => b.textContent.trim() === 'Ver contexto')")
    assert d.js(f"return document.querySelector('.composer-editor').contains(document.querySelector('{MODEL}'))")
    assert d.js(f"return Math.abs(document.querySelector('{MODE}').getBoundingClientRect().top - "
                "document.querySelector('.assistant .composer-submit button').getBoundingClientRect().top) < 3")
    d.capture("inc020-compositor-unificado-vazio")
    question = "Como o Órbita valida a altitude?"
    d.text(PROMPT, question)
    assert d.js(f"return document.querySelector('{MODE}').value") == "ask"
    assert not d.js("return !!document.querySelector('.assistant .advanced-fields')")
    d.capture("inc011-after")
    d.button("Opções avançadas")
    d.text('.assistant select[aria-label="Agente"]', "atlas")
    d.text('.assistant select[aria-label="Perfil de engenharia"]', "verify")
    d.text(MODEL, "atlas-leitura")
    d.js(f"document.querySelector('{MODEL}').scrollIntoView({{block: 'center'}})")
    d.capture("inc020-seletor-modelo")
    enter_model(d, "descartado", confirm=False)
    assert d.js(f"return document.querySelector('{MODEL}').value") == "atlas-leitura"
    d.button("Opções avançadas")
    assert d.js(f"return document.querySelector('{MODEL}').value") == "atlas-leitura"
    attach(d)

    d.js(f"document.querySelector('{PROMPT}').focus()")
    d.key(CTRL, "\ue007")
    d.wait(PREVIEW)
    d.button("Revisar confiança do projeto")
    d.capture("inc011-trust")
    d.button("Cancelar autorização")
    assert not d.call("workspace", workspace=ws)["workspace"]["trusted"]
    assert not requests
    d.button("Revisar confiança do projeto")
    d.button("Autorizar projeto")
    d.wait("document.querySelector('dialog .primary:enabled') && " + PREVIEW)
    assert d.call("workspace", workspace=ws)["workspace"]["trusted"]
    assert not requests
    d.capture("inc011-after-preview")
    d.key(ESC)
    d.wait("!document.querySelector('dialog[open]')")
    assert d.js(f"return document.querySelector('{PROMPT}').value") == question
    assert d.js(f"return document.querySelector('{MODEL}').value") == "atlas-leitura"
    d.text(MODEL, "luna")
    assert d.js("return !!document.querySelector('[aria-label=\"Remover anexo docs/contrato.md\"]')")

    d.text(MODE, "plan")
    d.wait("document.querySelector('.assistant .composer-access')?.innerText === 'Somente leitura'")
    d.click('[aria-label="Remover anexo docs/contrato.md"]')
    d.capture("inc020-compositor-unificado-planejar")
    attach(d, "ausente.md")
    d.button("Ver contexto")
    d.wait("!!document.querySelector('dialog [role=alert]')")
    assert not d.js("return !!document.querySelector('dialog .primary:enabled')")
    d.button("Voltar")
    assert d.js(f"return document.querySelector('{PROMPT}').value") == question
    d.click('[aria-label="Remover anexo ausente.md"]')
    d.button("Ver contexto")
    d.wait(PREVIEW)
    assert "Modo Planejar." in d.js("return document.querySelector('dialog pre').textContent")
    assert "docs/contrato.md" not in d.js("return document.querySelector('dialog').textContent")
    d.button("Voltar")
    d.text(MODE, "review")
    d.button("Ver contexto")
    d.wait(PREVIEW)
    assert "Modo Revisar." in d.js("return document.querySelector('dialog pre').textContent")
    d.button("Voltar")
    d.text(MODE, "ask")
    attach(d)
    d.button("Executar")
    d.wait("!!document.querySelector('.assistant .thread .status.completed')")
    model, prompt, tools = requests[-1]
    assert model == "luna" and "Modo Perguntar." in prompt and "docs/contrato.md" in prompt
    assert not {"write_file", "run_command"} & tools

    d.key(CTRL, "l")
    d.wait(f"!!document.querySelector('{PROMPT}')")
    d.text(MODE, "plan")
    d.text(PROMPT, "Planeje a validação orbital.")
    d.button("Executar")
    d.wait("!!document.querySelector('.assistant .thread .status.completed')")
    assert "Modo Planejar." in requests[-1][1] and "docs/contrato.md" not in requests[-1][1]
    assert not {"write_file", "run_command"} & requests[-1][2]

    d.key(CTRL, "l")
    d.wait(f"!!document.querySelector('{PROMPT}')")
    d.text(MODE, "review")
    d.text(PROMPT, "Revise a validação orbital.")
    d.button("Executar")
    d.wait("!!document.querySelector('.assistant .thread .status.completed')")
    assert "Modo Revisar." in requests[-1][1]
    assert not {"write_file", "run_command"} & requests[-1][2]

    d.key(CTRL, "l")
    d.wait(f"!!document.querySelector('{PROMPT}')")
    d.text(MODE, "implement")
    d.text(PROMPT, "Adicione uma nota de validação.")
    d.button("Opções avançadas")
    d.text('.assistant select[aria-label="Perfil de engenharia"]', "")
    assert d.js(f"return document.querySelector('{ACCESS}').value") == "isolated"
    d.text(ACCESS, "direct")
    d.button("Executar")
    d.wait(PREVIEW)
    assert "Confirme o uso do checkout atual." in d.js("return document.querySelector('dialog').textContent")
    assert len(requests) == 3
    d.capture("inc011-direct")
    d.button("Voltar")
    d.text(MODE, "ask")
    d.text(MODE, "implement")
    assert d.js(f"return document.querySelector('{ACCESS}').value") == "isolated"
    d.text(ACCESS, "direct")
    enter_model(d, " atlas-implementacao ")
    assert d.js(f"return document.querySelector('{MODEL}').value") == "atlas-implementacao"
    assert d.js(f"return document.querySelector('{ACCESS}').value") == "isolated"
    d.button("Ver contexto")
    d.wait(PREVIEW)
    assert "Alterações em uma worktree ou cópia para revisão" in d.js("return document.querySelector('dialog').textContent")
    d.capture("inc011-isolated")
    d.button("Executar tarefa")
    d.wait("!!document.querySelector('.assistant .thread .status.completed')")
    assert requests[-1][0] == "atlas-implementacao" and "Modo Implementar." in requests[-1][1]
    assert "write_file" in requests[-1][2] and not (root / "validacao.txt").exists()

    d.key(CTRL, "l")
    d.wait(f"!!document.querySelector('{PROMPT}')")
    d.text(PROMPT, "Confira o fluxo orbital.")
    assert d.js(f"return !!document.querySelector('{MODE} option[value=flow]')")
    d.text(MODE, "flow")
    assert not d.js(f"return !!document.querySelector('{MODEL}')")
    d.js(f"document.querySelector('{PROMPT}').focus()")
    d.key(CTRL, "\ue007")
    d.wait("document.querySelector('dialog select')?.value === 'orbita'")
    d.button("Revisar execução")
    d.wait("document.querySelector('dialog h2')?.textContent === 'Confirmar execução do fluxo'")
    assert d.call("flowList", workspace=ws) == []
    d.capture("inc011-flow")
    d.button("Cancelar")
    assert d.js(f"return document.querySelector('{PROMPT}').value") == "Confira o fluxo orbital."

    d.js("document.querySelector('.cm-content').focus()")
    d.key(CTRL, "\ue011")
    d.key("\ue008", "\ue010")
    d.key(CTRL, "i")
    d.wait("!!document.querySelector('.excerpt pre') && document.activeElement?.matches('.assistant textarea')")
    assert d.js(f"return document.querySelector('{MODE}').disabled && document.querySelector('{MODE}').value === 'implement'")
    assert d.js("return document.querySelector('.assistant .task-input').innerText.includes('Somente leitura · sugestão no editor')")
    d.screen(980, 680)
    d.capture("inc011-excerpt")
    assert d.js("return document.querySelector('.assistant').scrollWidth <= document.querySelector('.assistant').clientWidth + 1")

    d.close()
    cli("saveState", workspace=ws, key="flows", data=[])
    cli("saveState", workspace=ws, key="layout", data={
        "assistant": True, "page": "editor", "tabs": [{"root": 0, "path": "src/orbita.mjs"}],
        "active": "0:src/orbita.mjs",
    })
    draft = "Confira o fluxo orbital."
    cli("saveState", workspace=ws, key="draft", data={
        "version": 1, "open": True, "task": {
            "prompt": draft, "intent": "flow", "mode": "read",
            "sources": [{"root": 0, "path": "docs/contrato.md"}],
        },
    })
    d.start()
    d.screen(1280, 720)
    d.wait(f"document.querySelector('{MODE}')?.value === 'ask' && "
           f"document.querySelector('{MODE}').getBoundingClientRect().right <= innerWidth && "
           "!!document.querySelector('.cm-content')")
    assert not d.js(f"return !!document.querySelector('{MODE} option[value=flow], .assistant .composer-flow-action')")
    assert d.js(f"return document.querySelector('{PROMPT}').value") == draft
    assert d.js("return !!document.querySelector('[aria-label=\"Remover anexo docs/contrato.md\"]')")
    d.capture("inc020-sem-fluxo")
    print("OK modos, prévia, autorização, modelo, contexto, cópia, fluxo, Ctrl+I e janela estreita")


if __name__ == "__main__":
    requests = []

    def answer(body):
        prompt = body["messages"][0]["content"]
        tools = {spec["function"]["name"] for spec in body.get("tools", [])}
        requests.append((body["model"], prompt, tools))
        if "Modo Implementar." in prompt and len(body["messages"]) == 1:
            return [tool("write_file", path="validacao.txt", content="Validação orbital")]
        return "Validação orbital concluída."

    with (
        tempfile.TemporaryDirectory(prefix="ade-inc011-") as data,
        testing(Path(data)) as driver,
        endpoint() as server,
        patch("models.Handler.answer", staticmethod(answer)),
    ):
        exercise(driver, server, requests)
