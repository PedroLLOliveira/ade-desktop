"""Visit sessions in a native window and check exactly what the next agent receives."""

import time

from desktop import ROOT, Path, cli, json, tempfile, testing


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


def exercise_drafts(d, data):
    sample = cli("sample")
    ws_a = sample["id"]
    name_a = sample["name"]
    root_a = Path(sample["roots"][0])
    cfg = json.loads((root_a / ".ade/config.json").read_text())
    cfg["adapters"].append(
        {
            "kind": "cli",
            "id": "guia",
            "name": "Guia local",
            "command": [
                "node",
                "-e",
                "require('fs').readFileSync(0,'utf8'); console.log('Execução anterior registrada.')",
            ],
        }
    )
    cli("saveConfig", workspace=ws_a, config=cfg)
    cli("trust", workspace=ws_a, trusted=True)
    cli(
        "saveState",
        workspace=ws_a,
        key="layout",
        data={
            "tabs": [{"root": 0, "path": "src/orbita.mjs"}],
            "active": "0:src/orbita.mjs",
            "explorer": ["0:src"],
        },
    )
    prior = cli(
        "start",
        workspace=ws_a,
        mode="read",
        runtime="guia",
        prompt="Execução prévia para troca de tarefa",
    )
    assert prior["run"]["status"] == "completed", prior

    beta = data / "beta"
    beta.mkdir()
    (beta / "index.txt").write_text("projeto beta\n")
    ws_b = cli("open", roots=[str(beta)], name="Projeto Beta")["id"]
    cli("open", roots=[str(root_a)])

    def assert_draft_intact():
        if not d.js("return document.querySelector('.assistant .show-more').getAttribute('aria-expanded') === 'true'"):
            d.button("Opções avançadas")
        assert (
            d.js(
                "return document.querySelector('.assistant textarea[aria-label=\"Tarefa\"]').value"
            )
            == "Validar rascunho INC-002"
        )
        assert d.js(
            "return [...document.querySelectorAll('.assistant .attachments .chip')].some(c => c.textContent.includes('orbita.mjs'))"
        )
        assert (
            d.js(
                "return document.querySelector('.assistant select[aria-label=\"Agente\"]').value"
            )
            == "limites"
        )
        assert (
            d.js(
                "return document.querySelector('.assistant select[aria-label=\"Perfil de engenharia\"]').value"
            )
            == "contrato"
        )
        assert (
            d.js(
                "return document.querySelector('.assistant select[aria-label=\"Acesso\"]').value"
            )
            == "isolated"
        )

    d.start()
    d.screen(1280, 720)
    d.wait("!!document.querySelector('.assistant .task-input') && !!document.querySelector('.cm-content')")

    # 1. Escrever, anexar, selecionar opções, abrir prévia e voltar com Esc
    d.button("Opções avançadas")
    d.text('.assistant select[aria-label="Agente"]', "limites")
    d.text('.assistant select[aria-label="Perfil de engenharia"]', "contrato")
    d.text('.assistant select[aria-label="Modo da tarefa"]', "implement")
    d.text('.assistant textarea[aria-label="Tarefa"]', "Validar rascunho INC-002")
    d.button("Anexar")
    d.wait(
        "[...document.querySelectorAll('.sheet-options button')].some(b => b.textContent.includes('src/orbita.mjs'))"
    )
    d.js(
        "[...document.querySelectorAll('.sheet-options button')].find(b => b.textContent.includes('src/orbita.mjs')).click()"
    )
    d.button("Ver contexto")
    d.wait("!!document.querySelector('dialog[open] .context-preview')")
    d.key("\ue00c")
    d.wait("!document.querySelector('dialog[open]')")

    # 2. Pressionar Ctrl+L duas vezes, cancelar e conferir preservação integral
    d.key("\ue009", "l")
    d.wait("document.querySelector('dialog[open]')?.innerText.includes('Descartar rascunho atual')")
    d.key("\ue009", "l")
    assert d.js("return document.querySelectorAll('dialog[open]').length") == 1
    d.button("Manter rascunho")
    d.wait("!document.querySelector('dialog[open]')")
    assert_draft_intact()

    # 3. Descartar pelo botão +, repetir Ctrl+L no compositor vazio e recuperar integralmente
    d.click('.assistant [title="Nova tarefa"]')
    d.wait("!!document.querySelector('dialog[open]')")
    d.button("Descartar e nova tarefa")
    d.wait("!document.querySelector('dialog[open]') && !!document.querySelector('.draft-banner')")
    assert (
        d.js(
            "return document.querySelector('.assistant textarea[aria-label=\"Tarefa\"]').value"
        )
        == ""
    )
    assert d.js("return document.querySelectorAll('.assistant .attachments .chip').length") == 0
    d.key("\ue009", "l")
    assert d.js("return !!document.querySelector('.draft-banner')")
    d.button("Recuperar rascunho")
    d.wait("!document.querySelector('.draft-banner')")
    assert_draft_intact()

    # 4. Falha de envio preserva texto, anexos e seleções
    d.js(
        """
        const summary = [...document.querySelectorAll('.assistant details summary')]
          .find(el => el.textContent.includes('Exigir capacidades'));
        if (summary && !summary.parentElement.open) summary.click();
        """
    )
    d.wait("!!document.querySelector('.assistant .check-list input')")
    d.js(
        """
        const cb = [...document.querySelectorAll('.assistant .check-list label')]
          .find(l => l.textContent.includes('Sem rede')).querySelector('input');
        cb.click();
        """
    )
    d.button("Executar")
    d.wait("!!document.querySelector('.composer-error')")
    assert "Seu rascunho foi preservado." in d.js(
        "return document.querySelector('.composer-error').innerText"
    )
    assert_draft_intact()
    d.js(
        """
        const cb = [...document.querySelectorAll('.assistant .check-list label')]
          .find(l => l.textContent.includes('Sem rede')).querySelector('input');
        if (cb.checked) cb.click();
        """
    )

    # 5. Trocar de tarefa pelo histórico e voltar ao rascunho sem perder dados
    d.click('.assistant [title="Histórico de tarefas"]')
    d.wait("!!document.querySelector('.assistant .session-item .run-row')")
    d.click('.assistant .session-item .run-row')
    d.wait("!!document.querySelector('.assistant .thread textarea')")
    d.text('.assistant .thread textarea', "Comentário na tentativa")
    d.wait("!!document.querySelector('.assistant .has-draft')")
    d.click('.assistant .has-draft')
    d.wait("!!document.querySelector('.assistant .task-input')")
    assert_draft_intact()

    # 6. Privacidade de buffer não salvo: trecho em memória sobrevive a Ctrl+L cancelado e não vaza no SQLite
    d.js("document.querySelector('.cm-content').focus()")
    d.key("\ue009", "\ue011")
    d.type_keys("SEGREDO_BUFFER_NAO_SALVO ")
    d.wait("!!document.querySelector('.file-tab.selected .dirty')")
    d.key("\ue009", "\ue011")
    for _ in range(len("SEGREDO_BUFFER_NAO_SALVO")):
        d.key("\ue008", "\ue014")
    d.key("\ue009", "i")
    d.wait("document.querySelector('.excerpt pre')?.innerText.includes('SEGREDO_BUFFER_NAO_SALVO')")
    d.key("\ue009", "l")
    d.wait("!!document.querySelector('dialog[open]')")
    d.button("Manter rascunho")
    d.wait("!document.querySelector('dialog[open]')")
    assert "SEGREDO_BUFFER_NAO_SALVO" in d.js(
        "return document.querySelector('.excerpt pre').innerText"
    )
    saved_a = d.call("workspace", workspace=ws_a)["draft"]
    assert saved_a is not None
    assert "SEGREDO_BUFFER_NAO_SALVO" not in json.dumps(saved_a)
    assert "excerpt" not in json.dumps(saved_a)

    # Limpar trecho em memória e desfazer edição no buffer para reiniciar sem modal nativo de buffer sujo
    d.click('[title="Remover trecho"]')
    d.wait("!document.querySelector('.excerpt')")
    d.js("document.querySelector('.cm-content').focus()")
    for _ in range(30):
        if not d.js("return !!document.querySelector('.file-tab.selected .dirty')"):
            break
        d.key("\ue009", "z")
    d.wait("!document.querySelector('.file-tab.selected .dirty')")
    if not d.js("return document.querySelector('.assistant .show-more').getAttribute('aria-expanded') === 'true'"):
        d.button("Opções avançadas")
    d.text('.assistant select[aria-label="Acesso"]', "isolated")
    for _ in range(30):
        saved_check = d.call("workspace", workspace=ws_a)["draft"]
        if (
            saved_check
            and saved_check.get("task", {}).get("prompt") == "Validar rascunho INC-002"
            and saved_check.get("task", {}).get("mode") == "isolated"
        ):
            break
        time.sleep(0.1)
    saved_final = d.call("workspace", workspace=ws_a)["draft"]
    assert saved_final["task"]["prompt"] == "Validar rascunho INC-002", saved_final
    assert saved_final["task"]["mode"] == "isolated", saved_final

    # 7. Reinício preserva rascunho completo e não vaza buffer não salvo
    d.close()
    d.start()
    d.screen(1280, 720)
    d.wait(
        "document.querySelector('.assistant textarea[aria-label=\"Tarefa\"]')?.value === 'Validar rascunho INC-002'"
    )
    assert_draft_intact()
    assert not d.js("return !!document.querySelector('.excerpt')")

    # 8. Separação por projeto: Projeto Beta abre limpo e Alpha conserva seu rascunho
    d.click('.workspace-switch')
    d.wait("!!document.querySelector('.palette')")
    d.js(
        "[...document.querySelectorAll('.palette-list button')].find(b => b.textContent.includes('Projeto Beta')).click()"
    )
    d.wait("document.querySelector('.workspace-switch')?.innerText.includes('Projeto Beta')")
    d.wait("!!document.querySelector('.assistant .task-input')")
    assert (
        d.js(
            "return document.querySelector('.assistant textarea[aria-label=\"Tarefa\"]').value"
        )
        == ""
    )
    assert d.js("return document.querySelectorAll('.assistant .attachments .chip').length") == 0
    assert not d.js("return !!document.querySelector('.draft-banner')")
    d.button("Opções avançadas")
    assert (
        d.js(
            "return document.querySelector('.assistant select[aria-label=\"Agente\"]').value"
        )
        == ""
    )
    assert d.call("workspace", workspace=ws_b)["draft"] is None

    d.click('.workspace-switch')
    d.wait("!!document.querySelector('.palette')")
    d.js(
        "[...document.querySelectorAll('.palette-list button')].find(b => b.textContent.includes(arguments[0])).click()",
        name_a,
    )
    d.wait(
        f"document.querySelector('.workspace-switch')?.innerText.includes({json.dumps(name_a)})"
    )
    d.wait(
        "document.querySelector('.assistant textarea[aria-label=\"Tarefa\"]')?.value === 'Validar rascunho INC-002'"
    )
    assert_draft_intact()
    print(
        "OK proteção de rascunho, Ctrl+L, recuperação, falha de envio, privacidade, reinício e isolamento por projeto"
    )


if __name__ == "__main__":
    with (
        tempfile.TemporaryDirectory(prefix="ade-sessions-") as tmp,
        testing(Path(tmp)) as driver,
    ):
        exercise(driver)
    with (
        tempfile.TemporaryDirectory(prefix="ade-drafts-") as tmp,
        testing(Path(tmp)) as driver,
    ):
        exercise_drafts(driver, Path(tmp))
