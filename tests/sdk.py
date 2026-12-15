"""Integration tests for v1 extensions and the helper. Uses only temporary folders."""

import json
import os
import shlex
import subprocess
import tempfile
from pathlib import Path

from driver import CLI, ROOT, Client

SDK = Path(os.environ.get("ADE_SDK", ROOT / "examples/sdk")).resolve()
VERIFY_FILE = [
    "node",
    "-e",
    "if(require('fs').readFileSync('added.txt','utf8')!=='feito')process.exit(1)",
]


def example(remote):
    return {
        "name": "Pasta à parte",
        "kind": "extension",
        "id": "other",
        "path": str(remote),
        "command": ["node", str(SDK / "environment.mjs")],
        "helper": [str(CLI)],
    }


def configure(c, env):
    cfg = c.call("workspace", workspace=c.ws)["config"]
    cfg["environments"].append(env)
    cfg["adapters"] = [
        {
            "name": "Palavras",
            "kind": "provider",
            "id": "words",
            "command": ["node", str(SDK / "provider.mjs")],
        },
        {
            "name": "Editar",
            "kind": "cli",
            "id": "change",
            "command": [
                "node",
                "-e",
                "process.stdin.resume();process.stdin.on('end',()=>{require('fs').writeFileSync('added.txt','feito');console.log('feito')})",
            ],
        },
    ]
    c.call("saveConfig", workspace=c.ws, config=cfg)
    return cfg


def reject(fn, word):
    try:
        fn()
    except RuntimeError as exc:
        assert word in str(exc), exc
    else:
        raise AssertionError("Esperava erro " + word)


def files(c, remote):
    target = {"workspace": c.ws, "environment": "other", "root": 0}
    (remote / "teste.txt").write_text("distante")
    (c.project / "teste.txt").write_text("local")
    hello = c.call("remote", op="hello", **target)
    assert hello["root"] == str(remote.resolve()) and "watch" in hello["methods"], hello
    target["remoteKey"] = hello["key"]

    def dispatch(op, **values):
        return c.call("remote", op=op, **target, **values)

    assert dispatch("list", path="")[0]["name"] == "teste.txt"
    first = dispatch("read", path="teste.txt")
    assert first["content"] == "distante"
    dispatch("mkdir", path="src")
    r = dispatch("write", path="src/orbita.txt", content="órbita")
    assert dispatch("watch", paths=["src/orbita.txt"])["src/orbita.txt"] == r["hash"]
    assert dispatch("search", query="órb")["results"][0]["path"] == "src/orbita.txt"
    (remote / "teste.txt").write_text("externa")
    reject(
        lambda: dispatch(
            "write", path="teste.txt", content="mudança", hash=first["hash"]
        ),
        "CONFLITO",
    )
    assert dispatch("read", path="teste.txt")["content"] == "externa"
    reject(lambda: dispatch("read", path="../confidencial"), "relativos")
    assert (c.project / "teste.txt").read_text() == "local"
    run = c.call(
        "start",
        **{k: v for k, v in target.items() if k != "remoteKey"},
        runtime="change",
        mode="direct",
        directApproved=True,
        prompt="Editar",
    )
    end = c.terminal(run["id"])
    assert end["status"] == "completed", end
    assert (remote / "added.txt").read_text() == "feito" and not (
        c.project / "added.txt"
    ).exists()
    assert c.call("changes", id=end["id"])[0]["path"] == "added.txt"
    assert c.call("verify", id=end["id"], command=shlex.join(VERIFY_FILE))["code"] == 0
    print(
        "OK auxiliar v1, edição, observação, conflito, pesquisa, execução e verificação"
    )
    return target, end["id"]


def remote_attachments(c, path, target):
    local = {"root": 0, "path": "teste.txt"}
    remote = {**local, "remote": "other", "remoteKey": target["remoteKey"]}
    request = {
        "workspace": c.ws,
        "runtime": "words",
        "model": "teste",
        "prompt": "Leia os dois documentos.",
        "sources": [local, remote],
    }
    preview = c.call("compose", **request)
    assert [doc["text"] for doc in preview["documents"]] == ["local", "externa"]
    assert preview["documents"][0]["hash"] != preview["documents"][1]["hash"]
    assert (
        'origem="local"' in preview["composed"]
        and 'origem="remoto:other"' in preview["composed"]
    )
    run = c.call("start", **request)
    assert c.terminal(run["id"])["status"] == "completed"
    assert c.call("details", id=run["id"])["input"]["documents"] == preview["documents"]
    blocked = c.call(
        "start",
        workspace=c.ws,
        environment="other",
        runtime="change",
        mode="isolated",
        prompt="Edite a cópia remota.",
    )
    assert (
        blocked["status"] == "blocked"
        and "não oferece cópia isolada" in blocked["error"]
    )
    reject(
        lambda: c.call(
            "compose", **{**request, "sources": [{**remote, "remoteKey": "old"}]}
        ),
        "destino mudou",
    )
    assert (path / "teste.txt").read_text() == "externa"
    assert (c.project / "teste.txt").read_text() == "local"


def revoke(c, path, target):
    standalone_env = {**os.environ, "ADE_HOME": str(c.data / "state")}

    def trust(trusted):
        return json.loads(
            subprocess.check_output(
                [str(CLI), "trust", "-"],
                input=json.dumps({"workspace": c.ws, "trusted": trusted}),
                env=standalone_env,
                text=True,
            )
        )

    denied = {"op": "write", "path": "stale.txt", "content": "never", **target}
    assert trust(False)["trusted"] is False
    reject(lambda: c.call("remote", **denied), "Autorize")
    assert (path / "added.txt").read_text() == "feito"

    assert trust(True)["trusted"] is True
    reject(lambda: c.call("remote", **denied), "destino mudou")
    assert not (path / "stale.txt").exists()
    base = {key: value for key, value in target.items() if key != "remoteKey"}
    hello = c.call("remote", op="hello", **base)
    assert hello["key"] != target["remoteKey"]
    c.call(
        "remote",
        op="write",
        path="fresh.txt",
        content="fresh",
        remoteKey=hello["key"],
        **base,
    )
    assert (path / "fresh.txt").read_text() == "fresh"
    return {**base, "remoteKey": hello["key"]}


def exercise(c, path):
    cfg = configure(c, example(path))
    for kind, id in [("environment", "other"), ("provider", "words")]:
        info = c.call("adapterInfo", workspace=c.ws, id=id, kind=kind)
        assert (
            info["version"] == 1
            and info["kind"] == kind
            and info["capabilities"]
            and info["access"]
        )
    probe = c.call(
        "adapterInfo", workspace=c.ws, id="words", kind="provider", environment="other"
    )
    assert probe["environment"] == "other" and "stream" in probe["capabilities"], probe
    run = c.call(
        "start",
        workspace=c.ws,
        runtime="words",
        model="teste",
        prompt="Contar palavras",
    )
    end = c.terminal(run["id"])
    assert (
        end["status"] == "completed"
        and end["summary"].startswith("teste · ")
        and end["cost"] == 0
        and end["tokens"] is None
    ), end
    draft = json.dumps(
        {"format": "ade.run/1", "run": {"id": end["id"]}, "response": "Revisada"}
    )
    payload = {"id": end["id"], "content": draft, "folder": str(c.data)}
    reject(lambda: c.call("export", **payload), "Revise")
    output = Path(c.call("export", **payload, reviewed=True))
    assert output.read_text() == draft
    print(
        "OK manifesto, provedor em processo, custo zero, tokens desconhecidos e revisão de exportação"
    )
    target, _ = files(c, path)
    remote_attachments(c, path, target)
    c.call(
        "ptyStart",
        workspace=c.ws,
        environment="other",
        root=0,
        cols=90,
        rows=20,
        id="test-term",
    )
    c.call(
        "ptyWrite", id="test-term", data="cat added.txt; echo\\r".replace("\\r", "\r")
    )
    output = ""
    while "feito" not in output:
        output += bytes(
            c.wait(lambda v: v.get("event") == "pty", timeout=6)["data"]["bytes"]
        ).decode(errors="ignore")
    c.call("ptyClose", id="test-term")
    target = revoke(c, path, target)
    cfg["environments"][-1]["path"] = str(c.project)
    c.call("saveConfig", workspace=c.ws, config=cfg)
    reject(
        lambda: c.call("remote", op="write", path="bad", content="never", **target),
        "destino mudou",
    )
    assert not (c.project / "bad").exists()
    print("OK PTY do ambiente e bloqueio de mudança de destino")


if __name__ == "__main__":
    with tempfile.TemporaryDirectory(prefix="ade-sdk-") as tmp, Client(tmp) as client:
        path = Path(tmp) / "pasta com espaço"
        path.mkdir()
        exercise(client, path)
