"""Small stdio client for the public ADE commands/events API."""

import json
import os
import queue
import subprocess
import threading
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
RELEASE = ROOT / "target/release/ade"
CLI = Path(
    os.environ.get(
        "ADE_BIN", RELEASE if RELEASE.exists() else ROOT / "target/debug/ade"
    )
).resolve()


class Client:
    def __init__(self, data):
        self.data = Path(data)
        self.project = self.data / "project"
        self.project.mkdir(exist_ok=True)
        self.proc = subprocess.Popen(
            [str(CLI), "serve"],
            cwd=ROOT,
            env={**os.environ, "ADE_HOME": str(self.data / "state")},
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            encoding="utf-8",
            bufsize=1,
        )
        self.messages = queue.Queue()
        self.pending = []
        self.seq = 0
        threading.Thread(target=self.reader, daemon=True).start()
        self.ws = self.call("open", roots=[str(self.project)])["id"]
        self.call("trust", workspace=self.ws, trusted=True)

    def reader(self):
        for line in self.proc.stdout:
            self.messages.put(json.loads(line))
        self.messages.put({"closed": True})

    def wait(self, test, timeout=30):
        deadline = time.monotonic() + timeout
        for i, msg in enumerate(self.pending):
            if test(msg):
                return self.pending.pop(i)
        while True:
            try:
                msg = self.messages.get(timeout=max(0.01, deadline - time.monotonic()))
            except queue.Empty as e:
                raise TimeoutError(str(self.pending[-4:])[:1500]) from e
            if msg.get("closed"):
                raise RuntimeError("Processo encerrado")
            if test(msg):
                return msg
            self.pending.append(msg)

    def call(self, action, **params):
        self.seq += 1
        self.proc.stdin.write(
            json.dumps({"id": self.seq, "method": action, "params": params}) + "\n"
        )
        self.proc.stdin.flush()
        reply = self.wait(lambda r: r.get("id") == self.seq)
        if "error" in reply:
            raise RuntimeError(action + ": " + reply["error"])
        return reply["result"]

    def terminal(self, run, timeout=30):
        return self.wait(
            lambda r: (
                r.get("event") == "run"
                and r["data"]["id"] == run
                and r["data"]["finished"] is not None
            ),
            timeout,
        )["data"]

    def __enter__(self):
        return self

    def __exit__(self, *_):
        self.proc.stdin.close()
        try:
            self.proc.wait(timeout=6)
        except subprocess.TimeoutExpired:
            self.proc.kill()
            self.proc.wait()
