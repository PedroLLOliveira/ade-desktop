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
from contextlib import ExitStack, contextmanager
from pathlib import Path

import upgrade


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
            # A DMG containing the project's license prompts on stdin.
            input=b"Y\n",
            check=True,
            timeout=120,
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


def installed_files(root):
    return sorted(
        path.relative_to(root).as_posix()
        for path in root.rglob("*")
        if path.is_symlink() or path.is_file()
    )


def check_notices(app):
    if app.suffix == ".exe":
        base = app.parent
    elif app.parent.name == "MacOS":
        base = app.parent.parent / "Resources"
    else:
        base = app.parent.parent / "lib/ADE"
    expected = {"LICENSE": ROOT / "LICENSE", "NOTICE": ROOT / "NOTICE"}
    expected.update({
        "third-party/" + path.name: path for path in (ROOT / "licenses").iterdir() if path.is_file()
    })
    for name, source in expected.items():
        target = base / "licenses" / name
        if not target.is_file() or sha256(target) != sha256(source):
            raise ValueError(f"Aviso de distribuição ausente ou alterado: {name}")


def nsis_install(installer, install_dir):
    # NSIS requires /D to be last and unquoted, even when the path contains spaces.
    command = subprocess.list2cmdline([str(installer), "/S"])
    subprocess.run(f"{command} /D={install_dir}", check=True, timeout=180)


def call_installed(cli, state, method, **params):
    response = subprocess.run(
        [cli, method, "-"],
        input=json.dumps(params).encode(),
        stdout=subprocess.PIPE,
        env={**os.environ, "ADE_HOME": str(state)},
        check=True,
        timeout=50,
    )
    return json.loads(response.stdout)


def windows_shortcut(app):
    # Read a shortcut created by NSIS without creating or rewriting it.
    script = r"""
        $ErrorActionPreference = "Stop"
        [Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
        $shell = New-Object -ComObject WScript.Shell
        foreach ($folder in @("Programs", "CommonPrograms")) {
            $dir = [Environment]::GetFolderPath($folder)
            foreach ($file in Get-ChildItem -LiteralPath $dir -Recurse -Filter ADE.lnk) {
                $shortcut = $shell.CreateShortcut($file.FullName)
                Write-Output $shortcut.TargetPath
            }
        }
    """
    targets = subprocess.check_output(
        ["powershell.exe", "-NoProfile", "-NonInteractive", "-Command", script], timeout=30,
    ).decode("utf-8-sig").splitlines()
    # The runner may use an 8.3 spelling for TEMP while Explorer returns the long path.
    if not targets:
        raise AssertionError("O menu Iniciar não contém ADE.lnk")
    existing = [Path(target) for target in targets if target and Path(target).is_file()]
    if not existing:
        raise AssertionError("O destino do atalho ADE.lnk não existe")
    assert any(app.samefile(target) for target in existing), "O atalho aponta para outro executável"


@contextmanager
def windows_upgrade(previous, installer, data, result):
    install_dir = data / "ADE instalação"
    state = data / "upgrade-state"
    project = data / "projeto edição"
    project.mkdir()
    document = project / "teste.txt"
    document.write_text("Órbita", encoding="utf-8")
    app = install_dir / "ade-desktop.exe"
    cli = install_dir / "bin/ade.exe"
    uninstaller = install_dir / "uninstall.exe"
    checks = result["checks"]
    result["previous_installer"] = {"name": previous.name, "sha256": sha256(previous)}
    try:
        checks["nsis_install"] = "failure"
        nsis_install(previous, install_dir)
        previous_cli = data / "previous-ade.exe"
        shutil.copyfile(cli, previous_cli)
        workspace = call_installed(cli, state, "open", roots=[str(project)])["id"]
        assert app.is_file() and uninstaller.is_file()
        call_installed(cli, state, "trust", workspace=workspace, trusted=True)
        checks["nsis_install"] = "success"
        checks["nsis_upgrade"] = "failure"
        nsis_install(installer, install_dir)
        assert call_installed(cli, state, "bootstrap")["version"] == result["version"]
        reopened = call_installed(cli, state, "workspace", workspace=workspace)["workspace"]
        assert reopened["id"] == workspace and reopened["trusted"]
        assert document.read_text(encoding="utf-8") == "Órbita"
        # The state directory and the sample project are outside the NSIS installation.
        result["installer"]["files"] = installed_files(install_dir)
        checks["nsis_upgrade"] = "success"
        checks["legacy_migration"] = "failure"
        upgrade.exercise(previous_cli, cli, data / "legacy-state")
        checks["legacy_migration"] = "success"
        yield app, cli
        checks["start_menu"] = "failure"
        windows_shortcut(app)
        checks["start_menu"] = "success"
    finally:
        if uninstaller.is_file():
            checks["nsis_uninstall"] = "failure"
            command = subprocess.list2cmdline([str(uninstaller), "/S"])
            # Run in place so subprocess waits for the uninstaller to finish.
            subprocess.run(f"{command} _?={install_dir}", check=True, timeout=180)
            assert not app.exists() and not cli.exists()
            assert document.read_text(encoding="utf-8") == "Órbita"
            checks["nsis_uninstall"] = "success"


def launch_desktop(app, data, env):
    state = data / "desktop-state"
    process = subprocess.Popen([app], env={**env, "ADE_HOME": str(state)})
    try:
        deadline = time.monotonic() + (90 if os.name == "nt" else 30)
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


def validate(installer_pattern, report, previous_installer=None, check_credentials=False):
    version = json.loads((ROOT / "package.json").read_text(encoding="utf-8"))["version"]
    result = {
        "commit": subprocess.check_output(["git", "rev-parse", "HEAD"], cwd=ROOT, text=True).strip(),
        "version": version,
        "platform": platform.system(),
        "platform_version": platform.version(),
        "architecture": platform.machine(),
        "run_attempt": os.environ.get("GITHUB_RUN_ATTEMPT"),
        "source": "installer" if installer_pattern else "build",
        "checks": {"binaries": "skipped", "cli": "skipped", "desktop": "skipped"},
    }
    checks = result["checks"]
    try:
        with ExitStack() as stack:
            data = Path(stack.enter_context(tempfile.TemporaryDirectory(prefix="ade-distribution-")))
            checks["binaries"] = "failure"
            if installer_pattern:
                [installer] = ROOT.glob(installer_pattern)
                result["installer"] = {"name": installer.name, "sha256": sha256(installer)}
                if previous_installer and os.name == "nt":
                    app, cli = stack.enter_context(windows_upgrade(previous_installer, installer, data, result))
                else:
                    app, cli = extract(installer, data)
                    result["installer"]["files"] = installed_files(data)
                    if previous_installer:
                        reference = data / "reference"
                        reference.mkdir()
                        _, previous_cli = extract(previous_installer, reference)
                        result["previous_installer"] = {"name": previous_installer.name, "sha256": sha256(previous_installer)}
                        checks["legacy_migration"] = "failure"
                        upgrade.exercise(previous_cli, cli, data / "legacy-state")
                        checks["legacy_migration"] = "success"
                checks["notices"] = "failure"
                check_notices(app)
                checks["notices"] = "success"
                files = result["installer"]["files"]
                assert all(any(Path(item).name == binary.name for item in files) for binary in (app, cli)), files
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
            checks["backup_restore"] = "failure"
            upgrade.backup_restore(cli, data / "recovery")
            checks["backup_restore"] = "success"
            checks["terminal"] = "failure"
            subprocess.run([sys.executable, "-u", "tests/terminal_native.py"], cwd=ROOT, env=env, check=True)
            checks["terminal"] = "success"
            if check_credentials:
                checks["credentials"] = "failure"
                command = [sys.executable, "-u", "tests/credentials.py"]
                if sys.platform == "linux":
                    command = ["bash", "scripts/test-credentials-linux.sh", sys.executable]
                subprocess.run(command, cwd=ROOT, env=env, check=True)
                checks["credentials"] = "success"
                if sys.platform == "linux" and env.get("ADE_RECOVERY_REPORT"):
                    checks["recovery"] = "failure"
                    proof = json.loads((ROOT / env["ADE_RECOVERY_REPORT"]).read_text(encoding="utf-8"))
                    assert proof["commit"] == result["commit"]
                    assert proof["cliSha256"] == result["binaries"]["cli"]["sha256"]
                    assert proof["adeVersion"] == version and proof["checks"]
                    assert all(value == "success" for value in proof["checks"].values())
                    checks["recovery"] = "success"
            checks["desktop"] = "failure"
            if sys.platform == "linux":
                subprocess.run(["bash", "scripts/test-desktop.sh"], cwd=ROOT, env=env, check=True)
                if os.environ.get("ADE_TEST_NATIVE_TOOLS") == "1":
                    checks["editorTools"] = "failure"
                    # GDB embeds the system Python. Avoid setup-python library overrides.
                    clean = env.copy()
                    if env.get("RUNNER_ENVIRONMENT") == "github-hosted":
                        for key in ("LD_LIBRARY_PATH", "PYTHONHOME", "PYTHONPATH"):
                            clean.pop(key, None)
                    subprocess.run(
                        ["xvfb-run", "-a", "-s", "-screen 0 1600x1000x24",
                         "/usr/bin/python3", "-u", "tests/tools_window.py"],
                        cwd=ROOT, env=clean, check=True,
                    )
                    checks["editorTools"] = "success"
            elif sys.platform == "darwin" and installer_pattern:
                checks["launch_services"] = "failure"
                subprocess.run(
                    ["swift", ROOT / "tests/launch_macos.swift", app.parents[2], data / "desktop-state"],
                    env=env, check=True, timeout=150,
                )
                checks["launch_services"] = "success"
            else:
                launch_desktop(app, data, env)
            checks["desktop"] = "success"
            if env.get("ADE_TEST_NATIVE_TOOLS") == "1":
                checks["window_journey"] = "failure"
                window = data / "window.json"
                command = [sys.executable, "-u", "tests/native_window.py", str(window)]
                if sys.platform == "linux":
                    command = ["xvfb-run", "-a", "-s", "-screen 0 1600x1000x24", *command]
                subprocess.run(command, cwd=ROOT, env=env, check=True, timeout=480)
                result["window"] = json.loads(window.read_text(encoding="utf-8"))
                assert result["window"]["first"]["version"] == version
                checks["window_journey"] = "success"
    finally:
        report.parent.mkdir(parents=True, exist_ok=True)
        report.write_text(json.dumps(result, indent=2) + "\n", encoding="utf-8")
        print(report.read_text(encoding="utf-8"), flush=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--installer", help="Glob relativo ao repositório para um único instalador")
    parser.add_argument("--report", required=True, type=Path)
    parser.add_argument("--previous-installer", type=Path, help="Instalador de referência da mesma plataforma; use em um runner descartável")
    parser.add_argument("--check-credentials", action="store_true", help="Exercita o cofre nativo da sessão")
    args = parser.parse_args()
    if args.previous_installer and not args.installer:
        parser.error("--previous-installer exige --installer")
    validate(args.installer, args.report, args.previous_installer, args.check_credentials)
