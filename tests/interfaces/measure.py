"""Build and time experimental shells in separate executable files with disposable profiles."""

import argparse
import gzip
import json
import math
import os
import platform
import shutil
import statistics
import subprocess
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
FRONTENDS = ROOT / ".local/ui-frontends"
TARGET = ROOT / "target"
WASM = ROOT / ".local/ui-wasm"
VARIANTS = ("react", "preact", "yew")
EXT = ".exe" if os.name == "nt" else ""
PLAYBACK = """
process.stdin.resume()
let sequence = 0
const timer = setInterval(() => {
  console.log("Evento " + sequence + " " + ".".repeat(120))
  if (++sequence === 1500) clearInterval(timer)
}, 20)
"""


def binary(profile, name):
    return TARGET / profile / (name + EXT)


def run(*command, **options):
    subprocess.run(command, cwd=ROOT, check=True, **options)


def build_frontends():
    tool = subprocess.check_output(["wasm-bindgen", "--version"], text=True).strip()
    if tool != "wasm-bindgen 0.2.130":
        raise ValueError("Use wasm-bindgen-cli 0.2.130")
    target = TARGET / "compare-wasm"
    run("cargo", "build", "--manifest-path", "tests/interfaces/yew/Cargo.toml", "--locked",
        "--target", "wasm32-unknown-unknown", "--release", "--target-dir", target)
    run("wasm-bindgen", "--target", "web", "--out-dir", WASM,
        target / "wasm32-unknown-unknown/release/ade_ui_comparison.wasm")
    run("node", "tests/interfaces/build.mjs")


def build(profile, name):
    # Only the instrumented example has permission to instantiate the Rust/Wasm module.
    conf = json.loads((ROOT / "src-tauri/tauri.conf.json").read_text(encoding="utf-8"))
    csp = conf["app"]["security"]["csp"].replace("script-src 'self'", "script-src 'self' 'wasm-unsafe-eval'")
    overrides = {
        "build": {"frontendDist": f"../.local/ui-frontends/{name}"},
        "app": {"security": {"csp": csp}},
    }
    run("cargo", "build", "--locked", "-p", "ade-desktop", "--example", "ui_comparison",
        "--features", "ui-comparison", *(["--release"] if profile == "release" else []),
        env={**os.environ, "TAURI_CONFIG": json.dumps(overrides)})
    app = binary(profile, "examples/ui_comparison")
    variant = binary(profile, f"examples/ui_comparison_{name}")
    shutil.copy2(app, variant)
    return variant


def measure(app, cli, home, name):
    env = {**os.environ, "ADE_HOME": str(home)}

    def call(action, **payload):
        return json.loads(subprocess.check_output(
            [cli, action, "-"], env=env, input=json.dumps(payload).encode(), timeout=20,
        ))

    (home / ".ade-comparison").touch()
    assert call("bootstrap")["recent"] == []
    workspace = call("sample")["id"]
    call("trust", workspace=workspace, trusted=True)
    config = call("workspace", workspace=workspace)["config"]
    config["policy"]["concurrency"] = 4
    config["adapters"] = [{
        "id": "playback", "kind": "cli", "name": "Reprodução local",
        "command": ["node", "-e", PLAYBACK],
    }]
    call("saveConfig", workspace=workspace, config=config)
    res = subprocess.run([app], cwd=ROOT, env=env, stdout=subprocess.PIPE, check=True, timeout=100)
    report = json.loads(res.stdout)
    assert "error" not in report, report
    assert report["variant"] == name, "O executável contém a interface incorreta"
    value = report["value"]
    assert report["startupMs"] > 0 and len(value["typing"]) == 100
    assert len(value["events"]) == 4 and min(value["events"]) > 5
    assert len(call("runs", workspace=workspace)) == 4
    return {
        "startupMs": round(report["startupMs"], 2),
        "webview": value["webview"],
        "idlePssMiB": round(value["idlePssMiB"], 2) if value["idlePssMiB"] else None,
        "typingMs": [round(n, 2) for n in value["typing"]],
        "events": value["events"],
        "shortcut": value["shortcut"],
    }


def summarize(rows):
    memory = [r["idlePssMiB"] for r in rows if r["idlePssMiB"] is not None]
    keys = sorted(n for row in rows for n in row["typingMs"])
    return {
        "startupMedianMs": statistics.median(row["startupMs"] for row in rows),
        "idleMedianMiB": statistics.median(memory) if len(memory) == len(rows) else None,
        "typingP95Ms": keys[math.ceil(len(keys) * .95) - 1],
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--rounds", type=int, default=5)
    parser.add_argument("--debug", action="store_true")
    parser.add_argument("--report", type=Path, default=ROOT / ".local/ui-comparison.json")
    args = parser.parse_args()
    assert 1 <= args.rounds <= 30
    profile = "debug" if args.debug else "release"
    build_frontends()
    cli = binary(profile, "ade")
    run("cargo", "build", "--locked", "-p", "ade-cli", *(["--release"] if not args.debug else []))
    hosts = {name: build(profile, name) for name in VARIANTS}
    sizes = json.loads((FRONTENDS / "sizes.json").read_text(encoding="utf-8"))
    result = {
        "platform": platform.system(), "architecture": platform.machine(), "profile": profile,
        "commit": subprocess.check_output(["git", "rev-parse", "HEAD"], text=True, cwd=ROOT).strip(),
        "node": subprocess.check_output(["node", "--version"], text=True).strip(),
        "rust": subprocess.check_output(["rustc", "--version"], text=True).strip(),
        "rounds": args.rounds, "idleSeconds": 2, "sessions": 4, "variants": {},
    }
    for name in VARIANTS:
        result["variants"][name] = {
            **sizes[name],
            "hostBytes": hosts[name].stat().st_size,
            "hostGzipBytes": len(gzip.compress(hosts[name].read_bytes(), compresslevel=6, mtime=0)),
            "runs": [],
        }
    for turn in range(args.rounds + 1):
        for index in range(len(VARIANTS)):
            name = VARIANTS[(index + turn) % len(VARIANTS)]
            with tempfile.TemporaryDirectory(prefix="ade-ui-") as tmp:
                row = measure(hosts[name], cli, Path(tmp), name)
            print(name, "warmup" if turn == 0 else turn, summarize([row]), flush=True)
            if turn:
                result["variants"][name]["runs"].append(row)
    for name, item in result["variants"].items():
        item["summary"] = summarize(item["runs"])
        print(name, item["summary"], flush=True)
    args.report.parent.mkdir(parents=True, exist_ok=True)
    args.report.write_text(json.dumps(result, indent=2) + "\n", encoding="utf-8")


if __name__ == "__main__":
    main()
