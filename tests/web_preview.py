"""Preview a controlled static build from an isolated attempt."""

import os
import socket
import sqlite3
import tempfile
import time
from pathlib import Path
from urllib.error import HTTPError
from urllib.request import Request, urlopen

from contract import adapter, git
from desktop import cli, testing
from driver import Client


def fixture(call, root, ws):
    (root / "README.md").write_text("Projeto para o preview\n")
    git(root, "init", "-q")
    git(root, "add", ".")
    git(root, "commit", "-qm", "base")
    config = call("workspace", workspace=ws)["config"]
    config["adapters"] = [
        adapter(
            "web-fixture",
            """
fs.mkdirSync('dist');
fs.writeFileSync('dist/index.html','<h1>Preview da cópia isolada</h1>');
fs.writeFileSync('dist/.env','fixture');
console.log('Build pronto');
""",
        ),
        adapter("slow-fixture", "setTimeout(()=>console.log('Tarde'),60000)"),
    ]
    call("saveConfig", workspace=ws, config=config)

    def start(runtime):
        result = call(
            "start", workspace=ws, mode="isolated", runtime=runtime, prompt="Preparar preview"
        )
        return result.get("run", result)["id"]

    return start


def rejected(action, message):
    try:
        action()
    except RuntimeError as error:
        assert message in str(error), error
    else:
        raise AssertionError("Esperava recusa: " + message)


def inspect(url, status=200, **headers):
    try:
        response = urlopen(Request(url, headers=headers), timeout=3)
    except HTTPError as error:
        assert error.code == status, error
        error.close()
        return ""
    with response:
        assert response.status == status, response.status
        assert response.headers["Cache-Control"] == "no-store"
        return response.read().decode()


def contract(path):
    with Client(path) as c:
        start = fixture(c.call, c.project, c.ws)
        id = start("web-fixture")
        run = c.terminal(id)
        assert run["status"] == "completed", run
        assert not (c.project / "dist").exists()
        payload = {"workspace": c.ws, "id": id, "folder": "dist"}
        with socket.socket() as occupied:
            occupied.bind(("127.0.0.1", 0))
            occupied.listen()
            rejected(
                lambda: c.call("webPreviewStart", **payload, port=occupied.getsockname()[1]),
                "Porta indisponível",
            )
        target = c.call("webPreviewStart", **payload)
        assert target["url"].startswith("http://127.0.0.1:")
        assert "Preview da cópia isolada" in inspect(target["url"])
        inspect(target["url"], 403, Host="outro-destino.example")
        inspect(target["url"], 403, **{"Sec-Fetch-Site": "cross-site"})
        page = path / "state" / "runs" / id / "work" / "dist" / "index.html"
        page.with_name("link.txt").symlink_to(c.project / "README.md")
        for name in ("%2e%2e/README.md", ".env", "link.txt"):
            inspect(target["url"] + name, 404)
        page.with_name("link.txt").unlink()
        page.write_text("<h1>Preview recarregado</h1>")
        assert "Preview recarregado" in inspect(target["url"])
        other = path / "other"
        other.mkdir()
        wrong_ws = c.call("open", roots=[str(other)])["id"]
        c.call("trust", workspace=wrong_ws, trusted=True)
        rejected(lambda: c.call("webPreviewOpen", **{**target, "workspace": wrong_ws}), "cópia isolada")
        result = c.call("webPreviewVerify", **target, outcome="passed", observation="Título conferido")
        assert result["code"] == 0 and result["started"] > 0
        assert result["web"] == {
            "attempt": id,
            "base": run["base"],
            "folder": "dist",
            "outcome": "passed",
            "root": 0,
            "status": 200,
            "url": target["url"],
        }
        page.unlink()
        failed = c.call("webPreviewVerify", **target, outcome="passed")
        assert failed["code"] == 1 and failed["web"]["status"] == 404
        assert c.call("checks", id=id, offset=1)["check"] == result
        c.call("webPreviewStop", **target)
        rejected(lambda: c.call("webPreviewOpen", **target), "encerrado")

        slow = start("slow-fixture")
        rejected(lambda: c.call("webPreviewStart", **{**payload, "id": slow}), "cópia isolada")
        c.call("cancel", id=slow)
        assert c.terminal(slow)["status"] == "cancelled"
        rejected(lambda: c.call("webPreviewStart", **{**payload, "id": slow}), "cópia isolada")
        with sqlite3.connect(path / "state" / "ade.sqlite3") as db:
            db.execute("UPDATE runs SET data=json_set(data,'$.finished',1) WHERE id=?", (id,))
        assert id in c.call("purge", workspace=c.ws, confirm=True)
        assert not (path / "state" / "runs" / id).exists()
        print("OK CLI: loopback, escopo, recarga, porta ocupada, cancelamento e retenção")


def window(driver, path):
    root = path / "project"
    root.mkdir()
    ws = cli("open", roots=[str(root)])["id"]
    cli("trust", workspace=ws, trusted=True)
    id = fixture(cli, root, ws)("web-fixture")
    driver.start()
    driver.click('nav [title="Revisão"]')
    driver.button("Preview web")
    driver.button("Iniciar preview")
    driver.wait("document.querySelector('dialog code')?.textContent.startsWith('http://127.0.0.1:')")
    url = driver.js("return document.querySelector('dialog code').textContent")
    driver.button("Abrir no navegador")
    for _ in range(100):
        if (path / "opened-url").exists():
            break
        time.sleep(0.03)
    assert (path / "opened-url").read_text() == url
    assert "Preview da cópia isolada" in inspect(url)
    driver.text('dialog select[aria-label="Resultado da navegação"]', "passed")
    driver.text("dialog textarea", "Conferi a página")
    driver.button("Registrar verificação web")
    driver.wait("document.querySelector('.checks')?.innerText.includes('Conferi a página')")
    driver.wait("document.querySelector('.checks')?.innerText.includes('HTTP 200')")
    assert driver.call("checks", id=id)["check"]["web"]["url"] == url
    print("OK janela: preview, abertura no navegador e evidência vinculada ao diff")


if __name__ == "__main__":
    with tempfile.TemporaryDirectory(prefix="ade-preview-cli-") as directory:
        contract(Path(directory))
    with tempfile.TemporaryDirectory(prefix="ade-preview-window-") as directory:
        path = Path(directory)
        opener = path / "xdg-open"
        opener.write_text('#!/bin/sh\nprintf "%s" "$1" > "$ADE_TEST_OPENED_URL"\n')
        opener.chmod(0o700)
        os.environ["PATH"] = str(path) + os.pathsep + os.environ["PATH"]
        os.environ["ADE_TEST_OPENED_URL"] = str(path / "opened-url")
        with testing(path) as driver:
            window(driver, path)
