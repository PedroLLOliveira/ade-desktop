"""Optional real LSP and GDB DAP checks. All input code lives in a temporary folder."""

import json
import os
import shutil
import subprocess
import tempfile
import time
from pathlib import Path

from driver import CLI, ROOT, Client
from sdk import reject
from terminal_native import wait_exit

server = os.environ.get(
    "LSP_BIN", str(ROOT / ".local/tools/node_modules/.bin/typescript-language-server")
)
stop_at_main = os.environ.get("ADE_DAP_BREAKPOINT_ONLY") != "1"
with tempfile.TemporaryDirectory(prefix="ade-protocols-") as tmp, Client(tmp) as client:
    other = Path(tmp) / "outra raiz"
    other.mkdir()
    client.ws = client.call("open", roots=[str(client.project), str(other)])["id"]
    client.call("trust", workspace=client.ws, trusted=True)
    adapters = [
        {
            "id": "ts",
            "name": "TypeScript",
            "kind": "lsp",
            "extensions": ["ts"],
            "command": [server, "--stdio"],
        },
        {
            "id": "gdb",
            "name": "GDB",
            "kind": "dap",
            "command": ["gdb", "-nx", "--quiet", "-i=dap"],
            "options": {"stopAtBeginningOfMainSubprogram": stop_at_main},
        },
    ]
    for kind in ("lsp", "dap"):
        adapters.append({"kind": kind, "name": "Ausente", "id": "missing-" + kind,
                         "command": ["ade-synthetic-missing-binary"]})
    client.call("saveConfig", workspace=client.ws, config={"adapters": adapters})
    ctx = {"workspace": client.ws, "root": 0, "environment": "local"}
    for action, kind in (("lsp", "lsp"), ("debugStart", "dap")):
        reject(lambda: client.call(action, **ctx, id="missing-" + kind, path="main.ts"),
               "Configurações → Adaptadores")
    pids = []
    debug = None
    if os.environ.get("SKIP_LSP") != "1":
        code = "export function double(n: number) { return 2 * n }\nconst value = double(3)\n"
        (client.project / "main.ts").write_text(code)
        (client.project / "tsconfig.json").write_text(
            '{"compilerOptions":{"strict":true}}'
        )
        doc = {"id": "ts", "content": code, "path": "main.ts", "language": "typescript"}
        symbols = client.call("lsp", **ctx, **doc, method="symbols")
        assert any(r["name"] == "double" and r["line"] == 1 for r in symbols), symbols
        definition = client.call(
            "lsp", **ctx, **doc, method="definition", line=2, column=17
        )
        assert definition["line"] == 1 and definition["path"] == "main.ts", definition
        doc["content"] = code + "const other: string = double(1)\n"
        first = client.call("lsp", **ctx, **doc, method="sync")
        pids.append(first["pid"])
        diagnostic = client.wait(
            lambda m: m.get("event") == "diagnostics" and any(
                r["line"] == 3 and r["severity"] == 1 for r in m["data"]["rows"]
            ), 16
        )
        print(
            "LSP OK",
            symbols,
            definition,
            diagnostic["data"]["rows"][0]["message"],
            flush=True,
        )
        def diagnostics(session, root, fragment):
            event = client.wait(
                lambda m: m.get("event") == "diagnostics"
                and m["data"]["server"] == session["id"]
                and m["data"]["path"] == "main.ts"
                and (any(fragment in r["message"] for r in m["data"]["rows"])
                     if fragment else not m["data"]["rows"]), 16,
            )["data"]
            assert event["workspace"] == client.ws and event["root"] == root
            assert event["environment"] == "local"
            for row in event["rows"]:
                assert row["root"] == root and row["server"] == session["id"]
                assert row["path"] == "main.ts" and row["environment"] == "local"

        assert diagnostic["data"]["server"] == first["id"]
        assert diagnostic["data"]["root"] == 0
        other_ctx = {**ctx, "root": 1}
        other_code = code.replace("double", "triple").replace("2 *", "3 *")
        (other / "main.ts").write_text(other_code)
        (other / "tsconfig.json").write_text('{"compilerOptions":{"strict":true}}')
        other_doc = {**doc, "content": other_code + "const error = undefinedSecondRoot\n"}
        second = client.call("lsp", **other_ctx, **other_doc, method="sync")
        pids.append(second["pid"])
        assert first["pid"] != second["pid"]
        diagnostics(second, 1, "undefinedSecondRoot")
        assert (other / "main.ts").read_text() == other_code
        rows = client.call("lsp", **other_ctx, **other_doc, method="symbols")
        assert "triple" in [r["name"] for r in rows] and "double" not in [r["name"] for r in rows]
        definition = client.call("lsp", **other_ctx, **other_doc, method="definition", line=2, column=17)
        assert definition["root"] == 1 and definition["path"] == "main.ts"

        # Also remove the unused-variable suggestion (TS6133). Some versions
        # report it separately from the type error, others in the same event.
        disk = code.replace("double", "twice").replace("const value", "export const value")
        (client.project / "main.ts").write_text(disk)
        doc["content"] = (client.project / "main.ts").read_text()
        client.call("lsp", **ctx, **doc, method="sync")
        diagnostics(first, 0, "")
        restarted = client.call("lsp", **ctx, **doc, method="restart")
        assert restarted["id"] not in {first["id"], second["id"]}
        pids.append(restarted["pid"])
        wait_exit([first["pid"]])
        assert client.call("lsp", **other_ctx, **other_doc, method="sync") == second
        assert client.call("lsp", **ctx, **doc, method="sync") == restarted
        assert "twice" in [r["name"] for r in client.call("lsp", **ctx, **doc, method="symbols")]
        doc["content"] += "const error = undefinedFirstRoot\n"
        client.call("lsp", **ctx, **doc, method="sync")
        diagnostics(restarted, 0, "undefinedFirstRoot")
        assert "undefinedSecondRoot" not in doc["content"]
        print("OK duas raízes TypeScript, alterações no editor e no disco e reinício independente")
    if os.environ.get("SKIP_DAP") != "1":
        assert shutil.which("gdb") and shutil.which("gcc")
        (client.project / "main.c").write_text(
            "int main(void) {\n  int answer = 21;\n  answer *= 2;\n  return answer == 42 ? 0 : 1;\n}\n"
        )
        subprocess.run(
            ["gcc", "-O0", "-g", "-o", "example", "main.c"],
            cwd=client.project,
            check=True,
        )
        debug = client.call(
            "debugStart",
            **ctx,
            id="gdb",
            path="main.c",
            program="example",
            breakpoints=[3],
        )
        pids.append(debug["pid"])
        ctx["id"] = debug["id"]
        stopped = client.wait(
            lambda r: r.get("event") == "dap" and r["data"]["event"] == "stopped", 8
        )["data"]
        thread = stopped["body"]["threadId"]
        stack = client.call(
            "dap", **ctx, method="stackTrace", params={"threadId": thread}
        )
        assert stack["stackFrames"][0]["name"] == "main", stack
        if not stop_at_main:
            assert stack["stackFrames"][0]["line"] == 3, stack
        client.call("dap", **ctx, method="next", params={"threadId": thread})
        client.wait(
            lambda r: r.get("event") == "dap" and r["data"]["event"] == "stopped", 8
        )
        print(
            "DAP OK",
            "main" if stop_at_main else "linha 3",
            "avanço de linha",
        )

        reject(lambda: client.call("dap", **{**ctx, "root": 1}, method="threads", params={}),
               "outra raiz")
        client.call("dap", **ctx, method="setBreakpoints",
                    params={"source": {"path": str(client.project / "main.c")}, "breakpoints": []})
        client.call("dap", **ctx, method="disconnect", params={"terminateDebuggee": True})
        wait_exit([debug["pid"]])
        reject(lambda: client.call("dap", **ctx, method="threads", params={}), "Depurador encerrado")
        previous = debug
        debug = client.call(
            "debugStart", **{**ctx, "id": "gdb"}, path="main.c", program="example", breakpoints=[4],
        )
        assert debug["id"] != previous["id"]
        pids.append(debug["pid"])
        ctx["id"] = debug["id"]

        def next_stop():
            event = client.wait(
                lambda m: m.get("event") == "dap" and m["data"]["id"] == debug["id"]
                and m["data"]["event"] == "stopped", 10,
            )["data"]
            return event["body"]["threadId"]

        thread = next_stop()
        if stop_at_main:
            client.call("dap", **ctx, method="continue", params={"threadId": thread})
            thread = next_stop()
        stack = client.call("dap", **ctx, method="stackTrace", params={"threadId": thread})
        assert stack["stackFrames"][0]["line"] == 4, stack
        print("OK reinício do DAP sem herdar pontos de parada da primeira sessão")

    if pids:
        subprocess.run(
            [str(CLI), "trust", "-"],
            input=json.dumps({"workspace": client.ws, "trusted": False}),
            text=True,
            env={**os.environ, "ADE_HOME": str(client.data / "state")},
            check=True,
            capture_output=True,
        )
        for pid in pids:
            proc = Path("/proc") / str(pid)
            deadline = time.monotonic() + 5
            while proc.exists():
                assert time.monotonic() < deadline, (
                    f"Servidor ativo após revogar: {pid}"
                )
                time.sleep(0.05)
        if os.environ.get("SKIP_LSP") != "1":
            reject(
                lambda: client.call(
                    "lsp",
                    workspace=client.ws,
                    environment="local",
                    **doc,
                    method="sync",
                ),
                "Autorize",
            )
        client.call("trust", workspace=client.ws, trusted=True)
        if debug:
            reject(
                lambda: client.call("dap", **ctx, method="threads", params={}),
                "Depurador encerrado",
            )
        print(
            "OK revogação por outra instância encerra os servidores e bloqueia o DAP anterior"
        )
