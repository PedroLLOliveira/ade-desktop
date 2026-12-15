"""Linux/GTK measurements on a warmed cache. No network or installed agents needed."""

import hashlib
import json
import math
import os
import platform
import statistics
import subprocess
import tempfile
import time
from pathlib import Path

from desktop import APP, CLI, ROOT, cli, testing


def metadata():
    def command(*args):
        return subprocess.check_output(args, cwd=ROOT, text=True).strip()

    def first_value(path, key):
        return next(
            (
                line.split(":", 1)[1].strip()
                for line in path.read_text().splitlines()
                if line.startswith(key) and ":" in line
            ),
            None,
        )

    def binary(path):
        with path.open("rb") as stream:
            return {
                "name": path.name,
                "sha256": hashlib.file_digest(stream, "sha256").hexdigest(),
            }

    return {
        "suiteCommit": command("git", "rev-parse", "HEAD"),
        "buildCommit": os.environ.get("ADE_BUILD_COMMIT"),
        "buildProfile": os.environ.get("ADE_BUILD_PROFILE"),
        "binaries": {"desktop": binary(APP), "cli": binary(CLI)},
        "os": dict(platform.freedesktop_os_release()).get("PRETTY_NAME"),
        "architecture": platform.machine(),
        "kernel": platform.release(),
        "cpu": first_value(Path("/proc/cpuinfo"), "model name"),
        "logicalCpus": len(os.sched_getaffinity(0)),
        "memory": first_value(Path("/proc/meminfo"), "MemTotal"),
        "node": command("node", "--version"),
        "display": os.environ.get("ADE_BENCH_DISPLAY"),
    }


def resources(driver):
    raw = driver.call("resources")
    app = [
        p for p in raw["processes"] if p["kind"] in ("desktop", "webview", "auxiliary")
    ]
    tools = [p for p in raw["processes"] if p not in app]

    def pss(rows):
        values = [p["pssKiB"] for p in rows]
        return None if None in values else round(sum(values) / 1024, 2)

    return {
        "appPssMiB": pss(app) if app else None,
        "toolPssMiB": pss(tools),
        "containers": raw["containers"],
        "processes": raw["processes"],
    }


def save_report(name, report):
    directory = Path(os.environ.get("ADE_BENCH_OUTPUT", ROOT / ".local"))
    directory.mkdir(parents=True, exist_ok=True)
    (directory / name).write_text(json.dumps(report, indent=2) + "\n")


def p95(values):
    return sorted(values)[math.ceil(0.95 * len(values)) - 1]


def limits_for_test(driver):
    workspace = cli("sample")
    ws = workspace["id"]
    root = Path(workspace["roots"][0])
    if os.environ.get("ADE_STRESS"):
        for n in range(80):
            path = root / "large" / str(n)
            path.mkdir(parents=True)
            for i in range(75):
                (path / f"file-{i}.ts").write_text(
                    f'export const row_{i} = "{n}"\n' * 25
                )
    cli("trust", workspace=ws, trusted=True)
    cfg = cli("workspace", workspace=ws)["config"]
    cfg["policy"]["concurrency"] = 4
    playback = "process.stdin.resume(); let i=0;let timer=setInterval(()=>{console.log('Evento '+i+' '+'.'.repeat(120));if(++i===900)clearInterval(timer)},20)"
    cfg["adapters"] = [
        {
            "id": "playback",
            "kind": "cli",
            "name": "Reprodução local",
            "command": ["node", "-e", playback],
        }
    ]
    cli("saveConfig", workspace=ws, config=cfg)
    cli(
        "saveState",
        workspace=ws,
        key="layout",
        data={"tabs": [{"root": 0, "path": "src/orbita.mjs"}], "explorer": ["0:src"]},
    )
    print("Aquecendo o cache", flush=True)

    def launch():
        start = time.perf_counter()
        driver.start()
        driver.wait("document.activeElement?.classList?.contains('cm-content')", 12)
        return round(1000 * (time.perf_counter() - start), 2)

    launch()
    driver.close()
    count = int(os.environ.get("ADE_LAUNCHES", "30"))
    opens = []
    for i in range(count):
        opens.append(launch())
        if i < count - 1:
            driver.close()
        print(f"{i + 1}/{count} · {opens[-1]} ms", flush=True)
    report = {
        "metadata": metadata(),
        "startup": {"ms": opens, "median": statistics.median(opens), "p95": p95(opens)},
        "fixture": {"extraFiles": 6000 if os.environ.get("ADE_STRESS") else 0},
    }
    print("P95 de abertura", report["startup"]["p95"], flush=True)
    idle = int(os.environ.get("ADE_IDLE", "60"))
    time.sleep(idle)
    report["idle"] = {"seconds": idle, **resources(driver)}
    print("PSS", report["idle"], flush=True)
    ids = [
        driver.call(
            "start",
            workspace=ws,
            prompt=f"Fluxo determinístico {n}",
            runtime="playback",
        )["id"]
        for n in range(4)
    ]
    for id in ids:
        for _ in range(100):
            run = driver.call("run", id=id)
            if run["pid"]:
                break
            time.sleep(0.05)
        assert run["status"] == "running", run
    driver.click('.assistant [title="Histórico de tarefas"]')
    driver.click(".assistant .run-row")
    driver.wait("!!document.querySelector('.thread')")
    driver.js("""
       window.latency=[]
       const el=document.querySelector('.cm-content')
       el.focus()
       el.addEventListener('keydown',()=>{
          const time=performance.now()
          requestAnimationFrame(()=>requestAnimationFrame(()=>window.latency.push(performance.now()-time)))
       },true)
    """)
    for _ in range(20):
        driver.type_keys("abcde")
        time.sleep(0.065)
    time.sleep(0.16)
    values = driver.js("return window.latency")
    assert len(values) == 100, len(values)
    assert "abcde" * 20 in driver.js(
        "return document.querySelector('.cm-content').innerText"
    )
    event_counts = [len(driver.call("events", id=i, limit=500)) for i in ids]
    assert min(event_counts) > 10, event_counts
    # Check the actual view as well as the backing store. Ignoring live output
    # must never improve the score of this benchmark.
    preview = driver.js(
        "return document.querySelector('.assistant .answer pre')?.textContent || ''"
    )
    assert "Evento " in preview and 0 < len(preview) <= 4096, len(preview)
    sample = resources(driver)
    for id in ids:
        if not driver.call("run", id=id)["finished"]:
            driver.call("cancel", id=id)
    report["typing"] = {
        "p95": p95(values),
        "median": statistics.median(values),
        "events": event_counts,
        "previewChars": len(preview),
        "ms": values,
    }
    report["underLoad"] = sample
    print(
        "P95 de teclado (duas frames)",
        report["typing"]["p95"],
        "ms · eventos",
        event_counts,
        flush=True,
    )
    idle_pss = report["idle"]["appPssMiB"]
    report["targetsMet"] = {
        "startup": report["startup"]["p95"] <= 2000 if count == 30 else None,
        "idle": idle_pss <= 300 if idle == 60 and idle_pss is not None else None,
        "typing": report["typing"]["p95"] <= 50,
    }
    save_report(
        "performance-large.json"
        if os.environ.get("ADE_STRESS")
        else "performance.json",
        report,
    )


if __name__ == "__main__":
    with (
        tempfile.TemporaryDirectory(prefix="ade-bench-") as tmp,
        testing(Path(tmp)) as driver,
    ):
        limits_for_test(driver)
