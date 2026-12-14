"""Real offline Docker, cancellation and accounting, without pulling an image."""

import subprocess
import tempfile

from driver import Client


def exercise(c):
    (c.project / "original.txt").write_text("intacto")
    cfg = c.call("workspace", workspace=c.ws)["config"]
    cfg["policy"].update(requireSandbox=True, offline=True)
    script = """
    const fs=require('node:fs')
    process.stdin.resume()
    try{fs.writeFileSync('original.txt','alterado');process.exit(4)}
    catch(e){if(e.code!=='EROFS')throw e}
    if(Object.keys(require('node:os').networkInterfaces()).some(name=>name!=='lo')) process.exit(5)
    console.log('pronto')
    setInterval(()=>{},1000)
    """
    cfg["adapters"] = [
        {
            "name": "Local",
            "id": "probe",
            "kind": "cli",
            "command": ["node", "-e", script],
        }
    ]
    c.call("saveConfig", workspace=c.ws, config=cfg)
    blocked = c.call("start", workspace=c.ws, prompt="Teste", runtime="probe")
    assert blocked["status"] == "blocked" and blocked["pid"] is None
    row = c.call(
        "start",
        workspace=c.ws,
        prompt="Conferir montagem",
        runtime="probe",
        environment="docker",
        required=["sandbox", "offline"],
    )
    id = row["id"]
    event = c.wait(
        lambda msg: (
            msg.get("event") == "event"
            and msg["data"]["id"] == id
            and msg["data"]["kind"] in ("failed", "message")
        ),
        15,
    )
    assert event["data"]["kind"] == "message", c.call("details", id=id)
    info = c.call("resources")
    assert any(p["kind"] == "agent:probe" for p in info["processes"])
    container = info["containers"][0]
    assert container["name"].startswith("ade-") and container["memory"] is not None, (
        container
    )
    c.call("cancel", id=id)
    assert c.terminal(id)["status"] == "cancelled"
    assert c.call("resources")["containers"] == []
    inspect = subprocess.run(
        ["docker", "container", "inspect", container["name"]],
        capture_output=True,
        check=False,
    )
    assert inspect.returncode != 0 and b"No such" in inspect.stderr, inspect.stderr
    assert (c.project / "original.txt").read_text() == "intacto"
    print(
        "OK política de isolamento, montagem somente leitura, sem rede, métricas e encerramento",
        container["memory"],
    )


if __name__ == "__main__":
    with tempfile.TemporaryDirectory(prefix="ade-docker-") as tmp, Client(tmp) as c:
        exercise(c)
