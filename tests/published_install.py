"""Check the published installers, including rollback, only on disposable GitHub runners."""

import argparse
import json
import os
import platform
import re
import shutil
import sqlite3
import subprocess
import sys
import tempfile
from contextlib import closing
from pathlib import Path

from distribution import ROOT, call_installed, extract, nsis_install, sha256, windows_shortcut


# macOS had no DMG on v0.4.0. Keep the reference independent of the candidate.
REFERENCES = {
    "linux": ("linux-x64", "0.4.0", "amd64.deb", "a3d96659cf2598b123a6f3c7539e50e38cfcc6d0629f4f813fb5da426b91555a"),
    "win32": ("windows-x64", "0.4.0", "x64-setup.exe", "53c60f7b44ac1cb329792f6bff9414a6086db0a6538a61975a4539765fe5c8b0"),
    "darwin": ("macos-arm64", "0.4.3", "aarch64.dmg", "b28c4ae9d9704f87f53fc7348d941eae3fedd356806fe60cf79b2858e1c787c7"),
}


def execute(*args, **opts):
    subprocess.run(args, check=True, timeout=300, **opts)


def packages(assets, reference, tag, commit):
    target, old_version, suffix, pinned = REFERENCES[sys.platform]
    manifest = json.loads((assets / "distribution.json").read_text(encoding="utf-8"))
    build = manifest["builds"][target]
    candidate = assets / f"ADE_{tag[1:]}_{suffix}"
    previous = reference / f"ADE_{old_version}_{suffix}"
    if manifest["tag"] != tag or manifest["commit"] != commit or build["commit"] != commit:
        raise ValueError("Tag ou revisão divergente")
    if build["platform"] != target or candidate.name != build["installer"]["name"]:
        raise ValueError("Plataforma ou nome do pacote divergente")
    digest = sha256(candidate)
    if digest != manifest["sha256"][candidate.name] or digest != build["installer"]["sha256"]:
        raise ValueError("O instalador diverge do inventário")
    if sha256(previous) != pinned:
        raise ValueError("O instalador de referência foi alterado")
    return previous, candidate, build


class Installation:
    def __init__(self, base):
        self.folder = base / "Aplicativos ADE"
        self.active = False
        if sys.platform == "linux":
            self.app, self.cli = Path("/usr/bin/ade-desktop"), Path("/usr/bin/ade")
            if subprocess.run(["dpkg-query", "-W", "ade"], capture_output=True).returncode == 0:
                raise RuntimeError("O pacote ade já existe neste sistema")
        elif sys.platform == "win32":
            self.app = self.folder / "ade-desktop.exe"
            self.cli = self.folder / "bin/ade.exe"
        else:
            self.folder.mkdir()
            contents = self.folder / "ADE.app/Contents"
            self.app = contents / "MacOS/ade-desktop"
            self.cli = contents / "Resources/bin/ade"
        if self.app.exists() or self.cli.exists():
            raise RuntimeError("A instalação inicial precisa de um destino livre")

    def install(self, installer):
        if sys.platform == "linux":
            name = subprocess.check_output(["dpkg-deb", "--field", installer, "Package"], text=True).strip()
            if name != "ade":
                raise ValueError("Pacote Debian inesperado")
            execute("sudo", "-n", "dpkg", "--install", installer)
        elif sys.platform == "win32":
            nsis_install(installer, self.folder)
        else:
            with tempfile.TemporaryDirectory(dir=self.folder) as stage:
                app, _ = extract(installer, Path(stage))
                target = self.app.parents[2]
                if target.exists():
                    target.rename(Path(stage) / "anterior.app")
                app.parents[2].rename(target)
        self.active = True
        assert self.app.is_file() and self.cli.is_file()

    def remove(self):
        if not self.active:
            return
        if sys.platform == "linux":
            execute("sudo", "-n", "dpkg", "--purge", "ade")
        elif sys.platform == "win32":
            command = subprocess.list2cmdline([str(self.folder / "uninstall.exe"), "/S"])
            subprocess.run(f"{command} _?={self.folder}", check=True, timeout=180)
        else:
            shutil.rmtree(self.app.parents[2])
        self.active = False
        assert not self.app.exists() and not self.cli.exists()

    def verify(self, build, state, version):
        for kind, path in [("desktop", self.app), ("cli", self.cli)]:
            if sha256(path) != build["binaries"][kind]["sha256"]:
                raise ValueError(f"Executável instalado divergente em {kind}")
        assert call_installed(self.cli, state, "bootstrap")["version"] == version

    def exercise_window(self, data, version):
        env = {**os.environ, "ADE_APP": str(self.app), "ADE_BIN": str(self.cli)}
        if sys.platform == "win32":
            windows_shortcut(self.app)
            home = data / "state"
            workspace = call_installed(self.cli, home, "sample")["id"]
            (home / ".native-test").touch()
            document = home / "exemplo/orbita/src/orbita.mjs"
            before = document.read_text(encoding="utf-8")
            call_installed(self.cli, home, "saveState", workspace=workspace, key="layout",
                           data={"tabs": [{"root": 0, "path": "src/orbita.mjs"}], "orbitaStep": 1})
            output = subprocess.check_output(
                ["powershell.exe", "-NoProfile", "-Sta", "-File", ROOT / "tests/launch_windows.ps1",
                 self.app, document], env={**env, "ADE_HOME": str(home)}, timeout=240,
            )
            match = re.search(rb"WebView2 ([0-9.]+)", output)
            if not match:
                raise ValueError("Sem versão do WebView2")
            assert document.read_text(encoding="utf-8") == "/* Órbita ç */ " + before
            [run] = call_installed(self.cli, home, "runs", workspace=workspace)
            assert run["status"] == "completed" and run["mode"] == "isolated"
            assert call_installed(self.cli, home, "checks", id=run["id"])["check"]["code"] == 0
            assert b"OK WebView2 node --test" in output
            return {"source": "UI Automation", "webview2": match[1].decode(), "save": "Ctrl+S",
                    "tests": 4, "isolated": True, "approved": True}
        if sys.platform == "darwin":
            execute("swift", ROOT / "tests/launch_macos.swift", self.app.parents[2], data / "desktop", env=env)
            return {"source": "Launch Services", "isolatedProfile": True}
        report = data / "window.json"
        command = [sys.executable, "-u", ROOT / "tests/native_window.py", report]
        if sys.platform == "linux":
            command = ["xvfb-run", "-a", "-s", "-screen 0 1600x1000x24", *command]
        execute(*command, env=env)
        window = json.loads(report.read_text(encoding="utf-8"))
        assert window["first"]["version"] == window["restart"]["version"] == version
        return window


def prepare(cli, state, project, version):
    assert call_installed(cli, state, "bootstrap")["version"] == version
    workspace = call_installed(cli, state, "open", roots=[str(project)])["id"]
    call_installed(cli, state, "trust", workspace=workspace, trusted=True)
    config = call_installed(cli, state, "workspace", workspace=workspace)["config"]
    config["adapters"] = [{
        "id": "local-test", "name": "Prova local", "kind": "cli",
        "command": ["node", "-e", "require('fs').readFileSync(0); console.log('Executado uma vez')"],
    }]
    call_installed(cli, state, "saveConfig", workspace=workspace, config=config)
    run = call_installed(cli, state, "start", workspace=workspace, mode="read",
                         runtime="local-test", prompt="Mensagem de teste")["run"]
    assert run["status"] == "completed"
    call_installed(cli, state, "saveState", workspace=workspace, key="layout", data={"selection": run["id"]})
    return workspace, run["id"]


def preserved(cli, state, version, workspace, attempt):
    assert call_installed(cli, state, "bootstrap")["version"] == version
    entry = call_installed(cli, state, "workspace", workspace=workspace)
    assert entry["workspace"]["trusted"] and entry["layout"]["selection"] == attempt
    [record] = call_installed(cli, state, "runs", workspace=workspace)
    assert record["id"] == attempt and record["status"] == "completed"
    assert call_installed(cli, state, "details", id=attempt)["result"].strip() == "Executado uma vez"


def validate(previous, candidate, build, data, version):
    _, old_version, _, _ = REFERENCES[sys.platform]
    state, project, backup = data / "profile", data / "Projeto edição", data / "backup"
    project.mkdir()
    changes = project / "anotações.txt"
    changes.write_text("Edição preservada", encoding="utf-8")
    install = Installation(data)
    try:
        install.install(candidate)
        install.verify(build, data / "clean", version)
        window = install.exercise_window(data, version)
        install.remove()
        print("OK instalação limpa, janela e remoção", flush=True)

        install.install(previous)
        workspace, attempt = prepare(install.cli, state, project, old_version)
        shutil.copytree(state, backup)
        install.install(candidate)
        # After swapping packages, the first start encounters a database from
        # an unsupported future release. Only the disposable test copy is altered.
        broken = data / "future"
        shutil.copytree(state, broken)
        db_path = broken / "ade.sqlite3"
        with closing(sqlite3.connect(db_path)) as db, db:
            db.execute("PRAGMA user_version=999")
        before = sha256(db_path)
        failed = subprocess.run([install.cli, "bootstrap"], env={**os.environ, "ADE_HOME": str(broken)},
                                capture_output=True, timeout=30)
        assert failed.returncode != 0 and b"Formato do banco" in failed.stderr and b"999" in failed.stderr
        assert before == sha256(db_path)
        install.verify(build, state, version)
        preserved(install.cli, state, version, workspace, attempt)
        install.remove()
        print("OK recusa do banco incompatível, atualização e preservação", flush=True)

        install.install(previous)
        preserved(install.cli, backup, old_version, workspace, attempt)
        install.remove()
        assert changes.read_text(encoding="utf-8") == "Edição preservada"
        assert (state / "ade.sqlite3").is_file() and (backup / "ade.sqlite3").is_file()
        print("OK reinstalação anterior, perfil restaurado e remoção", flush=True)
    finally:
        install.remove()
    return {
        "window": window,
        "previous": {"version": old_version, "sha256": sha256(previous)},
        "checks": dict.fromkeys([
            "cleanInstall", "binaryHashes", "upgrade", "incompatibleProfileRejected",
            "restorePrevious", "singleAttempt", "uninstall", "projectPreserved",
        ], "success"),
    }


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--assets", required=True, type=Path)
    parser.add_argument("--reference", required=True, type=Path)
    parser.add_argument("--tag", required=True)
    parser.add_argument("--commit", required=True)
    parser.add_argument("--report", required=True, type=Path)
    args = parser.parse_args()
    if (os.environ.get("GITHUB_ACTIONS") != "true" or os.environ.get("RUNNER_ENVIRONMENT") != "github-hosted"
            or os.environ.get("GITHUB_EVENT_NAME") != "workflow_dispatch" or not __debug__):
        raise RuntimeError("Este teste instala e remove software somente em runners descartáveis do GitHub")
    old, new, build = packages(args.assets.resolve(), args.reference.resolve(), args.tag, args.commit)
    result = {
        "tag": args.tag, "commit": args.commit, "platform": build["platform"],
        "system": platform.system(), "osVersion": platform.mac_ver()[0] or platform.version(),
        "architecture": platform.machine(), "installerSha256": sha256(new), "binaries": build["binaries"],
    }
    with tempfile.TemporaryDirectory(prefix="ade-accept-") as tmp:
        result.update(validate(old, new, build, Path(tmp), args.tag[1:]))
    args.report.parent.mkdir(exist_ok=True, parents=True)
    args.report.write_text(json.dumps(result, indent=2) + "\n", encoding="utf-8")
