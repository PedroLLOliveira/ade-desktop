"""Verify adjustments in the real desktop with controlled local provider turns."""

import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

from desktop import Path, cli, json, tempfile, testing
from models import provider

MODELS = ["atlas", "luna", "ultimo", "falha", "cancelado"]


class Handler(BaseHTTPRequestHandler):
    def log_message(self, *_):
        pass

    def do_POST(self):
        assert self.path == "/v1/chat/completions"
        body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        model = body["model"]
        requests = self.server.received[model]
        requests.append(body["messages"])
        if len(requests) == 1:
            self.server.arrived[model].set()
            assert self.server.release[model].wait(45)
        if model == "falha" and len(requests) > 1:
            self.send_error(503)
            return
        result = json.dumps(
            {
                "choices": [
                    {"message": {"content": f"Resultado de {model}"}, "finish_reason": "stop"}
                ],
                "usage": {"prompt_tokens": 10, "completion_tokens": 10},
            }
        ).encode()
        try:
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(result)))
            self.end_headers()
            self.wfile.write(result)
        except (BrokenPipeError, ConnectionResetError):
            pass


def exercise(d, server):
    ws = cli("sample")["id"]
    cli("trust", workspace=ws, trusted=True)
    cfg = cli("workspace", workspace=ws)["config"]
    cfg["providers"] = [provider(server)]
    cfg["policy"]["concurrency"] = 6
    cfg["agents"] = [
        {
            "id": model,
            "name": model.title(),
            "runtime": "builtin",
            "provider": "test",
            "model": model,
            "turns": 1 if model == "ultimo" else 4,
        }
        for model in MODELS
    ]
    cfg["adapters"] = [
        {
            "id": "externo",
            "name": "Executor externo",
            "kind": "cli",
            "command": ["sh", "-c", "sleep 60"],
        }
    ]
    cli("saveConfig", workspace=ws, config=cfg)
    spec = {
        "id": "orbita-ajustes",
        "name": "Validação orbital",
        "version": 1,
        "timeout": 90,
        "steps": [
            {
                "id": name,
                "name": name.title(),
                "after": [],
                "condition": "success",
                "approval": False,
                "attempts": 1,
                "task": {
                    **({"agent": name} if name in MODELS else {"runtime": name}),
                    "prompt": f"Verificar altitude em {name}",
                    "mode": "read",
                },
            }
            for name in [*MODELS, "externo"]
        ],
    }
    cli("saveState", workspace=ws, key="flows", data=[spec])
    d.start()
    d.screen(1280, 720)
    d.click('nav [title="Fluxos"]')
    d.click(f'[data-flow="{spec["id"]}"]')
    d.button("Executar fluxo")
    d.button("Confirmar e executar")
    d.wait("document.querySelectorAll('.node-info .running').length === 6")
    for event in server.arrived.values():
        assert event.wait(10)
    (batch,) = d.call("flowList", workspace=ws)
    ids = {step: node["run"] for step, node in batch["nodes"].items()}

    def open_adjustment(name):
        if d.js("return !!document.querySelector('.flow-monitor')"):
            d.click(f'[data-step="{name}"] > button')
        d.click(f'button[aria-label="Pedir ajuste em {name.title()}"]')
        d.wait("!!document.querySelector('dialog textarea')")

    def wait_status(status):
        d.wait(f"document.querySelector('dialog')?.innerText.includes({json.dumps(status)})")

    def send_adjustment(text):
        d.text("dialog textarea", text)
        d.button("Enviar ajuste")
        wait_status("Aguardando envio")

    def target(name):
        return {
            "id": ids[name],
            "workspace": ws,
            "taskId": batch["taskId"],
            "flowId": batch["id"],
            "stepId": name,
        }

    # Exercise focus, a draft dismissed with Escape, then the same stage in parallel.
    d.js("document.querySelector('button[aria-label=\"Pedir ajuste em Atlas\"]').focus()")
    d.key(" ")
    wait_status("O ajuste entra no próximo turno")
    d.text("dialog textarea", "AJUSTE951 Aceitar altitude zero")
    d.key("\ue00c")
    d.wait("!document.querySelector('dialog')")
    assert d.js("return document.activeElement.getAttribute('aria-label')") == "Pedir ajuste em Atlas"
    open_adjustment("atlas")
    assert d.js("return document.querySelector('dialog textarea').value").startswith("AJUSTE951")
    d.button("Enviar ajuste")
    wait_status("Aguardando envio")
    d.capture("inc008-queued-1280")
    for bad in [
        {**target("atlas"), "stepId": "luna"},
        {**target("atlas"), "workspace": "outro-projeto"},
    ]:
        try:
            d.call("redirect", **bad, text="DESTINO ERRADO")
            raise AssertionError("ajuste aceito para outro destino")
        except RuntimeError as e:
            assert "não corresponde" in str(e)

    server.release["atlas"].set()
    server.release["luna"].set()
    wait_status("Entregue ao runtime · turno 2")
    d.screen(1000, 680)
    assert d.js("""return [...document.querySelectorAll('dialog footer button')].every(b => {
      const r = b.getBoundingClientRect(); return r.left >= 0 && r.right <= innerWidth && r.bottom <= innerHeight
    })""")
    d.capture("inc008-delivered-1000")
    d.button("Fechar")
    assert len(server.received["atlas"]) == 2
    assert json.dumps(server.received["atlas"][0]).count("AJUSTE951") == 0
    assert json.dumps(server.received["atlas"][1]).count("AJUSTE951") == 1
    assert len(server.received["luna"]) == 1
    assert all("AJUSTE951" not in json.dumps(turns) for model, turns in server.received.items() if model != "atlas")

    open_adjustment("cancelado")
    send_adjustment("CANCELA631")
    d.call("cancel", id=ids["cancelado"])
    wait_status("Execução encerrada")
    assert len(server.received["cancelado"]) == 1
    deadline = time.monotonic() + 10
    while d.call("run", id=ids["cancelado"])["status"] != "cancelled":
        assert time.monotonic() < deadline
        time.sleep(0.05)
    d.button("Fechar")
    server.release["cancelado"].set()

    open_adjustment("ultimo")
    send_adjustment("ULTIMO941")
    server.release["ultimo"].set()
    wait_status("Execução encerrada")
    assert len(server.received["ultimo"]) == 1
    try:
        d.call("redirect", **target("ultimo"), text="CHEGOU TARDE")
        raise AssertionError("ajuste entrou depois do último turno")
    except RuntimeError as e:
        assert "encerrou" in str(e)
    d.button("Fechar")

    open_adjustment("falha")
    send_adjustment("FALHA921")
    server.release["falha"].set()
    wait_status("Falha na entrega")
    assert json.dumps(server.received["falha"][1]).count("FALHA921") == 1
    d.capture("inc008-failed")
    d.button("Fechar")

    # The execution panel can read the same adjustment from the linked step.
    d.click('[data-step="atlas"] > button')
    d.button("Abrir conversa")
    d.button("Execução")
    open_adjustment("atlas")
    wait_status("Entregue ao runtime · turno 2")
    d.button("Fechar")
    open_adjustment("externo")
    wait_status("Este runtime não aceita ajustes")
    try:
        d.call("redirect", **target("externo"), text="INCOMPATÍVEL")
        raise AssertionError("executor externo aceitou envio ao vivo")
    except RuntimeError as e:
        assert "não oferece suporte" in str(e)
    d.text("dialog textarea", "FALLBACK521 Aceitar zero")
    d.capture("inc008-unsupported")
    d.button("Preparar nova tentativa")
    d.wait("document.querySelector('textarea[aria-label=Tarefa]')?.value.includes('FALLBACK521')")
    assert "Verificar altitude em externo" in d.js(
        "return document.querySelector('textarea[aria-label=Tarefa]').value"
    )
    assert len(d.call("task", workspace=ws, id=batch["taskId"])["runs"]) == 6
    d.call("cancel", id=ids["externo"])
    assert all("CHEGOU TARDE" not in json.dumps(turns) for turns in server.received.values())
    print("OK destinos paralelos, entrega única no turno 2, cancelamento, último turno, falha HTTP e fallback")


if __name__ == "__main__":
    with (
        ThreadingHTTPServer(("127.0.0.1", 0), Handler) as server,
        tempfile.TemporaryDirectory(prefix="ade-inc008-") as tmp,
        testing(Path(tmp)) as driver,
    ):
        server.received = {model: [] for model in MODELS}
        server.release = {model: threading.Event() for model in MODELS}
        server.arrived = {model: threading.Event() for model in MODELS}
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            exercise(driver, server)
        finally:
            for event in server.release.values():
                event.set()
            server.shutdown()
            thread.join()
