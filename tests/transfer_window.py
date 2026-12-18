"""Review a flow transfer and follow an archived origin in the native WebView."""

import sqlite3
import tempfile
import time
from pathlib import Path

from contract import flow_wait, transfer_fixture
from desktop import cli, testing


def exercise(driver, path):
    root = path / "project"
    root.mkdir()
    ws = cli("open", roots=[str(root)])["id"]
    cli("trust", workspace=ws, trusted=True)
    _, spec = transfer_fixture(cli, ws, root)
    cli("saveState", workspace=ws, key="flows", data=[spec])
    driver.start()
    driver.click('nav [title="Fluxos"]')
    driver.click(f'[data-flow="{spec["id"]}"]')
    driver.click(".config-scroll .flow-advanced summary")
    driver.wait("document.body.innerText.includes('Por padrão, nenhuma saída')")
    driver.button("Executar fluxo")
    driver.button("Confirmar e executar")
    driver.button("Revisar transferência")
    driver.wait("document.querySelector('.context-preview')?.innerText.includes('Documento revisável')")
    driver.wait("document.querySelector('.context-preview')?.innerText.includes('Resposta B')")
    driver.button("Aprovar e enviar")
    batch = driver.call("flowList", workspace=ws)[0]["id"]
    state = flow_wait(driver.call, ws, batch, "review", "completed")
    target = state["nodes"]["review"]["run"]
    origin = state["nodes"]["a"]["run"]
    origin_task = driver.call("run", id=origin)["taskId"]
    driver.call("sessionEdit", workspace=ws, id=origin, patch={"archived": True})
    driver.wait("document.querySelectorAll('.node-info .status.completed').length === 3")
    driver.click('[data-step="review"] > button')
    driver.button("Abrir conversa")
    driver.wait("document.querySelector('.run-lineage')?.innerText.includes('Documentos')")
    driver.wait(f"document.querySelector('.thread-head')?.innerText.includes({target[:8]!r})")
    driver.button(f"Entrada da etapa · first · {origin[:8]}")
    driver.wait(f"document.querySelector('.thread-head')?.innerText.includes({origin[:8]!r})")
    driver.wait(
        f"document.querySelector('.run-lineage')?.innerText.includes({('Etapa que recebeu esta tentativa · receiver · ' + target[:8])!r})"
    )
    archived = driver.call("sessions", workspace=ws, scope="archived")["sessions"]
    assert any(item["taskId"] == origin_task and item["archived"] for item in archived)
    driver.wait(
        "document.querySelector('.thread-head')?.innerText.includes('first')"
    )
    for _ in range(20):
        if (cli("workspace", workspace=ws)["layout"] or {}).get("selection") == origin:
            break
        time.sleep(0.05)
    else:
        raise AssertionError("Seleção não persistida")
    driver.close()
    # Put the archived origin outside the initial 150-run window.
    with sqlite3.connect(path / "state" / "ade.sqlite3") as db:
        for i in range(150):
            fixture = f"page-fixture-{i}"
            db.execute(
                """INSERT INTO runs (id,workspace,session,status,created,data,task_id)
                   SELECT ?,workspace,?,status,created+1,json_set(data,'$.id',?,'$.session',?,'$.taskId',?),?
                   FROM runs WHERE id=?""",
                (fixture, fixture, fixture, fixture, fixture, fixture, target),
            )
    assert origin not in {run["id"] for run in cli("runs", workspace=ws, limit=150)}
    driver.start()
    driver.click('nav [title="Execuções"]')
    driver.wait(f"document.querySelector('.thread-head')?.innerText.includes({origin[:8]!r})")
    print("OK janela: prévia, envio, origem arquivada e tentativa restaurada")


if __name__ == "__main__":
    with tempfile.TemporaryDirectory(prefix="ade-transfer-window-") as directory:
        path = Path(directory)
        with testing(path) as driver:
            exercise(driver, path)
