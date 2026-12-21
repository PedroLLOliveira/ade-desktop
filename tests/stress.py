"""Long desktop journey using local fixtures and optional offline tools."""

import os
import shlex
import shutil
import subprocess
import tempfile
import time
from pathlib import Path

from desktop import ROOT, cli, testing
from performance import metadata, resources, save_report


def local_tools(config, root):
    lsp = os.environ.get(
        "LSP_BIN",
        str(ROOT / ".local/tools/node_modules/.bin/typescript-language-server"),
    )
    if shutil.which(lsp):
        config["adapters"].append(
            {
                "id": "ts",
                "kind": "lsp",
                "name": "TypeScript",
                "command": [lsp, "--stdio"],
                "extensions": ["ts"],
            }
        )
        (root / "orbit.ts").write_text("export const orbit = 42\n")
        (root / "tsconfig.json").write_text('{"compilerOptions":{"strict":true}}')
    gdb = shutil.which("gdb")
    if gdb and shutil.which("gcc"):
        # GDB embeds the system Python. Keep the runner's libraries available
        # to the desktop and use the system environment only for GDB.
        launcher = root.parent / "gdb-system-python"
        launcher.write_text(
            "#!/bin/sh\n"
            f'exec env -u LD_LIBRARY_PATH -u PYTHONHOME -u PYTHONPATH {shlex.quote(gdb)} "$@"\n'
        )
        launcher.chmod(0o700)
        (root / "orbit.c").write_text("int main(void) { return 0; }\n")
        subprocess.run(
            ["gcc", "-O0", "-g", "-o", "orbit", "orbit.c"], cwd=root, check=True
        )
        config["adapters"].append(
            {
                "id": "gdb",
                "kind": "dap",
                "name": "GDB",
                "command": [str(launcher), "-nx", "--quiet", "-i=dap"],
                "options": {"stopAtBeginningOfMainSubprogram": True},
            }
        )
    image = os.environ.get("ADE_BENCH_IMAGE", "node:22-bookworm-slim")
    try:
        image_id = subprocess.check_output(
            ["docker", "image", "inspect", "--format", "{{.Id}}", image],
            text=True,
            timeout=5,
            stderr=subprocess.DEVNULL,
        ).strip()
    except (OSError, subprocess.SubprocessError):
        return None
    config["environments"] = [
        row for row in config["environments"] if row["id"] != "docker"
    ] + [{"id": "docker", "kind": "docker", "name": "Docker local", "image": image_id}]
    return image_id


def open_tools(driver, workspace, config, image_id):
    root = Path(workspace["roots"][0])
    ctx = {"workspace": workspace["id"], "root": 0, "environment": "local"}
    status = {"lsp": None, "debug": None, "dockerImage": image_id}
    terminal = driver.call("ptyStart", **ctx, id="bench-local", cols=80, rows=24)
    driver.call("ptyWrite", id="bench-local", data="printf 'ADE_BENCH\\n'\n")
    if image_id:
        docker_terminal = driver.call(
            "ptyStart",
            **{**ctx, "environment": "docker"},
            id="bench-docker",
            cols=80,
            rows=24,
        )
        status["dockerTerminal"] = docker_terminal["pid"]
    if any(a["id"] == "ts" for a in config["adapters"]):
        symbols = driver.call(
            "lsp",
            **ctx,
            id="ts",
            path="orbit.ts",
            language="typescript",
            content=(root / "orbit.ts").read_text(),
            method="symbols",
        )
        assert any(row["name"] == "orbit" for row in symbols), symbols
        status["lsp"] = "documentSymbol"
    if any(a["id"] == "gdb" for a in config["adapters"]):
        status["debug"] = driver.call(
            "debugStart", **ctx, id="gdb", path="orbit.c", program="orbit"
        )
        deadline = time.monotonic() + 8
        while True:
            try:
                threads = driver.call(
                    "dap", **ctx, id=status["debug"]["id"], method="threads", params={}
                )
                break
            except RuntimeError as error:
                if "notStopped" not in str(error) or time.monotonic() >= deadline:
                    raise
                time.sleep(0.05)
        assert threads["threads"], threads
        status["debug"] = {
            "pid": status["debug"]["pid"],
            "threads": len(threads["threads"]),
        }
    status["terminal"] = terminal["pid"]
    return status


def session_journey(driver, sessions, timeline):
    duration = float(os.environ.get("ADE_JOURNEY_SECONDS", "60"))
    started = time.monotonic()
    laps = 0
    search = 'input[aria-label="Buscar conversas"]'
    while time.monotonic() - started < duration or laps == 0:
        driver.click('nav [title="Explorador"]')
        driver.wait("!!document.querySelector('.cm-content')")
        driver.js("document.querySelector('.cm-content').focus()")
        typed = f" viagem{laps}"
        driver.type_keys(typed)
        assert typed in driver.js(
            "return document.querySelector('.cm-content').innerText"
        )
        driver.click('nav [title="Execuções"]')
        for run in sessions:
            row = f'.session-item[data-session="{run["session"]}"]'
            driver.click(row + " > .run-row")
            driver.wait("!!document.querySelector(" + repr(row + ".current") + ")")
        driver.text(search, "Atualizar catálogo")
        driver.wait("document.querySelectorAll('.session-item').length === 1")
        driver.text(search, "")
        driver.wait("document.querySelectorAll('.session-item').length === 2")
        if laps % 5 == 0:
            timeline.append(
                {"seconds": round(time.monotonic() - started, 2), **resources(driver)}
            )
        laps += 1
    return {"seconds": round(time.monotonic() - started, 2), "laps": laps}


def measure(driver):
    ws = cli("sample")
    file = Path(ws["roots"][0]) / "catalogo.txt"
    original = "".join(f"entrada {i:05}\n" for i in range(12000))
    file.write_text(original)
    cli("trust", workspace=ws["id"], trusted=True)
    cfg = cli("workspace", workspace=ws["id"])["config"]
    script = """
      process.stdin.resume()
      const fs = require('node:fs')
      const data=fs.readFileSync('catalogo.txt','utf8').split('\\n')
      for(let i=10;i<12000;i+=12)data[i]='EDITADO '+i
      fs.writeFileSync('catalogo.txt',data.join('\\n'))
      for(let i=0;i<6000;i++)console.log('registro '+i+' '+'x'.repeat(70))
    """
    cfg["adapters"] = [
        {
            "name": "Catálogo",
            "id": "catalog",
            "kind": "cli",
            "command": ["node", "-e", script],
        }
    ]
    cfg["adapters"].append(
        {
            "name": "Leitura local",
            "id": "reading",
            "kind": "cli",
            "command": [
                "node",
                "-e",
                "require('node:fs').readFileSync(0); console.log('Lido')",
            ],
        }
    )
    image_id = local_tools(cfg, file.parent)
    cli("saveConfig", workspace=ws["id"], config=cfg)
    start = time.perf_counter()
    done = cli(
        "start",
        workspace=ws["id"],
        runtime="catalog",
        mode="isolated",
        prompt="Atualizar catálogo",
    )
    elapsed = time.perf_counter() - start
    run = done["run"]
    assert run["status"] == "completed" and "registro 5999" in done["result"]
    assert file.read_text() == original
    assert len(cli("events", id=run["id"], limit=500)) == 500
    other = cli(
        "start", workspace=ws["id"], runtime="reading", prompt="Consultar catálogo"
    )["run"]
    assert other["status"] == "completed", other
    cli(
        "saveState",
        workspace=ws["id"],
        key="layout",
        data={"selection": run["id"], "tabs": [{"root": 0, "path": "README.md"}]},
    )
    driver.start()
    driver.wait("!!document.querySelector('.cm-content')")
    before = resources(driver)
    tools = open_tools(driver, ws, cfg, image_id)
    during = []
    journey = session_journey(driver, [other, run], during)
    driver.click('nav [title="Execuções"]')
    driver.wait("document.body.innerText.includes('Página 1 de')")
    driver.js("document.querySelector('.run-view .thread-body').scrollTop = 150")
    driver.wait("document.querySelector('.run-view .thread-body').scrollTop >= 150")
    assert "Página 1 de" in driver.js("return document.querySelector('.run-view').innerText")
    assert not driver.js("return document.querySelector('.run-view .thread-footer').innerText.includes('Voltar à atividade recente')")
    driver.click(".run-view .show-more")
    driver.button("Eventos anteriores")
    driver.wait("document.body.innerText.includes('Próximos')")
    driver.button("Mais recentes")
    t = time.perf_counter()
    driver.click('nav [title="Revisão"]')
    driver.wait("!!document.querySelector('.diff-scroll .diff-row.plus')", 25)
    render = time.perf_counter() - t
    driver.wait("document.body.innerText.includes('Revisar aplicação (1000)')")
    assert driver.js("return document.querySelectorAll('.diff-row').length") < 110
    driver.js(
        "const el=document.querySelector('.diff-scroll');el.scrollTop=el.scrollHeight"
    )
    driver.wait(
        "document.querySelector('.diff-scroll').innerText.includes('EDITADO 11998')"
    )
    driver.capture("large-diff")
    final_review = resources(driver)
    visible = driver.js("return document.querySelectorAll('.diff-row').length")
    driver.call("stopServers")
    driver.call("ptyClose", id="bench-local")
    if image_id:
        driver.call("ptyClose", id="bench-docker")
    deadline = time.monotonic() + 10
    while True:
        after_tools = resources(driver)
        if not after_tools["containers"] and not any(
            row["kind"] in ("terminal", "language/debug")
            for row in after_tools["processes"]
        ):
            break
        assert time.monotonic() < deadline, after_tools
        time.sleep(0.1)
    container_cleanup = None
    if image_id and final_review["containers"]:
        listing = subprocess.check_output(
            ["docker", "container", "ls", "--all", "--format", "{{.Names}}"],
            text=True,
            timeout=5,
        ).splitlines()
        container_cleanup = [
            row["name"] for row in final_review["containers"] if row["name"] in listing
        ]
    driver.close()
    observed = {row["pid"] for row in final_review["processes"]}
    deadline = time.monotonic() + 10
    while True:
        remaining = []
        for pid in sorted(observed):
            try:
                state = (
                    (Path("/proc") / str(pid) / "stat")
                    .read_text()
                    .rsplit(")", 1)[1]
                    .split()[0]
                )
            except FileNotFoundError:
                continue
            if state not in ("Z", "X"):
                remaining.append(pid)
        if not remaining or time.monotonic() >= deadline:
            break
        time.sleep(0.1)
    report = {
        "metadata": metadata(),
        "journey": journey,
        "tools": tools,
        "resources": {
            "before": before,
            "during": during,
            "review": final_review,
            "afterToolClose": after_tools,
            "afterWindowCloseLivePids": remaining,
            "containersStillPresentAfterClose": container_cleanup,
        },
        "lines": 12000,
        "hunks": 1000,
        "events": 6000,
        "executionSeconds": round(elapsed, 3),
        "reviewSeconds": round(render, 3),
        "visibleRows": visible,
    }
    save_report("stress.json", report)
    print("Jornada", journey, "PIDs vivos após fechar a janela", remaining, flush=True)


if __name__ == "__main__":
    with (
        tempfile.TemporaryDirectory(prefix="ade-large-") as data,
        testing(Path(data)) as driver,
    ):
        measure(driver)
