"""Build and verify distribution assets from an exact Git tag."""

import argparse
import hashlib
import io
import json
import platform
import os
import re
import subprocess
import tarfile
import tempfile
import zipfile
from pathlib import Path, PurePosixPath

ROOT = Path(__file__).resolve().parents[1]
PREFIX = "ade-desktop/"
PLATFORMS = ("linux-x64", "windows-x64", "macos-arm64")
VERSION = r"v(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:-(?:alpha|beta|rc)\.(?:0|[1-9]\d*))?"
BLOCKED = {".git", ".local", "artifacts", "dist", "target", "node_modules", "runs", "__pycache__"}
SENSITIVE = {".db", ".sqlite", ".sqlite3", ".key", ".pem", ".pfx", ".p12", ".log"}


def run(*args):
    return subprocess.check_output(args, cwd=ROOT)


def git(*args):
    return run("git", *args)


def require(condition, message):
    if not condition:
        raise ValueError(message)


def sha256(path):
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def verify_tag(tag, commit):
    require(re.fullmatch(VERSION, tag), "Tag de versão inválida")
    actual = git("rev-parse", "--verify", f"refs/tags/{tag}^{{commit}}").decode().strip()
    require(actual == commit, "A tag aponta para outro commit")


def tree(commit):
    files = {}
    names = set()
    for record in git("ls-tree", "-rz", "--full-tree", commit).split(b"\0"):
        if not record:
            continue
        metadata, name = record.split(b"\t", 1)
        mode, kind, oid = metadata.decode().split()
        name = name.decode()
        path = PurePosixPath(name.lower())
        require(
            kind == "blob" and mode in {"100644", "100755"}
            and not BLOCKED.intersection(path.parts)
            and not any(c in name for c in "\\:\n\r")
            and not path.name.startswith((".env", "id_rsa", "id_ed25519"))
            and path.name not in {"credentials.json", "secrets.json", ".npmrc"}
            and path.suffix not in SENSITIVE and name.casefold() not in names,
            f"Arquivo inesperado na tag: {name}",
        )
        names.add(name.casefold())
        files[name] = (mode, oid)
    return files


def verify_source(archive, commit):
    files = tree(commit)
    algorithm = git("rev-parse", "--show-object-format").decode().strip()
    with zipfile.ZipFile(archive) as zipped:
        require(sorted(zipped.namelist()) == sorted(PREFIX + name for name in files), "Lista de fontes divergente")
        for name, (mode, oid) in files.items():
            info = zipped.getinfo(PREFIX + name)
            data = zipped.read(info)
            blob = hashlib.new(algorithm, b"blob " + str(len(data)).encode() + b"\0" + data)
            require(blob.hexdigest() == oid and info.external_attr >> 16 == int(mode, 8),
                    f"Fonte divergente: {name}")


def archive_source(target, commit):
    files = tree(commit)
    with tarfile.open(fileobj=io.BytesIO(git("archive", "--format=tar", commit))) as tar:
        members = {entry.name: entry for entry in tar if not entry.isdir()}
        require(members.keys() == files.keys(), "git archive diverge da árvore da tag")
        with zipfile.ZipFile(target, "w") as zipped:
            for name, (mode, _) in sorted(files.items()):
                require(members[name].isfile(), f"Entrada inválida: {name}")
                entry = zipfile.ZipInfo(PREFIX + name)
                entry.create_system = 3
                entry.external_attr = int(mode, 8) << 16
                entry.compress_type = zipfile.ZIP_DEFLATED
                zipped.writestr(entry, tar.extractfile(members[name]).read())
    verify_source(target, commit)


def source(out, tag, commit):
    out.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=out) as temp:
        first, second = (Path(temp) / name for name in ("first.zip", "second.zip"))
        archive_source(first, commit)
        archive_source(second, commit)
        require(sha256(first) == sha256(second), "As duas montagens da fonte divergem")
        with zipfile.ZipFile(first) as zipped:
            zipped.extractall(Path(temp) / "source")
        extracted = Path(temp) / "source" / PREFIX
        subprocess.run(["node", "scripts/versions.mjs"], cwd=extracted, check=True)
        actual = json.loads((extracted / "package.json").read_text())["version"]
        require(tag == "v" + actual, "A versão das fontes diverge da tag")
        first.replace(out / f"ADE_{actual}_source.zip")


def record(out, name, commit, report):
    require(git("rev-parse", "HEAD").decode().strip() == commit, "Checkout divergente")
    npm = "npm.cmd" if os.name == "nt" else "npm"
    tools = {tool: run(tool, flag).decode().strip() for tool, flag in (
        ("rustc", "-Vv"), ("cargo", "--version"), ("node", "--version"), (npm, "--version"), ("git", "--version"),
    )}
    if name == "linux-x64":
        tools["native"] = run("cc", "--version").decode().splitlines()[0]
        for lib in ("webkit2gtk-4.1", "gtk+-3.0", "dbus-1", "librsvg-2.0"):
            tools[lib] = run("pkg-config", "--modversion", lib).decode().strip()
    elif name == "macos-arm64":
        tools["native"] = run("clang", "--version").decode().splitlines()[0]
        tools["sdk"] = run("xcrun", "--show-sdk-version").decode().strip()
    else:
        tools["native"] = run("clang-cl", "--version").decode().splitlines()[0]
    validation = json.loads(report.read_text(encoding="utf-8"))
    require(validation["commit"] == commit, "Relatório de extração divergente")
    require(validation["installer"].get("files"), "Inventário do instalador ausente")
    require({"binaries", "cli", "desktop", "notices"} <= validation["checks"].keys()
            and all(check == "success" for check in validation["checks"].values()),
            "Validação nativa incompleta")
    out.write_text(json.dumps({
        "platform": name, "architecture": platform.machine(), "os": platform.system(), "commit": commit,
        "toolchain": tools, "installer": validation["installer"], "binaries": validation["binaries"],
        "checks": validation["checks"], "platformVersion": validation["platform_version"],
    }, indent=2) + "\n", encoding="utf-8")


def verify_sdk(archive, commit):
    with tarfile.open(archive, "r:gz") as sdk:
        for name in ("LICENSE", "NOTICE", "package.json"):
            entries = [item for item in sdk if item.name == f"package/{name}"]
            require(len(entries) == 1 and entries[0].isfile(), f"SDK sem arquivo único: {name}")
            expected = git("show", f"{commit}:examples/sdk/{name}")
            require(sdk.extractfile(entries[0]).read() == expected, f"SDK divergente: {name}")


def checksums(out, tag):
    version = tag[1:]
    sdk = json.loads(git("show", f"refs/tags/{tag}:examples/sdk/package.json"))["version"]
    files = {}
    for pattern in (f"ADE_{version}_*.deb", f"ADE_{version}_*-setup.exe", f"ADE_{version}_*.dmg",
                    f"ade-exemplo-adaptadores-{sdk}.tgz", f"ADE_{version}_source.zip"):
        paths = list(out.glob(pattern))
        require(len(paths) == 1 and paths[0].is_file() and not paths[0].is_symlink() and paths[0].stat().st_size,
                f"Esperado um arquivo válido para {pattern}")
        files[paths[0].name] = sha256(paths[0])
    return files


def sums_text(out, sums):
    checks = {**sums, "distribution.json": sha256(out / "distribution.json")}
    return "".join(f"{sha}  {name}\n" for name, sha in sorted(checks.items()))


def verify(out, tag, commit, provenance=False):
    if provenance:
        subprocess.run([
            "gh", "attestation", "verify", str(out / "SHA256SUMS"),
            "--repo", "PedroLLOliveira/ade-desktop",
            "--signer-workflow", "PedroLLOliveira/ade-desktop/.github/workflows/release.yml",
            "--source-ref", "refs/heads/main", "--source-digest", commit,
            "--deny-self-hosted-runners",
        ], check=True)
    manifest = json.loads((out / "distribution.json").read_text())
    require(manifest["format"] == 1 and manifest["tag"] == tag and manifest["commit"] == commit, "Manifesto divergente")
    sums = checksums(out, tag)
    require(sums == manifest["sha256"], "SHA-256 de distribuição divergente")
    require((out / "SHA256SUMS").read_text() == sums_text(out, sums), "SHA256SUMS divergente")
    require({path.name for path in out.iterdir()} == {*sums, "distribution.json", "SHA256SUMS"},
            "Ativo inesperado na distribuição")
    verify_source(out / f"ADE_{tag[1:]}_source.zip", commit)
    [sdk] = out.glob("ade-exemplo-adaptadores-*.tgz")
    verify_sdk(sdk, commit)


def write_distribution(out, tag, commit, sums, records, **evidence):
    manifest = {
        "format": 1, "tag": tag, "commit": commit, "builds": records, "sha256": sums,
        **evidence,
        "dependencies": {name: hashlib.sha256(git("show", f"{commit}:{name}")).hexdigest()
                         for name in ("Cargo.lock", "package-lock.json")},
    }
    (out / "distribution.json").write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf-8")
    (out / "SHA256SUMS").write_text(sums_text(out, sums))
    verify(out, tag, commit)


def assemble(out, tag, commit, repeated):
    source(out, tag, commit)
    source(repeated, tag, commit)
    sums = checksums(out, tag)
    repeated_sums = checksums(repeated, tag)
    require(sums.keys() == repeated_sums.keys(), "A lista de ativos mudou na segunda montagem")
    differences = {}
    records = {}
    for name in PLATFORMS:
        path = out / f"build-{name}.json"
        first = json.loads(path.read_text(encoding="utf-8"))
        second = json.loads((repeated / path.name).read_text(encoding="utf-8"))
        for data, hashes in ((first, sums), (second, repeated_sums)):
            require(data["commit"] == commit and data["platform"] == name, f"Build divergente: {name}")
            artifact = data["installer"]
            require(hashes.get(artifact["name"]) == artifact["sha256"] and artifact.get("files"),
                    f"Instalador ou inventário divergente: {name}")
        require(first["installer"]["name"] == second["installer"]["name"]
                and first["installer"]["files"] == second["installer"]["files"],
                f"A lista de arquivos extraídos diverge: {name}")
        require(first["toolchain"] == second["toolchain"] and first["architecture"] == second["architecture"],
                f"A cadeia de compilação diverge: {name}")
        records[name] = first
        artifact = first["installer"]["name"]
        if sums[artifact] != repeated_sums[artifact]:
            differences[artifact] = {
                "sha256": repeated_sums[artifact], "binaries": second["binaries"],
                "comparison": "Inventário extraído idêntico. Carimbos do empacotador e assinaturas podem alterar os bytes.",
            }
    for name in sums.keys() - differences.keys():
        require(sums[name] == repeated_sums[name], f"O ativo diverge na segunda montagem: {name}")
    for name in PLATFORMS:
        (out / f"build-{name}.json").unlink()
    write_distribution(out, tag, commit, sums, records,
                       repeated={"sha256": repeated_sums, "differences": differences})


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("action", choices=("source", "assemble", "verify", "record"))
    parser.add_argument("--commit", required=True)
    parser.add_argument("--tag", default="")
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--platform", choices=PLATFORMS)
    parser.add_argument("--report", type=Path)
    parser.add_argument("--repeated", type=Path)
    parser.add_argument("--provenance", action="store_true", help="Exigir a atestação GitHub de SHA256SUMS (verify)")
    args = parser.parse_args()
    if args.provenance and args.action != "verify":
        parser.error("--provenance exige a ação verify")
    if args.action == "record":
        require(args.platform and args.report, "Informe a plataforma e o relatório de extração")
        record(args.output, args.platform, args.commit, args.report)
    else:
        verify_tag(args.tag, args.commit)
        if args.action == "assemble":
            require(args.repeated, "Informe os ativos da montagem repetida")
            assemble(args.output, args.tag, args.commit, args.repeated)
        elif args.action == "verify":
            verify(args.output, args.tag, args.commit, args.provenance)
        else:
            source(args.output, args.tag, args.commit)
