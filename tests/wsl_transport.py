"""Verify argument boundaries using a WSL transport test double on a Unix host."""

import os
import tempfile
from pathlib import Path

from driver import CLI, Client
from sdk import configure, files


def exercise(tmp):
    remote = tmp / "remote 'folder with spaces'"
    remote.mkdir()
    command = tmp / "wsl.exe"
    command.write_text("""#!/usr/bin/env python3
import os,sys
assert sys.argv[1:7] == ['-d','ADE-Linux','--cd',os.environ['ADE_TEST_REMOTE'],'--exec','env'],sys.argv
os.chdir(sys.argv[4])
os.execvp(sys.argv[7],sys.argv[7:])
""")
    command.chmod(0o700)
    os.environ["PATH"] = str(tmp) + os.pathsep + os.environ["PATH"]
    os.environ["ADE_TEST_REMOTE"] = str(remote)
    with Client(tmp) as c:
        configure(
            c,
            {
                "id": "other",
                "kind": "wsl",
                "name": "WSL de teste",
                "path": str(remote),
                "target": "ADE-Linux",
                "helper": [str(CLI)],
            },
        )
        files(c, remote)
        print("OK transporte WSL com substituto de wsl.exe, sem instância Windows")


if __name__ == "__main__":
    with tempfile.TemporaryDirectory(prefix="ade-wsl-") as data:
        exercise(Path(data))
