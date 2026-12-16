"""Replay the guided first run using just the files bundled with the CLI."""

import json
import tempfile
from pathlib import Path

from driver import Client


def exercise(c):
    sample = c.call("sample")
    ws = sample["id"]
    root = Path(sample["roots"][0])
    assert not sample["trusted"]
    workspace = c.call("workspace", workspace=ws)
    cfg = workspace["config"]
    assert [agent["id"] for agent in cfg["agents"]] == ["limites"]
    assert [flow["id"] for flow in workspace["flows"]] == ["canteiro-orbita"]
    assert not c.call("runs", workspace=ws)
    task = {
        "workspace": ws,
        "root": 0,
        "agent": "limites",
        "profile": "contrato",
        "environment": "local",
        "mode": "isolated",
        "prompt": "Teste uma altitude negativa",
    }
    assert c.call("compose", **task)["blocked"]
    c.call("trust", workspace=ws, trusted=True)
    composed = c.call("compose", **task)
    assert not composed["blocked"] and len(composed["documents"]) == 2, composed[
        "blocked"
    ]

    def execute():
        run = c.call("start", **task)
        id = run["id"]
        event = c.wait(
            lambda msg: (
                msg.get("event") == "event"
                and msg["data"]["id"] == id
                and msg["data"]["kind"] == "permission"
            ),
            10,
        )
        request = next(
            e["data"]
            for e in c.call("events", id=id)
            if e["seq"] == event["data"]["seq"]
        )
        assert request["request"] == {"command": "node --test"}, request
        c.call("approve", id=request["id"], allow=True)
        end = c.terminal(id)
        assert end["status"] == "completed", end
        return end

    run = execute()
    name = "tests/limites.test.mjs"
    assert not (root / name).exists()
    verify = c.call("verify", id=run["id"], command=cfg["profiles"][0]["checks"][0])
    assert verify["code"] == 0 and "altitude zero" in verify["stdout"], verify
    change = c.call("diff", id=run["id"], path=name)
    selection = {
        "id": run["id"],
        "path": name,
        "version": change["version"],
        "hunks": [0],
    }
    accept = c.call("review", **selection)
    assert not accept["conflict"]
    c.call("apply", **selection, token=accept["token"])
    assert "RangeError" in (root / name).read_text()
    # Opening the example again must keep the user's work.
    cfg["agents"][0]["name"] = "Meu agente"
    c.call("saveConfig", workspace=ws, config=cfg)
    c.call("saveState", workspace=ws, key="flows", data=[])
    another = c.call("sample")
    reopened = c.call("workspace", workspace=ws)
    assert another["id"] == ws and "RangeError" in (root / name).read_text()
    assert reopened["config"]["agents"][0]["name"] == "Meu agente"
    assert reopened["flows"] == []
    assert not c.call("changes", id=execute()["id"])
    print("OK exemplo Órbita sem credenciais, prévia, 4 testes, revisão e reabertura")


if __name__ == "__main__":
    with tempfile.TemporaryDirectory(prefix="ade-orbita-") as tmp, Client(tmp) as c:
        exercise(c)
