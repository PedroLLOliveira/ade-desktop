"""Exercise a release or a Windows PR build with a published Linux helper in WSL 1."""

import argparse
import gzip
import json
import os
import platform
import shutil
import subprocess
import sys
import tempfile
import urllib.request
from pathlib import Path
from uuid import uuid4

from distribution import ROOT, extract, sha256

BASE = (
    "https://cdimage.ubuntu.com/ubuntu-base/releases/24.04/release/ubuntu-base-24.04.5-base-amd64.tar.gz",
    "e77b6f10c2590cef872b33ee9f635a0e3fd1f57fb074c0e52b5c7f56147a0c86",
)
DBUS = (
    "https://archive.ubuntu.com/ubuntu/pool/main/d/dbus/libdbus-1-3_1.14.10-4ubuntu4.2_amd64.deb",
    "5542bd2ade4f6442c1d35f5d8e24ca15874dc656e7b5c48b181d4c736d32e898",
)


def download(asset, folder):
    url, expected = asset
    target = folder / url.rsplit("/", 1)[-1]
    with urllib.request.urlopen(url, timeout=90) as response, target.open("xb") as file:
        shutil.copyfileobj(response, file)
    if sha256(target) != expected:
        raise ValueError(f"SHA-256 inválido em {target.name}")
    return target


def validate(assets, report, candidate=None):
    manifest = json.loads((assets / "distribution.json").read_text(encoding="utf-8"))
    windows = manifest["builds"]["windows-x64"]
    linux = manifest["builds"]["linux-x64"]
    [installer] = assets.glob("*-setup.exe")
    [deb] = assets.glob("*.deb")
    for package, build in [(installer, windows), (deb, linux)]:
        if build["commit"] != manifest["commit"] or sha256(package) != build["installer"]["sha256"]:
            raise ValueError(f"Pacote divergente em {package.name}")

    result = {
        "tag": manifest["tag"], "commit": manifest["commit"], "os": platform.version(),
        "distribution": "Ubuntu Base 24.04.5 amd64", "wsl": 1,
        "cli": windows["binaries"]["cli"]["sha256"],
        "helper": linux["binaries"]["cli"]["sha256"],
    }
    with tempfile.TemporaryDirectory(prefix="ade-wsl-") as tmp:
        data = Path(tmp)
        archive = download(BASE, data)
        dbus = download(DBUS, data)
        tar = data / "ubuntu.tar"
        with gzip.open(archive, "rb") as source, tar.open("xb") as output:
            shutil.copyfileobj(source, output)
        _, cli = extract(installer, data / "windows")
        if sha256(cli) != result["cli"]:
            raise ValueError("A CLI do NSIS diverge do inventário publicado")
        if candidate:
            result["windowsCandidate"] = {
                "commit": os.environ["GITHUB_SHA"], "cli": sha256(candidate),
            }
            cli = candidate
        distro = "ADE-" + uuid4().hex
        helper = "/opt/ade/usr/bin/ade"
        command = ["wsl.exe", "-d", distro, "--cd", "/", "--exec"]

        # Only the distro created successfully by this invocation can be removed.
        subprocess.run(
            ["wsl.exe", "--import", distro, data / "ubuntu", tar, "--version", "1"],
            check=True, timeout=240,
        )
        try:
            for package, target in [(dbus, "/"), (deb, "/opt/ade")]:
                subprocess.run(
                    [*command, "sh", "-ec", 'cat > /tmp/ade.deb && dpkg-deb -x /tmp/ade.deb "$1"', "ade", target],
                    input=package.read_bytes(), check=True, timeout=180,
                )
            actual = subprocess.check_output([*command, "sha256sum", helper], timeout=30)
            if actual.split()[0].decode("ascii") != result["helper"]:
                raise ValueError("O auxiliar Linux diverge do inventário publicado")
            linux_version = manifest["tag"].removeprefix("v")
            windows_version = json.loads((ROOT / "package.json").read_text(encoding="utf-8"))["version"] if candidate else linux_version
            for binary, version in (([str(cli)], windows_version), ([*command, helper], linux_version)):
                expected = "ADE " + version
                banner = subprocess.check_output([*binary, "--help"], timeout=30).decode("utf-8")
                if banner.splitlines()[0] != expected:
                    raise ValueError("A versão da CLI diverge da tag")
            subprocess.run(
                [sys.executable, "-u", "tests/wsl_native.py", "--distribution", distro,
                 "--helper", helper, "--allow-terminate"],
                cwd=ROOT, env={**os.environ, "ADE_BIN": str(cli)}, check=True, timeout=300,
            )
        finally:
            subprocess.run(["wsl.exe", "--unregister", distro], check=True, timeout=90)
    result["checks"] = {
        "fileVersions": "success", "externalChange": "success", "search": "success",
        "command": "success", "pty": "success", "cancel": "success",
        "reconnection": "success", "localIsolation": "success",
    }
    report.parent.mkdir(exist_ok=True, parents=True)
    report.write_text(json.dumps(result, indent=2) + "\n", encoding="utf-8")
    print(report.read_text(encoding="utf-8"))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--assets", required=True, type=Path)
    parser.add_argument("--report", required=True, type=Path)
    parser.add_argument("--windows-candidate", type=Path)
    args = parser.parse_args()
    if os.name != "nt" or os.environ.get("RUNNER_ENVIRONMENT") != "github-hosted":
        parser.error("Use o runner Windows descartável do GitHub. Para teste manual, use wsl_native.py.")
    validate(args.assets.resolve(), args.report, args.windows_candidate and args.windows_candidate.resolve())
