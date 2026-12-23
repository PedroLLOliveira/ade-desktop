"""Check one explicitly authorized CLI account using a synthetic ADE workspace."""

import argparse
import hashlib
import json
import math
import os
import platform
import re
import shutil
import subprocess
import tempfile
from collections import Counter
from pathlib import Path
from uuid import uuid4

from driver import CLI, Client


CASES = 3
EVENTS = {
    "blocked", "cancelRequested", "cancelled", "capabilities", "completed", "context",
    "delta", "failed", "message", "process", "queued", "stop", "tool", "usage",
}
STATES = {"blocked", "cancelled", "completed", "failed", "interrupted"}


class LimitedClient(Client):
    def __init__(self, data, report):
        self.report = report
        super().__init__(data)

    def call(self, action, **params):
        if action == "start":
            if self.report["attempts"] >= self.report["authorizedAttempts"]:
                raise RuntimeError("Limite autorizado alcançado")
            self.report["attempts"] += 1
        return super().call(action, **params)


def safe_version(text):
    match = re.search(r"\b\d+\.\d+\.\d+(?:-(?:alpha|beta|rc)\.\d+)?\b", text)
    return match.group() if match else None


def cli_version(runtime):
    executable = shutil.which(runtime)
    if not executable:
        return None
    result = subprocess.run(
        [executable, "--version"], capture_output=True, encoding="utf-8",
        errors="replace", timeout=15, check=False,
    )
    return safe_version(result.stdout) if result.returncode == 0 else None


def start(client, request, **params):
    return client.call("start", **{**request, **params})


def finish(client, row):
    if row["finished"] is None:
        client.terminal(row["id"], timeout=100)
    return client.call("details", id=row["id"], limit=200)


def entry(details, marker=None):
    run = details["run"]
    kinds = Counter(event["kind"] for event in details["events"] if event["kind"] in EVENTS)
    return {
        "status": run["status"] if run["status"] in STATES else "unexpected",
        "expectedResponse": marker in (details.get("result") or "") if marker else None,
        "events": dict(kinds),
        "tokens": run["tokens"],
        "costUsd": run["cost"],
    }


def continue_run(client, request, first, result, marker):
    run = first["run"]
    previous = run["id"]
    followup = {**request, "previous": previous, "prompt": "Responda com o marcador do resultado anterior."}
    resume = first["input"]["capabilities"].get("resume")
    result["resumeAdvertised"] = resume
    if resume is True and run["nativeId"]:
        details = finish(client, start(client, followup, resume=True))
        result["continuation"] = entry(details, marker)
        result["continuation"]["kind"] = "native"
        result["continuation"]["sameNativeSession"] = details["run"]["nativeId"] == run["nativeId"]
        return result["continuation"]["sameNativeSession"]

    followup["handoff"] = "answer"
    preview = client.call("compose", **followup)
    reviewed = (
        f"<resultado>\n{first['result']}\n</resultado>" in preview["composed"]
        and request["prompt"] not in preview["composed"]
        and preview["nativeId"] is None
    )
    if not reviewed:
        result["continuation"] = {"kind": "transfer", "reviewedAnswerOnly": False}
        return False
    result["continuation"] = entry(finish(client, start(client, followup)), marker)
    result["continuation"].update(kind="transfer", reviewedAnswerOnly=reviewed)
    return reviewed


def cancel_run(client, request, marker):
    row = start(
        client, request,
        prompt=f"Responda com {marker} e liste os primeiros 500 inteiros, um por linha.",
    )
    requested = False
    if row["finished"] is None:
        signal = client.wait(
            lambda message: (
                message.get("event") == "event"
                and message["data"]["id"] == row["id"]
                and message["data"]["kind"] == "process"
            ) or (
                message.get("event") == "run"
                and message["data"]["id"] == row["id"]
                and message["data"]["finished"] is not None
            ),
            timeout=20,
        )
        if signal["event"] == "run":
            row = signal["data"]
        else:
            try:
                client.call("cancel", id=row["id"])
                requested = True
            except RuntimeError:
                # The executor may have finished before the cancellation reached it.
                pass
    result = entry(finish(client, row))
    result["requested"] = requested
    return result


def exercise(client, args, report):
    report["adeVersion"] = safe_version(client.call("bootstrap")["version"])
    cfg = client.call("workspace", workspace=client.ws)["config"]
    agent = {
        "id": "homologacao", "name": "Homologação", "runtime": args.runtime,
        "tools": [], "turns": 1, "timeout": 75,
    }
    if args.runtime == "claude":
        agent["maxCost"] = args.claude_max_cost
    if args.model:
        agent["model"] = args.model
    cfg["agents"] = [agent]
    client.call("saveConfig", workspace=client.ws, config=cfg)

    marker = "ADE-SINTETICO-" + uuid4().hex
    request = {
        "workspace": client.ws, "agent": agent["id"], "mode": "read",
        "prompt": f"Responda apenas com {marker}, sem usar ferramentas.",
    }
    first = finish(client, start(client, request))
    report["initial"] = entry(first, marker)
    if args.account_state == "expired":
        return False
    if report["initial"]["status"] != "completed" or not report["initial"]["expectedResponse"]:
        return False

    if args.authorize_attempts == 1:
        return True
    if getattr(args, "cancel_after_response", False):
        report["cancellation"] = cancel_run(client, request, marker)
        return report["cancellation"]["requested"] and report["cancellation"]["status"] == "cancelled"
    linked = continue_run(client, request, first, report, marker)
    continuation = report["continuation"]
    continued = (
        linked
        and continuation["status"] == "completed"
        and continuation["expectedResponse"]
    )
    if args.authorize_attempts == 2 or not continued:
        return continued
    report["cancellation"] = cancel_run(client, request, marker)
    return report["cancellation"]["requested"] and report["cancellation"]["status"] == "cancelled"


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--runtime", required=True, choices=["claude", "codex", "opencode"])
    parser.add_argument("--model")
    parser.add_argument("--report", required=True, type=Path)
    parser.add_argument("--account-state", choices=["available", "expired"], default="available")
    parser.add_argument("--authorize-attempts", required=True, type=int, choices=range(1, CASES + 1))
    parser.add_argument("--claude-max-cost", type=float, default=0.10)
    parser.add_argument("--cancel-after-response", action="store_true",
                        help="Reserve a segunda e última tentativa para cancelar em vez de retomar.")
    args = parser.parse_args()
    if args.cancel_after_response and args.authorize_attempts != 2:
        parser.error("O cancelamento após a resposta requer exatamente duas tentativas.")
    attempts = args.authorize_attempts
    if args.account_state == "expired" and attempts != 1:
        parser.error("Para uma conta expirada autorize só uma tentativa.")
    if not os.environ.get("ADE_BIN"):
        parser.error("Aponte ADE_BIN para a CLI da ADE a validar.")
    if not math.isfinite(args.claude_max_cost) or args.claude_max_cost <= 0:
        parser.error("Informe um limite positivo em USD por tentativa Claude.")

    report = {
        "runtime": args.runtime, "platform": platform.system(), "environment": "local",
        "declaredAccountState": args.account_state, "authorizedAttempts": attempts,
        "result": "needs-review", "attempts": 0,
    }
    try:
        with CLI.open("rb") as package:
            report["cliSha256"] = hashlib.file_digest(package, "sha256").hexdigest()
        report["cliVersion"] = cli_version(args.runtime)
        if report["cliVersion"] is not None:
            with tempfile.TemporaryDirectory(prefix="ade-auth-cli-") as tmp, LimitedClient(tmp, report) as client:
                if exercise(client, args, report):
                    report["result"] = "passed"
    except (OSError, RuntimeError, TimeoutError, subprocess.TimeoutExpired):
        # Provider diagnostics may contain private data and are excluded from the report.
        report["result"] = "test-error"
    args.report.parent.mkdir(parents=True, exist_ok=True)
    args.report.write_text(json.dumps(report, indent=2) + "\n", encoding="utf-8")
    print("Matriz sanitizada:", report["result"])
    return 0 if report["result"] == "passed" else 1


if __name__ == "__main__":
    raise SystemExit(main())
