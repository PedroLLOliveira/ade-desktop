"""Inventory declared licenses for direct-download review."""

import argparse
import json
import subprocess
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
TARGETS = ("x86_64-unknown-linux-gnu", "x86_64-pc-windows-msvc", "aarch64-apple-darwin")


def rust_dependencies(target):
    metadata = json.loads(
        subprocess.check_output(
            [
                "cargo",
                "metadata",
                "--locked",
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


def inventory(targets):
    sdk = json.loads((ROOT / "examples/sdk/package.json").read_text(encoding="utf-8"))
    rust = {target: rust_dependencies(target) for target in targets}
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


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--target",
        choices=TARGETS,
        action="append",
        help="Defaults to every release target.",
    )
    args = parser.parse_args()
    print(json.dumps(inventory(args.target or TARGETS), ensure_ascii=False, indent=2))
