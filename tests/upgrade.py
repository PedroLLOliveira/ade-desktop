"""Open a real older ADE database in the 0.4 CLI. Uses only temporary test data."""

import argparse
import json
import os
import subprocess
import tempfile
from pathlib import Path


def exercise(old, current, state):
    def request(binary, method, **payload):
        raw = subprocess.check_output(
            [str(binary), method, "-"],
            input=json.dumps(payload).encode(),
            env={**os.environ, "ADE_HOME": str(state)},
            timeout=20,
        )
        return json.loads(raw)

    def before(method, **payload):
        return request(old, method, **payload)

    def after(method, **payload):
        return request(current, method, **payload)

    version = before("bootstrap")["version"]
    assert version in {"0.2.0", "0.3.0"}, version
    ws = before("sample")["id"]
    before("trust", workspace=ws, trusted=True)
    cfg = before("workspace", workspace=ws)["config"]
    cfg["adapters"] = [
        {
            "kind": "cli",
            "name": "Teste local",
            "id": "exemplo",
            "command": [
                "node",
                "-e",
                "require('fs').readFileSync(0); console.log('Resultado preservado')",
            ],
        }
    ]
    before("saveConfig", workspace=ws, config=cfg)
    task = dict(workspace=ws, mode="read", runtime="exemplo")
    first = before("start", **task, prompt="Histórico do Órbita")["run"]
    second = before("start", **task, prompt="Próxima etapa", previous=first["id"])[
        "run"
    ]
    assert first["status"] == second["status"] == "completed"
    before(
        "saveState",
        workspace=ws,
        key="layout",
        data={"selection": first["id"], "tabs": [{"root": 0, "path": "README.md"}]},
    )
    # Exercise more than the 150 most recent attempts loaded by the window.
    for index in range(150):
        run = before("start", **task, prompt=f"Exemplo {index}")["run"]
        assert run["status"] == "completed"
    current_version = after("bootstrap")["version"]
    layout = after("workspace", workspace=ws)["layout"]
    assert layout["selection"] == first["id"]
    assert after("details", id=first["id"])["result"].strip() == "Resultado preservado"
    sessions = after("sessions", workspace=ws, limit=30, offset=150)
    assert sessions["count"] == 151 and len(sessions["sessions"]) == 1
    row = sessions["sessions"][0]
    assert row["run"]["id"] == second["id"] and row["total"] == 2
    match = after("sessions", workspace=ws, query="HISTÓRICO DO ÓRBITA")
    assert match["count"] == 1 and match["sessions"][0]["run"]["id"] == first["id"]
    after(
        "sessionEdit",
        workspace=ws,
        id=second["id"],
        patch={"title": "Projeto Órbita", "pinned": True},
    )
    third = after(
        "start", **task, previous=second["id"], prompt="Mais um passo", handoff="answer"
    )["run"]
    assert third["status"] == "completed" and third["session"] == second["session"]
    pin = after("sessions", workspace=ws, scope="pinned")["sessions"][0]
    assert pin["title"] == "Projeto Órbita" and pin["total"] == 3
    assert len(after("runs", workspace=ws, session=first["session"])) == 3
    print(
        f"OK ADE {version} → {current_version}, 152 tentativas antigas, paginação, busca, layout e nova continuação"
    )


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("old", type=Path)
    parser.add_argument("current", type=Path)
    args = parser.parse_args()
    with tempfile.TemporaryDirectory(prefix="ade-upgrade-") as tmp:
        exercise(args.old.resolve(), args.current.resolve(), Path(tmp))
