"""Run the real Dev Containers CLI against a dedicated, offline Docker container."""

import json
import os
import re
import shutil
import subprocess
import tempfile
import uuid
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

from driver import CLI, ROOT, Client
from sdk import configure, files
from remote_recovery import recover, wait_until_started


def helper_files(folder):
    # Include the loader and its libraries so the helper also works when
    # the Debian test image has an older libc and lacks Secret Service.
    folder.mkdir()
    shutil.copy2(CLI, folder / "ade")
    linked = subprocess.check_output(["ldd", str(CLI)], text=True)
    for source in re.findall(r"(/[^\s]+) \(0x", linked):
        shutil.copy2(source, folder / Path(source).name)
    assert (folder / "ld-linux-x86-64.so.2").is_file(), linked
    return [
        "/opt/helper/ld-linux-x86-64.so.2",
        "--library-path",
        "/opt/helper",
        "/opt/helper/ade",
    ]


def configure_path():
    os.environ["PATH"] = os.pathsep.join(
        [
            str(ROOT / ".local/tools/node_modules/.bin"),
            str(ROOT / ".local/devcontainer/node_modules/.bin"),
            os.environ["PATH"],
        ]
    )
    assert shutil.which("devcontainer"), "Execute npm run prepare:tests"


def exercise(c):
    instance = "ade-dev-test-" + str(uuid.uuid4())
    remote = c.data / "projeto remoto"
    remote.mkdir()
    helper = c.data / "helper"
    command = helper_files(helper)
    config = c.project / ".devcontainer" / "devcontainer.json"
    config.parent.mkdir()
    # Invoke 'exec' against the same local_folder and config_file labels that
    # identify a running Dev Container. No project lifecycle hooks are needed.
    config.write_text(
        json.dumps(
            {
                "image": "node:22-bookworm-slim",
                "workspaceFolder": str(remote),
                "userEnvProbe": "none",
                "updateRemoteUserUID": False,
            }
        )
    )
    subprocess.run(
        [
            "docker",
            "run",
            "--detach",
            "--pull=never",
            "--init",
            "--network=none",
            "--cap-drop=ALL",
            "--security-opt=no-new-privileges",
            "--name",
            instance,
            "--label",
            "devcontainer.local_folder=" + str(c.project),
            "--label",
            "devcontainer.config_file=" + str(config),
            "--user",
            f"{os.getuid()}:{os.getgid()}",
            "--mount",
            f"type=bind,source={helper},target=/opt/helper,readonly",
            "--mount",
            f"type=bind,source={remote},target={remote}",
            "--workdir",
            str(remote),
            "node:22-bookworm-slim",
            "sleep",
            "infinity",
        ],
        check=True,
        stdout=subprocess.DEVNULL,
    )
    try:
        configure(
            c,
            {
                "kind": "devcontainer",
                "id": "other",
                "name": "Dev Container",
                "path": str(remote),
                "helper": command,
            },
        )
        target, run = files(c, remote)

        def docker(action):
            subprocess.run(
                ["docker", action, instance], check=True, stdout=subprocess.DEVNULL
            )

        def disconnect(verify):
            with ThreadPoolExecutor(max_workers=1) as executor:
                result = executor.submit(verify)
                wait_until_started(remote)
                docker("kill")
                return result.result(timeout=20)

        recover(c, remote, target, run, disconnect, lambda: docker("start"))
        print("OK Dev Containers CLI e auxiliar Linux em contêiner sem rede")
    finally:
        subprocess.run(
            ["docker", "rm", "--force", instance], check=True, stdout=subprocess.DEVNULL
        )


if __name__ == "__main__":
    configure_path()
    with tempfile.TemporaryDirectory(prefix="ade-dev-") as data, Client(data) as client:
        exercise(client)
