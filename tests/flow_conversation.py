"""Carry the Órbita conversation through flow, adjustment, review and application."""

import json
import subprocess
import threading
import time
from unittest.mock import patch

from desktop import Path, cli, tempfile, testing
from models import AGENTS, endpoint, provider, tool

PROPOSAL = "src/limite.mjs"
FIRST = "export function limite(valor) {\n  return valor >= 0;\n}\n"
CORRECTED = "export function validarAltitude(valor) {\n  return Number.isFinite(valor) && valor >= 0;\n}\n"


def exercise(d, server, received, implement_turns, release, tmp):
    workspace = cli("sample")
    ws = workspace["id"]
    root = Path(workspace["roots"][0])
    (root / "nota-privada.md").write_text("PRIVADA241")
    cli("trust", workspace=ws, trusted=True)
    cfg = cli("workspace", workspace=ws)["config"]
    cfg["providers"] = [provider(server)]
    cfg["agents"] = [{**a} for a in AGENTS] + [{**AGENTS[1], "id": "plan", "model": "plan"}]
    cfg["agents"][1].update(model="implement", tools=["read", "write"])
    cli("saveConfig", workspace=ws, config=cfg)
    spec = {
        "id": "orbita",
        "name": "Validação orbital",
        "version": 1,
        "timeout": 45,
        "steps": [
            {
                "id": agent,
                "name": name,
                "after": ["atlas"] if i else [],
                "condition": "success",
                "approval": bool(i),
                "attempts": 1,
                "task": {
                    "agent": agent,
                    "prompt": name,
                    "mode": "isolated" if i else "read",
                    "handoff": "answer",
                },
            }
            for i, (agent, name) in enumerate(
                [("atlas", "Analisar altitude"), ("luna", "Implementar validação")]
            )
        ],
    }
    cli("saveState", workspace=ws, key="flows", data=[spec])
    d.start()
    d.screen(1280, 720)
    d.click('nav [title="Execuções"]')
    d.button("Criar tarefa")
    d.text('select[aria-label="Modo da tarefa"]', "flow")
    d.button("Executar fluxo")
    assert d.js("return document.querySelector('dialog select').value") == "orbita"
    d.key("\ue00c")
    d.wait("!document.querySelector('dialog')")
    assert not received and d.call("flowList", workspace=ws) == []

    d.text('select[aria-label="Modo da tarefa"]', "plan")
    d.button("Opções avançadas")
    d.text('select[aria-label="Agente"]', "plan")
    d.text('textarea[aria-label="Tarefa"]', "Planeje e proponha um fluxo para validar a altitude.")
    d.button("Anexar")
    d.button("Outro arquivo…")
    d.text("dialog input", "nota-privada.md")
    d.button("Confirmar")
    d.button("Ver contexto")
    d.wait("document.querySelector('.context-preview')?.innerText.includes('nota-privada.md')")
    d.button("Executar tarefa")
    d.wait("document.body.innerText.includes('Revisar sugestão · Validação orbital')")
    (source,) = d.call("runs", workspace=ws)
    source_id = source["id"]
    d.wait(f"!!document.querySelector('[data-task=\"{source_id}\"]')")
    d.click(f'[data-task="{source_id}"] .run-row')
    d.wait("document.body.innerText.includes('Revisar sugestão · Validação orbital')")
    assert "ADE_FLOW" in received[0][1] and '"id":"orbita"' in received[0][1]
    assert "PRIVADA241" in received[0][1]  # originally attached to the source conversation
    assert d.call("flowList", workspace=ws) == []
    d.js("Array.from(document.querySelectorAll('.thread button')).find(b => b.offsetWidth && b.textContent.includes('Revisar sugestão')).focus()")
    assert d.js("return document.activeElement.textContent.includes('Revisar sugestão')")
    d.key(" ")
    d.wait("document.querySelector('dialog select')?.value === 'orbita'")
    d.click("dialog fieldset label:first-of-type input")
    # Explicitly include and exclude the note again before the preview.
    d.click("dialog fieldset label:last-of-type input")
    d.click("dialog fieldset label:last-of-type input")
    d.button("Revisar execução")
    d.wait("document.querySelector('dialog h2')?.textContent === 'Confirmar execução do fluxo'")
    assert d.js("return document.querySelector('dialog pre').textContent").count("ORBITA731") == 1
    assert "PRIVADA241" not in d.js("return document.querySelector('dialog').textContent")
    d.click("dialog details:first-of-type summary")
    d.capture("inc019-contexto-1280")
    d.click("dialog details:first-of-type summary")
    d.screen(1000, 680)
    assert d.js(
        """return [...document.querySelectorAll('dialog footer button')].every(b => {
          const r = b.getBoundingClientRect(); return r.left >= 0 && r.right <= innerWidth && r.bottom <= innerHeight
        })"""
    )
    d.capture("inc019-contexto-1000")
    d.key("\ue00c")
    d.wait("!document.querySelector('dialog')")
    assert d.js("return document.activeElement.textContent.includes('Revisar sugestão')")
    assert len(received) == 1
    assert d.call("pending") == 0
    assert d.call("flowList", workspace=ws) == []

    context = {"runs": [source_id], "sources": [], "instruction": ""}
    params = {"workspace": ws, "specId": "orbita", "sourceRun": source_id, "taskId": source_id, "context": context}
    preview = d.call("flowPreview", **params)
    try:
        d.call("flowStart", **{**params, "context": {"instruction": "Mudei o conteúdo"}}, token=preview["token"])
        raise AssertionError("token aceito com contexto alterado")
    except RuntimeError as e:
        assert "mudou" in str(e)
    assert d.call("flowList", workspace=ws) == []

    d.button("Revisar sugestão · Validação orbital")
    d.click("dialog fieldset label:first-of-type input")
    d.button("Revisar execução")
    d.button("Confirmar e executar")
    d.wait("!!document.querySelector('.node-info .approval')")
    assert len(received) == 2
    d.capture("inc019-aprovacao-etapa")
    d.button("Aprovar")
    d.click('[data-step="luna"] > button')
    d.click('button[aria-label="Pedir ajuste em Implementar validação"]')
    d.wait("document.querySelector('dialog')?.innerText.includes('O ajuste entra no próximo turno')")
    d.text("dialog textarea", "AJUSTE951 Aceitar altitude zero")
    d.button("Enviar ajuste")
    d.wait("document.querySelector('dialog')?.innerText.includes('Aguardando envio')")
    release.set()
    d.wait("document.querySelector('dialog')?.innerText.includes('Entregue ao runtime · turno 2')")
    d.capture("inc019-ajuste-entregue")
    d.button("Fechar")
    d.wait("document.querySelectorAll('.node-info .completed').length === 2")
    assert len(received) == 5
    assert received[1][0] == "atlas" and received[1][1].count("ORBITA731") == 1
    assert received[2][0] == "implement" and received[2][1].count("PLANO841") == 1
    assert "AJUSTE951" not in json.dumps(implement_turns[0])
    assert json.dumps(implement_turns[1]).count("AJUSTE951") == 1
    assert all(json.dumps(turn).count("AJUSTE951") <= 1 for turn in implement_turns)
    assert all("PRIVADA241" not in query for _, query in received[1:])
    assert not (root / PROPOSAL).exists()

    batch, = d.call("flowList", workspace=ws)
    task = d.call("task", workspace=ws, id=source_id)
    assert batch["sourceRun"] == source_id and batch["taskId"] == source_id
    assert task["latestFlowId"] == batch["id"]
    assert set(batch["nodes"]["luna"]["runs"]) == {task["latestIsolatedRunId"]}
    assert len(task["runs"]) == 3 and all(r["taskId"] == source_id for r in task["runs"])
    d.click('[data-step="luna"] > button')
    d.click('[title="Revisar alterações da etapa"]')
    d.wait("document.body.innerText.includes('limite.mjs')")
    d.button("Voltar à tarefa")
    d.wait("!!document.querySelector('.flow-board')")
    d.button("Voltar à tarefa")
    d.wait("!!document.querySelector('[title=\"Ver fluxo da tarefa\"]')")
    d.close()
    d.start()
    d.click('nav [title="Execuções"]')
    d.click(f'[data-task="{source_id}"] .run-row')
    d.click('[title="Ver fluxo da tarefa"]')
    d.wait(f"document.querySelector('select[aria-label=\"Tentativa do fluxo\"]')?.value === '{batch['id']}'")
    d.capture("inc019-reaberto")

    d.screen(1280, 720)
    d.click('[data-step="luna"] > button')
    d.click('[title="Revisar alterações da etapa"]')
    original_run = task["latestIsolatedRunId"]
    review_and_apply(d, ws, source_id, original_run, root, implement_turns)

    d.click('nav [title="Execuções"]')
    d.button("Nova tarefa")
    d.wait("!!document.querySelector('textarea[aria-label=Tarefa]')")
    d.text('textarea[aria-label="Tarefa"]', "Novo pedido RASCUNHO561")
    d.text('select[aria-label="Modo da tarefa"]', "flow")
    d.capture("inc019-rascunho")
    d.button("Executar fluxo")
    d.button("Revisar execução")
    d.button("Confirmar e executar")
    d.wait("!!document.querySelector('.node-info .approval')")
    new_batch, = [row for row in d.call("flowList", workspace=ws) if row["id"] != batch["id"]]
    assert new_batch["taskId"] == new_batch["id"] and "sourceRun" not in new_batch
    assert received[-1][0] == "atlas" and "RASCUNHO561" in received[-1][1]
    d.button("Cancelar fluxo")
    d.wait("!!document.querySelector('.node-info .cancelled')")

    foreign = tmp / "outro-projeto"
    foreign.mkdir()
    other = d.call("open", roots=[str(foreign)])["id"]
    d.call("saveState", workspace=other, key="flows", data=[spec])
    for invalid in [
        {**params, "workspace": other},
        {**params, "workspace": other, "sourceRun": ""},
        {**params, "taskId": "tarefa-invalida"},
    ]:
        try:
            d.call("flowPreview", **invalid)
            raise AssertionError("contexto aceito para tarefa ou projeto incorreto")
        except RuntimeError:
            pass
    assert d.call("flowList", workspace=other) == []
    print("OK ciclo Órbita: ORBITA731, PLANO841, AJUSTE951, REV621 e REV622, isolamento e quatro casos de altitude")


def review_and_apply(d, ws, task_id, original_run, root, implement_turns):
    destination = root / PROPOSAL
    assert not destination.exists()
    d.wait("!!document.querySelector('.diff-scroll code .code-token-keyword')")
    original = d.call("diff", id=original_run, path=PROPOSAL)
    assert original["after"] == FIRST
    for line, comment in [
        (1, "REV621 Renomeie a função para validarAltitude."),
        (2, "REV622 Rejeite NaN e infinito e preserve altitude zero."),
        (None, "NOTA_PRIVADA Não compartilhar esta nota de revisão."),
    ]:
        if line is not None:
            d.click(f'.diff-line-btn[data-side="new"][data-line="{line}"]')
            d.button("Comentar seleção")
        else:
            d.click('button[aria-label="Mais opções do arquivo"]')
            d.button("Comentar arquivo")
        d.text("dialog textarea", comment)
        d.text('dialog select[aria-label="Destino do comentário"]', "private" if line is None else "batch")
        d.button("Confirmar")
        d.wait("!document.querySelector('dialog[open]')")
    note = next(c for c in d.call("reviewComments", id=original_run) if c["visibility"] == "private")
    proposal = d.call("proposalCheck", id=original_run, workspace=ws)
    try:
        d.call("compose", workspace=ws, agent="luna", mode="isolated",
               proposalFrom=original_run, proposalVersion=proposal["version"],
               reviewComments=[note["id"]], prompt="Ajustar")
        raise AssertionError("O núcleo deixou incluir nota privada")
    except RuntimeError as exc:
        assert "Notas privadas" in str(exc)
    d.wait("Array.from(document.querySelectorAll('.comment-card')).some(card => card.innerText.includes('REV621'))")
    d.js("""
        Array.from(document.querySelectorAll('.comment-card'))
          .find(card => card.innerText.includes('REV621'))
          .querySelector('input[type="checkbox"]').click()
    """)
    d.capture("inc019-comentarios")
    assert d.js("return document.querySelectorAll('.diff-tools .primary').length") == 1
    assert "Revisar aplicação" not in d.js("return document.querySelector('.diff-tools').innerText")
    d.click('button[aria-label="Mais opções do arquivo"]')
    d.wait("document.querySelector('.review-options:popover-open')?.innerText.includes('Revisar aplicação')")
    d.key("\ue00c")
    d.button("Finalizar revisão (2)")
    d.wait("document.querySelector('dialog')?.textContent.includes('REV622')")
    preview = d.js("return document.querySelector('dialog').innerText")
    assert "REV621" in preview and "NOTA_PRIVADA" not in preview
    d.capture("inc019-previa-correcao")
    d.key("\ue00c")
    d.wait("!document.querySelector('dialog')")
    assert len(implement_turns) == 3 and not destination.exists()
    d.button("Finalizar revisão (2)")
    d.button("Confirmar e enviar ajustes")
    deadline = time.monotonic() + 10
    corrected = None
    while time.monotonic() < deadline:
        task = d.call("task", workspace=ws, id=task_id)
        corrected = next((r for r in task["runs"] if r.get("proposalFrom") == original_run), None)
        if corrected and corrected["status"] in ("completed", "failed", "cancelled", "interrupted", "blocked"):
            break
        time.sleep(0.05)
    assert corrected and corrected["taskId"] == task_id and corrected["status"] == "completed", corrected
    d.wait("!!document.querySelector('.thread .status.completed')")
    assert not destination.exists()
    assert len(implement_turns) == 6
    prompt = implement_turns[3][0]["content"]
    assert prompt.count("REV621") == prompt.count("REV622") == 1
    assert "NOTA_PRIVADA" not in json.dumps(implement_turns[3:])
    comments = d.call("reviewComments", id=original_run)
    assert [(c["delivery"], c["resolution"]) for c in comments if c["line"]] == [("sent", "open")] * 2
    note = next(c for c in comments if c["scope"] == "file")
    assert note["delivery"] == "pending" and note["visibility"] == "private"

    d.click('[title="Abrir revisão da tarefa"]')
    d.wait("document.querySelector('.diff-scroll')?.innerText.includes('validarAltitude')")
    assert d.call("diff", id=corrected["id"], path=PROPOSAL)["after"] == CORRECTED
    assert d.call("diff", id=original_run, path=PROPOSAL)["version"] == original["version"]
    d.text('select[aria-label="Comparar com"]', original_run)
    d.wait("document.querySelector('.review-compare-bar')?.innerText.includes('somente leitura')")
    d.wait("document.querySelector('.diff-scroll')?.innerText.includes('validarAltitude')")
    d.capture("inc019-comparacao")
    d.button("Voltar à base original")
    d.wait("document.querySelector('select[aria-label=\"Comparar com\"]')?.value === ''")
    d.wait("document.querySelector('.diff-scroll')?.innerText.includes('Number.isFinite')")
    d.button("Revisar aplicação (1)")
    d.wait("!!document.querySelector('dialog[open] .versions')")
    assert not destination.exists()
    d.capture("inc019-confirmar-gravacao")
    d.button("Aprovar e gravar")
    d.wait("!document.querySelector('dialog[open]')")
    assert destination.read_text() == CORRECTED
    subprocess.run(
        ["node", "--input-type=module", "-e", """
            import assert from 'node:assert/strict';
            import { validarAltitude } from './src/limite.mjs';
            assert.deepEqual([0, -1, NaN, Infinity].map(validarAltitude), [true, false, false, false]);
        """],
        cwd=root,
        check=True,
    )


if __name__ == "__main__":
    received = []
    implement_turns = []
    release = threading.Event()

    def response(body):
        query = body["messages"][0]["content"]
        model = body["model"]
        received.append((model, query))
        if model == "plan":
            return "Planejamento aprovado ORBITA731.\nADE_FLOW: orbita"
        if model == "atlas":
            return "Plano de implementação PLANO841."
        messages = body["messages"]
        implement_turns.append(messages)
        history = [json.loads(m["content"]) for m in messages if m["role"] == "tool"]
        if "<comentarios_revisao " in query:
            if not history:
                return [tool("read_file", path=PROPOSAL)]
            if len(history) == 1:
                assert history[0]["content"] == FIRST
                return [tool("write_file", path=PROPOSAL, content=CORRECTED, hash=history[0]["hash"])]
            return "Correção pronta para revisão."
        if len(implement_turns) == 1:
            assert release.wait(30), "A janela não enviou o ajuste durante a etapa"
            return "Aguardando concluir a implementação."
        if not history:
            return [tool("write_file", path=PROPOSAL, content=FIRST)]
        return "Validação pronta para revisão."

    with (
        patch("models.Handler.answer", staticmethod(response)),
        endpoint() as server,
        tempfile.TemporaryDirectory(prefix="ade-inc019-") as tmp,
        testing(Path(tmp)) as driver,
    ):
        try:
            exercise(driver, server, received, implement_turns, release, Path(tmp))
        finally:
            release.set()
