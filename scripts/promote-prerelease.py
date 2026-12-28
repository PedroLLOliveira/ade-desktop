"""Assemble a prerelease from the native installers validated by a merged PR."""

import argparse
import importlib.util
import json
import re
import shutil
import subprocess
import tempfile
import zipfile
from pathlib import Path


spec = importlib.util.spec_from_file_location("assemble_release", Path(__file__).with_name("assemble-release.py"))
release = importlib.util.module_from_spec(spec)
spec.loader.exec_module(release)
REPO = "PedroLLOliveira/ade-desktop"
API = f"repos/{REPO}"
PLATFORMS = {
    "linux-x64": ("Linux x64", "Linux", "x86_64", "amd64.deb"),
    "windows-x64": ("Windows x64", "Windows", "AMD64", "x64-setup.exe"),
    "macos-arm64": ("macOS ARM64", "Darwin", "arm64", "aarch64.dmg"),
}
COMMIT = r"[0-9a-f]{40}"
DIGEST = r"[0-9a-f]{64}"
MIB = 1024 * 1024
require = release.require


def github(path, paginated=False):
    options = ["--paginate", "--slurp"] if paginated else []
    return json.loads(release.run("gh", "api", *options, f"{API}/{path}"))


def one(matches, message):
    items = list(matches)
    require(len(items) == 1, message)
    return items[0]


def download(artifact, expected, target, scratch, limit):
    digest = artifact.get("digest") or ""
    require(not artifact["expired"] and re.fullmatch(f"sha256:{DIGEST}", digest),
            f"Artefato expirado ou sem digest: {artifact['name']}")
    archive = scratch / f"{int(artifact['id'])}.zip"
    with archive.open("xb") as stream:
        subprocess.run(["gh", "api", f"{API}/actions/artifacts/{int(artifact['id'])}/zip"],
                       stdout=stream, check=True)
    require(archive.stat().st_size == artifact["size_in_bytes"] and release.sha256(archive) == digest[7:],
            f"O ZIP do GitHub diverge: {artifact['name']}")
    with zipfile.ZipFile(archive) as zipped:
        entry = one(zipped.infolist(), f"Esperado um arquivo em {artifact['name']}")
        require(entry.filename == expected and 0 < entry.file_size <= limit,
                f"Arquivo inesperado no artefato: {entry.filename}")
        with zipped.open(entry) as source, target.open("xb") as stream:
            shutil.copyfileobj(source, stream)


def native_record(report, installer, platform, tag, target, source, attempt):
    _, os_name, architecture, _ = PLATFORMS[platform]
    metadata = report["installer"]
    require(
        (report["commit"], report["version"], report["platform"], report["architecture"], report["source"])
        == (source, tag[1:], os_name, architecture, "installer")
        and str(report["run_attempt"]) == str(attempt)
        and metadata["name"] == installer.name and metadata["files"]
        and metadata["sha256"] == release.sha256(installer),
        f"Relatório nativo ou hash divergente: {platform}",
    )
    checks = report["checks"]
    require({"binaries", "cli", "desktop", "notices", "credentials"} <= checks.keys()
            and all(value == "success" for value in checks.values()), f"Validação incompleta: {platform}")
    binaries = report["binaries"]
    require({"desktop", "cli"} <= binaries.keys()
            and all(re.fullmatch(DIGEST, binary["sha256"]) for binary in binaries.values()),
            f"Inventário de executáveis inválido: {platform}")
    return {
        "platform": platform, "os": os_name, "architecture": architecture, "commit": target,
        "sourceCommit": source, "platformVersion": report["platform_version"], "installer": metadata,
        "binaries": binaries, "checks": checks,
    }


def promote(tag, pr_number, run_id, out):
    require(re.fullmatch(release.VERSION, tag) and "-" in tag, "Use uma tag de pré-release existente")
    require(pr_number > 0 and run_id > 0, "Informe o PR e a execução do GitHub Actions")
    ref = github(f"git/ref/tags/{tag}")["object"]
    target = ref["sha"]
    require(ref["type"] == "commit" and re.fullmatch(COMMIT, target), "A tag não aponta para um commit")
    release.verify_tag(tag, target)
    require(github(f"compare/{target}...main")["status"] in ("identical", "ahead"),
            "O commit da tag precisa estar na main")
    pr = github(f"pulls/{pr_number}")
    require(pr["merged"] and pr["merge_commit_sha"] == target and pr["base"]["ref"] == "main"
            and pr["head"]["repo"]["full_name"] == REPO, "O PR não é a origem da tag")
    run_info = github(f"actions/runs/{run_id}")
    require(
        (run_info["event"], run_info["status"], run_info["conclusion"], run_info["path"])
        == ("pull_request", "completed", "success", ".github/workflows/build.yml")
        and run_info["head_repository"]["full_name"] == REPO
        and run_info["head_sha"] == pr["head"]["sha"], "A execução precisa ser o build aprovado do PR",
    )
    attempt = run_info["run_attempt"]
    jobs = [job for page in github(f"actions/runs/{run_id}/attempts/{attempt}/jobs?per_page=100", True)
            for job in page["jobs"]]
    artifacts = [item for page in github(f"actions/runs/{run_id}/artifacts?per_page=100", True)
                 for item in page["artifacts"]]
    prefix = f"ADE-{tag[1:]}-"
    suffix = re.compile(rf"^{re.escape(prefix)}(?:{'|'.join(PLATFORMS)})-({COMMIT})$")
    source = one({match[1] for item in artifacts if (match := suffix.fullmatch(item["name"]))},
                 "Esperado um único commit de compilação nos artefatos")
    source_info = github(f"git/commits/{source}")
    target_info = github(f"git/commits/{target}")
    tree = release.git("rev-parse", f"{target}^{{tree}}").decode().strip()
    parents = [parent["sha"] for parent in target_info["parents"]]
    require(source_info["tree"]["sha"] == target_info["tree"]["sha"] == tree
            and [parent["sha"] for parent in source_info["parents"]] == parents
            and len(parents) == 2 and parents[-1] == pr["head"]["sha"],
            "O checkout compilado não corresponde ao merge da tag")

    out.mkdir(parents=True, exist_ok=True)
    require(not any(out.iterdir()), "Escolha uma pasta de saída vazia")
    records = {}
    evidence = {}
    with tempfile.TemporaryDirectory(prefix="ade-promotion-") as temporary:
        scratch = Path(temporary)
        for platform, (job_name, _, _, extension) in PLATFORMS.items():
            job = one((job for job in jobs if job["name"] == f"Build · {job_name}"),
                      f"Job nativo ausente: {platform}")
            steps = {step["name"]: step["conclusion"] for step in job["steps"]}
            require(job["conclusion"] == "success" and job["runner_group_name"] == "GitHub Actions"
                    and steps.get("Validate desktop and CLI on the native runner") == "success"
                    and steps.get("Upload installer") == "success", f"Build nativo incompleto: {platform}")
            installer_name = f"{prefix}{platform}-{source}"
            report_name = f"validation-{platform}-{source}-{job['run_attempt']}"
            package = one((item for item in artifacts if item["name"] == installer_name), installer_name)
            validation = one((item for item in artifacts if item["name"] == report_name), report_name)
            installer = out / f"ADE_{tag[1:]}_{extension}"
            report_path = scratch / f"{platform}.json"
            download(package, installer.name, installer, scratch, 128 * MIB)
            download(validation, "distribution.json", report_path, scratch, MIB)
            report = json.loads(report_path.read_text(encoding="utf-8"))
            records[platform] = native_record(report, installer, platform, tag, target, source, job["run_attempt"])
            evidence[platform] = {
                "job": job["id"],
                "installer": {"id": package["id"], "digest": package["digest"]},
                "validation": {"id": validation["id"], "digest": validation["digest"]},
            }
        release.source(out, tag, target)
        with zipfile.ZipFile(out / f"ADE_{tag[1:]}_source.zip") as zipped:
            zipped.extractall(scratch / "source")
        subprocess.run(["npm", "pack", "./examples/sdk", "--ignore-scripts", "--pack-destination", str(out)],
                       cwd=scratch / "source" / release.PREFIX, check=True)
    release.write_distribution(
        out, tag, target, release.checksums(out, tag), records, repeated=None,
        promoted={"pullRequest": pr_number, "run": run_id, "attempt": attempt,
                  "sourceCommit": source, "tree": tree, "artifacts": evidence},
    )
    print(f"{tag} montada com os instaladores validados no PR #{pr_number} ({run_id})")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--tag", required=True)
    parser.add_argument("--pull-request", type=int, required=True)
    parser.add_argument("--build-run", type=int, required=True)
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    promote(args.tag, args.pull_request, args.build_run, args.output.resolve())
