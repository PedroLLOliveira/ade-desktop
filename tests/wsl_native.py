"""Exercise the Windows CLI against a dedicated, real WSL distribution."""

import argparse
import os
import re
import subprocess
import tempfile
import time
from pathlib import Path, PurePosixPath

from driver import Client
from sdk import reject


def wsl(distribution, *args, path=None, content=None):
    command = ["wsl.exe", "-d", distribution]
    if path is not None:
        command += ["--cd", path]
    return subprocess.run(
        [*command, "--exec", *args],
        input=content,
        stdout=subprocess.PIPE,
        check=True,
        timeout=30,
    ).stdout.decode("utf-8")


def write(distribution, path, name, value):
    wsl(
        distribution, "sh", "-c", 'cat > "$1"', "ade", name,
        path=path, content=value.encode("utf-8"),
    )


def exercise_terminal(client, target):
    terminal = "wsl-validation"
    client.call("ptyStart", id=terminal, cols=90, rows=20, **target)
    output = bytearray()
    answered = 0

    def receive():
        nonlocal answered
        msg = client.wait(
            lambda msg: msg.get("event") in ("pty", "ptyExit") and msg["data"]["id"] == terminal,
            timeout=20,
        )
        if msg["event"] == "pty":
            output.extend(msg["data"]["bytes"])
            # ConPTY inherits the cursor. A headless client must answer the
            # same DSR that xterm.js handles in the desktop window.
            while output.count(b"\x1b[6n") > answered:
                client.call("ptyWrite", id=terminal, data="\x1b[1;1R")
                answered += 1
        return msg["event"]

    try:
        while not re.search(rb"[#$] ", output):
            assert receive() == "pty", "O shell encerrou antes do prompt"
        client.call("ptyResize", id=terminal, cols=106, rows=26)
        client.call("ptyWrite", id=terminal, data="printf 'ADE-%s\\n' WSL-OK\r")
        while b"ADE-WSL-OK" not in output:
            assert receive() == "pty", "O shell encerrou antes de executar o comando"
        client.call("ptyWrite", id=terminal, data="exit\r")
        while receive() != "ptyExit":
            pass
        print("OK terminal WSL, redimensionamento, comando e encerramento")
    except TimeoutError:
        raise AssertionError(
            f"Terminal WSL sem resposta. Bytes recebidos: {len(output)}, consultas de cursor: {answered}"
        ) from None
    finally:
        client.call("ptyClose", id=terminal)


def exercise(distribution, path, helper, data, terminate):
    with Client(data) as client:
        local_file = client.project / "teste.txt"
        local_file.write_text("local", encoding="utf-8")
        write(distribution, path, "teste.txt", "remoto")
        config = client.call("workspace", workspace=client.ws)["config"]
        config["environments"].append(
            {"id": "wsl", "kind": "wsl", "name": "WSL de teste",
             "target": distribution, "path": path, "helper": [helper]}
        )
        config["adapters"] = [
            {"id": "write", "kind": "cli", "name": "Gravar marcador",
             "command": ["sh", "-c", "printf feito > comando.txt"]},
            {"id": "wait", "kind": "cli", "name": "Aguardar cancelamento",
             "command": ["sh", "-c", "echo $$ > iniciou.txt; exec sleep 90"]},
        ]
        client.call("saveConfig", workspace=client.ws, config=config)
        target = {"workspace": client.ws, "environment": "wsl", "root": 0}
        hello = client.call("remote", op="hello", **target)
        assert hello["root"] == path and "watch" in hello["methods"], hello

        def remote(op, **params):
            return client.call("remote", op=op, remoteKey=hello["key"], **target, **params)

        assert remote("list", path="")[0]["name"] == "teste.txt"
        before = remote("read", path="teste.txt")
        assert before["content"] == "remoto"
        saved = remote("write", path="teste.txt", content="Órbita", hash=before["hash"])
        assert remote("search", query="Órbita")["results"][0]["path"] == "teste.txt"
        write(distribution, path, "teste.txt", "mudança externa")
        assert remote("watch", paths=["teste.txt"])["teste.txt"] != saved["hash"]
        reject(
            lambda: remote("write", path="teste.txt", content="obsoleto", hash=saved["hash"]),
            "CONFLITO",
        )
        assert remote("read", path="teste.txt")["content"] == "mudança externa"

        task = {**target, "mode": "direct", "directApproved": True, "prompt": "Teste sintético"}
        run = client.call("start", runtime="write", **task)
        assert client.terminal(run["id"])["status"] == "completed"
        assert remote("read", path="comando.txt")["content"] == "feito"
        print("OK edição, alteração externa, conflito, busca e comando WSL")
        exercise_terminal(client, target)
        waiting = client.call("start", runtime="wait", **task)
        for _ in range(60):
            if any(item["name"] == "iniciou.txt" for item in remote("list", path="")):
                break
            time.sleep(0.1)
        else:
            raise AssertionError("O comando a cancelar não iniciou na distribuição")
        pid = remote("read", path="iniciou.txt")["content"].strip()
        assert pid.isdigit() and int(pid) > 1
        client.call("cancel", id=waiting["id"])
        assert client.terminal(waiting["id"])["status"] == "cancelled"

        for _ in range(25):
            if wsl(distribution, "sh", "-c", 'test -d "/proc/$1" || echo fim', "ade", pid).strip() == "fim":
                break
            time.sleep(0.2)
        else:
            raise AssertionError("O cancelamento deixou o processo ativo no WSL")
        print("OK cancelamento do processo na distribuição")

        terminate()
        assert client.call("remote", op="hello", **target)["key"] == hello["key"]
        assert remote("read", path="teste.txt")["content"] == "mudança externa"
        assert remote("read", path="comando.txt")["content"] == "feito"
        assert local_file.read_text(encoding="utf-8") == "local"
        assert not (client.project / "comando.txt").exists()
    print("OK auxiliar, edição, conflito, busca, tarefa, terminal, cancelamento e reconexão")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--distribution", required=True, help="Distribuição dedicada ao teste")
    parser.add_argument("--helper", required=True, help="Caminho absoluto do ade Linux na distribuição")
    parser.add_argument(
        "--allow-terminate", action="store_true", required=True,
        help="Autoriza interromper a distribuição dedicada durante o teste",
    )
    args = parser.parse_args()
    if os.name != "nt" or not os.environ.get("ADE_BIN"):
        parser.error("Execute no Windows e aponte ADE_BIN para o ade.exe instalado")
    if not PurePosixPath(args.helper).is_absolute():
        parser.error("--helper exige um caminho Linux absoluto")

    root = wsl(args.distribution, "mktemp", "-d", "/tmp/ade-wsl.XXXXXXXX").strip()
    assert re.fullmatch(r"/tmp/ade-wsl\.[A-Za-z0-9]{8}", root), root
    path = root + "/projeto edição"
    try:
        wsl(args.distribution, "mkdir", "--", path)
        with tempfile.TemporaryDirectory(prefix="ade-wsl-native-") as data:
            exercise(
                args.distribution, path, args.helper, Path(data),
                lambda: subprocess.run(
                    ["wsl.exe", "--terminate", args.distribution], check=True, timeout=30
                ),
            )
    finally:
        wsl(args.distribution, "rm", "-rf", "--", root)


if __name__ == "__main__":
    main()
