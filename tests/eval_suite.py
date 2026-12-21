"""Exercise the project evaluation CLI on passing and regressed Git revisions."""

import argparse
import copy
import json
import os
import subprocess
import tempfile
from pathlib import Path

from contract import git
from driver import CLI, ROOT, Client
from models import endpoint, provider

SUITE = ROOT / "examples/avaliacao/suite.json"
SECRET = "token=fixture-private-never-export"


def git_head(root):
    return subprocess.check_output(["git", "rev-parse", "HEAD"], cwd=root, text=True).strip()


def execute(client, suite, responses=None, reference=None, flags=(), **options):
    request = {"workspace": client.ws, "suite": suite, **options}
    if responses is not None:
        request["responses"] = responses
    if reference is not None:
        request["reference"] = reference
    proc = subprocess.run(
        [str(CLI), "eval-suite", "-", *flags],
        input=json.dumps(request),
        text=True,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        env={**os.environ, "ADE_HOME": str(client.data / "state")},
        check=False,
        timeout=15,
    )
    report = json.loads(proc.stdout)
    assert proc.returncode == report["exitCode"], (report, proc.stderr)
    assert SECRET not in proc.stdout and SECRET not in proc.stderr
    return report


def exercise(client, reports):
    root = client.project
    answers = {"marte": "Marte " + SECRET, "terra": "Terra"}
    response_file = root / "responses.json"
    response_file.write_text(json.dumps(answers))
    git(root, "init", "-q")
    git(root, "add", "responses.json")
    git(root, "commit", "-qm", "Revisão com respostas corretas")
    original = git_head(root)
    suite = json.loads(SUITE.read_text(encoding="utf-8"))
    reference = execute(client, suite, json.loads(response_file.read_text()))
    assert reference["status"] == "passed" and reference["exitCode"] == 0
    assert reference["revision"] == original
    assert reference["suiteVersion"] == "1.0"
    assert all(row["evaluatorVersion"] == "1" for row in reference["cases"])
    assert all(row["change"] == "new" for row in reference["cases"])
    assert not reference["providerCallsAllowed"] and not reference["commandsAllowed"]

    response_file.write_text(json.dumps({**answers, "marte": "Júpiter"}))
    git(root, "add", "responses.json")
    git(root, "commit", "-qm", "Revisão com regressão sintética")
    regress = execute(client, suite, json.loads(response_file.read_text()), reference)
    assert regress["status"] == "regression" and regress["exitCode"] == 1
    assert regress["revision"] == git_head(root) != original and regress["referenceRevision"] == original
    assert [row["change"] for row in regress["cases"]] == ["regression", "unchanged"]
    assert all("reason" in row for row in regress["cases"])

    modified = copy.deepcopy(suite)
    modified["criteria"][0]["blocking"] = False
    diagnostic = execute(client, modified, {**answers, "marte": "Júpiter"}, reference)
    assert diagnostic["exitCode"] == 0 and diagnostic["cases"][0]["change"] == "regression"
    modified["cases"][0]["input"] = "Qual é outro planeta?"
    modified["cases"].pop()
    changed = execute(client, modified, {"marte": "Júpiter"}, reference)
    assert changed["cases"][0]["change"] == "notComparable"
    assert changed["removed"] == [{"caseId": "terra", "criterionId": "nome-do-planeta"}]
    assert execute(client, suite, {"terra": "Terra"}, reference)["status"] == "inconclusive"
    assert execute(client, suite, answers, {"format": "bad", "revision": original, "cases": []})["exitCode"] == 2

    imported = client.call("suiteImport", workspace=client.ws, suite=suite)
    lab = client.call("workspace", workspace=client.ws)["lab"]
    lab["evaluations"] = [{"id": "original", "reason": SECRET}]
    client.call("saveState", workspace=client.ws, key="lab", data=lab)
    assert client.call("suiteImport", workspace=client.ws, suite=suite)["promptVersion"] == imported["promptVersion"]
    assert client.call("workspace", workspace=client.ws)["lab"]["evaluations"] == lab["evaluations"]
    lab = client.call("workspace", workspace=client.ws)["lab"]
    lab["cases"][0]["origin"] = {"traceId": "f" * 32, "spanId": "a" * 16}
    client.call("saveState", workspace=client.ws, key="lab", data=lab)
    exported = client.call("suiteExport", workspace=client.ws, version=suite["version"], promptVersion=imported["promptVersion"])
    assert exported == suite
    assert client.call("workspace", workspace=client.ws)["lab"]["cases"] == lab["cases"]

    model = copy.deepcopy(suite)
    model["criteria"][0]["evaluator"] = {"kind": "model", "judge": "mock"}
    assert execute(client, model, answers)["exitCode"] == 2
    assert execute(client, suite, agent="mock")["exitCode"] == 2
    assert not client.call("runs", workspace=client.ws)
    cfg = client.call("workspace", workspace=client.ws)["config"]
    cfg["policy"]["commands"] = True
    with endpoint() as server:
        cfg["providers"] = [provider(server)]
        cfg["agents"] = [
            {"id": "mock", "name": "Mock", "runtime": "builtin", "provider": "test", "model": "atlas", "maxCost": 0.01}
        ]
        client.call("saveConfig", workspace=client.ws, config=cfg)
        assert execute(client, model, answers)["exitCode"] == 2
        blocked = execute(client, model, answers, flags=("--allow-network",))
        assert blocked["status"] == "infrastructureError"
        assert not server.requests
        assert not client.call("runs", workspace=client.ws)
    command = copy.deepcopy(suite)
    command["cases"] = command["cases"][:1]
    command["criteria"][0]["evaluator"] = {
        "kind": "command",
        "command": """node -e "const d=JSON.parse(require('fs').readFileSync(0)); console.log(d.response); require('fs').writeFileSync('isolado.txt','ok');process.exit(1)" """.strip(),
    }
    assert execute(client, command, {"marte": SECRET})["exitCode"] == 2
    denied = execute(client, command, {"marte": SECRET}, flags=("--allow-command",))
    assert denied["exitCode"] == 1 and denied["cases"][0]["status"] == "failed"
    assert not (root / "isolado.txt").exists()
    command["criteria"][0]["evaluator"]["command"] = 'node -e "process.exit(3)"'
    assert execute(client, command, {"marte": SECRET}, flags=("--allow-command",))["exitCode"] == 3
    command["criteria"][0]["evaluator"]["command"] = "ade-command-that-does-not-exist"
    infra = execute(client, command, {"marte": SECRET}, flags=("--allow-command",))
    assert infra["exitCode"] == 2 and infra["cases"][0]["status"] == "infrastructureError"
    cfg["policy"]["offline"] = True
    client.call("saveConfig", workspace=client.ws, config=cfg)
    assert execute(client, command, {"marte": SECRET}, flags=("--allow-command",))["exitCode"] == 2

    if reports:
        reports.mkdir(parents=True, exist_ok=True)
        for name, report in (("passing", reference), ("regression", regress)):
            (reports / f"{name}.json").write_text(json.dumps(report, ensure_ascii=False, indent=2) + "\n")
    print("OK avaliações: aprova, detecta regressão, informa diagnóstico, volta ao Laboratório e preserva isolamento")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--reports", type=Path)
    args = parser.parse_args()
    with tempfile.TemporaryDirectory(prefix="ade-eval-suite-") as directory, Client(directory) as client:
        exercise(client, args.reports)
