"""Inventory declared licenses for direct-download review."""

import argparse
import hashlib
import json
import re
from collections import defaultdict
import subprocess
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
TARGETS = ("x86_64-unknown-linux-gnu", "x86_64-pc-windows-msvc", "aarch64-apple-darwin")


def rust_dependencies(target, roots):
    metadata = json.loads(
        subprocess.check_output(
            [
                "cargo",
                "metadata",
                "--locked",
                "--features",
                "ade-desktop/custom-protocol",
                "--format-version",
                "1",
                "--filter-platform",
                target,
            ],
            cwd=ROOT,
        )
    )
    packages = {item["id"]: item for item in metadata["packages"]}
    nodes = {node["id"]: node for node in metadata["resolve"]["nodes"]}
    pending = list(metadata["workspace_members"])
    visited = set()
    result = []
    while pending:
        package_id = pending.pop()
        if package_id in visited:
            continue
        visited.add(package_id)
        pending.extend(
            dep["pkg"]
            for dep in nodes[package_id]["deps"]
            if any(kind["kind"] != "dev" for kind in dep["dep_kinds"])
        )
        pkg = packages[package_id]
        if pkg["source"] is not None:
            key = f"{pkg['name']}-{pkg['version']}"
            root = Path(pkg["manifest_path"]).parent
            if roots.setdefault(key, root) != root:
                raise ValueError(f"Origem ambígua para {key}")
            result.append(
                {
                    "name": pkg["name"],
                    "version": pkg["version"],
                    "source": pkg["source"],
                    "license": pkg["license"],
                    "licenseFile": pkg["license_file"],
                }
            )
    return sorted(result, key=lambda pkg: (pkg["name"], pkg["version"]))


def frontend_dependencies():
    lock = json.loads((ROOT / "package-lock.json").read_text(encoding="utf-8"))
    return [
        {"path": path, "version": pkg["version"], "license": pkg.get("license")}
        for path, pkg in sorted(lock["packages"].items())
        if path and not pkg.get("dev")
    ]


def inventory(targets, roots):
    sdk = json.loads((ROOT / "examples/sdk/package.json").read_text(encoding="utf-8"))
    rust = {target: rust_dependencies(target, roots) for target in targets}
    frontend = frontend_dependencies()
    return {
        "commit": subprocess.check_output(
            ["git", "rev-parse", "HEAD"], cwd=ROOT, text=True
        ).strip(),
        "rust": rust,
        "frontend": frontend,
        "sdk": {
            "name": sdk["name"],
            "version": sdk["version"],
            "license": sdk.get("license"),
            "declaredDependencies": sdk.get("dependencies", {}),
        },
        "manualReview": [
            "Ícones e imagens de src-tauri/icons e docs/images distribuídos com o projeto",
            "Fontes incluídas no frontend e seus arquivos de aviso",
            "Bibliotecas nativas, instaladores e componentes do sistema usados pelo pacote",
            "Textos de licença e avisos dos arquivos efetivamente distribuídos",
        ],
    }


INPUTS = ROOT / "scripts/notice-inputs"
NAMES = re.compile(r"^(licen[sc]e|unlicense|copying|copyright|notice|authors|patents|third.party|ofl|exceptions?)", re.I)


def normalize(path):
    value = path.read_text(encoding="utf-8-sig")
    return "\n".join(line.rstrip() for line in value.split("\n")).strip("\n")


def notice_files(directory):
    return {p.name: p for p in sorted(directory.iterdir()) if p.is_file() and NAMES.match(p.name)}


def supplement(package, directory, entry):
    # The crate published without its repository's license file must match this revision.
    revision = json.loads((directory / ".cargo_vcs_info.json").read_text())["git"]["sha1"]
    if entry["commit"] != revision:
        raise ValueError(f"Rever os avisos de {package} na revisão {revision}")
    return {name: INPUTS / path for name, path in entry["files"].items()}


def bundle(title, packages):
    texts = {}
    index = [title, "=" * len(title), "", "Cada linha identifica o pacote, a licença declarada e os textos abaixo.", ""]
    for name, license_id, origin, files in packages:
        if not license_id or not files:
            raise ValueError(f"Licença ou texto ausente para {name}")
        references = []
        for filename, path in sorted(files.items()):
            text = normalize(path)
            if not text:
                raise ValueError(f"Aviso vazio em {name}/{filename}")
            number = texts.setdefault(text, len(texts) + 1)
            references.append(f"{filename} [{number}]")
        index.extend([f"{name} · {license_id} · {', '.join(references)}", f"    {origin}"])
    for text, number in texts.items():
        index.extend(["", f"[{number}] " + "-" * 60, "", text])
    return ("\n".join(index) + "\n").encode("utf-8")


def rust_notices(data, roots):
    supplements = {
        package: entry for entry in json.loads((INPUTS / "rust.json").read_text())
        for package in entry["packages"]
    }
    targets = defaultdict(list)
    packages = {}
    for target, items in data["rust"].items():
        for pkg in items:
            key = f"{pkg['name']}-{pkg['version']}"
            packages[key] = pkg
            targets[key].append(target)
    for key, pkg in sorted(packages.items()):
        folder = roots[key]
        files = notice_files(folder)
        source = f"https://crates.io/api/v1/crates/{pkg['name']}/{pkg['version']}/download"
        if not files and key in supplements:
            entry = supplements.pop(key)
            files = supplement(key, folder, entry)
            source += f" · https://github.com/{entry['repo']}/tree/{entry['commit']}"
        yield key, pkg["license"], source + " · " + ", ".join(targets[key]), files
    if supplements:
        raise ValueError(f"Rever avisos suplementares obsoletos: {sorted(supplements)}")


def frontend_notices(data):
    for pkg in data["frontend"]:
        directory = ROOT / pkg["path"]
        package = json.loads((directory / "package.json").read_text(encoding="utf-8"))
        name = pkg["path"].rsplit("node_modules/", 1)[1]
        if (package["name"], package["version"]) != (name, pkg["version"]):
            raise ValueError(f"Execute npm ci para resolver {directory}")
        yield f"{name}@{pkg['version']}", pkg["license"], pkg["path"], notice_files(directory)


def native_review(roots):
    lock = json.loads((ROOT / "package-lock.json").read_text(encoding="utf-8"))
    loader = roots["webview2-com-sys-0.39.1"] / "x64/WebView2LoaderStatic.lib"
    sqlite = roots["libsqlite3-sys-0.38.2"] / "sqlite3/sqlite3.h"
    if (
        lock["packages"]["node_modules/@tauri-apps/cli"]["version"] != "2.13.1"
        or hashlib.sha256(loader.read_bytes()).hexdigest() != "89c6b872783b8f6c3cedbff618adb42082d455c615453ae10cfc753f1e8f25d8"
        or not re.search(r'^#define SQLITE_VERSION +"3\.53\.2"$', sqlite.read_text(encoding="utf-8"), re.M)
        or not (ROOT / "licenses/COMPONENTES-NATIVOS.txt").is_file()
    ):
        raise ValueError("Rever componentes e avisos nativos do instalador")


def notices(data, roots, write):
    native_review(roots)
    for package, name in (("inter", "Inter"), ("jetbrains-mono", "JetBrains-Mono")):
        original = ROOT / "node_modules/@fontsource-variable" / package / "LICENSE"
        if normalize(original) != normalize(ROOT / "licenses" / f"{name}-OFL-1.1.txt"):
            raise ValueError(f"Atualize o aviso OFL de {name}")
    for filename, title, packages in (
        ("DEPENDENCIAS-RUST.txt", "ADE Desktop · Rust, compilação e execução", rust_notices(data, roots)),
        ("DEPENDENCIAS-FRONTEND.txt", "ADE Desktop · Frontend", frontend_notices(data)),
    ):
        content = bundle(title, packages)
        path = ROOT / "licenses" / filename
        if write:
            path.write_bytes(content)
        elif not path.exists() or path.read_bytes() != content:
            raise ValueError(f"{filename} desatualizado. Revise e execute --write-notices.")
        print(f"OK {filename} · {len(content)} bytes")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--target",
        choices=TARGETS,
        action="append",
        help="Defaults to every release target.",
    )
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--write-notices", action="store_true", help="Regenerate the packaged notices.")
    mode.add_argument("--check-notices", action="store_true", help="Check the packaged notices.")
    args = parser.parse_args()
    checking = args.write_notices or args.check_notices
    if checking and args.target:
        parser.error("Os avisos incluem as três plataformas. Remova --target.")
    roots = {}
    data = inventory(args.target or TARGETS, roots)
    if checking:
        notices(data, roots, args.write_notices)
    else:
        print(json.dumps(data, ensure_ascii=False, indent=2))
