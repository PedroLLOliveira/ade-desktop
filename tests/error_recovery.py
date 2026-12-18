"""Verify INC-014 error recovery: dependency missing, invalid fake credential without secret leaks,
permission denied, test failure, rate/cost limit, keyboard focus, draft preservation and resize."""

import json
import subprocess
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

from desktop import Path, cli, tempfile, testing


class MockProviderHandler(BaseHTTPRequestHandler):
    def do_POST(self):
        length = int(self.headers.get("Content-Length", "0"))
        body = json.loads(self.rfile.read(length) or b"{}")
        model = body.get("model", "")
        if model == "auth-err":
            code = 401
            payload = {
                "error": {
                    "message": "Incorrect API key provided: sk-test-SECRETO991 with Bearer FAKE_TOKEN_772"
                }
            }
        elif model == "limit-err":
            code = 429
            payload = {"error": {"message": "Rate limit reached for model"}}
        else:
            code = 503
            payload = {"error": {"message": "Service temporarily unavailable"}}
        raw = json.dumps(payload).encode()
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(raw)))
        self.end_headers()
        self.wfile.write(raw)

    def log_message(self, format, *args):
        pass


def start_server():
    server = ThreadingHTTPServer(("127.0.0.1", 0), MockProviderHandler)
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    return server


def start_expect_fail(ws, runtime, prompt, model="", agent="", provider=""):
    try:
        cli(
            "start",
            workspace=ws,
            runtime=runtime,
            mode="read",
            prompt=prompt,
            model=model,
            agent=agent,
            provider=provider,
        )
    except subprocess.CalledProcessError:
        pass
    return cli("runs", workspace=ws)[0]["id"]


def exercise(d):
    server = start_server()
    try:
        sample = cli("sample")
        ws = sample["id"]
        cli("trust", workspace=ws, trusted=True)
        cfg = cli("workspace", workspace=ws)["config"]
        cfg["providers"] = [
            {
                "id": "mock",
                "name": "Provedor Simulado",
                "url": f"http://127.0.0.1:{server.server_port}/v1",
                "inputPrice": 1.0,
                "outputPrice": 2.0,
            }
        ]
        cfg["adapters"] = [
            {
                "id": "missing-cli",
                "name": "Programa Ausente",
                "kind": "cli",
                "command": ["ade-programa-inexistente-014"],
            },
            {
                "id": "perm-cli",
                "name": "CLI Permissão",
                "kind": "cli",
                "command": [
                    "node",
                    "-e",
                    "console.error('Permissão negada: escrita bloqueada'); process.exit(1)",
                ],
            },
            {
                "id": "test-cli",
                "name": "CLI Teste",
                "kind": "cli",
                "command": [
                    "node",
                    "-e",
                    "console.error('Teste unitário falhou: esperado 42'); process.exit(2)",
                ],
            },
        ]
        cfg["agents"] = [
            {
                "id": "auth-agent",
                "name": "Agente Auth",
                "runtime": "builtin",
                "provider": "mock",
                "model": "auth-err",
                "tools": [],
            },
            {
                "id": "limit-agent",
                "name": "Agente Limite",
                "runtime": "builtin",
                "provider": "mock",
                "model": "limit-err",
                "tools": [],
            },
        ]
        cli("saveConfig", workspace=ws, config=cfg)

        # Pre-create failed runs for permission, limit, and test failure
        perm_run = start_expect_fail(ws, "perm-cli", "Gravar contrato")
        limit_run = start_expect_fail(
            ws, "builtin", "Analisar limite", model="limit-err", agent="limit-agent", provider="mock"
        )
        test_run = start_expect_fail(ws, "test-cli", "Executar testes")
        auth_run = start_expect_fail(
            ws, "builtin", "Validar credencial", model="auth-err", agent="auth-agent", provider="mock"
        )

        cli(
            "saveState",
            workspace=ws,
            key="layout",
            data={
                "selection": test_run,
                "page": "runs",
                "defaults": {"runtime": "missing-cli"},
            },
        )

        d.start()
        d.screen(1280, 720)

        # 1. Test failure run: expandable technical details, retry preserves prompt without auto-running
        d.wait("document.querySelector('.error-recovery')?.dataset.errorCategory === 'tests'")
        assert not d.js("return document.querySelector('.error-technical')?.open")
        d.capture("inc014-test-failure")
        d.click(".error-technical summary")
        d.wait("!!document.querySelector('.error-technical')?.open")
        assert "esperado 42" in d.js("return document.querySelector('.error-technical pre').innerText")
        d.button("Tentar novamente")
        d.wait("document.querySelector('.run-view textarea[aria-label=\"Tarefa\"]')?.value === 'Executar testes'")

        # 2. Dependency missing in Composer: triggers error card, preserves draft, auto-focuses alert,
        # shows instructions, and switches agent
        d.text(".run-view textarea[aria-label=\"Tarefa\"]", "Rascunho protegido 014")
        d.js("""
            const adv = document.querySelector('.run-view .show-more');
            if (adv && adv.getAttribute('aria-expanded') !== 'true') adv.click();
        """)
        d.wait("!!document.querySelector('.run-view select[aria-label=\"Runtime\"]')")
        d.js("""
            const sel = document.querySelector('.run-view select[aria-label="Runtime"]');
            sel.value = 'missing-cli';
            sel.dispatchEvent(new Event('change', { bubbles: true }));
        """)
        d.click(".run-view button.send")
        d.wait("document.querySelector('.run-view .composer .error-recovery')?.dataset.errorCategory === 'dependency'")
        d.wait("document.activeElement === document.querySelector('.run-view .composer .error-recovery')")
        assert d.js("return document.querySelector('.run-view textarea[aria-label=\"Tarefa\"]').value") == "Rascunho protegido 014"
        assert "Seu rascunho foi preservado." in d.js("return document.querySelector('.run-view .composer .error-recovery').innerText")
        d.button("Ver instruções")
        d.wait("!!document.querySelector('.run-view .error-instructions')")
        d.capture("inc014-composer-dependency")
        d.button("Trocar agente")
        d.wait("document.activeElement?.getAttribute('aria-label') === 'Agente' || document.activeElement?.getAttribute('aria-label') === 'Runtime'")
        assert d.js("return document.querySelector('.run-view textarea[aria-label=\"Tarefa\"]').value") == "Rascunho protegido 014"

        # 3. Fake invalid credential (401): no secret leak anywhere in DOM, details, or notifications
        d.js(f"""
            Array.from(document.querySelectorAll('.run-row')).find(r => r.innerText.includes('Validar credencial')).click();
        """)
        d.wait("document.querySelector('.thread .error-recovery')?.dataset.errorCategory === 'auth'")
        d.click(".thread .error-technical summary")
        d.wait("!!document.querySelector('.thread .error-technical')?.open")
        body_text = d.js("return document.body.innerText")
        assert "SECRETO991" not in body_text
        assert "FAKE_TOKEN_772" not in body_text
        d.capture("inc014-auth-redacted")
        d.button("Configurar provedor")
        d.wait("document.body.innerText.includes('Provedores')")

        # 4. Rate/cost limit (429) & permission denied at 1000x680
        d.click('nav [title="Execuções"]')
        d.screen(1000, 680)
        d.js("""
            Array.from(document.querySelectorAll('.run-row')).find(r => r.innerText.includes('Analisar limite')).click();
        """)
        d.wait("document.querySelector('.thread .error-recovery')?.dataset.errorCategory === 'cost'")
        assert "Ajustar limites" in d.js("return document.querySelector('.thread .error-recovery').innerText")
        d.capture("inc014-limit-1000")

        d.js("""
            Array.from(document.querySelectorAll('.run-row')).find(r => r.innerText.includes('Gravar contrato')).click();
        """)
        d.wait("document.querySelector('.thread .error-recovery')?.dataset.errorCategory === 'permission'")
        assert "Revisar permissões" in d.js("return document.querySelector('.thread .error-recovery').innerText")

        # Confirm notifications also never leaked raw secrets
        d.click('nav [title="Notificações"]')
        d.wait("!!document.querySelector('dialog[open]')")
        notif_text = d.js("return document.querySelector('dialog[open]').innerText")
        assert "SECRETO991" not in notif_text
        assert "FAKE_TOKEN_772" not in notif_text
        d.key("\ue00c")
        print("OK recuperação de erros: dependência, credencial sanitizada, permissão, teste, limite, foco, rascunho e 1000x680")
    finally:
        server.shutdown()


if __name__ == "__main__":
    with (
        tempfile.TemporaryDirectory(prefix="ade-inc014-") as tmp,
        testing(Path(tmp)) as driver,
    ):
        exercise(driver)
