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

server = os.environ.get(
    "LSP_BIN", str(ROOT / ".local/tools/node_modules/.bin/typescript-language-server")
)
stop_at_main = os.environ.get("ADE_DAP_BREAKPOINT_ONLY") != "1"
with tempfile.TemporaryDirectory(prefix="ade-protocols-") as tmp, Client(tmp) as client:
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
    client.call("saveConfig", workspace=client.ws, config={"adapters": adapters})
    ctx = {"workspace": client.ws, "root": 0, "environment": "local"}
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
        pids.append(client.call("lsp", **ctx, **doc, method="sync")["pid"])
        diagnostic = client.wait(
            lambda m: m.get("event") == "diagnostics" and m["data"]["rows"], 12
        )
        print(
            "LSP OK",
            symbols,
            definition,
            diagnostic["data"]["rows"][0]["message"],
            flush=True,
        )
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
