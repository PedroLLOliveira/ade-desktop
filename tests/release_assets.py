"""Exercise release assembly without creating a repository tag or publishing."""

import importlib.util
import json
import shutil
import subprocess
import tarfile
import tempfile
import zipfile
from pathlib import Path
from unittest.mock import patch

import distribution

ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location("assemble_release", ROOT / "scripts/assemble-release.py")
release = importlib.util.module_from_spec(spec)
spec.loader.exec_module(release)

promotion_spec = importlib.util.spec_from_file_location("promote_prerelease", ROOT / "scripts/promote-prerelease.py")
promotion = importlib.util.module_from_spec(promotion_spec)
promotion_spec.loader.exec_module(promotion)


def fixture(root):
    release.ROOT = root
    for name in ("package.json", "package-lock.json", "Cargo.toml", "Cargo.lock",
                 "examples/sdk/package.json", "examples/sdk/LICENSE", "examples/sdk/NOTICE", "src-tauri/tauri.conf.json", "scripts/versions.mjs"):
        target = root / name
        target.parent.mkdir(exist_ok=True, parents=True)
        shutil.copyfile(ROOT / name, target)
    release.git("init", "-q")
    release.git("add", ".")
    release.git("-c", "user.name=Fixture", "-c", "user.email=fixture@example.test", "commit", "-qm", "release")
    return release.git("rev-parse", "HEAD").decode().strip()


def reject(action, message):
    try:
        action()
    except ValueError as error:
        assert message in str(error), error
    else:
        raise AssertionError(message)


def windows_inventory(root):
    install = root / "ADE instalação"
    (install / "bin").mkdir(parents=True)
    (root / "upgrade-state").mkdir()
    (root / "upgrade-state" / "ade.sqlite3").write_text("fixture")
    result = {"version": "1.0.0", "checks": {}, "installer": {}}
    installer = root / "installer.exe"
    installer.write_text("fixture")
    for name in ("ade-desktop.exe", "bin/ade.exe", "uninstall.exe"):
        (install / name).write_text("fixture")

    def uninstall(command, **kwargs):
        assert "uninstall.exe" in command and "_?=" in command
        shutil.rmtree(install)

    with (
        patch.object(distribution, "nsis_install"),
        patch.object(distribution, "windows_shortcut") as shortcut,
        patch.object(distribution.upgrade, "exercise") as migration,
        patch.object(distribution, "call_installed", side_effect=[
            {"id": "ws"}, {}, {"version": "1.0.0"}, {"workspace": {"id": "ws", "trusted": True}},
        ]),
        patch.object(distribution.subprocess, "run", side_effect=uninstall),
        distribution.windows_upgrade(installer, installer, root, result),
    ):
        assert result["installer"]["files"] == ["ade-desktop.exe", "bin/ade.exe", "uninstall.exe"]
        migration.assert_called_once_with(root / "previous-ade.exe", install / "bin/ade.exe", root / "legacy-state")
        assert result["checks"]["legacy_migration"] == "success"
    shortcut.assert_called_once_with(install / "ade-desktop.exe")
    assert result["checks"]["start_menu"] == "success"
    assert result["checks"]["nsis_uninstall"] == "success"


def package_notices(root):
    for executable, resources in (
        ("usr/bin/ade-desktop", "usr/lib/ADE"),
        ("win/ade-desktop.exe", "win"),
        ("ADE.app/Contents/MacOS/ade", "ADE.app/Contents/Resources"),
    ):
        app = root / executable
        base = root / resources / "licenses"
        shutil.copytree(ROOT / "licenses", base / "third-party")
        for name in ("LICENSE", "NOTICE"):
            shutil.copyfile(ROOT / name, base / name)
        distribution.check_notices(app)
        (base / "third-party/DEPENDENCIAS-RUST.txt").write_text("altered")
        reject(lambda: distribution.check_notices(app), "DEPENDENCIAS-RUST.txt")


def promoted_inventory(root):
    tag = "v1.0.0-rc.1"
    target, source = "a" * 40, "b" * 40
    installer = root / "ADE_1.0.0-rc.1_aarch64.dmg"
    installer.write_bytes(b"installer fixture")
    digest = release.sha256(installer)
    report = {
        "commit": source, "version": tag[1:], "platform": "Darwin", "architecture": "arm64",
        "platform_version": "fixture", "source": "installer", "run_attempt": "2",
        "installer": {"name": installer.name, "files": ["ade", "ade-desktop"], "sha256": digest},
        "binaries": {"desktop": {"sha256": digest}, "cli": {"sha256": digest}},
        "checks": {name: "success" for name in ("binaries", "cli", "desktop", "notices", "credentials")},
    }

    def record():
        return promotion.native_record(report, installer, "macos-arm64", tag, target, source, 2)

    assert (record()["commit"], record()["sourceCommit"]) == (target, source)
    report["architecture"] = "x86_64"
    reject(record, "Relatório nativo ou hash divergente")
    report["architecture"] = "arm64"
    report["checks"]["desktop"] = "failure"
    reject(record, "Validação incompleta")
    report["checks"]["desktop"] = "success"
    installer.write_bytes(b"installer altered")
    reject(record, "Relatório nativo ou hash divergente")


def exercise(root):
    commit = fixture(root)
    version = json.loads((root / "package.json").read_text())["version"]
    sdk = json.loads((root / "examples/sdk/package.json").read_text())["version"]
    tag = "v" + version
    release.git("tag", tag, commit)
    release.verify_tag(tag, commit)
    reject(lambda: release.verify_tag(tag, "0" * len(commit)), "outro commit")
    (root / ".env").write_text("SYNTHETIC_CREDENTIAL")
    (root / "runs").mkdir()
    (root / "runs" / "local.json").write_text("SYNTHETIC_RUN")
    (root / "scratch.txt").write_text("SYNTHETIC_LOCAL")
    (root / "package.json").write_text("{}")
    out = root / "output"
    out.mkdir()
    installers = [f"ADE_{version}_amd64.deb", f"ADE_{version}_x64-setup.exe", f"ADE_{version}_aarch64.dmg"]
    sdk_file = out / f"ade-exemplo-adaptadores-{sdk}.tgz"
    with tarfile.open(sdk_file, "w:gz") as package:
        for name in ("LICENSE", "NOTICE", "package.json"):
            package.add(root / "examples/sdk" / name, arcname=f"package/{name}")
    for name in installers:
        (out / name).write_text("fixture")
    for name, installer in zip(release.PLATFORMS, installers, strict=True):
        metadata = {"name": installer, "sha256": release.sha256(out / installer), "files": ["ade", "ade-desktop"]}
        (out / f"build-{name}.json").write_text(json.dumps({
            "commit": commit, "platform": name, "architecture": name, "toolchain": {}, "installer": metadata,
        }))
    repeated = root / "repeated"
    shutil.copytree(out, repeated)
    release.assemble(out, tag, commit, repeated)
    release.verify(out, tag, commit)
    original_run = subprocess.run

    def attest_or_run(command, **kwargs):
        if command[0] == "gh":
            return subprocess.CompletedProcess(command, 0)
        return original_run(command, **kwargs)

    with patch.object(release.subprocess, "run", side_effect=attest_or_run) as attest:
        release.verify(out, tag, commit, provenance=True)
        attest.assert_any_call([
            "gh", "attestation", "verify", str(out / "SHA256SUMS"),
            "--repo", "PedroLLOliveira/ade-desktop",
            "--signer-workflow", "PedroLLOliveira/ade-desktop/.github/workflows/release.yml",
            "--source-ref", "refs/heads/main", "--source-digest", commit,
            "--deny-self-hosted-runners",
        ], check=True)
    for error in (subprocess.CalledProcessError(1, "gh"), FileNotFoundError("gh")):
        with patch.object(release.subprocess, "run", side_effect=error):
            try:
                release.verify(out, tag, commit, provenance=True)
            except type(error):
                pass
            else:
                raise AssertionError("A procedência não pode ser ignorada em caso de falha")
    with zipfile.ZipFile(out / f"ADE_{version}_source.zip") as zipped:
        assert not any(name.endswith((".env", "local.json", "scratch.txt")) for name in zipped.namelist())
        assert json.loads(zipped.read("ade-desktop/package.json"))["version"] == version
    incomplete = root / "incomplete.tgz"
    with tarfile.open(incomplete, "w:gz") as package:
        package.add(root / "examples/sdk/LICENSE", arcname="package/LICENSE")
    reject(lambda: release.verify_sdk(incomplete, commit), "NOTICE")
    (out / f"ADE_{version}_amd64.deb").write_text("altered")
    reject(lambda: release.verify(out, tag, commit), "SHA-256")
    release.git("add", "-f", ".env")
    release.git("-c", "user.name=Fixture", "-c", "user.email=fixture@example.test", "commit", "-qm", "denied file")
    bad_commit = release.git("rev-parse", "HEAD").decode().strip()
    reject(lambda: release.tree(bad_commit), "Arquivo inesperado na tag: .env")
    release.git("tag", "v999.0.0", commit)
    reject(lambda: release.source(out, "v999.0.0", commit), "versão das fontes diverge")


if __name__ == "__main__":
    with tempfile.TemporaryDirectory() as temporary:
        windows_inventory(Path(temporary))
        package_notices(Path(temporary))
        promoted_inventory(Path(temporary))
    with tempfile.TemporaryDirectory() as temporary:
        exercise(Path(temporary))
    print("OK tag, ZIP, exclusão de dados locais, ativos alterados e política de procedência")
