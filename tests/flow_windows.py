"""Exercise durable flows with two Tauri processes, the CLI and a local model."""

from desktop import Driver, Path, cli, json, os, signal, tempfile, testing, time
from models import Handler, endpoint, provider, tool
from threading import Event


class FlowModel(Handler):
    release_child = Event()
    release_timeout = Event()
    release_budget = Event()

    def do_POST(self):
        request = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        model = request["model"]
        self.server.requests.append(model)
        message = {"content": "Concluído"}
        if model == "leader" and not any(m["role"] == "tool" for m in request["messages"]):
            message = {"tool_calls": [tool("delegate", agent="child", prompt="Verificar")]}
        if model == "child":
            self.release_child.wait(15)
        if model == "timeout":
            self.release_timeout.wait(15)
        if model == "priced":
            self.release_budget.wait(15)
        body = json.dumps({
            "choices": [{
                "message": message,
                "finish_reason": "tool_calls" if "tool_calls" in message else "stop",
            }],
            "usage": {"prompt_tokens": 120, "completion_tokens": 20},
        }).encode()
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        try:
            self.wfile.write(body)
        except (BrokenPipeError, ConnectionResetError):
            pass


def until(check, description, seconds=20):
    deadline = time.monotonic() + seconds
    while time.monotonic() < deadline:
        result = check()
        if result:
            return result
        time.sleep(0.06)
    raise AssertionError(description)


def rejected(call, action, **params):
    try:
        call(action, **params)
    except RuntimeError:
        return
    raise AssertionError(action + " aceitou um pedido inválido")


def stage(id, agent, after=()):
    return {
        "id": id,
        "name": id,
        "after": list(after),
        "condition": "success",
        "approval": False,
        "attempts": 1,
        "task": {"agent": agent, "prompt": f"Executar {id}"},
    }


def exercise(owner, other, root, server):
    ws = cli("open", roots=[str(root)])["id"]
    cli("trust", workspace=ws, trusted=True)
    cfg = cli("workspace", workspace=ws)["config"]
    cfg["providers"] = [provider(server)]
    cfg["agents"] = [
        {"id": name, "name": name, "runtime": "builtin", "model": name, "provider": "test",
         "tools": ["read", "delegate"] if name == "leader" else [],
         "delegates": ["child"] if name == "leader" else [],
         **({"maxCost": 0.002, "maxTokens": 128} if name == "priced" else {})}
        for name in ["leader", "child", "independent", "priced", "timeout"]
    ]
    cli("saveConfig", workspace=ws, config=cfg)
    owner.start()
    other.start()

    def state(id):
        return cli("flowState", workspace=ws, id=id)

    def finished(id, status):
        batch = state(id)
        return batch if batch["status"] == status else None

    spec = {
        "id": "ownership", "name": "Instâncias", "version": 2, "timeout": 25,
        "steps": [stage("independent", "independent"), stage("leader", "leader"),
                  stage("review", "independent", ["leader"])],
    }

    def permission(id):
        batch = state(id)
        node = batch["nodes"]["leader"]
        if not node.get("run") or node["state"] != "running":
            return None
        detail = owner.call("details", id=node["run"])
        if detail["run"]["status"] == "waiting":
            return next((event["data"] for event in reversed(detail["events"])
                         if event["kind"] == "permission"), None)
        return None

    def delegate(id):
        run = state(id)["nodes"]["leader"]["run"]
        child = next((e["data"]["id"] for e in cli("events", id=run)
                      if e["kind"] == "child"), None)
        if child and cli("run", id=child)["status"] == "running":
            return child
        return None

    requested = owner.call("flowStart", workspace=ws, spec=spec)
    cancel_id = requested["id"]
    first = until(lambda: permission(cancel_id), "A primeira janela não recebeu a permissão")
    run_id = state(cancel_id)["nodes"]["leader"]["run"]
    assert owner.call("details", id=run_id)["permissionLocal"]
    assert not other.call("details", id=run_id)["permissionLocal"]
    rejected(other.call, "approve", id=first["id"], allow=True)
    owner.call("approve", id=first["id"], allow=True)
    rejected(owner.call, "approve", id=first["id"], allow=True)
    child = until(lambda: delegate(cancel_id), "O filho não iniciou antes do cancelamento")
    cli("flowCancel", workspace=ws, id=cancel_id)
    stopped = until(lambda: finished(cancel_id, "cancelled"), "A CLI não cancelou o fluxo da janela")
    assert stopped["nodes"]["leader"]["state"] == "uncertain"
    assert cli("run", id=child)["status"] == "cancelled"
    assert stopped["nodes"]["review"]["runs"] == []

    crash_id = owner.call("flowStart", workspace=ws, spec=spec)["id"]
    next_permission = until(lambda: permission(crash_id), "Sem permissão antes da interrupção")
    owner.call("approve", id=next_permission["id"], allow=True)
    child = until(lambda: delegate(crash_id), "O filho não iniciou antes da interrupção")
    original = until(
        lambda: (node if (node := state(crash_id)["nodes"]["independent"])["state"] == "completed" else None),
        "Sem checkpoint do ramo independente",
    )
    os.kill(next_permission["ownerPid"], signal.SIGKILL)
    owner.session = ""
    interrupted = until(lambda: finished(crash_id, "interrupted"), "A CLI não reconciliou o proprietário encerrado")
    assert interrupted["nodes"]["leader"]["state"] == "uncertain"
    assert cli("run", id=child)["status"] == "interrupted"
    reviews = other.call("flowReconcile", workspace=ws, id=crash_id)
    assert reviews["leader"]["evidence"]["children"][0]["id"] == child
    assert reviews["leader"]["canRetry"]
    rejected(other.call, "flowResume", workspace=ws, id=crash_id)
    other.call("flowResume", workspace=ws, id=crash_id, decisions={"leader": reviews["leader"]["token"]})

    def new_permission():
        current = state(crash_id)["nodes"]["leader"]
        if current.get("run") and current["run"] != reviews["leader"]["attempt"]:
            return next((event["data"] for event in reversed(cli("events", id=current["run"]))
                         if event["kind"] == "permission"), None)
        return None

    new = until(new_permission, "A nova tentativa precisa de uma nova permissão")
    assert new["id"] != next_permission["id"]
    rejected(other.call, "approve", id=next_permission["id"], allow=True)
    FlowModel.release_child.set()
    other.call("approve", id=new["id"], allow=True)
    done = until(lambda: finished(crash_id, "completed"), "O fluxo retomado não terminou")
    assert done["nodes"]["independent"]["state"] == "reused"
    assert done["nodes"]["independent"]["run"] == original["run"]
    assert len(done["nodes"]["leader"]["runs"]) == 2
    assert len(done["nodes"]["review"]["runs"]) == 1

    budget = {**spec, "id": "budget", "maxCost": 0.003,
              "steps": [stage("first", "priced"), stage("second", "priced")]}
    budget_id = other.call("flowStart", workspace=ws, spec=budget)["id"]
    until(lambda: "priced" in server.requests, "A primeira etapa não reservou o orçamento")
    reserved = state(budget_id)["nodes"]
    assert reserved["first"]["reserved"] == 0.002
    assert reserved["second"]["state"] == "pending" and reserved["second"]["runs"] == []
    FlowModel.release_budget.set()
    paid = until(lambda: finished(budget_id, "completed"), "O fluxo com orçamento não terminou")
    assert paid["status"] == "completed" and 0 < paid["cost"] < budget["maxCost"]
    timed = other.call("flowStart", workspace=ws, spec={
        **spec, "id": "timeout", "timeout": 1, "steps": [stage("timeout", "timeout")],
    })
    timeout_id = timed["id"]
    result = until(lambda: finished(timeout_id, "failed") or finished(timeout_id, "uncertain"),
                   "O fluxo extrapolou o tempo sem encerrar")
    assert "Tempo" in (result.get("error") or result["nodes"]["timeout"]["error"])
    assert server.requests.count("priced") == 2


if __name__ == "__main__":
    with tempfile.TemporaryDirectory(prefix="ade-flow-windows-") as tmp:
        data = Path(tmp)
        root = data / "project"
        root.mkdir()
        with testing(data) as owner, endpoint(FlowModel) as server:
            other = Driver()
            try:
                exercise(owner, other, root, server)
            finally:
                FlowModel.release_child.set()
                FlowModel.release_timeout.set()
                FlowModel.release_budget.set()
                other.stop()
    print("OK duas janelas, CLI, checkpoint, permissão, cancelamento, orçamento e tempo")
