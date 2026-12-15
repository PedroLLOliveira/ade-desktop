"""Exercise release assembly without creating a repository tag or publishing."""

import importlib.util
import json
import shutil
import subprocess
import tempfile
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location("assemble_release", ROOT / "scripts/assemble-release.py")
release = importlib.util.module_from_spec(spec)
spec.loader.exec_module(release)


def fixture(root):
    release.ROOT = root
    for name in ("package.json", "package-lock.json", "Cargo.toml", "Cargo.lock",
                 "examples/sdk/package.json", "src-tauri/tauri.conf.json", "scripts/versions.mjs"):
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
    for name in (*installers, f"ade-exemplo-adaptadores-{sdk}.tgz"):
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
    with zipfile.ZipFile(out / f"ADE_{version}_source.zip") as zipped:
        assert not any(name.endswith((".env", "local.json", "scratch.txt")) for name in zipped.namelist())
        assert json.loads(zipped.read("ade-desktop/package.json"))["version"] == version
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
        exercise(Path(temporary))
    print("OK tag, ZIP, exclusão de dados locais e detecção de ativos alterados")
