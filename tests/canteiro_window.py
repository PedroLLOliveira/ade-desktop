"""Exercise the shipped Canteiro template from the CLI and the native window."""

import json
import os
import sys
import tempfile
from pathlib import Path
from unittest.mock import patch

from contract import adapter, git
from desktop import cli, testing
from driver import Client
from flow_windows import until

TEMPLATE = ".ade/flows/canteiro.json"
OUTPUT = "tests/canteiro-altitude.test.mjs"


def fixture(call):
    workspace = call("sample")
    root = Path(workspace["roots"][0])
    ws = workspace["id"]
    cfg = json.loads((root / ".ade/config.json").read_text())
    cfg["policy"] = {"commands": True}
    cfg["adapters"].append({
        "id": "revisao-com-falha",
        "name": "Revisão com falha",
        "kind": "cli",
        "command": ["node", "-e", "process.exitCode = 4"],
    })
    call("saveConfig", workspace=ws, config=cfg)
    call("trust", workspace=ws, trusted=True)
    return ws, root


def state(call, ws, id, step, status):
    return until(
        lambda: (batch if (batch := call("flowState", workspace=ws, id=id))["nodes"][step]["state"] == status else None),
        f"{step} não chegou a {status}",
    )


def rejected(action, expected):
    try:
        action()
    except RuntimeError as error:
        assert expected in str(error), error
    else:
        raise AssertionError("Esperava recusa: " + expected)


def versioned_delivery(path):
    with Client(path) as c:
        root, ws = c.project, c.ws
        (root / "old.txt").write_text("remover")
        (root / "keep.txt").write_text("original")
        (root / "check.cjs").write_text("""
const assert = require('node:assert/strict');
const fs = require('node:fs');
assert(!fs.existsSync('old.txt'));
assert.equal(fs.readFileSync('keep.txt', 'utf8'), 'alterado');
assert.equal(fs.readFileSync('new.txt', 'utf8'), 'pronto');
console.log('Três mudanças conferidas');
""")
        git(root, "init", "-q")
        git(root, "add", ".")
        git(root, "commit", "-qm", "base")
        config = c.call("workspace", workspace=ws)["config"]
        config["policy"]["commands"] = True
        config["adapters"] = [
            adapter("writer", """
fs.unlinkSync('old.txt');
fs.writeFileSync('keep.txt','alterado');
fs.writeFileSync('new.txt', prompt.includes('corrigir') ? 'pronto' : 'incorreto');
console.log('entrega');
"""),
            adapter("reader", """
if (fs.readFileSync('new.txt','utf8') !== 'pronto') process.exit(9);
console.log('li a entrega');
"""),
        ]
        c.call("saveConfig", workspace=ws, config=config)
        spec = {
            "id": "entrega", "name": "Entrega verificável", "version": 3, "timeout": 120,
            "steps": [
                {"id": "write", "name": "Escrever", "after": [], "condition": "success",
                 "approval": False, "attempts": 1,
                 "task": {"runtime": "writer", "mode": "isolated", "prompt": "criar"}},
                {"id": "check", "name": "Verificar", "after": ["write"], "condition": "success",
                 "approval": False, "attempts": 1,
                 "verification": {"source": "write", "command": "node check.cjs"},
                 "task": {"runtime": "reader", "mode": "read", "prompt": "verificar"}},
            ],
        }

        def start(previous="", step=""):
            return c.call("flowStart", workspace=ws, id=previous, step=step, spec=spec)["id"]

        def selection(id, file):
            diff = c.call("diff", id=id, path=file)
            return {"id": id, "path": file, "version": diff["version"],
                    "hunks": [hunk["id"] for hunk in diff["hunks"]]}

        config["policy"]["denyFlowTransfers"] = True
        c.call("saveConfig", workspace=ws, config=config)
        rejected(start, "políticas que permitam")
        config["policy"]["denyFlowTransfers"] = False
        c.call("saveConfig", workspace=ws, config=config)
        first = start()
        attempt = allow_check(c, "Executar verificação da entrega")
        failed = state(c.call, ws, first, "check", "failed")
        producer = failed["nodes"]["write"]["run"]
        outcome = c.call("checks", id=attempt)["check"]
        assert outcome["delivery"]["state"] == "failed" and outcome["code"] != 0
        rejected(lambda: c.call("review", **selection(producer, "new.txt")), "obrigatória")

        spec["steps"][0]["task"]["prompt"] = "corrigir"
        fixed = start(first, "write")
        attempt = allow_check(c, "Executar verificação da entrega")
        verified = state(c.call, ws, fixed, "check", "completed")
        producer = verified["nodes"]["write"]["run"]
        run = c.call("run", id=producer)
        assert c.call("details", id=attempt)["result"].strip() == "li a entrega"
        outcome = c.call("checks", id=attempt)["check"]
        assert outcome["delivery"] == {
            "attempt": producer, "base": run["base"], "state": "passed",
            "version": run["deliveryVersion"], "evidence": [outcome["operation"]],
        }
        assert "Três mudanças conferidas" in outcome["stdout"]
        assert (root / "old.txt").exists() and not (root / "new.txt").exists()
        plan = selection(producer, "new.txt")
        token = c.call("review", **plan)["token"]
        rejected(lambda: c.call("apply", **plan, resolution="diferente", token=token), "versão verificada")
        changed = path / "state" / "runs" / producer / "work" / "keep.txt"
        changed.write_text("modificação externa")
        rejected(lambda: c.call("apply", **plan, token=token), "entrega mudou")
        changed.write_text("alterado")
        proof = path / "state" / "runs" / attempt / "checks.json"
        original_proof = proof.read_bytes()
        proof.unlink()
        rejected(lambda: c.call("apply", **plan, token=token), "Evidência")
        proof.write_bytes(original_proof)

        bad_base = start(fixed, "check")
        started = c.wait(lambda item: (
            item.get("event") == "event" and item["data"]["kind"] == "permission"
        ))
        run = started["data"]["id"]
        request = next(row["data"] for row in c.call("events", id=run) if row["kind"] == "permission")
        (root / "keep.txt").write_text("outra base")
        c.call("approve", id=request["id"], allow=True)
        state(c.call, ws, bad_base, "check", "failed")
        assert "Base incompatível" in c.call("checks", id=run)["check"]["stderr"]
        (root / "keep.txt").write_text("original")

        cancelled = start(bad_base, "check")
        started = c.wait(lambda item: (
            item.get("event") == "event" and item["data"]["kind"] == "permission"
        ))
        c.call("flowCancel", workspace=ws, id=cancelled)
        state(c.call, ws, cancelled, "check", "cancelled")
        assert c.call("checks", id=started["data"]["id"])["check"]["delivery"]["state"] == "cancelled"
        rejected(lambda: c.call("apply", **plan, token=token), "obrigatória")
        repeated = start(cancelled, "check")
        allow_check(c, "Executar verificação da entrega")
        done = state(c.call, ws, repeated, "check", "completed")
        assert done["nodes"]["write"]["run"] == producer
        rejected(lambda: c.call("apply", **plan, token=token), "Revise e aprove novamente")
        new_token = c.call("review", **plan)["token"]
        assert new_token != token

    with Client(path) as c:
        assert c.ws == ws
        c.call("apply", **plan, token=new_token)
        for file in ("keep.txt", "old.txt"):
            diff = c.call("diff", id=producer, path=file)
            selection = {"id": producer, "path": file, "version": diff["version"],
                         "hunks": [hunk["id"] for hunk in diff["hunks"]]}
            approved = c.call("review", **selection)
            c.call("apply", **selection, token=approved["token"])
        assert (root / "new.txt").read_text() == "pronto"
        assert (root / "keep.txt").read_text() == "alterado"
        assert not (root / "old.txt").exists()
        print("OK CLI: falha, correção, cancelamento, base incompatível, evidência ausente e aprovação por versão após reinício")


def allow_check(client, title):
    permission = client.wait(lambda item: (
        item.get("event") == "event" and item["data"]["kind"] == "permission"
    ))
    run = permission["data"]["id"]
    request = next(row["data"] for row in client.call("events", id=run) if row["kind"] == "permission")
    assert request["title"] == title, request
    client.call("approve", id=request["id"], allow=True)
    return run


def allow_window_check(driver):
    driver.wait("Array.from(document.querySelectorAll('.node-info .status')).some(b=>b.textContent.includes('Aguardando permissão'))")
    driver.js("Array.from(document.querySelectorAll('.node-info .status')).find(b=>b.textContent.includes('Aguardando permissão')).click()")
    driver.button("Permitir uma vez")
    driver.click('nav [title="Fluxos"]')


def cli_contract(path):
    with Client(path) as client:
        call = client.call
        ws, root = fixture(call)
        spec = json.loads((root / TEMPLATE).read_text())
        preview = call("flowPreview", workspace=ws, spec=spec)
        assert preview["pedreiro"]["mode"] == "isolated"
        assert preview["servente"]["sharing"] == {"pedreiro": ["patch", "checks"]}
        assert not any(stage["blocked"] for stage in preview.values())
        id = call("flowStart", workspace=ws, spec=spec)["id"]

        def send(step):
            batch = state(call, ws, id, step, "approval")
            transfer = call("flowTransferPreview", workspace=ws, id=id, step=step)
            call("flowApprove", workspace=ws, id=id, step=step, allow=True,
                 approval=batch["nodes"][step]["approvalId"], token=transfer["token"])
            return transfer

        assert "Plano: rejeitar altitude negativa" in send("pedreiro")["prompt"]
        run = allow_check(client, "Executar verificação do perfil")
        review = send("servente")
        assert OUTPUT in review["prompt"]
        verified = allow_check(client, "Executar verificação da entrega")
        done = state(call, ws, id, "servente", "completed")
        result = call("details", id=done["nodes"]["servente"]["run"])["result"]
        assert "Patch e verificação conferidos" in result
        assert call("checks", id=run)["check"]["code"] == 0
        outcome = call("checks", id=verified)["check"]
        assert outcome["delivery"]["attempt"] == run and outcome["delivery"]["state"] == "passed"
        assert not (root / OUTPUT).exists()
        config = call("workspace", workspace=ws)["config"]
        config["adapters"].extend([
            adapter("escrita-a", "fs.writeFileSync('conflito.txt','A')"),
            adapter("escrita-b", "fs.writeFileSync('conflito.txt','B')"),
        ])
        call("saveConfig", workspace=ws, config=config)
        sources = [
            call("start", workspace=ws, mode="isolated", prompt="Gerar entrega", runtime=runtime)["id"]
            for runtime in ("escrita-a", "escrita-b")
        ]
        assert all(client.terminal(source)["status"] == "completed" for source in sources)
        integrated = call("combine", workspace=ws, ids=sources)["runs"][0]
        assert integrated["status"] == "failed" and "Conflito" in integrated["error"]
        try:
            call("review", id=integrated["id"], path="conflito.txt", version="", hunks=[])
        except RuntimeError as error:
            assert "Resolva os conflitos" in str(error), error
        else:
            raise AssertionError("Integração com conflito abriu para aplicação")
        print("OK CLI: especificação do Órbita, plano, patch, teste e revisão")


def window(driver):
    ws, root = fixture(cli)
    driver.start()
    driver.click('nav [title="Fluxos"]')
    driver.wait("Array.from(document.querySelectorAll('button')).some(b=>b.textContent.trim()==='Clonar Canteiro de Obras')")
    driver.js("""
    const button = Array.from(document.querySelectorAll('button')).find(b=>b.textContent.trim()==='Clonar Canteiro de Obras');
    button.focus()
    """)
    driver.key("\ue007")
    driver.wait("document.querySelectorAll('.step-node').length === 3")
    driver.button("Ver plano")
    driver.wait("document.querySelector('dialog')?.innerText.includes('Grupo 3 · Servente')")
    driver.wait("document.querySelector('dialog')?.innerText.includes('Entrega em cópia isolada')")
    driver.key("\ue00c")
    driver.wait("!document.querySelector('dialog')")
    # Select by the role name so the test works with added controls in the sidebar.
    driver.js("""
    Array.from(document.querySelectorAll('.step-node > button'))
      .find(button=>button.innerText.includes('Servente')).click()
    """)
    driver.text('select[aria-label="Runtime da etapa"]', "revisao-com-falha")
    driver.js("""
    Array.from(document.querySelectorAll('button'))
      .find(button=>button.textContent.trim()==='Exportar JSON').focus()
    """)
    driver.key("\ue007")
    driver.wait("document.activeElement?.matches('dialog[open] input')")
    driver.key("\ue00c")
    driver.wait("!document.querySelector('dialog') && document.activeElement?.textContent.trim()==='Exportar JSON'")
    driver.key("\ue007")
    driver.wait("document.activeElement?.matches('dialog[open] input')")
    driver.text("dialog input", ".ade/fluxo-editado.json")
    driver.key("\ue007")
    exported = root / ".ade/fluxo-editado.json"
    until(exported.exists, "A exportação não foi gravada")
    spec = json.loads(exported.read_text())
    assert spec["id"].startswith("canteiro-") and spec["id"] != "canteiro-orbita"
    driver.button("Novo")
    driver.js("""
    const input = document.querySelector('input[type=file]');
    const data = new DataTransfer();
    data.items.add(new File([arguments[0]], 'fluxo.json', {type:'application/json'}));
    input.files = data.files;
    input.dispatchEvent(new Event('change', {bubbles:true}));
    """, json.dumps(spec))
    driver.wait("document.querySelectorAll('.step-node').length === 3")
    driver.button("Salvar")
    driver.button("Executar fluxo")
    driver.button("Revisar transferência")
    driver.button("Aprovar e enviar")
    allow_window_check(driver)
    driver.button("Revisar transferência")
    driver.button("Aprovar e enviar")
    allow_window_check(driver)
    batch = driver.call("flowList", workspace=ws)[0]
    failed = state(driver.call, ws, batch["id"], "servente", "failed")
    assert failed["spec"]["id"] == spec["id"]
    assert failed["spec"]["steps"][2]["after"] == ["pedreiro"]
    driver.close()
    driver.start()
    driver.click('nav [title="Fluxos"]')
    driver.wait("!!document.querySelector('.step-node .status.failed')")
    driver.button("Revisar entrega")
    driver.wait("document.body.innerText.includes('Verificação obrigatória da entrega não foi concluída')")
    driver.wait("document.querySelector('.diff-tools .primary')?.disabled")
    driver.click('nav [title="Fluxos"]')
    driver.js("""
    Array.from(document.querySelectorAll('.step-node > button'))
      .find(button=>button.innerText.includes('Servente')).click()
    """)
    driver.text('select[aria-label="Runtime da etapa"]', "canteiro-servente")
    selector = ".step-node:has(.status.failed) [title='Reexecutar etapa']"
    driver.click(selector)
    driver.button("Revisar transferência")
    driver.button("Aprovar e enviar")
    allow_window_check(driver)
    retry = driver.call("flowList", workspace=ws)[0]["id"]
    done = state(driver.call, ws, retry, "servente", "completed")
    for source in ("engenheiro", "pedreiro"):
        assert done["nodes"][source]["state"] == "reused"
        assert done["nodes"][source]["run"] == failed["nodes"][source]["run"]
    driver.button("Revisar entrega")
    driver.wait("document.querySelector('.checks')?.innerText.includes('node --test')")
    driver.wait("!!document.querySelector('.diff-row.plus')")
    driver.wait("document.body.innerText.includes('Verificações obrigatórias concluídas')")
    assert not (root / OUTPUT).exists()
    driver.button("Revisar aplicação (1)")
    driver.button("Aprovar e gravar")
    until(lambda: (root / OUTPUT).is_file(), "A entrega verificada não foi aplicada")
    print("OK janela: modelo pelo teclado, exportação, reimportação, retomada, troca de runtime e diff")


def mock_claude(path):
    executable = path / "claude"
    executable.write_text("""#!/usr/bin/env python3
import json
import subprocess
import sys

def emit(row):
    print(json.dumps(row), flush=True)

turns = int(sys.argv[sys.argv.index("--max-turns") + 1]) if "--max-turns" in sys.argv else None
request = json.loads(sys.stdin.readline())["message"]["content"][0]["text"]
emit({"type": "assistant", "message": {"content": [{"type": "text", "text": "Vou conferir o plano."}]}})
for i in range(20):
    emit({"type": "assistant", "message": {"content": [{"type": "tool_use", "name": "Read", "id": str(i), "input": {}}]}})
if turns == 12:
    emit({"type": "result", "subtype": "error_max_turns", "is_error": True})
elif turns is None:
    reply = subprocess.check_output(
        ["node", ".ade/canteiro.mjs", "pedreiro"], input=request, text=True
    )
    emit({"type": "result", "subtype": "success", "result": reply})
else:
    raise AssertionError(turns)
""")
    executable.chmod(0o700)


def chat_window(driver):
    ws, root = fixture(cli)
    spec = json.loads((root / TEMPLATE).read_text())
    spec["steps"][1]["task"]["runtime"] = "claude"
    spec["steps"][1]["turns"] = 12
    cli("saveState", workspace=ws, key="flows", data=[spec])
    driver.start()
    driver.click('nav [title="Execuções"]')
    driver.button("Nova tarefa")
    driver.screen(1440, 960)
    message = "Use o Canteiro de Obras para testar altitude negativa e zero."
    driver.text('textarea[aria-label="Tarefa"]', message)
    driver.button("Executar Canteiro")
    driver.wait("document.querySelector('.flow-chat .bubble.user')?.textContent.includes('altitude')")
    driver.button("Revisar transferência")
    driver.button("Aprovar e enviar")
    driver.wait("document.querySelector('.flow-chat')?.innerText.includes('limite de 12 turnos')")
    driver.wait("document.querySelector('[data-flow-step=pedreiro] details.flow-activity:not([open])')")
    assert not driver.js("return document.querySelector('.flow-chat').innerText.includes('Ferramenta · Read')")
    activity = '[data-flow-step=pedreiro] .flow-activity'
    driver.click(activity + ' > summary')
    driver.wait("document.querySelector('.flow-chat').innerText.includes('Ferramenta · Read')")
    driver.click(activity + ' .event-item > summary')
    driver.wait("!!document.querySelector('[data-flow-step=pedreiro] .event-item[open]')")
    driver.click(activity + ' > summary')
    failed = next(batch for batch in driver.call("flowList", workspace=ws) if batch["spec"].get("chatPrompt"))
    assert failed["nodes"]["servente"]["state"] == "skipped"
    driver.capture("canteiro-limite-turnos")
    driver.click('.flow-retry input[type="checkbox"]')
    driver.button("Reexecutar etapa")
    driver.button("Revisar transferência")
    driver.button("Aprovar e enviar")
    driver.button("Permitir uma vez")
    driver.button("Revisar transferência")
    driver.button("Aprovar e enviar")
    driver.button("Permitir uma vez")
    driver.wait("document.querySelectorAll('.flow-chat-step .status:is(.completed, .reused)').length === 3")

    batch = next(batch for batch in driver.call("flowList", workspace=ws) if batch["spec"].get("chatPrompt"))
    assert batch["spec"]["chatPrompt"] == message
    assert batch["spec"]["steps"][1]["turns"] == 0
    assert batch["nodes"]["engenheiro"]["state"] == "reused"
    assert batch["nodes"]["engenheiro"]["run"] == failed["nodes"]["engenheiro"]["run"]
    assert all("testar altitude negativa e zero" in step["task"]["prompt"] for step in batch["spec"]["steps"])
    assert not (root / OUTPUT).exists()
    driver.close()
    driver.start()
    driver.click('nav [title="Execuções"]')
    driver.wait("document.querySelectorAll('.flow-chat-step .status:is(.completed, .reused)').length === 3")
    driver.button("Voltar")
    driver.wait("!document.querySelector('.flow-chat')")
    driver.click('.run-list button[title="' + message + '"]')
    driver.wait("document.querySelectorAll('.flow-chat-step .status:is(.completed, .reused)').length === 3")
    driver.capture("canteiro-no-chat")
    driver.button("Revisar entrega")
    driver.wait("!!document.querySelector('dialog .diff-row.plus')")
    driver.wait("document.querySelector('dialog')?.innerText.includes('Verificações obrigatórias concluídas')")
    assert not (root / OUTPUT).exists()
    driver.capture("canteiro-no-chat-revisao")
    driver.button("Revisar aplicação (1)")
    driver.button("Aprovar e gravar")
    until(lambda: (root / OUTPUT).is_file(), "A entrega verificada não foi aplicada pelo chat")
    print("OK chat: pedido, transferências, permissões, retomada, diff e aprovação da entrega")


if __name__ == "__main__":
    with tempfile.TemporaryDirectory(prefix="ade-canteiro-cli-") as directory:
        cli_contract(Path(directory))
    with tempfile.TemporaryDirectory(prefix="ade-entrega-cli-") as directory:
        versioned_delivery(Path(directory))
    if "--cli-only" not in sys.argv:
        with tempfile.TemporaryDirectory(prefix="ade-canteiro-window-") as directory:
            with testing(Path(directory)) as driver:
                window(driver)

        with tempfile.TemporaryDirectory(prefix="ade-canteiro-chat-") as directory:
            path = Path(directory)
            mock_claude(path)
            with patch.dict(os.environ, {"PATH": str(path) + os.pathsep + os.environ["PATH"]}):
                with testing(path) as driver:
                    chat_window(driver)
