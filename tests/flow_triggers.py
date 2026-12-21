"""Exercise event delivery and a controller crash using only local CLI fixtures."""

import json
import os
import subprocess
import tempfile
from pathlib import Path

from contract import adapter
from driver import CLI, Client


def exercise(path):
    with Client(path) as owner:
        ws = owner.ws
        config = owner.call("workspace", workspace=ws)["config"]
        config["adapters"] = [adapter("fixture", "console.log('CI local aprovado')")]
        owner.call("saveConfig", workspace=ws, config=config)
        spec = {
            "id": "ci", "name": "CI local", "version": 3, "timeout": 30,
            "maxConcurrentSteps": 1, "maxDelegationDepth": 0,
            "steps": [{
                "id": "test", "name": "Conferir", "after": [], "condition": "success",
                "approval": True, "attempts": 1,
                "task": {"runtime": "fixture", "mode": "read", "prompt": "Verifique a entrega."},
            }],
        }
        owner.call("flowTriggerSave", workspace=ws,
                   trigger={"id": "ci", "source": "ci:simulado", "spec": spec})
        event = {"workspace": ws, "id": "ci", "event": "scheduled:2026-12-21T09:00:00-03:00"}
        started = owner.call("flowTrigger", **event)
        owner.wait(lambda row: row.get("event") == "flow"
                   and row["data"]["id"] == started["id"]
                   and row["data"]["status"] == "waiting")
        env = {**os.environ, "ADE_HOME": str(path / "state")}
        duplicate = subprocess.run([str(CLI), "flowTrigger", "-"], input=json.dumps(event),
                                   text=True, capture_output=True, env=env, timeout=10, check=True)
        assert json.loads(duplicate.stdout)["duplicate"]
        assert owner.call("flowState", workspace=ws, id=started["id"])["status"] == "waiting"
        owner.proc.kill()
        owner.proc.wait(timeout=5)

    with Client(path) as recovered:
        repeated = recovered.call("flowTrigger", **event)
        assert repeated["id"] == started["id"] and repeated["duplicate"]
        assert repeated["status"] == "interrupted", repeated
        assert repeated["nodes"]["test"]["runs"] == []
        try:
            recovered.call("flowTrigger", **(event | {"event": "next"}))
            raise AssertionError("An unreconciled event must block the next delivery")
        except RuntimeError as error:
            assert "reconciliação" in str(error), error
        resumed = recovered.call("flowResume", workspace=ws, id=started["id"])
        waiting = recovered.wait(lambda row: row.get("event") == "flow"
                                 and row["data"]["id"] == resumed["id"]
                                 and row["data"]["status"] == "waiting")["data"]
        recovered.call("flowApprove", workspace=ws, id=resumed["id"], step="test",
                       approval=waiting["nodes"]["test"]["approvalId"], allow=True)
        done = recovered.wait(lambda row: row.get("event") == "flow"
                              and row["data"]["id"] == resumed["id"]
                              and row["data"].get("resumedAt") == resumed["resumedAt"]
                              and row["data"]["finished"] is not None)["data"]
        assert done["status"] == "completed", done
        assert len(done["nodes"]["test"]["runs"]) == 1
        assert recovered.call("flowTrigger", **event)["nodes"] == done["nodes"]
        crashed = recovered.call("flowTrigger", **(event | {"event": "manual"}))
        recovered.wait(lambda row: row.get("event") == "flow"
                       and row["data"]["id"] == crashed["id"]
                       and row["data"]["status"] == "waiting")
        recovered.proc.kill()
        recovered.proc.wait(timeout=5)

    with Client(path) as manual:
        rerun = manual.call("flowStart", workspace=ws, id=crashed["id"], step="test", spec=spec)
        assert rerun["trigger"] == crashed["trigger"]
        waiting = manual.wait(lambda row: row.get("event") == "flow"
                              and row["data"]["id"] == rerun["id"]
                              and row["data"]["status"] == "waiting")["data"]
        manual.call("flowApprove", workspace=ws, id=rerun["id"], step="test",
                    approval=waiting["nodes"]["test"]["approvalId"], allow=True)
        manual.wait(lambda row: row.get("event") == "flow"
                    and row["data"]["id"] == rerun["id"]
                    and row["data"]["status"] == "completed")
        next_flow = manual.call("flowTrigger", **(event | {"event": "after-manual"}))
        manual.call("flowCancel", workspace=ws, id=next_flow["id"])
        manual.call("flowTriggerRevoke", workspace=ws, id="ci")
        assert not manual.call("flowTriggerList", workspace=ws)[0]["enabled"]
    print("OK evento de CI/agenda, CLI duplicada, queda, reconciliação, aprovação e despacho único")


def cli_results(path):
    with Client(path) as owner:
        ws = owner.ws
        config = owner.call("workspace", workspace=ws)["config"]
        config["adapters"] = [
            adapter("success", "setTimeout(()=>console.log('CI aprovado'),250)"),
            adapter("failure", "console.error('CI reprovado');process.exitCode=2"),
        ]
        owner.call("saveConfig", workspace=ws, config=config)
        spec = {
            "id": "ci", "name": "Resultado da CLI", "version": 3, "timeout": 10,
            "steps": [{
                "id": "test", "name": "Conferir", "after": [], "condition": "success",
                "approval": False, "attempts": 1,
                "task": {"runtime": "success", "mode": "read", "prompt": "Confira o resultado."},
            }],
        }
        env = {**os.environ, "ADE_HOME": str(path / "state")}
        for runtime, status, code in [("success", "completed", 0), ("failure", "failed", 1)]:
            spec["steps"][0]["task"]["runtime"] = runtime
            owner.call("flowTriggerSave", workspace=ws,
                       trigger={"id": "ci", "source": "ci:cli", "spec": spec})
            event = {"workspace": ws, "id": "ci", "event": runtime}
            results = []
            for duplicate in (False, True):
                result = subprocess.run([str(CLI), "flowTrigger", "-"], input=json.dumps(event),
                                        text=True, capture_output=True, env=env, timeout=15)
                assert result.returncode == code, (result.returncode, result.stderr)
                final = json.loads(result.stdout)
                assert final["status"] == status and final["finished"] is not None, final
                assert final.get("duplicate", False) == duplicate, final
                assert len(final["nodes"]["test"]["runs"]) == 1, final
                results.append(final)
            assert results[0]["id"] == results[1]["id"]
            assert results[0]["nodes"] == results[1]["nodes"]
        assert len(owner.call("flowList", workspace=ws)) == 2
    print("OK CLI aguarda evento inédito e conserva resultado, código de saída e duplicata terminal")


if __name__ == "__main__":
    with tempfile.TemporaryDirectory(prefix="ade-flow-triggers-") as data:
        exercise(Path(data))
    with tempfile.TemporaryDirectory(prefix="ade-flow-trigger-cli-") as data:
        cli_results(Path(data))
