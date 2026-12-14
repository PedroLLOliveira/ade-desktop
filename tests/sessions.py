"""Visit sessions in a native window and check exactly what the next agent receives."""

from desktop import ROOT, Path, cli, tempfile, testing


def exercise(d):
    ws = cli("sample")["id"]
    cli("trust", workspace=ws, trusted=True)
    cfg = cli("workspace", workspace=ws)["config"]
    cfg["policy"]["concurrency"] = 2
    cfg["adapters"] = [
        {
            "kind": "cli",
            "id": "guia",
            "name": "Guia local",
            "command": [
                "node",
                "-e",
                "require('fs').readFileSync(0,'utf8'); console.log('Marte tem duas luas, Fobos e Deimos.')",
            ],
        },
        {
            "kind": "acp",
            "id": "acp",
            "name": "Leitor",
            "command": ["node", str(ROOT / "tests/fixtures/acp.mjs")],
        },
    ]
    cli("saveConfig", workspace=ws, config=cfg)

    def start(prompt, **extra):
        result = cli(
            "start", workspace=ws, mode="read", runtime="guia", prompt=prompt, **extra
        )
        assert result["run"]["status"] == "completed", result
        return result["run"]

    first = start("Identifique os satélites de Marte.")
    second = start(
        "Quais são as luas do planeta?", previous=first["id"], handoff="answer"
    )
    third = start("Revise a órbita da Terra.")
    assert first["session"] == second["session"] != third["session"]
    context = cli("details", id=second["id"])["input"]["composed"]
    assert first["prompt"] not in context and "Fobos" in context
    assert (
        cli("sessions", workspace=ws, limit=1, offset=1)["sessions"][0]["run"]["id"]
        == second["id"]
    )
    d.start()
    d.click('nav [title="Execuções"]')
    d.wait("document.querySelectorAll('.session-item').length===2")
    base = f'.session-item[data-session="{first["session"]}"]'
    d.click(base + ' [title="Renomear conversa"]')
    d.wait("!!document.querySelector('dialog input')")
    d.text("dialog input", "Missão a Marte")
    d.button("Confirmar")
    d.wait(
        "document.querySelector('.session-results')?.innerText.includes('Missão a Marte')"
    )
    d.click(base + ' [title="Fixar conversa"]')
    d.wait("document.querySelector('.session-item b')?.innerText==='Missão a Marte'")
    d.click(base + " > .run-row")
    d.wait(
        "document.querySelector('.conversation .user')?.innerText.includes('Quais são')"
    )
    d.text(".thread textarea", "Compare os diâmetros.")
    d.click(base + " .attempt-toggle")
    d.wait("document.querySelectorAll('.attempt-list .run-row').length===2")
    d.click(".attempt-list .run-row:last-child")
    d.wait(
        "document.querySelector('.conversation .user')?.innerText.includes('Identifique')"
    )
    assert d.js("return document.querySelector('.thread textarea').value") == ""
    d.click(base + " > .run-row")
    d.wait(
        "document.querySelector('.thread textarea')?.value==='Compare os diâmetros.'"
    )
    d.capture("conversas")
    d.button("Transferir")
    d.wait("!!document.querySelector('select[aria-label=\"Dados transferidos\"]')")
    d.text('textarea[aria-label="Tarefa"]', "Resuma em uma linha.")
    for mode in ("full", "resultAndChecks", "answer"):
        d.text('select[aria-label="Dados transferidos"]', mode)
        d.button("Ver contexto")
        preview = d.wait("document.querySelector('dialog .text-preview')?.innerText")
        assert "Fobos" in preview and (second["prompt"] in preview) == (
            mode == "full"
        ), preview
        assert ("Verificações:" in preview) == (mode != "answer"), preview
        d.button("Voltar")
        d.wait("!document.querySelector('dialog')")
    d.text('input[aria-label="Buscar conversas"]', "SATÉLITES")
    d.wait("document.querySelectorAll('.session-item').length===1")
    d.click(base + " > .run-row")
    d.wait(
        "document.querySelector('.conversation .user')?.innerText.includes('Identifique')"
    )
    d.click(base + ' [title="Arquivar conversa"]')
    d.wait("!document.querySelector('.session-item')")
    d.close()
    d.start()
    d.click('nav [title="Execuções"]')
    d.wait("document.querySelector('.session-item b')?.innerText.includes('Terra')")
    scope = 'select[aria-label="Filtrar conversas"]'
    d.text(scope, "archived")
    d.click(base + ' [title="Restaurar conversa"]')
    d.wait("!document.querySelector('.session-item')")
    d.text(scope, "pinned")
    d.wait("document.querySelector('.session-item b')?.innerText==='Missão a Marte'")
    d.click(base + ' [title="Desafixar conversa"]')
    d.wait("!document.querySelector('.session-item')")
    d.text(scope, "waiting")
    d.button("Nova tarefa")
    d.wait("!!document.querySelector('textarea[aria-label=\"Tarefa\"]')")
    d.text('textarea[aria-label="Tarefa"]', "Tarefa em elaboração")
    for i in range(2):
        d.call(
            "start",
            workspace=ws,
            mode="read",
            runtime="acp",
            model="example",
            prompt=f"Consulta {i}",
        )
    d.wait(
        "document.querySelector('.page-title .pending-button')?.innerText.includes('2 autorizações')"
    )
    d.wait("document.querySelectorAll('.session-item').length===2")
    assert (
        d.js("return document.querySelector('textarea[aria-label=\"Tarefa\"]').value")
        == "Tarefa em elaboração"
    )
    for i in range(2):
        d.click(".page-title .pending-button")
        d.wait("!!document.querySelector('.conversation .approval')")
        d.wait(
            f"document.querySelector('.conversation .user')?.innerText==='Consulta {i}'"
        )
        d.button("Permitir uma vez")
        d.wait("!!document.querySelector('.conversation .completed')")
    d.wait(
        "!document.querySelector('.pending-button')&&!document.querySelector('.session-item')"
    )
    print(
        "OK conversas, pesquisa, histórico, rascunho, transferência, arquivamento, persistência e duas permissões ACP"
    )


if __name__ == "__main__":
    with (
        tempfile.TemporaryDirectory(prefix="ade-sessions-") as tmp,
        testing(Path(tmp)) as driver,
    ):
        exercise(driver)
