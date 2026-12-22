"""Smoke test shared by the native Linux, Windows and macOS CLI builds."""

import json
import os
import subprocess
import tempfile
import uuid
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
via_wine = os.environ.get("WINAPP")
windows = bool(via_wine) or os.name == "nt"
bin_name = "ade.exe" if windows else "ade"
cli = (
    ["wine64", via_wine]
    if via_wine
    else [os.environ.get("ADE_BIN", str(ROOT / "target" / "release" / bin_name))]
)


def exercise(data):
    state = "C:\\ade-validation\\" + str(uuid.uuid4()) if via_wine else data

    def call(method, **args):
        proc = subprocess.run(
            cli + [method, "-"],
            check=False,
            input=json.dumps(args).encode(),
            stdout=subprocess.PIPE,
            timeout=50,
            env={**os.environ, "ADE_HOME": state},
        )
        assert proc.returncode == 0, (method, proc.stdout[:2500])
        return json.loads(proc.stdout)

    if not via_wine:
        unopened = Path(state) / "version-only"
        versions = []
        for flag in ("--version", "-V"):
            reported = subprocess.check_output(
                cli + [flag], env={**os.environ, "ADE_HOME": str(unopened)}, timeout=10,
            )
            versions.append(reported.decode().strip())
            assert not unopened.exists()
    boot = call("bootstrap")
    if not via_wine:
        assert versions == ["ADE " + boot["version"]] * 2
    print(boot["os"], boot["version"], flush=True)
    if expected := os.environ.get("ADE_EXPECTED_VERSION"):
        assert boot["version"] == expected, boot
    ws = call("sample")["id"]
    call("trust", workspace=ws, trusted=True)
    before = call("read", workspace=ws, path="README.md")
    text = before["content"] + "\nÓrbita · Edição\n"
    call("write", workspace=ws, path="README.md", content=text, hash=before["hash"])
    assert call("read", workspace=ws, path="README.md")["content"] == text
    cfg = call("workspace", workspace=ws)["config"]
    command = (
        ["cmd.exe", "/d", "/c", "echo alterado>somente.txt"]
        if windows
        else ["sh", "-c", "cat >/dev/null; echo alterado > somente.txt"]
    )
    cfg["adapters"] = [
        {"id": "edit", "kind": "cli", "name": "Teste", "command": command}
    ]
    call("saveConfig", workspace=ws, config=cfg)
    run = call(
        "start", workspace=ws, mode="isolated", runtime="edit", prompt="Alterar arquivo"
    )["run"]
    id = run["id"]
    assert run["status"] == "completed", run
    assert call("changes", id=id)[0]["path"] == "somente.txt"
    assert all(
        item["path"] != "somente.txt" for item in call("list", workspace=ws, path="")
    )
    check = "cmd.exe /d /c type somente.txt" if windows else "cat somente.txt"
    verified = call("verify", id=id, command=check)
    assert verified["stdout"].strip() == "alterado" and verified["code"] == 0
    assert call("checks", id=id, offset=0) == {"count": 1, "check": verified}
    assert call("checks", id=id, offset=1) == {"count": 1, "check": None}
    diff = call("diff", id=id, path="somente.txt")
    selection = {
        "id": id,
        "path": "somente.txt",
        "version": diff["version"],
        "hunks": [0],
    }
    review = call("review", **selection)
    call("apply", **selection, token=review["token"])
    assert (
        call("read", workspace=ws, path="somente.txt")["content"].strip() == "alterado"
    )
    replay = call("replay", id=id)["run"]
    assert (
        replay["status"] == "completed"
        and replay["replayedFrom"] == id
        and replay["attempt"] == 2
    )
    assert len(call("runs", workspace=ws)) == 2
    assert call("checks", id=id)["check"] == verified
    assert call("checks", id=replay["id"])["count"] == 0
    print(
        "OK UTF-8, cópia isolada, verificação persistida, aplicação e reprodução entre processos",
        flush=True,
    )


if __name__ == "__main__":
    with tempfile.TemporaryDirectory(prefix="ade-cli-platform-") as tmp:
        exercise(tmp)
