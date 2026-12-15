"""Exercise the shipped Canteiro template from the CLI and the native window."""

import json
import sys
import tempfile
from pathlib import Path

from contract import adapter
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
        permission = client.wait(lambda item: (
            item.get("event") == "event" and item["data"]["kind"] == "permission"
        ))
        run = permission["data"]["id"]
        request = next(row["data"] for row in call("events", id=run) if row["kind"] == "permission")
        call("approve", id=request["id"], allow=True)
        review = send("servente")
        assert OUTPUT in review["prompt"]
        done = state(call, ws, id, "servente", "completed")
        result = call("details", id=done["nodes"]["servente"]["run"])["result"]
        assert "Patch e verificação conferidos" in result
        assert call("checks", id=run)["check"]["code"] == 0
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
    driver.wait("Array.from(document.querySelectorAll('.node-info .status')).some(b=>b.textContent.includes('Aguardando permissão'))")
    driver.js("Array.from(document.querySelectorAll('.node-info .status')).find(b=>b.textContent.includes('Aguardando permissão')).click()")
    driver.button("Permitir uma vez")
    driver.click('nav [title="Fluxos"]')
    driver.button("Revisar transferência")
    driver.button("Aprovar e enviar")
    batch = driver.call("flowList", workspace=ws)[0]
    failed = state(driver.call, ws, batch["id"], "servente", "failed")
    assert failed["spec"]["id"] == spec["id"]
    assert failed["spec"]["steps"][2]["after"] == ["pedreiro"]
    driver.close()
    driver.start()
    driver.click('nav [title="Fluxos"]')
    driver.wait("!!document.querySelector('.step-node .status.failed')")
    driver.js("""
    Array.from(document.querySelectorAll('.step-node > button'))
      .find(button=>button.innerText.includes('Servente')).click()
    """)
    driver.text('select[aria-label="Runtime da etapa"]', "canteiro-servente")
    selector = ".step-node:has(.status.failed) [title='Reexecutar etapa']"
    driver.click(selector)
    driver.button("Revisar transferência")
    driver.button("Aprovar e enviar")
    retry = driver.call("flowList", workspace=ws)[0]["id"]
    done = state(driver.call, ws, retry, "servente", "completed")
    for source in ("engenheiro", "pedreiro"):
        assert done["nodes"][source]["state"] == "reused"
        assert done["nodes"][source]["run"] == failed["nodes"][source]["run"]
    driver.button("Revisar entrega")
    driver.wait("document.querySelector('.checks')?.innerText.includes('node --test')")
    driver.wait("!!document.querySelector('.diff-row.plus')")
    assert not (root / OUTPUT).exists()
    print("OK janela: modelo pelo teclado, exportação, reimportação, retomada, troca de runtime e diff")


if __name__ == "__main__":
    with tempfile.TemporaryDirectory(prefix="ade-canteiro-cli-") as directory:
        cli_contract(Path(directory))
    if "--cli-only" not in sys.argv:
        with tempfile.TemporaryDirectory(prefix="ade-canteiro-window-") as directory:
            with testing(Path(directory)) as driver:
                window(driver)
