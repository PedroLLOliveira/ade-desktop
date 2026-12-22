"""Recover a controlled multiprovider flow on an installed CLI with an isolated vault."""

import argparse
import json
import os
import platform
import subprocess
import tempfile
import time
from pathlib import Path
from threading import Event
from uuid import uuid4

from contract import git
from driver import CLI, ROOT, Client
from flow_regression import (
    CASES, FIXTURES, RegressionProvider, attempt, configure, digest,
    flow_spec, git_output, pretty, verify_delivery,
)
from models import endpoint, provider
from sdk import reject

CASE = CASES["rotas"]


class Destination(RegressionProvider):
    def do_POST(self):
        authorization = self.headers.get("Authorization")
        if authorization != self.server.authorization:
            self.server.wrong += 1
            self.send_error(401)
            return
        super().do_POST()

    def answer(self, body):
        if body["model"] == "probe":
            self.server.dispatched.set()
            self.server.release.wait(30)
            return "A saída deste ramo independente não pode ser transferida."
        return super().answer(body)


def state(client, flow, ready):
    for _ in range(350):
        current = client.call("flowState", workspace=client.ws, id=flow)
        if ready(current):
            return current
        if current["finished"] is not None:
            break
        time.sleep(0.08)
    raise AssertionError((current["status"], current["error"],
                          {k: (n["state"], n.get("error")) for k, n in current["nodes"].items()}))


def review(client, flow, step, items, previous=None):
    args = {"workspace": client.ws, "id": flow, "step": step}
    current = state(client, flow, lambda row: row["nodes"][step]["state"] == "approval")
    node = current["nodes"][step]
    preview = client.call("flowTransferPreview", **args)
    kinds = {item["item"]["kind"] for item in preview["items"]}
    assert kinds == set(items) and "saída deste ramo independente" not in preview["prompt"]
    args.update(approval=node["approvalId"], allow=True)
    if previous:
        assert preview["destination"]["provider"] == "implementation"
        assert preview["destination"]["runtime"] != previous["destination"]["runtime"]
        reject(lambda: client.call("flowApprove", **args, token=previous["token"]), "mudou")
    client.call("flowApprove", **args, token=preview["token"])
    return preview


def apply_verified(client, run, version):
    root = client.project
    path = CASE["path"]
    assert not git_output(root, "status", "--porcelain=v1")
    diff = client.call("diff", id=run, path=path)
    assert diff["version"] == version
    selection = {"id": run, "path": path, "hunks": [h["id"] for h in diff["hunks"]], "version": version}
    reviewed = client.call("review", **selection)
    assert not reviewed["conflict"]
    reject(lambda: client.call("apply", **selection, token="stale"), "Revise e aprove")
    assert not git_output(root, "status", "--porcelain=v1")
    client.call("apply", **selection, token=reviewed["token"])
    assert git_output(root, "status", "--porcelain=v1") == "M " + path
    assert not git_output(root, "diff", "--cached", "--name-only")
    assert json.loads((root / path).read_text(encoding="utf-8")) == CASE["expected"]
    git(root, "diff", "--check")
    subprocess.run(["node", str(FIXTURES / "check.mjs"), CASE["id"]], cwd=root, check=True)
    return digest(git_output(root, "diff", "--", path).encode())


def interrupt(data, servers, keys, spec):
    with Client(data) as owner:
        endpoints = []
        for name, server in servers.items():
            row = provider(server) | {"id": name}
            if name in keys:
                row["credential"] = "ade-flow-" + uuid4().hex
            endpoints.append(row)
        roles = {role: {"provider": name, "model": role} for role, name in zip(
            ("planner", "writer", "reviewer"), ("planning", "implementation", "local"),
        )}
        configure(owner, endpoints, roles, 0.02)
        config = owner.call("workspace", workspace=owner.ws)["config"]
        config["agents"].append({"id": "probe", "name": "Ramo local", "runtime": "builtin",
                                 "provider": "local", "model": "probe", "tools": [], "timeout": 40})
        config["policy"]["concurrency"] = 2
        owner.call("saveConfig", workspace=owner.ws, config=config)
        for name, key in keys.items():
            owner.call("credential", workspace=owner.ws, id=name, value=key)
        (owner.project / CASE["path"]).write_text(pretty(CASE["base"]), encoding="utf-8")
        git(owner.project, "init", "-q")
        git(owner.project, "add", ".")
        git(owner.project, "commit", "-qm", "Base sintética")
        started = owner.call("flowStart", workspace=owner.ws, spec=spec)["id"]
        assert servers["local"].dispatched.wait(15)
        current = state(owner, started, lambda row: row["nodes"]["planner"]["state"] == "completed")
        assert current["nodes"]["probe"]["state"] == "running"
        owner.proc.kill()
        owner.proc.wait(timeout=5)
        servers["local"].release.set()
        return started, current["nodes"]["planner"]["run"]


def exercise(data, servers, keys):
    healthy = flow_spec(CASE, None)
    healthy["steps"].insert(1, {
        "id": "probe", "name": "Ramo local", "after": [], "condition": "success",
        "approval": False, "attempts": 1,
        "task": {"agent": "probe", "mode": "read", "prompt": "Sinalize a abertura."},
    })
    healthy["steps"][2]["after"].append("probe")
    failed = json.loads(json.dumps(healthy))
    failed["steps"][2]["task"].update(agent="", runtime="fixture-error")
    first, planner = interrupt(data, servers, keys, failed)
    with Client(data) as c:
        args = {"workspace": c.ws, "id": first}
        interrupted = state(c, first, lambda row: row["status"] == "interrupted")
        assert interrupted["nodes"]["probe"]["state"] == "uncertain"
        reviews = c.call("flowReconcile", **args)
        assert set(reviews) == {"probe"} and reviews["probe"]["canRetry"]
        reject(lambda: c.call("flowResume", **args), "Revise os efeitos")
        c.call("flowResume", **args, decisions={"probe": reviews["probe"]["token"]})
        old = review(c, first, "writer", ["answer", "acceptance"])
        broken = state(c, first, lambda row: row["status"] == "failed")
        assert broken["nodes"]["planner"]["run"] == planner
        assert broken["nodes"]["planner"]["state"] == "reused"
        assert len(broken["nodes"]["probe"]["runs"]) == 2
        assert not broken["nodes"]["reviewer"]["runs"]
        assert not git_output(c.project, "status", "--porcelain=v1")
        print("OK reconciliação obrigatória, retomada seletiva e falha do primeiro executor")
        next_flow = c.call("flowStart", **args, spec=healthy, step="writer")["id"]
        review(c, next_flow, "writer", ["answer", "acceptance"], old)
        pending = state(c, next_flow, lambda row: row["nodes"]["reviewer"]["state"] == "approval")
        for role in ("planner", "probe"):
            assert pending["nodes"][role]["state"] == "reused"
            assert pending["nodes"][role]["run"] == broken["nodes"][role]["run"]
        writer = pending["nodes"]["writer"]["run"]
        proof = verify_delivery(c, CASE, writer)
        assert proof["passed"]
        review(c, next_flow, "reviewer", ["patch", "checks"])
        done = state(c, next_flow, lambda row: row["status"] == "completed")
        assert done["previous"] == first
        reviewer = done["nodes"]["reviewer"]["run"]
        assert "Verificação conferida" in c.call("details", id=reviewer)["result"]
        for run, expected, source in [(writer, {"answer", "acceptance"}, planner),
                                      (reviewer, {"patch", "checks"}, writer)]:
            lineage = c.call("runLineage", workspace=c.ws, id=run)
            assert {row["item"]["kind"] for row in lineage["items"]} == expected
            assert all(row["item"]["run"] == source and row["item"]["version"] for row in lineage["items"])
        print("OK troca de destino, recusa da aprovação anterior e seleção rastreável de dados")
        rows = [attempt(c, run) for run in [planner, *broken["nodes"]["probe"]["runs"],
                broken["nodes"]["writer"]["run"], writer, reviewer]]
        assert all(s.wrong == 0 for s in servers.values())
        assert servers["planning"].requests == ["planner"]
        assert servers["implementation"].requests == ["writer", "writer"]
        assert servers["local"].requests == ["probe", "probe", "reviewer"]
        version = c.call("bootstrap")["version"]

    with Client(data) as reopened:
        assert reopened.call("flowState", workspace=reopened.ws, id=next_flow)["status"] == "completed"
        final = apply_verified(reopened, writer, proof["diffVersion"])
        print("OK aprovação vinculada à versão após reinício, árvore Git e teste na cópia original")
    return {
        "format": "ade.recovery/1", "mode": "synthetic-loopback", "approval": "simulated",
        "commit": os.environ.get("ADE_BUILD_COMMIT") or git_output(ROOT, "rev-parse", "HEAD"),
        "scenarioSha256": digest(Path(__file__).read_bytes()),
        "adeVersion": version, "cliSha256": digest(CLI.read_bytes()), "platform": platform.system(),
        "node": subprocess.check_output(["node", "--version"], text=True).strip(),
        "case": CASE["id"], "externalRequests": 0, "credentialDestinations": 2,
        "reused": ["planner", "probe"], "finalDiffSha256": final,
        "attempts": [{
            "step": row["step"], "status": row["status"], "attempt": row["attempt"],
            "runtime": row["executor"]["runtime"], "provider": row["executor"]["provider"],
            "items": [item["kind"] for item in row["transfer"]],
        } for row in rows],
        "checks": {name: "success" for name in [
            "reconcile", "reuse", "switchExecutor", "rejectStaleReview", "selectiveHandoff",
            "separateKeys", "verifyDiff", "reopen", "git", "finalCheck",
        ]},
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--report", type=Path, required=True)
    args = parser.parse_args()
    if os.environ.get("ADE_TEST_ISOLATED_KEYRING") != "1":
        parser.error("Use o roteiro do cofre isolado para testar as duas credenciais sintéticas")
    with (
        tempfile.TemporaryDirectory(prefix="ade-recovery-") as tmp,
        endpoint(Destination) as planning,
        endpoint(Destination) as implementation,
        endpoint(Destination) as local,
    ):
        data = Path(tmp)
        servers = {"planning": planning, "implementation": implementation, "local": local}
        keys = {name: uuid4().hex for name in ("planning", "implementation")}
        for name, server in servers.items():
            server.authorization = "Bearer " + keys[name] if name in keys else None
            server.wrong = 0
        local.dispatched, local.release = Event(), Event()
        try:
            report = exercise(data, servers, keys)
        finally:
            local.release.set()
            with Client(data) as cleaner:
                for name in keys:
                    if cleaner.call("credential", workspace=cleaner.ws, id=name, check=True):
                        cleaner.call("credential", workspace=cleaner.ws, id=name, delete=True)
        for key in keys.values():
            assert key not in pretty(report)
            assert not any(key.encode("ascii") in f.read_bytes() for f in data.rglob("*") if f.is_file())
        args.report.parent.mkdir(parents=True, exist_ok=True)
        args.report.write_text(pretty(report), encoding="utf-8")


if __name__ == "__main__":
    main()
