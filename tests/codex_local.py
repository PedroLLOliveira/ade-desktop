"""Optional offline Codex integration with an ephemeral Responses test server."""

import json
import os
import secrets
import shutil
import tempfile
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

from driver import Client


def exercise(root):
    nonce = secrets.token_hex(8)
    received = []

    class Endpoint(BaseHTTPRequestHandler):
        def log_message(self, *_):
            pass

        def do_POST(self):
            raw = self.rfile.read(int(self.headers["Content-Length"]))
            if self.path != "/v1/responses" or nonce.encode() not in raw:
                self.send_error(400)
                return
            received.append(True)
            self.send_response(200)
            self.send_header("Content-Type", "text/event-stream")
            self.end_headers()

            def send(kind, **args):
                payload = json.dumps({"type": kind, **args})
                self.wfile.write(f"event: {kind}\ndata: {payload}\n\n".encode())

            msg = {
                "type": "message",
                "role": "assistant",
                "id": "msg_ade",
                "status": "completed",
                "content": [
                    {"type": "output_text", "text": "ADE-" + nonce, "annotations": []}
                ],
            }
            response = {
                "id": "resp_ade",
                "object": "response",
                "model": "ade-local",
                "created_at": 1,
            }
            send(
                "response.created",
                response={**response, "status": "in_progress", "output": []},
            )
            send(
                "response.output_item.added",
                output_index=0,
                item={**msg, "content": [], "status": "in_progress"},
            )
            send(
                "response.output_text.delta",
                output_index=0,
                content_index=0,
                item_id="msg_ade",
                delta="ADE-" + nonce,
            )
            send("response.output_item.done", output_index=0, item=msg)
            send(
                "response.completed",
                response={
                    **response,
                    "status": "completed",
                    "output": [msg],
                    "usage": {
                        "input_tokens": 110,
                        "output_tokens": 10,
                        "total_tokens": 120,
                    },
                },
            )

    executable = shutil.which("codex")
    assert executable, "Codex CLI ausente"
    with ThreadingHTTPServer(("127.0.0.1", 0), Endpoint) as server:
        threading.Thread(target=server.serve_forever, daemon=True).start()
        home = root / "codex"
        home.mkdir()
        (home / "config.toml").write_text(f"""
model = "ade-local"
model_provider = "ade-fixture"
check_for_update_on_startup = false
[model_providers.ade-fixture]
name="ADE"
base_url="http://127.0.0.1:{server.server_port}/v1"
wire_api="responses"
requires_openai_auth=false
request_max_retries=0
stream_max_retries=0
[analytics]
enabled=false
""")
        # The process gets a blank home and no provider credentials.
        os.environ.clear()
        os.environ.update(
            HOME=str(root),
            CODEX_HOME=str(home),
            PATH=os.path.dirname(executable) + ":/usr/bin:/bin",
            XDG_CONFIG_HOME=str(root / "config"),
            XDG_DATA_HOME=str(root / "data"),
            XDG_CACHE_HOME=str(root / "cache"),
            HTTPS_PROXY="http://127.0.0.1:1",
            HTTP_PROXY="http://127.0.0.1:1",
            NO_PROXY="127.0.0.1,localhost",
            LANG="C.UTF-8",
        )
        try:
            with Client(root) as c:
                run = c.call(
                    "start",
                    workspace=c.ws,
                    runtime="codex",
                    model="ade-local",
                    prompt="Fixture " + nonce,
                    mode="read",
                )
                end = c.terminal(run["id"], timeout=30)
                assert end["status"] == "completed", end
                assert (
                    received and end["summary"] == "ADE-" + nonce and end["nativeId"]
                ), end
                assert end["tokens"] == 120 and end["cost"] is None, end
                print(
                    "OK Codex CLI, Responses local, resposta JSON, sessão e 120 tokens simulados"
                )
        finally:
            server.shutdown()


if __name__ == "__main__":
    with tempfile.TemporaryDirectory(prefix="ade-codex-") as data:
        exercise(Path(data))
