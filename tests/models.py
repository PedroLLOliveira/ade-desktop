"""Local OpenAI-compatible provider. The test never contacts a paid service."""

import json
import tempfile
import threading
import time
from contextlib import contextmanager
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

from driver import ROOT, Client

CASES = [
    {
        "id": "mars",
        "name": "Marte",
        "input": "Qual é o quarto planeta?",
        "expected": "Marte",
    },
    {
        "id": "earth",
        "name": "Terra",
        "input": "Qual é o terceiro planeta?",
        "expected": "Terra",
    },
]
AGENTS = [
    {
        "id": name,
        "name": title,
        "runtime": "builtin",
        "provider": "test",
        "model": name,
        "tools": [],
    }
    for name, title in [("atlas", "Atlas"), ("luna", "Luna")]
]


def tool(name, **params):
    return {
        "id": "call_" + name,
        "type": "function",
        "function": {"name": name, "arguments": json.dumps(params)},
    }


def answer(body):
    model = body["model"]
    messages = body["messages"]
    query = messages[0]["content"]
    history = [json.loads(m["content"]) for m in messages if m["role"] == "tool"]
    names = [t["function"]["name"] for t in body.get("tools", [])]
    if model == "delegate-flow" and not history:
        return [tool("delegate", agent="slow-child", prompt="Execute a etapa filha.")]
    if model == "flow-partial" and not history:
        assert "list_files" in names
        return [tool("list_files", path="")]
    if model == "judge":
        assert not names
        return '~~~json\n{"passed":true,"reason":"Coerente"}\n~~~'
    if model in ["tools", "refusal"]:
        assert set(names) == {
            "list_files",
            "read_file",
            "search",
            "write_file",
            "run_command",
            "mcp_0_0",
            "delegate",
        }, names
        if not history:
            return [tool("read_file", path="entrada.txt")]
        word = history[0]["content"]
        if len(history) == 1:
            return [
                tool("write_file", path="saida.txt", content=word + "!"),
                tool("run_command", argv=["node", "-e", "console.log('ok-local')"]),
                tool("mcp_0_0", value=word),
                tool("delegate", agent="child", prompt="Leia o dado selecionado."),
            ]
        assert len(history) == 5, history
        if model == "refusal":
            assert all("error" in h for h in history[2:]), history
            return "Permissões recusadas"
        assert history[2]["stdout"].strip() == "ok-local", history
        assert history[3]["content"][0]["text"] == "Eco MCP " + word, history
        assert history[4]["result"] == "Etapa filha", history
        return "Concluído " + word
    if model == "limited":
        assert names == ["list_files", "read_file", "delegate"], names
        if not history:
            return [tool("delegate", agent="child", prompt="Leia o dado selecionado.")]
        assert history[0]["result"] == "Etapa filha", history
        return "Filho limitado"
    if model == "child":
        assert names == (
            ["list_files", "read_file"]
            if "somente de leitura" in query
            else ["list_files", "read_file", "search", "write_file", "run_command"]
        ), names
        return "Etapa filha"
    if model == "slow":
        time.sleep(0.65)
        return messages[-1]["content"]
    if model == "luna" and "regressão" in query and "quarto" in query:
        return "Júpiter"
    return "Marte" if "quarto" in query else "Terra"


class Handler(BaseHTTPRequestHandler):
    answer = staticmethod(answer)

    def log_message(self, *_):
        pass

    def do_POST(self):
        assert self.path == "/v1/chat/completions"
        body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        self.chat(body)

    def chat(self, body):
        assert body["stream"] is True
        self.server.requests.append(body["model"])
        if body["model"] == "rate-limit" or (
            body["model"] == "flow-rate-limit"
            and self.server.requests.count("flow-rate-limit") == 1
        ):
            self.send_response(429)
            self.send_header("Content-Length", "0")
            self.end_headers()
            return
        if body["model"] == "slow-child":
            time.sleep(8)
        if body["model"] == "flow-slow" or (
            body["model"] == "flow-partial"
            and any(m["role"] == "tool" for m in body["messages"])
        ):
            time.sleep(2.5)
        result = self.answer(body)
        usage = {"prompt_tokens": 120, "completion_tokens": 20}
        if body["model"] == "luna":
            payload = json.dumps(
                {
                    "choices": [
                        {"message": {"content": result}, "finish_reason": "stop"}
                    ],
                    "usage": usage,
                }
            ).encode()
            mime = "application/json"
        else:
            chunks = []

            def send(delta, reason=None):
                chunks.append({"choices": [{"delta": delta, "finish_reason": reason}]})

            if isinstance(result, str):
                send({"content": result[:3]})
                send({"content": result[3:]}, "stop")
            else:
                for i, item in enumerate(result):
                    args = item["function"]["arguments"]
                    item["function"]["arguments"] = args[:2]
                    send({"tool_calls": [{"index": i, **item}]})
                    send(
                        {
                            "tool_calls": [
                                {"index": i, "function": {"arguments": args[2:]}}
                            ]
                        }
                    )
                send({}, "tool_calls")
            if body["model"] != "unknown":
                chunks.append({"choices": [], "usage": usage})
            payload = (
                "".join(
                    "data: " + json.dumps(c, ensure_ascii=False) + "\r\n\r\n"
                    for c in chunks
                )
                + "data: [DONE]\n\n"
            ).encode()
            mime = "text/event-stream; charset=utf-8"
        self.send_response(200)
        self.send_header("Content-type", mime)
        self.send_header("Content-Length", str(len(payload)))
        self.end_headers()
        try:
            for index in range(0, len(payload), 61):
                self.wfile.write(payload[index : index + 61])
        except (BrokenPipeError, ConnectionResetError):
            pass


@contextmanager
def endpoint(handler=Handler):
    server = ThreadingHTTPServer(("127.0.0.1", 0), handler)
    server.requests = []
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    try:
        yield server
    finally:
        server.shutdown()
        server.server_close()
        thread.join()


def provider(server):
    return {
        "id": "test",
        "name": "Simulador local",
        "url": f"http://127.0.0.1:{server.server_port}/v1",
        "inputPrice": 1.0,
        "outputPrice": 2.0,
    }


def exercise(c, server):
    cfg = c.call("workspace", workspace=c.ws)["config"]
    cfg["policy"].update({"commands": True, "concurrency": 1})
    cfg["providers"] = [provider(server)]
    cfg["agents"] = list(AGENTS)
    for name in [
        "tools",
        "refusal",
        "judge",
        "slow",
        "child",
        "limited",
        "unknown",
        "budget",
        "missingusage",
        "rate-limit",
    ]:
        agent = {**AGENTS[0], "id": name, "name": name, "model": name}
        if name in ["tools", "refusal"]:
            agent.update(
                tools=["read", "search", "write", "command", "delegate", "mcp:echo"],
                delegates=["child"],
            )
        if name == "child":
            agent.update(tools=["read", "write", "command", "search"])
        if name == "limited":
            agent.update(tools=["read", "delegate"], delegates=["child"])
        if name == "budget":
            agent.update(maxCost=0.000001)
        if name == "missingusage":
            agent.update(model="unknown", maxCost=0.5)
        cfg["agents"].append(agent)
    cfg["adapters"] = [
        {
            "id": "echo",
            "kind": "mcp",
            "name": "Echo",
            "command": ["node", str(ROOT / "tests/fixtures/mcp.mjs")],
        }
    ]
    c.call("saveConfig", workspace=c.ws, config=cfg)

    def start(name, query="Teste", mode="read"):
        row = c.call("start", workspace=c.ws, agent=name, prompt=query, mode=mode)
        assert row["status"] != "blocked", row
        return row["id"]

    def wait_event(run, kind):
        return c.wait(
            lambda v: (
                v.get("event") == "event"
                and v["data"]["id"] == run
                and v["data"]["kind"] == kind
            )
        )["data"]

    for agent in AGENTS:
        for case in CASES:
            id = start(agent["id"], case["input"])
            row = c.terminal(id)
            assert (
                row["status"] == "completed"
                and row["tokens"] == 140
                and abs(row["cost"] - 0.00016) < 1e-10
            ), row
            assert c.call(
                "evaluate", id=id, kind="contains", expected=case["expected"]
            )["passed"]
    assert c.call("evaluate", id=id, kind="model", judge="judge", expected="Terra")[
        "passed"
    ]
    evaluation = c.call(
        "evaluate",
        id=id,
        kind="command",
        command="""node -e "let x=JSON.parse(require('fs').readFileSync(0)); process.exit(x.response===x.expected?0:1)" """,
        expected="Terra",
    )
    assert evaluation["passed"], evaluation
    id = start("luna", "regressão " + CASES[0]["input"])
    c.terminal(id)
    assert not c.call("evaluate", id=id, kind="contains", expected="Marte")["passed"]
    assert c.call("details", id=id)["result"] == "Júpiter"
    print("OK dois modelos, dois casos, três avaliadores e evidência de regressão")
    (c.project / "entrada.txt").write_text("Órbita")
    for model, allow in [("tools", True), ("refusal", False)]:
        id = start(model, mode="isolated")
        for title in ["Executar comando", "Usar ferramenta MCP", "Delegar tarefa"]:
            ev = wait_event(id, "permission")
            p = next(
                e["data"] for e in c.call("events", id=id) if e["seq"] == ev["seq"]
            )
            assert p["title"] == title, p
            c.call("approve", id=p["id"], allow=allow)
        row = c.terminal(id)
        assert (
            row["status"] == "completed"
            and row["toolCalls"] == 5
            and row["tokens"] == 420
        ), row
        assert c.call("changes", id=id)[0]["path"] == "saida.txt"
        assert not (c.project / "saida.txt").exists()
        child = [r for r in c.call("runs", workspace=c.ws) if r["parent"] == id]
        assert len(child) == int(allow), child
        if allow:
            assert c.call("details", id=child[0]["id"])["input"]["tools"] == [
                "read",
                "write",
                "command",
                "search",
            ]
    id = start("limited")
    wait_event(id, "permission")
    p = next(e["data"] for e in c.call("events", id=id) if e["kind"] == "permission")
    assert p["request"]["tools"] == ["read"], p
    c.call("approve", id=p["id"], allow=True)
    assert c.terminal(id)["summary"] == "Filho limitado"
    print("OK SSE, leitura, escrita isolada, comando, MCP, delegação e recusa")
    id = start("slow")
    wait_event(id, "turn")
    c.call("redirect", id=id, text="Nova instrução")
    assert c.terminal(id)["summary"] == "Nova instrução"
    id = start("slow")
    wait_event(id, "turn")
    c.call("cancel", id=id)
    assert c.terminal(id)["status"] == "cancelled"
    row = c.terminal(start("unknown"))
    assert (
        row["cost"] is None and row["tokens"] is None and row["status"] == "completed"
    )
    assert c.terminal(start("missingusage"))["status"] == "failed"
    assert c.terminal(start("budget"))["status"] == "failed"
    limited = c.terminal(start("rate-limit"))
    assert limited["status"] == "failed" and "Provedor HTTP 429" in limited["error"]
    assert limited["tokens"] is None and limited["cost"] is None
    assert "budget" not in server.requests
    print("OK redirecionamento, cancelamento, custo desconhecido e limite de gasto")


def flow_limits(c, server, triggered=False):
    cfg = c.call("workspace", workspace=c.ws)["config"]
    cfg["providers"] = [provider(server)]
    cfg["policy"]["concurrency"] = 2
    cfg["agents"] = [
        {
            "id": "flow-test",
            "name": "Teste",
            "runtime": "builtin",
            "model": "flow-rate-limit",
            "provider": "test",
            "maxCost": 0.02,
            "maxTokens": 100,
        },
    ]
    c.call("saveConfig", workspace=c.ws, config=cfg)
    spec = {
        "version": 2,
        "id": "limits",
        "name": "Limites",
        "timeout": 12,
        "maxCost": 0.1,
        "maxConcurrentSteps": 1,
        "steps": [
            {
                "id": "one",
                "name": "Primeira",
                "after": [],
                "condition": "success",
                "approval": False,
                "attempts": 2,
                "timeout": 8,
                "task": {"agent": "flow-test", "prompt": "Observe a órbita"},
            },
            {
                "id": "two",
                "name": "Segunda",
                "after": [],
                "condition": "success",
                "approval": False,
                "attempts": 1,
                "task": {"agent": "flow-test", "prompt": "Observe a segunda órbita"},
            },
        ],
    }

    def run_flow():
        if triggered:
            trigger_id = f"limits-{len(server.requests)}"
            c.call("flowTriggerSave", workspace=c.ws,
                   trigger={"id": trigger_id, "source": "ci:fixture", "spec": spec})
            batch = c.call("flowTrigger", workspace=c.ws, id=trigger_id,
                           event=f"case-{len(server.requests)}")
        else:
            batch = c.call("flowStart", workspace=c.ws, spec=spec)
        return c.wait(
            lambda msg: (
                msg.get("event") == "flow"
                and msg["data"]["id"] == batch["id"]
                and msg["data"]["finished"] is not None
            )
        )["data"]

    done = run_flow()
    assert done["status"] == "completed", done
    (first,) = done["nodes"]["one"]["runs"]
    (second,) = done["nodes"]["two"]["runs"]
    events = c.call("events", id=first)
    (retry,) = [event["data"] for event in events if event["kind"] == "retry"]
    assert retry["httpStatus"] == 429 and retry["delaySeconds"] >= 1, retry
    assert c.call("run", id=first)["finished"] <= c.call("run", id=second)["started"]
    assert server.requests.count("flow-rate-limit") == 3
    spec.pop("maxConcurrentSteps")
    spec["maxCost"] = 0.03
    done = run_flow()
    assert done["status"] == "completed", done
    (first,) = done["nodes"]["one"]["runs"]
    (second,) = done["nodes"]["two"]["runs"]
    assert c.call("run", id=first)["finished"] <= c.call("run", id=second)["started"]
    assert all(node["reserved"] == 0 for node in done["nodes"].values())

    cfg["agents"][0]["model"] = "unknown"
    c.call("saveConfig", workspace=c.ws, config=cfg)
    paused = run_flow()
    assert paused["status"] == "uncertain", paused
    assert paused["nodes"]["one"]["reserved"] == 0.02
    assert paused["nodes"]["two"]["runs"] == []
    assert server.requests.count("unknown") == 1
    if triggered:
        try:
            c.call("flowTrigger", workspace=c.ws, id=paused["trigger"]["id"], event="next")
            raise AssertionError("Unknown usage must block the trigger")
        except RuntimeError as error:
            assert "reconciliação" in str(error), error
    with Client(c.data) as reopened:
        restored = reopened.call("flowState", workspace=c.ws, id=paused["id"])
        assert restored["nodes"]["one"]["reserved"] == 0.02
        review = reopened.call("flowReconcile", workspace=c.ws, id=paused["id"])
        assert not review["one"]["canRetry"]

    cfg["agents"][0]["model"] = "flow-slow"
    spec["steps"][0].update(timeout=1, attempts=1)
    c.call("saveConfig", workspace=c.ws, config=cfg)
    timed_out = run_flow()
    assert timed_out["status"] == "uncertain", timed_out
    (timed_out_run,) = timed_out["nodes"]["one"]["runs"]
    assert "Tempo limite excedido" in c.call("run", id=timed_out_run)["error"]
    assert timed_out["nodes"]["one"]["reserved"] == 0.02
    assert timed_out["nodes"]["two"]["runs"] == []
    cfg["agents"][0].update(model="flow-partial", tools=["read"])
    spec["steps"][0]["timeout"] = 2
    c.call("saveConfig", workspace=c.ws, config=cfg)
    partial = run_flow()
    assert partial["status"] == "uncertain", partial
    (partial_run,) = partial["nodes"]["one"]["runs"]
    spent = c.call("run", id=partial_run)
    assert spent["usageUnconfirmed"] and spent["cost"] > 0
    assert abs(partial["nodes"]["one"]["reserved"] + spent["cost"] - 0.02) < 1e-9
    assert partial["nodes"]["two"]["runs"] == []
    print(
        "OK concorrência, orçamento disputado, HTTP 429, retomada de reserva e prazo da etapa"
    )



def delegated_flow_cancellation(c, server):
    cfg = c.call("workspace", workspace=c.ws)["config"]
    cfg["providers"] = [provider(server)]
    cfg["policy"]["concurrency"] = 2
    cfg["agents"] = [
        {
            "id": "delegate-flow", "name": "Pai", "runtime": "builtin",
            "model": "delegate-flow", "provider": "test",
            "tools": ["delegate"], "delegates": ["slow-child"],
        },
        {
            "id": "slow-child", "name": "Filho", "runtime": "builtin",
            "model": "slow-child", "provider": "test", "tools": [],
        },
    ]
    c.call("saveConfig", workspace=c.ws, config=cfg)
    spec = {
        "version": 2, "id": "delegation", "name": "Limites da delegação",
        "timeout": 20, "maxDelegationDepth": 1,
        "steps": [{
            "id": "parent", "name": "Pai", "after": [], "condition": "success",
            "approval": False, "attempts": 1, "timeout": 4,
            "task": {"agent": "delegate-flow", "prompt": "Delegue ao filho.", "mode": "read"},
        }],
    }

    def event(parent, kind):
        return c.wait(lambda row: (
            row.get("event") == "event"
            and row["data"]["id"] == parent
            and row["data"]["kind"] == kind
        ))["data"]

    for explicit in (True, False):
        batch = c.call("flowStart", workspace=c.ws, spec=spec)["id"]
        wait = c.wait(lambda row: (
            row.get("event") == "event" and row["data"]["kind"] == "permission"
        ))["data"]
        parent = wait["id"]
        permission = next(
            row["data"] for row in c.call("events", id=parent) if row["seq"] == wait["seq"]
        )
        assert permission["title"] == "Delegar tarefa", permission
        c.call("approve", id=permission["id"], allow=True)
        delegated = event(parent, "child")
        child = next(
            row["data"]["id"] for row in c.call("events", id=parent)
            if row["seq"] == delegated["seq"]
        )
        event(child, "turn")
        if explicit:
            c.call("flowCancel", workspace=c.ws, id=batch)
        end = c.terminal(parent)
        assert end["status"] == ("cancelled" if explicit else "failed"), end
        if not explicit:
            assert "Tempo limite excedido" in end["error"], end
        child_end = c.terminal(child)
        assert child_end["parent"] == parent and child_end["status"] == "cancelled", child_end
    print("OK cancelamento do fluxo e prazo da etapa encerram o agente filho")


if __name__ == "__main__":
    with (
        endpoint() as server,
        tempfile.TemporaryDirectory(prefix="ade-models-") as data,
        Client(data) as client,
    ):
        exercise(client, server)

    with (
        endpoint() as server,
        tempfile.TemporaryDirectory(prefix="ade-flow-limits-") as data,
        Client(data) as client,
    ):
        flow_limits(client, server)
        delegated_flow_cancellation(client, server)

    with (
        endpoint() as server,
        tempfile.TemporaryDirectory(prefix="ade-trigger-limits-") as data,
        Client(data) as client,
    ):
        flow_limits(client, server, triggered=True)
