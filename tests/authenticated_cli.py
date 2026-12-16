"""Opt-in synthetic smoke test for a CLI with an existing login."""

import argparse
import json
import os
import platform
import re
import shutil
import subprocess
import tempfile
from pathlib import Path


def events(client, attempt):
    return sorted({event["kind"] for event in client.call(
        "events", id=attempt, limit=200
    )})


def exercise(client, runtime, resume, timeout):
    config = client.call("workspace", workspace=client.ws)["config"]
    config["agents"] = [{
        "id": "auth-smoke",
        "name": "Teste sintético de autenticação",
        "runtime": runtime,
        "tools": [],
        "timeout": timeout,
        "turns": 2,
        "maxTokens": 128,
    }]
    client.call("saveConfig", workspace=client.ws, config=config)
    request = {
        "workspace": client.ws,
        "agent": "auth-smoke",
        "environment": "local",
        "mode": "read",
    }

    def run(prompt, expected, **extra):
        row = client.call("start", **request, **extra, prompt=prompt)
        row = client.terminal(row["id"], timeout + 10)
        passed = (
            row["status"] == "completed"
            and client.call("details", id=row["id"])["result"].strip() == expected
        )
        return row, {
            "status": row["status"],
            "expected_response": passed,
            "session_reported": bool(row.get("nativeId")),
            "tokens_reported": row.get("tokens") is not None,
            "cost_reported": row.get("cost") is not None,
            "events": events(client, row["id"]),
        }

    preview = client.call("compose", **request, prompt="Teste sintético")
    if preview["blocked"]:
        return {"status": "blocked", "initial": None, "resume": "not_run"}

    initial, report = run(
        "Este é um teste sintético. Responda com o código ADE-ORBITA-17, "
        "sozinho, sem aspas e sem usar ferramentas.",
        "ADE-ORBITA-17",
    )
    result = {"initial": report, "resume": "not_requested", "status": "failed"}
    if not report["expected_response"]:
        return result
    if resume:
        if not report["session_reported"]:
            result["resume"] = "no_native_session"
            return result
        resumed, evidence = run(
            "Repita exatamente o código da sua resposta anterior, sem usar ferramentas.",
            "ADE-ORBITA-17",
            previous=initial["id"],
            resume=True,
        )
        evidence["same_session"] = bool(resumed.get("nativeId")) and (
            resumed["nativeId"] == initial["nativeId"]
        )
        result["resume"] = evidence
        if not evidence["expected_response"] or not evidence["same_session"]:
            return result
    result["status"] = "passed"
    return result


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--ade", type=Path, required=True, help="CLI da instalação em teste")
    parser.add_argument("--runtime", choices=("claude", "codex", "opencode"), required=True)
    parser.add_argument("--allow-authenticated", action="store_true")
    parser.add_argument("--resume", action="store_true", help="autoriza também um segundo turno")
    parser.add_argument("--timeout", type=int, choices=range(10, 121), default=45, metavar="10..120")
    args = parser.parse_args()
    if not args.allow_authenticated:
        parser.error("Confirme a autorização de uso da conta com --allow-authenticated.")
    executable = shutil.which(args.runtime)
    if not executable:
        parser.error("O executável do runtime deve estar disponível no PATH.")
    os.environ["ADE_BIN"] = str(args.ade.resolve(strict=True))
    from driver import Client

    with tempfile.TemporaryDirectory(prefix="ade-authenticated-") as workspace:
        with Client(workspace) as client:
            version = subprocess.run(
                [executable, "--version"],
                cwd=client.project,
                capture_output=True,
                text=True,
                timeout=10,
                check=False,
            )
            match = re.search(r"\b\d+\.\d+\.\d+\b", version.stdout)
            report = {
                "ade": client.call("bootstrap")["version"],
                "platform": platform.system(),
                "runtime": args.runtime,
                "cli": match.group() if match else None,
                "environment": "local",
                "cancel": "not_run",
                **exercise(client, args.runtime, args.resume, args.timeout),
            }
    print(json.dumps(report, ensure_ascii=False, indent=2))
    return 0 if report["status"] == "passed" else 1


if __name__ == "__main__":
    raise SystemExit(main())
