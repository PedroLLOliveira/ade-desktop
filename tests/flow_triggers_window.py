"""Manage triggers before any event, refresh CLI changes and preserve active flows on revoke."""

import subprocess
import time

from desktop import Path, cli, tempfile, testing
from contract import adapter


def exercise(d):
    ws = cli("sample")["id"]
    cli("trust", workspace=ws, trusted=True)
    config = cli("workspace", workspace=ws)["config"]
    config["adapters"] = [adapter("fixture", "console.log('evento local')")]
    cli("saveConfig", workspace=ws, config=config)
    cli("saveState", workspace=ws, key="layout", data={"page": "flows"})
    spec = {
        "id": "ci", "name": "Verificação local", "version": 3, "timeout": 30,
        "steps": [{
            "id": "test", "name": "Conferir", "after": [], "condition": "success",
            "approval": True, "attempts": 1,
            "task": {"runtime": "fixture", "mode": "read", "prompt": "Confira a entrega."},
        }],
    }
    d.start()
    d.button("Gatilhos")
    d.wait("document.querySelector('dialog [role=status]')?.textContent.includes('Nenhum gatilho')")
    d.key("\ue00c")
    cli("flowTriggerSave", workspace=ws, trigger={"id": "ci", "source": "ci:teste", "spec": spec})
    assert cli("flowList", workspace=ws) == []
    d.button("Gatilhos")
    d.wait("document.querySelector('[data-trigger=ci]')?.textContent.includes('Habilitado')")
    assert "ci:teste" in d.js("return document.querySelector('[data-trigger=ci]').textContent")
    d.click('[data-trigger=ci] summary')
    assert "Confira a entrega." in d.js("return document.querySelector('[data-trigger=ci] pre').innerText")
    d.button("Revogar gatilho ci")
    d.wait("document.querySelector('[data-trigger=ci]')?.textContent.includes('Revogado')")
    assert not cli("flowTriggerList", workspace=ws)[0]["enabled"]
    try:
        cli("flowTrigger", workspace=ws, id="ci", event="recusado")
        raise AssertionError("Revoked trigger accepted a new event")
    except subprocess.CalledProcessError:
        pass
    assert cli("flowList", workspace=ws) == []
    d.key("\ue00c")
    d.call("flowTriggerSave", workspace=ws, trigger={"id": "ci", "source": "ci:atualizado", "spec": spec})
    batch = d.call("flowTrigger", workspace=ws, id="ci", event="aguardando")
    for _ in range(100):
        if d.call("flowState", workspace=ws, id=batch["id"])["status"] == "waiting":
            break
        time.sleep(0.05)
    else:
        raise AssertionError("Flow did not reach approval")
    d.button("Gatilhos")
    d.wait("document.querySelector('[data-trigger=ci]')?.textContent.includes('ci:atualizado')")
    d.button("Revogar gatilho ci")
    d.wait("document.querySelector('[data-trigger=ci]')?.textContent.includes('Revogado')")
    current = d.call("flowState", workspace=ws, id=batch["id"])
    assert current["status"] == "waiting" and not current.get("cancelRequested"), current
    d.key("\ue00c")
    d.button("Gatilhos")
    d.wait("document.querySelector('[data-trigger=ci]')?.textContent.includes('Revogado')")
    assert not d.js("return !!document.querySelector('[data-trigger=ci] button')")
    d.call("flowCancel", workspace=ws, id=batch["id"])
    print("OK gatilhos sem execução, consulta atualizada, revogação persistente e execução preservada")


if __name__ == "__main__":
    with tempfile.TemporaryDirectory(prefix="ade-trigger-window-") as tmp, testing(Path(tmp)) as driver:
        exercise(driver)
