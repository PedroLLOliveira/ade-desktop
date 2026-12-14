"""Collect the tested Linux, Windows and SDK packages in a local release directory."""

import hashlib
import json
import shutil
import subprocess
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / "artifacts"
RELEASE = ROOT / "target/release"
WINDOWS = ROOT / "target/x86_64-pc-windows-gnu/release"


def sources():
    listed = subprocess.check_output(
        ["git", "ls-files", "--cached", "--others", "--exclude-standard", "-z"],
        cwd=ROOT,
    )
    for path in sorted(set(listed.decode().strip("\0").split("\0"))):
        file = ROOT / path
        parts = Path(path).parts
        if not file.is_file():
            continue
        if file.is_symlink() or not file.resolve().is_relative_to(ROOT):
            raise ValueError(f"Link inesperado em {path}")
        if set(parts).intersection(
            {
                ".git",
                "node_modules",
                "dist",
                "target",
                ".local",
                "artifacts",
                "__pycache__",
            }
        ):
            raise ValueError(f"Arquivo de trabalho inesperado em {path}")
        if file.name.startswith(".env") or file.suffix in {
            ".pem",
            ".key",
            ".sqlite3",
            ".log",
            ".db",
        }:
            raise ValueError(f"Revise o arquivo antes de empacotar {path}")
        yield file


def version(directory):
    return json.loads((ROOT / directory / "package.json").read_text())["version"]


def main():
    OUT.mkdir(exist_ok=True)
    app = version(".")
    sdk = OUT / f"ade-exemplo-adaptadores-{version('examples/sdk')}.tgz"
    assert sdk.is_file(), "Execute npm run package:sdk"
    binaries = [
        RELEASE / "ade",
        RELEASE / "ade-desktop",
        RELEASE / f"bundle/deb/ADE_{app}_amd64.deb",
        WINDOWS / f"bundle/nsis/ADE_{app}_x64-setup.exe",
    ]
    for file in binaries:
        assert file.is_file() and file.stat().st_size > 0, file
        shutil.copy2(file, OUT / file.name)
    archive = OUT / f"ADE_{app}_source.zip"
    with zipfile.ZipFile(archive, mode="w", compression=zipfile.ZIP_DEFLATED) as zipped:
        for file in sources():
            zipped.write(file, Path("ade-desktop") / file.relative_to(ROOT))
    with zipfile.ZipFile(archive) as zipped:
        assert zipped.testzip() is None
        paths = set(zipped.namelist())
        for path in (
            "README.md",
            "package-lock.json",
            "Cargo.lock",
            "docs/plano-tecnico.md",
            "src-tauri/src/main.rs",
            "examples/orbita/.ade/config.json",
            "examples/orbita/.ade/skills/revisao/SKILL.md",
        ):
            assert "ade-desktop/" + path in paths, path
        print(f"Fonte verificada com {len(paths)} arquivos")
    checksums = []
    for file in sorted([sdk, archive] + [OUT / binary.name for binary in binaries]):
        with file.open("rb") as stream:
            sha = hashlib.file_digest(stream, "sha256").hexdigest()
        print(f"{file.name} · {file.stat().st_size:,} bytes")
        checksums.append(f"{sha}  {file.name}\n")
    (OUT / "SHA256SUMS").write_text("".join(checksums))


if __name__ == "__main__":
    main()
