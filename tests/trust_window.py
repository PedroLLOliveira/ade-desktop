"""Exercise trust changes between the native window and an independent CLI."""

import tempfile
import time
from pathlib import Path

from desktop import cli, testing
from sdk import reject


def exercise(driver):
    workspace = cli("sample")["id"]
    driver.start()
    driver.click('nav [title="Configurações"]')
    driver.wait("document.body.innerText.includes('Execução restrita')")

    def terminal(id):
        return driver.call(
            "ptyStart",
            workspace=workspace,
            id=id,
            environment="local",
            cols=80,
            rows=24,
        )

    reject(lambda: terminal("restricted"), "Autorize")
    cli("trust", workspace=workspace, trusted=True)
    driver.wait("document.body.innerText.includes('Workspace confiável')")
    pid = terminal("approved")["pid"]
    cli("trust", workspace=workspace, trusted=False)
    driver.wait("document.body.innerText.includes('Execução restrita')")
    deadline = time.monotonic() + 5
    while Path(f"/proc/{pid}").exists():
        assert time.monotonic() < deadline, f"Terminal {pid} ativo após revogar"
        time.sleep(0.05)
    reject(
        lambda: driver.call("ptyWrite", id="approved", data="printf stale"), "Terminal"
    )
    reject(lambda: terminal("revoked"), "Autorize")

    cli("trust", workspace=workspace, trusted=True)
    driver.wait("document.body.innerText.includes('Workspace confiável')")
    terminal("fresh")
    driver.button("Revogar confiança")
    driver.wait("document.body.innerText.includes('Execução restrita')")
    assert cli("trustStatus", workspace=workspace)["trusted"] is False
    reject(lambda: driver.call("ptyWrite", id="fresh", data="printf stale"), "Terminal")
    print("OK confiança compartilhada entre a janela e a CLI", flush=True)


if __name__ == "__main__":
    with (
        tempfile.TemporaryDirectory(prefix="ade-trust-") as tmp,
        testing(Path(tmp)) as driver,
    ):
        exercise(driver)
