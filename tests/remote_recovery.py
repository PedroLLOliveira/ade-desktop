"""Shared assertions for disconnecting and recovering real remote transports."""

import shlex
import time

from driver import Client
from sdk import VERIFY_FILE, reject

INTERRUPT = [
    "node",
    "-e",
    "require('fs').appendFileSync('attempts.txt','started\\n');setTimeout(()=>{},15000)",
]


def wait_until_started(remote):
    marker = remote / "attempts.txt"
    for _ in range(100):
        if marker.exists() and marker.read_text() == "started\n":
            return
        time.sleep(0.05)
    raise AssertionError("A verificação não iniciou no destino")


def recover(c, remote, target, run, disconnect, reconnect):
    previous = c.call("remote", op="read", path="teste.txt", **target)
    command = shlex.join(INTERRUPT)
    operation = disconnect(lambda: c.call("verify", id=run, command=command))
    assert operation["code"] != 0, operation
    assert c.call("checks", id=run)["check"]["operation"] == operation["operation"]
    reject(lambda: c.call("remote", op="read", path="teste.txt", **target), "")
    (remote / "teste.txt").write_text("alteração durante a queda")
    reconnect()
    with Client(c.data) as reopened:
        assert reopened.ws == target["workspace"]
        hello = reopened.call("remote", op="hello", **target)
        assert hello["key"] == target["remoteKey"], hello
        reject(
            lambda: reopened.call(
                "remote",
                op="write",
                path="teste.txt",
                content="rascunho da ADE",
                hash=previous["hash"],
                **target,
            ),
            "CONFLITO",
        )
        assert (remote / "teste.txt").read_text() == "alteração durante a queda"
        assert (c.project / "teste.txt").read_text() == "local"
        assert (
            reopened.call("checks", id=run)["check"]["operation"]
            == operation["operation"]
        )
        assert (
            reopened.call("verify", id=run, command=shlex.join(VERIFY_FILE))["code"]
            == 0
        )
        assert (remote / "attempts.txt").read_text() == "started\n"
        assert (
            reopened.call("checks", id=run, offset=1)["check"]["operation"]
            == operation["operation"]
        )
    print(
        "OK queda durante verificação, reconexão, conflito preservado e comando sem repetição"
    )
