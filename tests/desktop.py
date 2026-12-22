"""Black-box tests against the embedded Tauri WebView on Linux."""

import base64
import json
import os
import signal
import socket
import subprocess
import tempfile
import time
from contextlib import contextmanager
from pathlib import Path
from urllib.error import HTTPError
from urllib.request import Request, urlopen

ROOT = Path(__file__).resolve().parents[1]
APP = Path(os.environ.get("ADE_APP", ROOT / "target/release/ade-desktop")).resolve()
CLI = Path(os.environ.get("ADE_BIN", ROOT / "target/release/ade")).resolve()
OUT = ROOT / ".local" / "screens"
OUT.mkdir(exist_ok=True, parents=True)


def cli(action, **params):
    return json.loads(
        subprocess.check_output(
            [str(CLI), action, "-"], input=json.dumps(params).encode(), timeout=15
        )
    )


class Driver:
    def __init__(self):
        self.session = ""
        with socket.socket() as sock:
            sock.bind(("127.0.0.1", 0))
            port = sock.getsockname()[1]
        self.url = f"http://127.0.0.1:{port}"
        self.proc = subprocess.Popen(
            ["WebKitWebDriver", "--port=" + str(port)],
            start_new_session=True,
            env={
                **os.environ,
                "TAURI_WEBVIEW_AUTOMATION": "true",
                "GDK_BACKEND": "x11",
                "WEBKIT_DISABLE_DMABUF_RENDERER": "1",
                "NO_AT_BRIDGE": os.environ.get("NO_AT_BRIDGE", "1"),
            },
        )
        for _ in range(60):
            try:
                self.request("/status")
                break
            except OSError:
                time.sleep(0.05)

    def request(self, path, data=None, method=None):
        req = Request(
            self.url + self.session + path,
            data=json.dumps(data).encode() if data is not None else None,
            headers={"Content-Type": "application/json"},
            method=method,
        )
        try:
            with urlopen(req, timeout=30) as r:
                return json.load(r)["value"]
        except HTTPError as e:
            raise RuntimeError(e.read().decode()) from e

    def start(self):
        params = {
            "capabilities": {
                "alwaysMatch": {
                    "webkitgtk:browserOptions": {"binary": str(APP), "args": []}
                }
            }
        }
        r = self.request("/session", params)
        self.session = "/session/" + r["sessionId"]
        return r

    def close(self):
        if self.session:
            self.request("", method="DELETE")
            self.session = ""

    def stop(self):
        try:
            self.close()
        finally:
            # WebKit may still write its profile after DELETE /session returns.
            # Stop the dedicated test process group before removing that profile.
            group = self.proc.pid
            try:
                os.killpg(group, signal.SIGTERM)
            except ProcessLookupError:
                pass
            self.proc.wait(10)
            deadline = time.monotonic() + 5
            while self.group_is_alive(group):
                if time.monotonic() >= deadline:
                    raise RuntimeError("O grupo da janela de teste ainda está ativo")
                time.sleep(0.025)

    @staticmethod
    def group_is_alive(group):
        for proc in Path("/proc").glob("[0-9]*"):
            try:
                status = (proc / "stat").read_text().rsplit(")", 1)[1].split()
            except OSError:
                continue
            if int(status[2]) == group and status[0] not in ("Z", "X"):
                return True
        return False

    def js(self, code, *args):
        return self.request("/execute/sync", {"script": code, "args": list(args)})

    def call(self, action, **payload):
        result = self.request(
            "/execute/async",
            {
                "script": """
          const [action,payload,done]=arguments
          window.__TAURI_INTERNALS__.invoke("dispatch",{action,payload}).then(value=>done({value})).catch(e=>done({error:String(e)}))
        """,
                "args": [action, payload],
            },
        )
        if "error" in result:
            raise RuntimeError(result["error"])
        return result.get("value")

    def button(self, label):
        expression = (
            'Array.from(document.querySelectorAll("button")).find(el=>el.offsetWidth&&!el.matches(":disabled")&&el.textContent.trim()==='
            + json.dumps(label)
            + ")"
        )
        self.wait("!!" + expression)
        self.js(expression + ".click()")

    def screen(self, w, h):
        self.request("/window/rect", {"width": w, "height": h, "x": 0, "y": 0})
        time.sleep(0.18)

    def type_keys(self, text):
        actions = []
        for key in text:
            actions.extend(
                [{"type": "keyDown", "value": key}, {"type": "keyUp", "value": key}]
            )
        self.request(
            "/actions",
            {"actions": [{"type": "key", "id": "keyboard", "actions": actions}]},
        )

    def wait(self, expr, secs=10):
        end = time.monotonic() + secs
        while time.monotonic() < end:
            result = self.js("return " + expr)
            if result:
                return result
            time.sleep(0.045)
        self.capture("error")
        raise AssertionError(
            expr + "\n" + str(self.js("return document.body.innerText"))[:1500]
        )

    def click(self, selector):
        self.wait("!!document.querySelector(" + json.dumps(selector) + ")")
        self.js("document.querySelector(arguments[0]).click()", selector)

    def focus(self, selector):
        self.wait("!!document.querySelector(" + json.dumps(selector) + ")")
        self.js("document.querySelector(arguments[0]).focus()", selector)

    def text(self, selector, value):
        self.js(
            'const el=document.querySelector(arguments[0]); Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el),"value").set.call(el,arguments[1]);el.dispatchEvent(new Event("input",{bubbles:true})); el.dispatchEvent(new Event("change",{bubbles:true}))',
            selector,
            value,
        )

    def capture(self, name):
        if name in {"lab-results", "graph-reuse", "workspace", "apply"}:
            self.js(
                """document.querySelectorAll('.toast:not(.error) [title="Dispensar"]')
                   .forEach(button=>button.click())"""
            )
        time.sleep(0.15)
        (OUT / (name + ".png")).write_bytes(
            base64.b64decode(self.request("/screenshot"))
        )

    def key(self, *keys):
        actions = []
        for key in keys:
            actions.append({"type": "keyDown", "value": key})
        for key in reversed(keys):
            actions.append({"type": "keyUp", "value": key})
        self.request(
            "/actions",
            {"actions": [{"type": "key", "id": "keyboard", "actions": actions}]},
        )


@contextmanager
def testing(data, driver_class=Driver):
    os.environ["ADE_HOME"] = str(data / "state")
    os.environ["XDG_CONFIG_HOME"] = str(data / "config")
    os.environ["XDG_CACHE_HOME"] = str(data / "cache")
    os.environ["XDG_DATA_HOME"] = str(data / "local")
    for name in ["config", "cache", "local"]:
        (data / name).mkdir(exist_ok=True)
    driver = driver_class()
    try:
        yield driver
    finally:
        driver.stop()


def smoke(driver):
    print("Abrindo", APP, flush=True)
    print(driver.start(), flush=True)
    driver.wait("document.querySelector('.welcome-inner')!==null")
    driver.js("""
    const button = document.createElement('button');
    button.id = 'driver-button-check';
    button.textContent = 'Aguardar habilitação';
    button.disabled = true;
    button.onclick = () => button.dataset.clicked = 'true';
    document.body.append(button);
    setTimeout(() => button.disabled = false, 500);
    """)
    driver.button("Aguardar habilitação")
    assert driver.js("return document.querySelector('#driver-button-check').dataset.clicked === 'true'")
    driver.js("document.querySelector('#driver-button-check').remove()")
    driver.capture("welcome")
    driver.click(".example-link")
    driver.wait(
        "document.querySelector('.cm-content')?.innerText.includes('periodoOrbital')"
    )
    driver.wait("document.querySelectorAll('.tree-item').length>=5")
    driver.capture("workspace")
    print(driver.js("return document.body.innerText").strip()[:500], flush=True)
    driver.key("\ue009", "k")
    driver.wait("!!document.querySelector('.palette')")
    driver.capture("commands")
    driver.key("\ue00c")
    driver.click('[title="Dividir editor"]')
    driver.wait("document.querySelectorAll('.cm-editor').length===2")
    driver.capture("split")
    driver.click('[title="Fechar divisão"]')
    for title in [
        "Agentes",
        "Execuções",
        "Revisão",
        "Fluxos",
        "Laboratório de IA",
        "Configurações",
    ]:
        driver.click('nav [title="' + title + '"]')
        driver.wait("!!document.querySelector('.page-title')")
        driver.capture(title.split()[0])
        assert "Não foi possível exibir" not in driver.js(
            "return document.body.innerText"
        )
    driver.click('nav [title="Explorador"]')
    assert not driver.js("return document.querySelector('.toast.error')?.innerText")
    print("OK janela, exemplo, CodeMirror, paleta, divisão e navegação", flush=True)


if __name__ == "__main__":
    with (
        tempfile.TemporaryDirectory(prefix="ade-desktop-") as tmp,
        testing(Path(tmp)) as driver,
    ):
        smoke(driver)
