"""Compare one agent and a reviewed flow against a versioned synthetic suite."""

import argparse
import hashlib
import json
import math
import platform
import re
import shlex
import subprocess
import tempfile
import time
from contextlib import ExitStack
from pathlib import Path
from urllib.parse import urlsplit

from contract import adapter, git
from driver import CLI, ROOT, Client
from models import Handler, endpoint, provider, tool

FIXTURES = Path(__file__).resolve().parent / "fixtures" / "flow-regression"
SUITE_PATH = FIXTURES / "suite.json"
SUITE = json.loads(SUITE_PATH.read_text(encoding="utf-8"))
CASES = {case["id"]: case for case in SUITE["cases"]}
ROLES = ("planner", "writer", "reviewer")
MAX_TURNS = 4
MAX_TOKENS = 1024
TIMEOUT = 35


def digest(content):
    return hashlib.sha256(content).hexdigest()


def pretty(value):
    return json.dumps(value, ensure_ascii=False, indent=2) + "\n"


class RegressionProvider(Handler):
    @staticmethod
    def answer(body):
        messages = body["messages"]
        prompt = messages[0]["content"]
        case = next(case for id, case in CASES.items() if f"Caso ADE {id}." in prompt)
        model = body["model"]
        if model == "planner":
            return f"Plano validável ADE {case['id']}. {case['objective']}"
        if model == "reviewer":
            items = json.loads(prompt.strip().splitlines()[-1])
            by_kind = {row["item"]["kind"]: row["content"] for row in items}
            checks = json.loads(by_kind["checks"])
            assert case["path"] in by_kind["patch"], by_kind
            return "Verificação conferida" if checks[-1]["code"] == 0 else "Verificação reprovada"
        assert model == "writer", model
        replies = [json.loads(row["content"]) for row in messages if row["role"] == "tool"]
        if replies:
            assert replies[-1].get("hash"), replies
            return "Proposta registrada"
        planned = f"Plano validável ADE {case['id']}" in prompt
        expected = case["expected"] if "Execução de referência." in prompt or planned else {
            **case["base"], "incompleto": True,
        }
        return [tool(
            "write_file", path=case["path"], content=pretty(expected),
            hash=digest(pretty(case["base"]).encode("utf-8")),
        )]


def safe_id(value):
    return isinstance(value, str) and bool(re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9_.-]{0,63}", value))


def real_config(path):
    source = json.loads(path.read_text(encoding="utf-8"))
    endpoints = []
    for row in source["providers"]:
        url = urlsplit(row["url"])
        if (
            url.scheme != "https" or not url.hostname or url.username or url.password
            or url.query or url.fragment or not safe_id(row.get("id"))
            or not safe_id(row.get("credential"))
            or not all(isinstance(row.get(key), (int, float)) and math.isfinite(row[key]) and row[key] > 0
                       for key in ("inputPrice", "outputPrice"))
        ):
            raise ValueError("Use HTTPS, referências de credenciais e preços positivos por milhão de tokens.")
        endpoints.append({key: row[key] for key in ("id", "url", "credential", "inputPrice", "outputPrice")}
                         | {"name": row["id"]})
    roles = {}
    for role in ROLES:
        row = source["roles"][role]
        if row["provider"] not in {item["id"] for item in endpoints} or not row["model"].strip():
            raise ValueError(f"Configure provedor e modelo para {role}.")
        roles[role] = {"provider": row["provider"], "model": row["model"]}
    used = {item["url"].rstrip("/") for item in endpoints if item["id"] in {r["provider"] for r in roles.values()}}
    if len(used) < 2:
        raise ValueError("Configure dois destinos HTTPS distintos para o fluxo.")
    return endpoints, roles


def simulated_config(stack):
    first = stack.enter_context(endpoint(RegressionProvider))
    second = stack.enter_context(endpoint(RegressionProvider))
    return [
        provider(first) | {"id": "fixture-a"},
        provider(second) | {"id": "fixture-b"},
    ], {
        "planner": {"provider": "fixture-a", "model": "planner"},
        "writer": {"provider": "fixture-b", "model": "writer"},
        "reviewer": {"provider": "fixture-a", "model": "reviewer"},
    }


def configure(client, endpoints, roles, per_attempt):
    config = client.call("workspace", workspace=client.ws)["config"]
    config["providers"] = endpoints
    config["agents"] = [
        {
            "id": role, "name": role, "runtime": "builtin", **roles[role],
            "tools": ["read", "write"] if role == "writer" else ["read"],
            "timeout": TIMEOUT, "turns": MAX_TURNS, "maxTokens": MAX_TOKENS,
            "maxCost": per_attempt,
        }
        for role in ROLES
    ]
    config["adapters"] = [adapter("fixture-error", "process.exitCode=4")]
    client.call("saveConfig", workspace=client.ws, config=config)


def task_request(case, role, baseline=False):
    work = {
        "planner": "Proponha um plano breve e verificável. Não altere arquivos.",
        "writer": f"Edite somente {case['path']}. Leia o arquivo existente antes de escrever. "
                  "Entregue uma proposta que satisfaça o objetivo.",
        "reviewer": "Revise o patch e a verificação recebidos. Indique riscos para revisão humana.",
    }[role]
    source = "Execução de referência." if baseline else "Fluxo com papéis."
    return {
        "agent": role,
        "mode": "isolated" if role == "writer" else "read",
        "prompt": f"Caso ADE {case['id']}. {source}\n{case['objective']}\n{work}",
    }


def flow_spec(case, per_attempt):
    steps = [
        {
            "id": role, "name": role, "condition": "success", "attempts": 1,
            "approval": False, "after": [], "task": task_request(case, role),
        }
        for role in ROLES
    ]
    steps[0]["acceptance"] = case["criteria"]
    steps[1].update(after=["planner"], transfer={"planner": ["answer", "acceptance"]})
    steps[2].update(after=["writer"], transfer={"writer": ["patch", "checks"]})
    return {
        "id": f"regressao-{case['id']}", "name": f"Regressão {case['id']}",
        "version": 3, "timeout": 3 * TIMEOUT,
        "maxCost": per_attempt * len(ROLES) if per_attempt is not None else None,
        "steps": steps,
    }


def verify_delivery(client, case, id):
    status = client.call("run", id=id)
    root = client.project
    clean = not git_output(root, "status", "--porcelain=v1")
    proof = {"checkoutClean": clean, "testPassed": False, "changedPaths": [],
             "diffVersion": None, "check": None, "baseMatches": status["base"] == git_output(root, "rev-parse", "HEAD")}
    if status["status"] == "completed":
        command = shlex.join(["node", str(FIXTURES / "check.mjs"), case["id"]])
        check = client.call("verify", id=id, command=command)
        diff = client.call("diff", id=id, path=case["path"])
        proof.update({
            "checkoutClean": clean and not git_output(root, "status", "--porcelain=v1"),
            "testPassed": check["code"] == 0, "check": check["operation"],
            "changedPaths": [row["path"] for row in client.call("changes", id=id)],
            "diffVersion": diff["version"],
        })
    proof["passed"] = (
        proof["checkoutClean"] and proof["baseMatches"] and proof["testPassed"]
        and proof["changedPaths"] == [case["path"]] and bool(proof["diffVersion"])
    )
    return proof


def git_output(root, *args):
    return subprocess.check_output(["git", *args], cwd=root, text=True).strip()


def attempt(client, id):
    data = client.call("details", id=id, limit=1)
    row, source = data["run"], data["input"]
    agent = source["agent"]
    provider_config = source["provider"]
    transfer = row.get("transfer")
    return {
        "id": id, "flow": row["flow"], "step": row["step"], "attempt": row["attempt"],
        "status": row["status"], "base": row["base"], "artifactHash": row.get("artifactHash"),
        "revision": row["revision"], "elapsedMs": (
            row["finished"] - row["started"] if row["finished"] is not None and row["started"] is not None else None
        ),
        "tokens": row["tokens"], "costUsd": row["cost"],
        "executor": {
            "runtime": row["runtime"], "provider": provider_config["id"] if provider_config else None,
            "model": row["model"], "agent": agent["id"], "mode": row["mode"], "environment": row["environment"],
            "timeoutSeconds": agent["timeout"], "turnLimit": agent["turns"],
            "maxTokens": agent["maxTokens"], "maxCostUsd": agent["maxCost"], "tools": source["tools"],
            "rates": {key: provider_config[key] for key in ("inputPrice", "outputPrice")} if provider_config else None,
        },
        "transfer": [
            {key: item[key] for key in ("kind", "run", "version", "availability")}
            for item in transfer["items"]
        ] if transfer else [],
    }


def summarize(attempts, start, approvals):
    dispatched = [row for row in attempts if not row.get("reused")]
    return {
        "elapsedMs": round((time.monotonic() - start) * 1000),
        "attemptCount": len(dispatched),
        "reusedAttemptCount": len(attempts) - len(dispatched),
        "reviewDecisions": approvals,
        "tokens": total_if_known(dispatched, "tokens"),
        "costUsd": total_if_known(dispatched, "costUsd"),
        "attempts": attempts,
    }


def total_if_known(attempts, key):
    values = [a[key] for a in attempts]
    return sum(values) if values and all(value is not None for value in values) else None


def single(client, case):
    start = time.monotonic()
    id = client.call("start", workspace=client.ws, **task_request(case, "writer", baseline=True))["id"]
    client.terminal(id, timeout=TIMEOUT + 15)
    proof = verify_delivery(client, case, id)
    return summarize([attempt(client, id)], start, 0) | {"evidence": proof, "passed": proof["passed"]}


def run_flow(client, case, spec, real=False, previous=None):
    start = time.monotonic()
    rerun = {"id": previous["flow"], "step": "writer"} if previous else {}
    id = client.call("flowStart", workspace=client.ws, spec=spec, **rerun)["id"]
    approved = 0
    proof = None
    for _ in range(900):
        current = client.call("flowState", workspace=client.ws, id=id)
        if current["finished"] is not None:
            break
        for role, node in current["nodes"].items():
            if node["state"] != "approval":
                continue
            if role == "reviewer":
                proof = verify_delivery(client, case, current["nodes"]["writer"]["run"])
            preview = client.call("flowTransferPreview", workspace=client.ws, id=id, step=role)
            if real:
                print(pretty(preview))
                if input("Autorizar esta transferência? [sim/Não] ").strip().lower() != "sim":
                    client.call("flowCancel", workspace=client.ws, id=id)
                    raise RuntimeError("Transferência não autorizada.")
            client.call(
                "flowApprove", workspace=client.ws, id=id, step=role,
                approval=node["approvalId"], token=preview["token"], allow=True,
            )
            approved += 1
        time.sleep(0.15)
    else:
        client.call("flowCancel", workspace=client.ws, id=id)
        raise RuntimeError("O fluxo excedeu o tempo da avaliação.")

    if proof is None and current["nodes"]["writer"]["run"]:
        proof = verify_delivery(client, case, current["nodes"]["writer"]["run"])
    ids = list(dict.fromkeys(
        run for node in current["nodes"].values() for run in [*node["runs"], node["run"]] if run
    ))
    attempts = [attempt(client, run) for run in ids]
    for row in attempts:
        row["reused"] = row["flow"] != id
    return summarize(attempts, start, approved) | {
        "flow": id, "previousFlow": current["previous"], "status": current["status"],
        "steps": {
            role: {"status": node["state"], "attempt": node["run"]}
            for role, node in current["nodes"].items()
        },
        "specHash": digest(pretty(spec).encode("utf-8")), "evidence": proof,
        "passed": current["status"] == "completed" and bool(proof and proof["passed"]),
    }


def comparison(client, case, per_attempt, real):
    (client.project / case["path"]).write_text(pretty(case["base"]), encoding="utf-8")
    git(client.project, "init", "-q")
    git(client.project, "add", ".")
    git(client.project, "commit", "-qm", "Base sintética")
    spec = flow_spec(case, per_attempt)
    baseline = single(client, case)
    healthy = run_flow(client, case, spec, real=real)
    result = {
        "case": case["id"], "criteria": case["criteria"], "workspace": client.ws,
        "base": git_output(client.project, "rev-parse", "HEAD"),
        "single": baseline, "flow": healthy,
        "flowMinusSingle": {
            key: healthy[key] - baseline[key] if healthy[key] is not None and baseline[key] is not None else None
            for key in ("elapsedMs", "attemptCount", "reviewDecisions", "tokens", "costUsd")
        },
        "sameDiff": bool(
            healthy["evidence"] and baseline["evidence"]["diffVersion"]
            and baseline["evidence"]["diffVersion"] == healthy["evidence"]["diffVersion"]
        ),
    }
    if real:
        return result

    weakened = json.loads(pretty(spec))
    weakened["steps"][1]["transfer"]["planner"] = ["objective"]
    incomplete = run_flow(client, case, weakened)
    broken = json.loads(pretty(spec))
    broken["steps"][1]["task"] = {
        **task_request(case, "writer"), "agent": "", "runtime": "fixture-error",
    }
    failed = run_flow(client, case, broken)
    recovered = run_flow(client, case, spec, previous=failed)
    planner = failed["steps"]["planner"]["attempt"]
    deliveries = {
        row["step"]: {item["kind"] for item in row["transfer"] if item["version"]}
        for row in healthy["attempts"]
    }
    incomplete_inputs = {
        item["kind"] for row in incomplete["attempts"] if row["step"] == "writer"
        for item in row["transfer"] if item["version"]
    }
    result.update({
        "missingHandoff": incomplete, "executorFailure": failed, "selectiveRetry": recovered,
        "regressionDetected": (
            healthy["passed"] and incomplete["status"] == "completed"
            and deliveries["writer"] == {"answer", "acceptance"}
            and deliveries["reviewer"] == {"patch", "checks"}
            and incomplete_inputs == {"objective"}
            and incomplete["evidence"]["testPassed"] is False
        ),
        "recoveryVerified": (
            failed["status"] == "failed" and failed["steps"]["writer"]["status"] == "failed"
            and recovered["passed"] and recovered["steps"]["planner"] == {"status": "reused", "attempt": planner}
            and recovered["reusedAttemptCount"] == 1 and recovered["attemptCount"] == 2
        ),
    })
    return result


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--report", type=Path, required=True)
    parser.add_argument("--state-dir", type=Path, help="Novo diretório privado para conservar as tentativas")
    parser.add_argument("--real-config", type=Path, help="Configuração de provedores HTTPS e referências do cofre")
    parser.add_argument("--max-cost-usd", type=float, help="Teto total explícito para a rodada autenticada")
    args = parser.parse_args()
    real = args.real_config is not None
    if real != (args.max_cost_usd is not None):
        parser.error("Use --real-config e --max-cost-usd juntos para executar com provedores reais.")
    if real and (not math.isfinite(args.max_cost_usd) or args.max_cost_usd <= 0):
        parser.error("O teto deve ser positivo e finito.")
    args.report.parent.mkdir(parents=True, exist_ok=True)
    with ExitStack() as stack:
        if args.state_dir:
            args.state_dir.mkdir(mode=0o700, parents=True)
            data = args.state_dir.resolve()
        else:
            data = Path(stack.enter_context(tempfile.TemporaryDirectory(prefix="ade-flow-regression-")))
        endpoints, roles = real_config(args.real_config) if real else simulated_config(stack)
        cap = args.max_cost_usd / (len(CASES) * (1 + len(ROLES))) if real else None
        report = {
            "format": "ade.flow-regression/1", "suiteVersion": SUITE["version"],
            "suiteSha256": digest(SUITE_PATH.read_bytes()),
            "evaluatorSha256": digest((FIXTURES / "check.mjs").read_bytes()),
            "revision": git_output(ROOT, "rev-parse", "HEAD"),
            "adeBinarySha256": digest(CLI.read_bytes()),
            "platform": platform.platform(),
            "nodeVersion": subprocess.check_output(["node", "--version"], text=True).strip(),
            "mode": "authenticated" if real else "controlled",
            "retainedState": args.state_dir is not None,
            "maxCostUsd": args.max_cost_usd, "reviewMode": "manual" if real else "simulated",
            "cases": [],
        }
        try:
            for case in CASES.values():
                directory = data / case["id"]
                directory.mkdir()
                with Client(directory) as client:
                    report["adeVersion"] = client.call("bootstrap")["version"]
                    configure(client, endpoints, roles, cap)
                    result = comparison(client, case, cap, real)
                    report["cases"].append(result)
                    print(f"{case['id']}: agente único={result['single']['passed']}, fluxo={result['flow']['passed']}")
        finally:
            args.report.write_text(pretty(report), encoding="utf-8")
        if not all(row["single"]["passed"] and row["flow"]["passed"] and (
            real or (row["regressionDetected"] and row["recoveryVerified"])
        ) for row in report["cases"]):
            raise SystemExit("A comparação encontrou resultados inesperados. Consulte o relatório.")


if __name__ == "__main__":
    main()
