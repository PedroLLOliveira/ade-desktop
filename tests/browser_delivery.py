"""Navigate the Servente's versioned delivery using only a local browser and synthetic data."""

import base64
import copy
import json
import os
import tempfile
from pathlib import Path
from urllib.error import URLError
from urllib.request import urlopen

from canteiro_window import allow_check, rejected, state
from contract import adapter, git
from driver import Client


def closed(url):
    try:
        urlopen(url, timeout=1).close()
    except (URLError, ConnectionError, TimeoutError):
        return
    raise AssertionError("Preview continuou aberto: " + url)


def contract(path):
    with Client(path) as c:
        root, ws = c.project, c.ws
        (root / "web").mkdir()
        (root / "web/index.html").write_text("<h1>Base</h1>")
        git(root, "init", "-q")
        git(root, "add", ".")
        git(root, "commit", "-qm", "base")
        config = c.call("workspace", workspace=ws)["config"]
        config["policy"]["commands"] = True
        config["adapters"] = [
            adapter("writer", """
fs.writeFileSync('web/index.html', `<input id="name"><button id="greet">Saudar</button><p id="result"></p>
<script>
document.querySelector('#greet').onclick = () => {
 document.querySelector('#result').textContent = '${prompt.includes('corrigir') ? 'Olá ' : 'Erro '}' + document.querySelector('#name').value;
 console.warn('token=segredo-fixture');
};
</script>`);
if (prompt.includes('travar')) fs.writeFileSync('web/index.html', '<script>while(true){}</script>');
console.log('Entrega web');
"""),
            adapter("reader", "console.log('Verificação de navegador registrada')"),
        ]
        c.call("saveConfig", workspace=ws, config=config)
        browser = {
            "folder": "web", "path": "/", "screenshot": True,
            "steps": [
                {"action": "fill", "selector": "#name", "value": "Ada"},
                {"action": "click", "selector": "#greet"},
                {"action": "assertText", "selector": "#result", "value": "Olá Ada"},
            ],
        }
        spec = {
            "id": "browser-delivery", "name": "Navegação da entrega", "version": 3, "timeout": 120,
            "steps": [
                {"id": "write", "name": "Pedreiro", "after": [], "condition": "success", "approval": False, "attempts": 1,
                 "task": {"runtime": "writer", "mode": "isolated", "prompt": "criar"}},
                {"id": "check", "name": "Servente", "after": ["write"], "condition": "success", "approval": False, "attempts": 1,
                 "verification": {"source": "write", "command": "node --version", "browser": browser},
                 "task": {"runtime": "reader", "mode": "read", "prompt": "revisar"}},
            ],
        }

        def start(previous="", step=""):
            return c.call("flowStart", workspace=ws, id=previous, step=step, spec=spec)["id"]

        def selection(id):
            diff = c.call("diff", id=id, path="web/index.html")
            return {"id": id, "path": "web/index.html", "version": diff["version"],
                    "hunks": [h["id"] for h in diff["hunks"]]}

        for changes in ({"folder": "../web"}, {"path": "//example.org"}, {"steps": []},
                        {"steps": [{"action": "assertText", "selector": "body", "value": ""}]},
                        {"steps": [{"action": "evaluate", "selector": "body"}]}):
            bad = copy.deepcopy(spec)
            bad["steps"][1]["verification"]["browser"].update(changes)
            rejected(lambda: c.call("flowPreview", workspace=ws, spec=bad), "")
        config["policy"]["commands"] = False
        c.call("saveConfig", workspace=ws, config=config)
        rejected(start, "políticas que permitam")
        config["policy"]["commands"] = True
        c.call("saveConfig", workspace=ws, config=config)
        first = start()
        attempt = allow_check(c, "Executar verificação da entrega")
        failed = state(c.call, ws, first, "check", "failed")
        producer = failed["nodes"]["write"]["run"]
        result = c.call("checks", id=attempt)["check"]
        assert result["delivery"]["state"] == "failed" and result["code"] != 0
        assert "Texto esperado ausente" in result["browser"]["capture"]["error"], result
        assert result["browser"]["capture"]["logs"] == ["[REMOVIDO]"]
        assert base64.b64decode(result["browser"]["capture"]["image"]).startswith(b"\x89PNG")
        closed(result["browser"]["capture"]["url"])
        rejected(lambda: c.call("review", **selection(producer)), "obrigatória")

        spec["steps"][0]["task"]["prompt"] = "travar"
        timed = start(first, "write")
        attempt = allow_check(c, "Executar verificação da entrega")
        assert c.terminal(attempt, timeout=35)["status"] == "failed"
        state(c.call, ws, timed, "check", "failed")
        timeout = c.call("checks", id=attempt)["check"]
        assert "Tempo de processo esgotado" in timeout["stderr"], timeout
        closed(timeout["browser"]["capture"]["url"])

        spec["steps"][0]["task"]["prompt"] = "corrigir"
        fixed = start(timed, "write")
        attempt = allow_check(c, "Executar verificação da entrega")
        verified = state(c.call, ws, fixed, "check", "completed")
        producer = verified["nodes"]["write"]["run"]
        run = c.call("run", id=producer)
        result = c.call("checks", id=attempt)["check"]
        assert result["code"] == 0 and result["delivery"]["version"] == run["deliveryVersion"]
        assert result["browser"]["plan"] == browser
        assert not result["browser"]["capture"].get("error")
        assert result["browser"]["capture"]["status"] == 200
        closed(result["browser"]["capture"]["url"])
        plan = selection(producer)
        token = c.call("review", **plan)["token"]
        proof = path / "state/runs" / attempt / "checks.json"
        original = proof.read_bytes()
        altered = json.loads(original)
        altered[-1]["browser"]["capture"]["logs"] = ["evidência adulterada"]
        proof.write_text(json.dumps(altered))
        rejected(lambda: c.call("review", **plan), "evidência da verificação mudou")
        proof.write_bytes(original)

        browser["folder"] = "missing"
        unavailable = start(fixed, "check")
        attempt = allow_check(c, "Executar verificação da entrega")
        state(c.call, ws, unavailable, "check", "failed")
        assert "index.html" in c.call("checks", id=attempt)["check"]["stderr"]
        browser["folder"] = "web"

        browser["steps"][-1]["value"] = "Nunca aparece"
        cancelled = start(unavailable, "check")
        attempt = allow_check(c, "Executar verificação da entrega")
        c.wait(lambda item: item.get("event") == "event" and item["data"]["id"] == attempt and item["data"]["kind"] == "browserStarted")
        c.call("flowCancel", workspace=ws, id=cancelled)
        state(c.call, ws, cancelled, "check", "cancelled")
        assert c.call("checks", id=attempt)["check"]["delivery"]["state"] == "cancelled"
        closed(c.call("checks", id=attempt)["check"]["browser"]["capture"]["url"])
        rejected(lambda: c.call("apply", **plan, token=token), "obrigatória")

        browser["steps"][-1]["value"] = "Olá Ada"
        repeated = start(cancelled, "check")
        allow_check(c, "Executar verificação da entrega")
        state(c.call, ws, repeated, "check", "completed")
        rejected(lambda: c.call("apply", **plan, token=token), "Revise e aprove novamente")
        token = c.call("review", **plan)["token"]
        c.call("apply", **plan, token=token)
        assert "Olá " in (root / "web/index.html").read_text()
        print("OK navegador: preencher, clicar, falhar, corrigir, evidências, cancelar, encerrar preview e aprovar a versão verificada")
    previous = os.environ.get("ADE_PREVIEW_CHROMIUM")
    try:
        os.environ["ADE_PREVIEW_CHROMIUM"] = str(path / "browser-missing")
        with Client(path) as c:
            rejected(lambda: c.call("flowStart", workspace=ws, spec=spec), "Navegador obrigatório indisponível")
    finally:
        if previous is None:
            os.environ.pop("ADE_PREVIEW_CHROMIUM", None)
        else:
            os.environ["ADE_PREVIEW_CHROMIUM"] = previous


if __name__ == "__main__":
    with tempfile.TemporaryDirectory(prefix="ade-browser-delivery-") as directory:
        contract(Path(directory))
