"""Validate self-hosted Chat Completions over loopback HTTP and HTTPS."""

import argparse
import json
import os
import tempfile
from pathlib import Path
from urllib.parse import urlsplit
from uuid import uuid4

from driver import Client


def fixture(client, endpoint, model, reference):
    config = client.call("workspace", workspace=client.ws)["config"]
    config["providers"] = [{
        "id": "test", "name": "Homologação", "url": endpoint,
        "credential": reference,
    }]
    common = {"runtime": "builtin", "provider": "test", "model": model, "timeout": 90}
    config["agents"] = [
        {**common, "id": "plain", "name": "Texto", "tools": [], "maxTokens": 256},
        {**common, "id": "reader", "name": "Leitura", "tools": ["read"], "maxTokens": 512},
        {**common, "id": "short", "name": "Limite", "tools": [], "maxTokens": 1},
    ]
    client.call("saveConfig", workspace=client.ws, config=config)


def start(client, text, agent="plain"):
    return client.call("start", workspace=client.ws, agent=agent, mode="read", prompt=text)


def finish(client, run):
    if run["finished"] is None:
        client.terminal(run["id"], timeout=105)
    return client.call("details", id=run["id"], limit=300)


def check(client, details, expected):
    return client.call("evaluate", id=details["run"]["id"], kind="contains", expected=expected)["passed"]


def cancel_stream(client):
    run = start(client, "List 200 integers in order, one per line. Start now.")
    if run["finished"] is not None:
        return False
    event = client.wait(
        lambda value: (
            value.get("event") == "event" and value["data"]["id"] == run["id"]
            and value["data"]["kind"] == "delta"
        ) or (
            value.get("event") == "run" and value["data"]["id"] == run["id"]
            and value["data"]["finished"] is not None
        ),
        timeout=40,
    )
    if event["event"] != "event":
        return False
    client.call("cancel", id=run["id"])
    return finish(client, run)["run"]["status"] == "cancelled"


def run_cases(client, result):
    (client.project / "marker.txt").write_text("ORBIT-4821\n", encoding="utf-8")
    tool_prompt = "Use the read_file tool on marker.txt. Reply with the file contents."
    preview = client.call("compose", workspace=client.ws, agent="reader", prompt=tool_prompt, mode="read")
    result["contextPreview"] = (
        preview["capabilities"]["tools"] is True and preview["tools"] == ["read"]
        and tool_prompt in preview["composed"]
    )
    normal = finish(client, start(client, "Reply with exactly ORBIT-4821."))
    result["stream"] = (
        check(client, normal, "ORBIT-4821")
        and any(event["kind"] == "delta" for event in normal["events"])
    )
    result["tokensReported"] = normal["run"]["tokens"] is not None
    result["costUnknown"] = normal["run"]["cost"] is None

    used_tool = finish(client, start(client, tool_prompt, agent="reader"))
    result["toolRead"] = (
        check(client, used_tool, "ORBIT-4821") and used_tool["run"]["toolCalls"] > 0
    )
    incomplete = finish(client, start(client, "Write ten sentences about the moon.", agent="short"))
    result["incompleteRejected"] = "Resposta incompleta" in (incomplete["run"]["error"] or "")
    deliberate_regression = finish(client, start(client, "Reply with exactly WRONG-4821."))
    result["regressionDetected"] = (
        deliberate_regression["run"]["status"] == "completed"
        and check(client, deliberate_regression, "WRONG-4821")
        and not check(client, deliberate_regression, "ORBIT-4821")
    )
    result["cancelledDuringStream"] = cancel_stream(client)


def validate_url(parser, value, scheme):
    parts = urlsplit(value)
    if (
        parts.scheme != scheme or parts.hostname not in {"127.0.0.1", "localhost", "::1"}
        or parts.username is not None or parts.query or parts.fragment
    ):
        parser.error(f"Use somente um endpoint {scheme.upper()} de loopback sem credencial na URL.")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--http", required=True)
    parser.add_argument("--https", required=True)
    parser.add_argument("--model", required=True)
    parser.add_argument("--key-file", required=True, type=Path)
    parser.add_argument("--report", required=True, type=Path)
    args = parser.parse_args()
    validate_url(parser, args.http, "http")
    validate_url(parser, args.https, "https")
    if not os.environ.get("ADE_BIN"):
        parser.error("Aponte ADE_BIN para a CLI da ADE a validar.")
    key = args.key_file.read_text(encoding="utf-8").strip()
    if not key:
        parser.error("Informe um arquivo com a chave descartável do servidor HTTPS.")
    report = {"http": {}, "https": {}, "status": "needs-review"}
    try:
        with tempfile.TemporaryDirectory(prefix="ade-model-http-") as tmp, Client(tmp) as client:
            report["adeVersion"] = client.call("bootstrap")["version"]
            fixture(client, args.http, args.model, "")
            run_cases(client, report["http"])
        with tempfile.TemporaryDirectory(prefix="ade-model-https-") as tmp, Client(tmp) as client:
            fixture(client, args.https, args.model, "homologacao-" + uuid4().hex)
            credential = {"workspace": client.ws, "id": "test"}
            client.call("credential", **credential, value="invalid-" + uuid4().hex)
            try:
                invalid = finish(client, start(client, "Reply with OK."))
                report["https"]["invalidCredentialRejected"] = (
                    "Provedor HTTP 401" in (invalid["run"]["error"] or "")
                )
                client.call("credential", **credential, value=key)
                run_cases(client, report["https"])
            finally:
                client.call("credential", **credential, delete=True)
        if all(
            value for scheme in ("http", "https")
            for name, value in report[scheme].items() if name != "tokensReported"
        ):
            report["status"] = "passed"
    except (OSError, RuntimeError, TimeoutError):
        report["status"] = "test-error"
    args.report.parent.mkdir(parents=True, exist_ok=True)
    args.report.write_text(json.dumps(report, indent=2) + "\n", encoding="utf-8")
    print("Matriz HTTP/HTTPS:", report["status"])
    return 0 if report["status"] == "passed" else 1


if __name__ == "__main__":
    raise SystemExit(main())
