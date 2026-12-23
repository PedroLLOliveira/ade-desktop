"""Cancel real Linux CLI processes against loopback models with disposable profiles."""

import json
import os
import shutil
import tempfile
import time
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

from driver import ROOT, Client
from authenticated_clis import LimitedClient, exercise as check_authorization

TOOLS = ROOT / ".local/tools/node_modules"
RUNTIMES = {
    "claude": TOOLS / "@anthropic-ai/claude-code-linux-x64/claude",
    "opencode": TOOLS / "opencode-linux-x64/bin/opencode",
}


def stopped(pid):
    try:
        return (Path("/proc") / str(pid) / "stat").read_text().rsplit(")", 1)[1].strip().startswith("Z")
    except (FileNotFoundError, ProcessLookupError):
        return True


def exercise(folder, runtime, tool):
    # The test never resolves the model CLI through the developer's PATH.
    assert tool.is_file() and os.access(tool, os.X_OK), "Execute npm run prepare:tests"
    bin_dir = folder / "bin"
    bin_dir.mkdir()
    (bin_dir / "node").symlink_to(shutil.which("node"))
    (bin_dir / f"{runtime}-native").symlink_to(tool)
    script = shutil.copyfile(ROOT / "tests/matrix/fixture.mjs", bin_dir / f"{runtime}.mjs")
    launcher = bin_dir / runtime
    launcher.write_text(f'#!/bin/sh\nexec node "$(dirname "$0")/{script.name}" "$@"\n')
    launcher.chmod(0o700)
    env = {
        "PATH": str(bin_dir) + os.pathsep + os.defpath, "HOME": str(folder),
        "TMPDIR": str(folder), "LANG": "C.UTF-8",
    }
    with patch.dict(os.environ, env, clear=True), Client(folder) as client:
        config = client.call("workspace", workspace=client.ws)["config"]
        config["agents"] = [{"id": "test", "name": "Local", "runtime": runtime, "tools": [], "timeout": 60}]
        client.call("saveConfig", workspace=client.ws, config=config)
        row = client.call("start", workspace=client.ws, agent="test", mode="read", prompt="ADE-FIXTURE-CANCEL-LOCAL")
        pending = bin_dir / f"{runtime}.pending"
        deadline = time.monotonic() + 40
        while not pending.exists() and time.monotonic() < deadline:
            current = client.call("run", id=row["id"])
            assert current["finished"] is None, current
            time.sleep(0.05)
        assert pending.is_file(), f"{runtime} não chegou ao modelo local"
        pids = json.loads(pending.read_text())
        assert len(pids) == 2 and all(isinstance(pid, int) and not stopped(pid) for pid in pids)
        client.call("cancel", id=row["id"])
        end = client.terminal(row["id"], timeout=12)
        assert end["status"] == "cancelled", end
        assert end["tokens"] is None and end["cost"] is None, end
        events = [event["kind"] for event in client.call("events", id=row["id"])]
        assert events.index("process") < events.index("cancelRequested") < events.index("cancelled")
        deadline = time.monotonic() + 5
        while not all(map(stopped, pids)) and time.monotonic() < deadline:
            time.sleep(0.05)
        assert all(map(stopped, pids)), f"{runtime} permaneceu ativo após o cancelamento"
        print(f"OK {runtime} local · cancelamento, eventos, uso desconhecido e encerramento do processo")


def check_limit(folder, attempts, cancel=False):
    # A scripted CLI simulates a provider error or two turns, with no account or network.
    fixture = folder / "claude"
    fixture.write_text("""#!/usr/bin/env node
const fs = require('fs')
process.stdin.once('data', data => {
  if (data.toString().includes('500 inteiros')) {
    setTimeout(() => process.exit(1), 20000)
    return
  }
  const reply = row => console.log(JSON.stringify({session_id:'fixture', ...row}))
  if (process.env.DENIED === 'yes') {
    reply({type:'assistant', error:'rate_limit', message:{content:[{type:'text', text:'token=test123'}]}})
    reply({type:'result', subtype:'success', is_error:true, result:'token=test123', usage:{input_tokens:0, output_tokens:0}, total_cost_usd:0})
  } else {
    const marker = data.toString().match(/ADE-SINTETICO-[a-f0-9]+/)?.[0]
    if (marker) fs.writeFileSync('marker', marker)
    reply({type:'result', subtype:'success', result:fs.readFileSync('marker','utf8')})
  }
})
""")
    fixture.chmod(0o700)
    (folder / "node").symlink_to(shutil.which("node"))
    env = {
        "PATH": str(folder) + os.pathsep + os.defpath, "HOME": str(folder), "LANG": "C.UTF-8",
        "DENIED": "yes" if attempts == 3 else "no",
    }
    args = SimpleNamespace(runtime="claude", claude_max_cost=0.1, account_state="available",
                           authorize_attempts=attempts, model=None, cancel_after_response=cancel)
    report = {"authorizedAttempts": attempts, "attempts": 0}
    with patch.dict(os.environ, env, clear=True), LimitedClient(folder, report) as client:
        ok = check_authorization(client, args, report)
        assert ok == (attempts != 3), report
        if cancel:
            assert report["attempts"] == 2 and "continuation" not in report
            assert report["cancellation"]["status"] == "cancelled"
            assert report["cancellation"]["requested"]
        elif attempts == 3:
            assert report["attempts"] == 1 and report["initial"]["status"] == "failed", report
            assert report["initial"]["tokens"] == 0 and report["initial"]["costUsd"] == 0
            assert "message" not in report["initial"]["events"]
            assert "test123" not in json.dumps(report)
        else:
            assert report["attempts"] == attempts and "cancellation" not in report
            try:
                client.call("start", workspace=client.ws)
            except RuntimeError as exc:
                assert "Limite autorizado" in str(exc)
            else:
                raise AssertionError("A autorização foi excedida")
    print(f"OK CLI simulada · autorização de {attempts} tentativa(s), {report['attempts']} iniciada(s)")


if __name__ == "__main__":
    for runtime, tool in RUNTIMES.items():
        with tempfile.TemporaryDirectory(prefix="ade-cli-cancel-") as tmp:
            exercise(Path(tmp), runtime, tool)
    for count in (1, 2, 3):
        with tempfile.TemporaryDirectory(prefix="ade-cli-limit-") as tmp:
            check_limit(Path(tmp), count)
    with tempfile.TemporaryDirectory(prefix="ade-cli-cancel-") as tmp:
        check_limit(Path(tmp), 2, cancel=True)
