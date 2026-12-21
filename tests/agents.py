"""The UI must create both agents, preview a skill and execute an approval graph."""

from desktop import Path, cli, json, tempfile, testing
from models import AGENTS, endpoint, provider


def exercise(d, server):
    ws = cli("sample")["id"]
    cli("trust", workspace=ws, trusted=True)
    cfg = cli("workspace", workspace=ws)["config"]
    cfg["agents"] = []
    cfg["providers"] = [provider(server)]
    cli("saveConfig", workspace=ws, config=cfg)
    d.start()
    d.click('nav [title="Agentes"]')
    for i, agent in enumerate(AGENTS):
        if not i:
            d.button("Criar agente")
        else:
            d.click('[title="Novo agente"]')
        d.button("JSON")
        d.text(".raw-area textarea", json.dumps(agent))
        d.button("Formulário")
        d.wait(
            f"document.querySelector('.config-edit select[aria-label=\"Runtime do agente\"]')?.value==='builtin' && document.querySelector('input[list=\"cfg-models\"]')?.value==='{agent['id']}'"
        )
        assert len(d.call("workspace", workspace=ws)["config"]["agents"]) == i
        if i == 0:
            d.button("Localizar skills")
            d.click(".found-skills button")
            d.wait("!!document.querySelector('.source-line')")
            d.button("JSON")
            d.wait(
                "document.querySelector('.raw-area textarea')?.value.includes('SKILL.md')"
            )
            d.click('nav [title="Explorador"]')
            d.click('nav [title="Agentes"]')
            d.wait(
                "document.querySelector('.raw-area textarea')?.value.includes('SKILL.md')"
            )
            d.button("Formulário")
            d.wait("!!document.querySelector('.source-line')")
        d.button("Salvar")
        d.wait("!document.querySelector('.edit-head .warning')")
    saved = d.call("workspace", workspace=ws)["config"]["agents"]
    assert {a["model"] for a in saved} == {"atlas", "luna"}
    d.capture("configured-agents")
    d.click('nav [title="Fluxos"]')
    d.button("Novo fluxo")
    d.button("Criar rascunho")
    d.wait("!!document.querySelector('.flow-sidebar')")
    steps = []
    for i, agent in enumerate(AGENTS):
        steps.append(
            {
                "id": agent["id"],
                "name": agent["name"],
                "after": ["atlas"] if i else [],
                "approval": bool(i),
                "attempts": 1,
                "condition": "success",
                "task": {
                    "agent": agent["id"],
                    "prompt": "Qual é o quarto planeta?",
                    "environment": "local",
                    "mode": "read",
                    "root": 0,
                },
            }
        )
    spec = {
        "version": 1,
        "id": "flow",
        "name": "Pesquisa dos planetas",
        "timeout": 45,
        "steps": steps,
    }
    d.button("JSON")
    d.text("dialog textarea", json.dumps(spec))
    d.button("Validar e salvar")
    d.wait("!document.querySelector('dialog')")
    d.button("Executar fluxo")
    d.button("Confirmar e executar")
    d.wait("!!document.querySelector('.node-info .approval')")
    d.capture("graph-approval")
    d.button("Aprovar")
    d.wait("document.querySelectorAll('.node-info .completed').length===2")
    d.click('[title="Reexecutar etapa"]')
    d.wait("!!document.querySelector('.node-info .reused')")
    d.capture("graph-reuse")
    assert server.requests == ["atlas", "luna", "atlas"], server.requests
    print(
        "OK formulário e JSON, rascunho, skill, modelos, aprovação e reexecução seletiva"
    )


if __name__ == "__main__":
    with (
        endpoint() as server,
        tempfile.TemporaryDirectory(prefix="ade-agents-") as tmp,
        testing(Path(tmp)) as driver,
    ):
        exercise(driver, server)
