"""Bounded local providers, lost responses and reservations across ADE processes."""

import json
import tempfile
import time
from http.server import BaseHTTPRequestHandler
from pathlib import Path
from threading import Event

from driver import Client
from models import endpoint, provider
from sdk import reject

ECHO = "sensitive-synthetic-provider-error"


class Provider(BaseHTTPRequestHandler):
    def log_message(self, *_):
        pass

    def do_POST(self):
        req = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        model = req["model"]
        self.server.requests.append((model, time.monotonic()))
        count = sum(m == model for m, _ in self.server.requests)
        if model == "pending":
            self.server.started.set()
            self.server.release.wait(30)
            return
        if model == "offline":
            self.close_connection = True
            return
        if model in ("unauthorized", "malformed", "limited") or (model == "retry" and count <= 2):
            self.send_response(401 if model == "unauthorized" else 429)
            if model == "malformed":
                self.send_header("Retry-After", "unknown")
            elif model == "retry":
                self.send_header("Retry-After", "2" if count == 1 else "0")
            raw = ECHO.encode("ascii")
        else:
            self.send_response(200)
            raw = json.dumps({
                "choices": [{"message": {"content": "Aprovado"}, "finish_reason": "stop"}],
                "usage": {"prompt_tokens": 40, "completion_tokens": 20},
            }).encode("utf-8")
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(raw)))
        self.end_headers()
        try:
            self.wfile.write(raw)
        except (BrokenPipeError, ConnectionResetError):
            pass


def configure(client, server, model):
    config = client.call("workspace", workspace=client.ws)["config"]
    config["providers"] = [provider(server)]
    config["policy"]["concurrency"] = 2
    config["adapters"] = [{"id": "synthetic", "kind": "cli", "name": "CLI sem teto",
                          "command": ["ade-fixture-never-invoked"]}]
    agent = {"id": "bounded", "name": "Com teto", "model": model, "runtime": "builtin",
             "provider": "test", "tools": [], "maxCost": 0.02, "maxTokens": 60, "timeout": 11}
    config["agents"] = [
        agent, {**agent, "id": "unbounded", "maxCost": None},
        {**agent, "id": "large", "maxCost": 0.1},
        {**agent, "id": "delegated", "tools": ["delegate"], "delegates": ["bounded"]},
        {**agent, "id": "external", "runtime": "synthetic", "provider": "", "model": ""},
    ]
    client.call("saveConfig", workspace=client.ws, config=config)


def spec(other=None, attempts=3):
    step = {"id": "a", "name": "Primeira", "after": [], "condition": "success",
            "approval": False, "attempts": attempts, "timeout": 10,
            "task": {"agent": "bounded", "prompt": "Caso sintético", "mode": "read"}}
    steps = [step]
    if other:
        steps.append({**step, "id": "b", "name": "Segunda",
                      "task": {**step["task"], "agent": other}})
    return {"id": "budget", "version": 3, "name": "Orçamento", "timeout": 20, "maxCost": 0.03,
            "maxConcurrentSteps": 3, "maxDelegationDepth": 1, "steps": steps}


def run(client, request):
    started = client.call("flowStart", workspace=client.ws, spec=request)
    return client.wait(lambda m: m.get("event") == "flow"
                       and m["data"]["id"] == started["id"] and m["data"]["finished"] is not None)["data"]


def check_retries(client, server):
    configure(client, server, "retry")
    preview = client.call("flowPreview", workspace=client.ws, spec=spec("bounded"))
    assert preview["a"]["limits"] == {"maxCost": 0.02, "timeout": 10, "rateLimitRetries": 2,
                                        "delegationDepth": 0, "concurrentSteps": 2}
    for other, reason in [
        ("large", "dentro do orçamento"), ("unbounded", "dentro do orçamento"),
        ("delegated", "repartir o teto"), ("external", "limite de custo verificável"),
    ]:
        request = spec(other)
        preview = client.call("flowPreview", workspace=client.ws, spec=request)
        assert any(reason in text for text in preview["b"]["blocked"]), preview["b"]["blocked"]
        reject(lambda: client.call("flowStart", workspace=client.ws, spec=request), reason)
    assert not server.requests, "Uma etapa iniciou antes de validar o orçamento das demais"
    print("OK prévia e bloqueio do fluxo antes da primeira requisição")
    done = run(client, spec())
    assert done["status"] == "completed" and done["nodes"]["a"]["reserved"] == 0, done["error"]
    (attempt,) = done["nodes"]["a"]["runs"]
    events = client.call("events", id=attempt)
    delays = [event["data"]["delaySeconds"] for event in events if event["kind"] == "retry"]
    assert delays == [2, 2], delays
    assert len(server.requests) == 3
    assert all(b[1] - a[1] >= 1.95 for a, b in zip(server.requests, server.requests[1:]))
    (estimate,) = [event["data"]["estimatedMaxCost"] for event in events if event["kind"] == "turn"]
    assert 0 < done["cost"] < estimate <= 0.02
    assert abs(done["cost"] - 0.00008) < 1e-10
    print("OK Retry-After, espera progressiva e estimativa separada do gasto")
    for model, expected, category in [
        ("unauthorized", 1, "credentials"), ("malformed", 1, "rateLimit"),
        ("limited", 3, "rateLimit"), ("offline", 1, "network"),
    ]:
        configure(client, server, model)
        before = len(server.requests)
        stopped = run(client, spec("bounded"))
        node = stopped["nodes"]["a"]
        assert stopped["status"] == "uncertain" and node["reserved"] == 0.02, node["state"]
        assert not stopped["nodes"]["b"]["runs"] and len(server.requests) - before == expected
        (attempt,) = node["runs"]
        events = client.call("events", id=attempt)
        (failure,) = [event["data"] for event in events if event["kind"] == "providerFailure"]
        assert failure["category"] == category
        if model == "limited":
            assert [e["data"]["delaySeconds"] for e in events if e["kind"] == "retry"] == [1, 2]
        assert ECHO not in str([events, stopped, client.call("details", id=attempt)])
        assert "HTTP" in node["error"] or "rede" in node["error"]
    print("OK erro permanente, limite atingido, cabeçalho inválido e falha de rede sem repetição de efeitos")


def interrupted(data, server):
    with Client(data) as owner, Client(data) as observer:
        configure(owner, server, "pending")
        started = owner.call("flowStart", workspace=owner.ws, spec=spec("bounded"))
        args = {"workspace": owner.ws, "id": started["id"]}
        assert server.started.wait(12)
        current = observer.call("flowState", **args)
        first = current["nodes"]["a"]
        assert first["reserved"] == 0.02 and not current["nodes"]["b"]["runs"]
        try:
            observer.call("flowResume", **args)
        except RuntimeError:
            pass
        else:
            raise AssertionError("Duas instâncias assumiram o mesmo fluxo")
        owner.proc.kill()
        owner.proc.wait(timeout=8)
        server.release.set()
        for _ in range(60):
            current = observer.call("flowState", **args)
            if current["finished"] is not None:
                break
            time.sleep(0.1)
        else:
            raise AssertionError("A segunda instância não reconciliou o fluxo")
        node = current["nodes"]["a"]
        assert node["state"] == "uncertain" and node["reserved"] == 0.02, node["state"]
    with Client(data) as reopened:
        persisted = reopened.call("flowState", **args)
        assert persisted["nodes"]["a"]["reserved"] == 0.02
        review = reopened.call("flowReconcile", **args)["a"]
        assert not review["canRetry"] and review["attempt"] == first["run"]
        reject(lambda: reopened.call("flowResume", **args, decisions={"a": review["token"]}), "orçamento")
        assert not persisted["nodes"]["b"]["runs"]
        assert len([m for m, _ in server.requests if m == "pending"]) == 1
    print("OK duas instâncias, queda durante chamada, reserva persistida e reenvio bloqueado")


if __name__ == "__main__":
    with endpoint(Provider) as server, tempfile.TemporaryDirectory(prefix="ade-budget-") as temp:
        server.started, server.release = Event(), Event()
        try:
            with Client(temp) as c:
                check_retries(c, server)
            interrupted(Path(temp), server)
        finally:
            server.release.set()
