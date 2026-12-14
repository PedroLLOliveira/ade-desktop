"""Exercise the desktop and CLI binaries from a native ADE installer or build."""

import argparse
import hashlib
import json
import os
import platform
import plistlib
import shutil
import subprocess
import sys
import tempfile
import time
from pathlib import Path


ROOT = Path(__file__).resolve().parents[1]


def extract(installer, root):
    if installer.suffix == ".deb":
        subprocess.run(["dpkg-deb", "--extract", installer, root], check=True)
        return root / "usr/bin/ade-desktop", root / "usr/bin/ade"
    if installer.suffix == ".exe":
        seven_zip = shutil.which("7z") or Path(os.environ["ProgramFiles"]) / "7-Zip/7z.exe"
        subprocess.run([seven_zip, "x", "-y", f"-o{root}", installer], check=True)
        return root / "ade-desktop.exe", root / "bin/ade.exe"
    if installer.suffix == ".dmg":
        mount = root / "volume"
        mount.mkdir()
        subprocess.run(
            ["hdiutil", "attach", "-readonly", "-nobrowse", "-mountpoint", mount, installer],
            check=True,
        )
        try:
            [bundle] = mount.glob("*.app")
            contents = root / bundle.name / "Contents"
            subprocess.run(["ditto", bundle, contents.parent], check=True)
        finally:
            subprocess.run(["hdiutil", "detach", mount], check=True)
        with (contents / "Info.plist").open("rb") as info:
            executable = plistlib.load(info)["CFBundleExecutable"]
        return contents / "MacOS" / executable, contents / "Resources/bin/ade"
    raise ValueError(f"Formato de instalador desconhecido: {installer.name}")


def sha256(path):
    with path.open("rb") as file:
        return hashlib.file_digest(file, "sha256").hexdigest()


def launch_desktop(app, data, env):
    state = data / "desktop-state"
    process = subprocess.Popen([app], env={**env, "ADE_HOME": str(state)})
    try:
        deadline = time.monotonic() + 30
        while time.monotonic() < deadline:
            code = process.poll()
            if code is not None:
                raise RuntimeError(f"A janela encerrou durante a inicialização ({code})")
            if (state / "ade.sqlite3").is_file():
                try:
                    code = process.wait(timeout=2)
                except subprocess.TimeoutExpired:
                    print("OK inicialização da aplicação nativa com estado isolado", flush=True)
                    return
                raise RuntimeError(f"A janela encerrou após inicializar ({code})")
            time.sleep(0.25)
        raise TimeoutError("A aplicação nativa não inicializou o banco de dados")
    finally:
        if process.poll() is None:
            process.terminate()
            try:
                process.wait(timeout=10)
            except subprocess.TimeoutExpired:
                process.kill()
                process.wait()


def validate(installer_pattern, report):
    version = json.loads((ROOT / "package.json").read_text(encoding="utf-8"))["version"]
    result = {
        "commit": subprocess.check_output(["git", "rev-parse", "HEAD"], cwd=ROOT, text=True).strip(),
        "version": version,
        "platform": platform.system(),
        "architecture": platform.machine(),
        "run_attempt": os.environ.get("GITHUB_RUN_ATTEMPT"),
        "source": "installer" if installer_pattern else "build",
        "checks": {"binaries": "skipped", "cli": "skipped", "desktop": "skipped"},
    }
    checks = result["checks"]
    try:
        with tempfile.TemporaryDirectory(prefix="ade-distribution-") as tmp:
            data = Path(tmp)
            checks["binaries"] = "failure"
            if installer_pattern:
                [installer] = ROOT.glob(installer_pattern)
                result["installer"] = {"name": installer.name, "sha256": sha256(installer)}
                app, cli = extract(installer, data)
            else:
                suffix = ".exe" if os.name == "nt" else ""
                release = ROOT / "target/release"
                app, cli = release / f"ade-desktop{suffix}", release / f"ade{suffix}"
            result["binaries"] = {
                name: {"name": path.name, "sha256": sha256(path)}
                for name, path in [("desktop", app), ("cli", cli)]
            }
            checks["binaries"] = "success"
            env = {
                **os.environ,
                "ADE_APP": str(app),
                "ADE_BIN": str(cli),
                "ADE_EXPECTED_VERSION": version,
            }
            checks["cli"] = "failure"
            subprocess.run([sys.executable, "-u", "tests/portability.py"], cwd=ROOT, env=env, check=True)
            checks["cli"] = "success"
            checks["desktop"] = "failure"
            if sys.platform == "linux":
                subprocess.run(["bash", "scripts/test-desktop.sh"], cwd=ROOT, env=env, check=True)
            else:
                launch_desktop(app, data, env)
            checks["desktop"] = "success"
    finally:
        report.parent.mkdir(parents=True, exist_ok=True)
        report.write_text(json.dumps(result, indent=2) + "\n", encoding="utf-8")
        print(report.read_text(encoding="utf-8"), flush=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--installer", help="Glob relativo ao repositório para um único instalador")
    parser.add_argument("--report", required=True, type=Path)
    args = parser.parse_args()
    validate(args.installer, args.report)
