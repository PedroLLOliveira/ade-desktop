"""Linux/GTK measurements on a warmed cache. No network or installed agents needed."""

import json
import math
import os
import platform
import statistics
import tempfile
import time
from pathlib import Path

from desktop import ROOT, cli, testing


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
        "arch": platform.machine(),
        "kernel": platform.release(),
        "startup": {"ms": opens, "median": statistics.median(opens), "p95": p95(opens)},
        "stress": bool(os.environ.get("ADE_STRESS")),
    }
    print("P95 de abertura", report["startup"]["p95"], flush=True)
    idle = int(os.environ.get("ADE_IDLE", "60"))
    time.sleep(idle)
    info = driver.call("resources")
    report["idle"] = {
        "seconds": idle,
        "mib": round(info["appKiB"] / 1024, 2),
        "processes": info["processes"],
    }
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
    sample = driver.call("resources")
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
    destination = (
        ROOT
        / ".local"
        / ("performance-large.json" if report["stress"] else "performance.json")
    )
    destination.write_text(json.dumps(report, indent=2))


if __name__ == "__main__":
    with (
        tempfile.TemporaryDirectory(prefix="ade-bench-") as tmp,
        testing(Path(tmp)) as driver,
    ):
        limits_for_test(driver)
