"""Use the installed ADE shell and verify its foreground job, child and terminal size."""

import ctypes
import json
import os
import re
import shlex
import sys
import tempfile
import time
from pathlib import Path

from driver import Client
from sdk import reject

WINDOWS = os.name == "nt"
PROBE = """
import json, os, subprocess, sys, time
from pathlib import Path

child = subprocess.Popen([sys.executable, "-c", "import time; time.sleep(60)"])
try:
    Path('job.json').write_text(json.dumps([os.getpid(), child.pid]))
    print('ADE-TERMINAL-READY', flush=True)
    for i in range(600):
        columns, lines = os.get_terminal_size(1)
        if (columns, lines) == (108, 27):
            print('ADE-RESIZED-108x27', flush=True)
            break
        time.sleep(0.05)
    child.wait(timeout=60)
finally:
    child.terminate()
    child.wait(timeout=5)
"""


def alive(pid):
    if WINDOWS:
        from ctypes import wintypes

        kernel = ctypes.WinDLL("kernel32", use_last_error=True)
        kernel.OpenProcess.argtypes = [wintypes.DWORD, wintypes.BOOL, wintypes.DWORD]
        kernel.OpenProcess.restype = wintypes.HANDLE
        kernel.WaitForSingleObject.argtypes = [wintypes.HANDLE, wintypes.DWORD]
        kernel.WaitForSingleObject.restype = wintypes.DWORD
        kernel.CloseHandle.argtypes = [wintypes.HANDLE]
        handle = kernel.OpenProcess(0x00100000, False, pid)  # SYNCHRONIZE
        if not handle:
            error = ctypes.get_last_error()
            if error == 87:  # ERROR_INVALID_PARAMETER for a PID that no longer exists
                return False
            raise ctypes.WinError(error)
        try:
            result = kernel.WaitForSingleObject(handle, 0)
            assert result in (0, 258), "Estado de processo Windows desconhecido"
            return result == 258
        finally:
            kernel.CloseHandle(handle)
    try:
        os.kill(pid, 0)
        if sys.platform.startswith("linux"):
            return (Path("/proc") / str(pid) / "stat").read_text().rsplit(")", 1)[1].split()[0] != "Z"
        return True
    except (ProcessLookupError, FileNotFoundError):
        return False


def wait_exit(pids):
    deadline = time.monotonic() + 8
    while any(alive(pid) for pid in pids):
        assert time.monotonic() < deadline, "Processo ativo após o encerramento"
        time.sleep(0.05)


def exercise(client):
    name = "lifecycle"
    probe = client.project / "job with spaces.py"
    probe.write_text(PROBE, encoding="utf-8")
    output = bytearray()
    replies = 0

    def wait_for(pattern):
        nonlocal replies
        deadline = time.monotonic() + 25
        while not re.search(pattern, output):
            remaining = deadline - time.monotonic()
            assert remaining > 0, f"Terminal sem resposta para {pattern!r}"
            try:
                msg = client.wait(
                    lambda m: m.get("event") in ("pty", "ptyExit") and m["data"]["id"] == name,
                    timeout=remaining,
                )
            except TimeoutError:
                raise AssertionError(
                    f"Terminal sem resposta para {pattern!r}. Bytes recebidos {len(output)}"
                ) from None
            assert msg["event"] == "pty", "O shell encerrou durante o comando"
            output.extend(msg["data"]["bytes"])
            while output.count(b"\x1b[6n") > replies:
                client.call("ptyWrite", id=name, data="\x1b[1;1R")
                replies += 1

    session = client.call("ptyStart", id=name, workspace=client.ws, environment="local",
                          root=0, rows=22, cols=88)
    try:
        if WINDOWS:
            wait_for(rb"PS [^\r\n]*>")
            command = "& '" + sys.executable.replace("'", "''") + "' '" + probe.name + "'\r"
        else:
            command = shlex.join([sys.executable, probe.name]) + "\n"
        client.call("ptyWrite", id=name, data=command)
        wait_for(b"ADE-TERMINAL-READY")
        pids = [session["pid"], *json.loads((client.project / "job.json").read_text())]
        assert len(set(pids)) == 3 and all(pid > 1 and alive(pid) for pid in pids)
        client.call("ptyResize", id=name, rows=27, cols=108)
        wait_for(b"ADE-RESIZED-108x27")
    finally:
        client.call("ptyClose", id=name)
    client.wait(lambda m: m.get("event") == "ptyExit" and m["data"]["id"] == name, timeout=10)
    wait_exit(pids)
    reject(lambda: client.call("ptyWrite", id=name, data="exit\r"), "Terminal encerrado")
    reject(lambda: client.call("ptyResize", id=name, rows=24, cols=80), "Terminal encerrado")
    print("OK terminal nativo, comando longo, redimensionamento, encerramento do shell e dos filhos")


if __name__ == "__main__":
    with tempfile.TemporaryDirectory(prefix="ade-pty-") as tmp, Client(tmp) as client:
        exercise(client)
