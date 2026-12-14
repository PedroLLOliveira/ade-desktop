"""Compare two Linux desktop builds while running the actual ADE frontend build."""

import json
import os
import platform
import shlex
import shutil
import subprocess
import tarfile
import time

from desktop import APP, ROOT, Path, cli, tempfile, testing


def process_id(driver):
    for proc in Path("/proc").glob("[0-9]*"):
        try:
            if (proc / "exe").resolve(strict=True) == APP and (
                (proc / "stat").read_text().rsplit(")", 1)[1].split()[2]
                == str(driver.proc.pid)
            ):
                return proc
        except OSError:
            continue
    raise RuntimeError("Processo da ADE não encontrado")


def cpu_ms(proc):
    fields = (proc / "stat").read_text().rsplit(")", 1)[1].split()
    return (int(fields[11]) + int(fields[12])) * 1000 / os.sysconf("SC_CLK_TCK")


def count_watches(proc):
    count = 0
    for fd in (proc / "fdinfo").iterdir():
        try:
            count += fd.read_text().count("inotify wd:")
        except FileNotFoundError:
            pass
    return count


def measure(driver, tmp):
    project, secondary = tmp / "ade-desktop", tmp / "secondary"
    project.mkdir()
    with subprocess.Popen(["git", "archive", "HEAD"], cwd=ROOT, stdout=subprocess.PIPE) as git:
        with tarfile.open(fileobj=git.stdout, mode="r|") as archive:
            archive.extractall(project, filter="data")
        assert git.wait() == 0
    shutil.copytree(ROOT / "node_modules", project / "node_modules", symlinks=True)
    for root, excluded in ((project, "target"), (secondary, "node_modules")):
        for i in range(1000):
            bucket = root / excluded / str(i)
            bucket.mkdir(parents=True)
            (bucket / "file.txt").write_text("fixture")
    subprocess.run(["git", "init", "-q", str(project)], check=True)
    (secondary / "other.txt").write_text("secondary root")
    workspace = cli("open", roots=[str(project), str(secondary)])["id"]
    cli("trust", workspace=workspace, trusted=True)
    cli(
        "saveState", workspace=workspace, key="layout",
        data={"tabs": [{"root": 0, "path": "README.md"}]},
    )

    start = time.perf_counter()
    driver.start()
    driver.wait("!!document.querySelector('.cm-content')")
    open_ms = (time.perf_counter() - start) * 1000
    proc = process_id(driver)
    start = time.perf_counter()
    driver.call("watch", workspace=workspace)
    setup_ms = (time.perf_counter() - start) * 1000

    driver.js("""
        window.watchCount = {messages: 0, paths: 0}
        const api = window.__TAURI_INTERNALS__
        Promise.all(['ade:file', 'ade:files'].map(event => api.invoke('plugin:event|listen', {
          event, target: {kind: 'Any'},
          handler: api.transformCallback(({payload}) => {
            window.watchCount.messages++
            window.watchCount.paths += payload.paths?.length ?? 1
          })
        }))).then(() => { window.watchReady = true })
    """)
    driver.wait("window.watchReady")
    time.sleep(0.5)
    watches = count_watches(proc)
    git_log = tmp / "git.log"
    git_log.write_text("")
    driver.js("window.watchCount = {messages: 0, paths: 0}")
    start = time.perf_counter()
    before_cpu = cpu_ms(proc)
    subprocess.run(["npm", "run", "build"], cwd=project, check=True, stdout=subprocess.DEVNULL)
    time.sleep(0.6)
    build = {
        "window_ms": round((time.perf_counter() - start) * 1000),
        "ade_cpu_ms": cpu_ms(proc) - before_cpu,
        "git_status_calls": len(git_log.read_text().splitlines()),
        **driver.js("return window.watchCount"),
    }
    assert build["window_ms"] > 0
    driver.js("window.watchCount = {messages: 0, paths: 0}")
    git_log.write_text("")
    (project / "README.md").write_text("observable edit")
    (secondary / "other.txt").write_text("observable secondary edit")
    driver.wait("document.querySelector('.cm-content .cm-line')?.textContent === 'observable edit'")
    time.sleep(0.6)
    control = {
        "git_status_calls": len(git_log.read_text().splitlines()),
        **driver.js("return window.watchCount"),
    }
    assert control["paths"] >= 2 and control["git_status_calls"] >= 1, control
    return {
        "kernel": platform.release(),
        "open_ms": round(open_ms),
        "workspace_watch_setup_ms": round(setup_ms),
        "inotify_watches": watches,
        "build": build,
        "visible_edits_control": control,
    }


if __name__ == "__main__":
    with tempfile.TemporaryDirectory(prefix="ade-watch-bench-") as data:
        tmp = Path(data)
        executable = shutil.which("git")
        assert executable
        wrapper = tmp / "git"
        wrapper.write_text(
            "#!/bin/sh\nfor argument; do\n"
            f'  if [ "$argument" = "--porcelain=v1" ]; then echo status >> {shlex.quote(str(tmp / "git.log"))}; fi\n'
            f"done\nexec {shlex.quote(executable)} \"$@\"\n"
        )
        wrapper.chmod(0o755)
        os.environ["PATH"] = f"{tmp}:{os.environ['PATH']}"
        with testing(tmp) as driver:
            print(json.dumps(measure(driver, tmp), indent=2), flush=True)
