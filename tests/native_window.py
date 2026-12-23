"""Exercise the window on a disposable Órbita repository and reopen the same profile."""

import json
import os
import subprocess
import sys
import tempfile
import time
from pathlib import Path


HERE = Path(__file__).resolve().parent
ROOT = HERE.parent
SCRIPT = (HERE / "native-journey.js").read_text(encoding="utf-8")


def run_gtk(data, reopen):
    from desktop import testing

    with testing(data) as driver:
        driver.start()
        driver.screen(1280, 800)
        driver.js(SCRIPT + """
            nativeJourney(arguments[0], false)
              .then(value => window.journey = {value})
              .catch(error => window.journey = {error: String(error)})
        """, reopen)
        driver.wait("!!window.journey", secs=150)
        return driver.js("return window.journey")


def run_example(env, reopen):
    # This additional executable is not distributed. The packaged executable is validated separately.
    example = ROOT / "target" / env.get("ADE_EXAMPLE_PROFILE", "release") / "examples/native_window"
    if os.name == "nt":
        example = example.with_suffix(".exe")
        env = {**env, "WEBVIEW2_USER_DATA_FOLDER": str(Path(env["ADE_HOME"]).parent / "webview")}
    result = subprocess.run(
        [example, "resume" if reopen else "edit"], env=env, capture_output=True, timeout=180,
    )
    if result.returncode:
        raise RuntimeError(f"Falha na janela de teste ({result.returncode}): {result.stderr[-1000:]!r}")
    return json.loads(result.stdout)


def journey(data):
    state = data / "state"
    env = {**os.environ, "ADE_HOME": str(state)}

    def cli(action, **payload):
        return json.loads(subprocess.check_output(
            [env["ADE_BIN"], action, "-"], env=env, input=json.dumps(payload).encode(), timeout=30,
        ))

    assert cli("bootstrap")["recent"] == []
    (state / ".native-test").touch()
    sample = cli("sample")
    workspace = sample["id"]
    # Rust canonicalizes Windows paths with the extended-length prefix. Use
    # a path native Git recognizes and compare the directory identities.
    root = state / "exemplo" / "orbita"
    assert root.samefile(sample["roots"][0]), "Amostra fora do perfil de teste"
    assert not sample["trusted"], "A amostra começou autorizada"
    git = ["git", "-C", str(root)]
    for command in [
        ["init", "-q"], ["config", "core.autocrlf", "false"], ["add", "."],
        ["-c", "user.name=ADE", "-c", "user.email=test@example.invalid", "commit", "-qm", "Base"],
    ]:
        subprocess.run(git + command, check=True, timeout=20)
    cli("saveState", workspace=workspace, key="layout",
        data={"tabs": [{"root": 0, "path": "src/orbita.mjs"}], "orbitaStep": 1})
    if sys.platform == "darwin":
        # File-system permissions, independently of the macOS privacy prompt.
        folder = root / "somente leitura"
        folder.mkdir()
        folder.chmod(0o500)
        try:
            refused = subprocess.run(
                [env["ADE_BIN"], "write", "-"], env=env, capture_output=True, timeout=30,
                input=json.dumps({"workspace": workspace, "path": "somente leitura/arquivo.txt",
                                  "content": "escrita proibida"}).encode(),
            )
            assert refused.returncode and not list(folder.iterdir()), "Pasta sem permissão foi alterada"
        finally:
            folder.chmod(0o700)
            folder.rmdir()
    results = []
    for reopen in (False, True):
        if reopen and sys.platform == "win32":
            layout = cli("workspace", workspace=workspace)["layout"]
            cli("saveState", workspace=workspace, key="layout", data={**layout, "zoom": 1.2})
        if sys.platform in ("darwin", "win32") or env.get("ADE_EXAMPLE_PROFILE"):
            report = run_example(env, reopen)
        else:
            report = run_gtk(data, reopen)
        if "error" in report:
            raise AssertionError(report["error"])
        value = report["value"]
        assert value["version"] == cli("bootstrap")["version"]
        zoom = 1.2 if reopen and sys.platform == "win32" else 1
        assert round(value["width"] * zoom) >= 900 and round(value["height"] * zoom) >= 550, value
        if sys.platform == "win32":
            assert value["zoom"] == f"{round(zoom * 100)}%" and value["webview2"]
        if reopen:
            assert value["history"]
        else:
            assert value["isolated"] and value["git"] and value["tests"] == 4
        results.append(value)
    [run] = cli("runs", workspace=workspace)
    assert run["profile"] == "contrato" and run["mode"] == "isolated"
    assert cli("checks", id=run["id"])["check"]["code"] == 0
    changed = subprocess.check_output(git + ["status", "--porcelain", "--untracked-files=all"])
    assert sorted(changed.splitlines()) == [b" M src/orbita.mjs", b"?? tests/limites.test.mjs"], changed
    subprocess.run(["node", "--test"], cwd=root, check=True, stdout=subprocess.PIPE, timeout=30)
    return {
        "engine": {"win32": "WebView2", "darwin": "WKWebView"}.get(sys.platform, "WebKitGTK"),
        "source": "test executable" if sys.platform in ("darwin", "win32") or env.get("ADE_EXAMPLE_PROFILE") else "desktop",
        "node": subprocess.check_output(["node", "--version"], text=True).strip(),
        "git": subprocess.check_output(["git", "--version"], text=True).strip(),
        "first": results[0], "restart": results[1],
    }


if __name__ == "__main__":
    tmp = tempfile.TemporaryDirectory(prefix="ade janela edição ")
    try:
        outcome = journey(Path(tmp.name))
        if len(sys.argv) == 2:
            Path(sys.argv[1]).write_text(json.dumps(outcome) + "\n", encoding="utf-8")
        print("OK janela nativa", json.dumps(outcome), flush=True)
    finally:
        # WebView2 can keep its profile open briefly after the host process exits.
        deadline = time.monotonic() + 15
        while True:
            try:
                tmp.cleanup()
                break
            except OSError as error:
                if getattr(error, "winerror", None) not in (32, 145) or time.monotonic() >= deadline:
                    raise
                time.sleep(0.25)
