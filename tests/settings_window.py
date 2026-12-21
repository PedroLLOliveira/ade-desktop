"""INC-016: settings search, per-option restore, provider form and import review in the Tauri window."""

import json
import os
import shutil
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

from desktop import OUT, Path, cli, tempfile, testing

CTRL = "\ue009"
KEY = "CHAVE_SECRETA_INC016"
WRONG = "CHAVE_ERRADA_INC016"
EVIDENCE = os.environ.get("ADE_SETTINGS_EVIDENCE")


class Provider(BaseHTTPRequestHandler):
    """Local model service. Every body echoes the key it was given, to prove the screen never shows it."""

    def do_POST(self):
        size = int(self.headers.get("content-length") or 0)
        body = json.loads(self.rfile.read(size) or b"{}")
        auth = self.headers.get("authorization", "")
        if self.path.startswith("/fechado/") and auth != "Bearer " + KEY:
            status = 401
        else:
            status = 200 if body.get("model") == "modelo-ok" else 404
        payload = json.dumps({"eco": auth, "choices": [{"message": {"content": "pong"}}]}).encode()
        self.send_response(status)
        self.send_header("content-type", "application/json")
        self.send_header("content-length", str(len(payload)))
        self.end_headers()
        self.wfile.write(payload)

    def log_message(self, *_):
        pass


def body(d):
    return d.js("return document.body.innerText")


def eventually(check, secs=10):
    end = time.monotonic() + secs
    while time.monotonic() < end:
        value = check()
        if value:
            return value
        time.sleep(0.1)
    raise AssertionError("Condição não atendida a tempo")


def nav(d, label):
    d.js(
        "[...document.querySelectorAll('.settings-nav button')].find(b=>b.textContent.trim()===arguments[0]).click()",
        label,
    )


def search(d, text):
    d.text('input[aria-label="Buscar configurações"]', text)


def pick(d, name):
    expr = "[...document.querySelectorAll('.item-list > button')].some(b=>b.innerText.includes(%s))" % json.dumps(name)
    d.wait(expr)
    d.js(
        "[...document.querySelectorAll('.item-list > button')].find(b=>b.innerText.includes(arguments[0])).click()",
        name,
    )


def shot(d, name):
    d.capture(name)
    if EVIDENCE:
        dest = Path(EVIDENCE)
        dest.mkdir(parents=True, exist_ok=True)
        shutil.copy(OUT / (name + ".png"), dest / (name + ".png"))


def no_secrets(d):
    text = body(d)
    for secret in (KEY, WRONG):
        assert secret not in text, "Segredo visível na tela"
    values = d.js("return [...document.querySelectorAll('input:not([type=password]),textarea')].map(e=>e.value).join('\\n')")
    assert KEY not in values and WRONG not in values


def provider_result(d, expected):
    d.wait("document.querySelector('.provider-result')?.innerText.includes(%s)" % json.dumps(expected))


def exercise(d, temp, port):
    base = f"http://127.0.0.1:{port}"
    other_dir = temp / "outro-projeto"
    other_dir.mkdir()
    other = cli("open", roots=[str(other_dir)], name="Outro projeto")["id"]
    cli("trust", workspace=other, trusted=True)

    other_cfg = cli("workspace", workspace=other)["config"]
    other_cfg["policy"].update(commands=True, concurrency=7)
    cli("saveConfig", workspace=other, config=other_cfg)
    cli("saveState", workspace=other, key="layout", data={"wrap": True, "fontSize": 20, "density": "compact"})
    # The project opened last is the one the window restores.
    sample = cli("sample")
    ws = sample["id"]
    root = Path(sample["roots"][0])
    cli("trust", workspace=ws, trusted=True)

    cfg = cli("workspace", workspace=ws)["config"]
    cfg["policy"]["commands"] = True
    cfg["providers"] = [
        {"id": "local", "name": "Local", "url": base + "/aberto/v1", "credential": "", "models": ["modelo-ok", "modelo-ausente"], "inputPrice": None, "outputPrice": None},
        {"id": "fechado", "name": "Fechado", "url": base + "/fechado/v1", "credential": "fechado-inc016", "models": ["modelo-ok"], "inputPrice": None, "outputPrice": None},
    ]
    cli("saveConfig", workspace=ws, config=cfg)
    incoming = json.loads(json.dumps(cfg))
    incoming["agents"].append({**cfg["agents"][0], "id": "importado", "name": "Agente Importado", "tools": ["read", "command"]} if cfg["agents"] else {
        "id": "importado", "name": "Agente Importado", "role": "", "prompt": "", "runtime": "builtin", "model": "", "provider": "", "output": "",
        "tools": ["read", "command"], "sources": [], "delegates": [], "timeout": 600, "interactionTimeout": 300, "turns": 12, "maxTokens": 4096, "maxCost": None})
    incoming["adapters"].append({"id": "servidor", "name": "Servidor local", "kind": "mcp", "command": ["node", "servidor.js"], "extensions": [], "options": None})
    incoming["policy"]["write"] = False
    (root / ".ade").mkdir(exist_ok=True)
    (root / ".ade/config.json").write_text(json.dumps(incoming))
    runs_before = len(cli("runs", workspace=ws))

    d.start()
    d.screen(1280, 720)
    d.wait("!!document.querySelector('nav [title=\"Configurações\"]')")
    d.click('nav [title="Configurações"]')
    d.wait("!!document.querySelector('.settings-nav')")
    shot(d, "inc016-after-1280")
    assert "Padrão: Confortável" in body(d) and "Todos os projetos" in body(d)

    # Search by words that differ from the labels, with the keyboard.
    d.js("document.querySelector('input[aria-label=\"Buscar configurações\"]').focus()")
    d.type_keys("importação")
    d.wait("document.querySelector('.setting-results')?.innerText.includes('Importar configuração do projeto')")
    d.key("\ue00c")
    d.wait("document.querySelector('input[aria-label=\"Buscar configurações\"]').value === ''")
    assert "Configurações" in d.js("return document.querySelector('h1').innerText")
    search(d, "quebra de linha")
    d.wait("document.querySelector('.setting-results')?.innerText.includes('Quebrar linhas longas')")
    assert d.js("return document.querySelectorAll('.setting-results > li').length") == 1
    shot(d, "inc016-search-1280")
    search(d, "zzzz")
    d.wait("document.body.innerText.includes('Nenhuma configuração encontrada')")

    # Restore one option in project A without touching project B.
    nav(d, "Editor")
    d.wait("!!document.querySelector('#setting-editor input[type=checkbox]')")
    d.click("#setting-editor input[type=checkbox]")
    d.wait("document.querySelector('[data-setting=wrap]').innerText.includes('Atual: Ativado')")
    restore = 'button[aria-label="Restaurar padrão de Quebrar linhas longas"]'
    d.click(restore)
    d.wait("document.querySelector('[data-setting=wrap]').innerText.includes('Atual: Desativado')")
    d.wait("document.querySelector('%s').disabled" % restore)
    search(d, "comandos")
    d.wait("!!document.querySelector('button[aria-label=\"Restaurar padrão de Comandos e MCP para agentes\"]:not(:disabled)')")
    d.click('button[aria-label="Restaurar padrão de Comandos e MCP para agentes"]')
    eventually(lambda: cli("workspace", workspace=ws)["config"]["policy"]["commands"] is False)
    eventually(lambda: not (cli("workspace", workspace=ws)["layout"] or {}).get("wrap"))
    other_state = cli("workspace", workspace=other)
    assert other_state["config"]["policy"]["commands"] is True and other_state["config"]["policy"]["concurrency"] == 7
    assert other_state["layout"]["wrap"] is True and other_state["layout"]["fontSize"] == 20
    search(d, "")

    # The palette finds the same option and opens its section.
    d.key(CTRL, "k")
    d.wait("!!document.querySelector('dialog .palette-search input')")
    d.text("dialog .palette-search input", "importação")
    d.wait("document.querySelector('.palette-list button')?.textContent.includes('Importar configuração do projeto')")
    d.click(".palette-list button")
    d.wait('document.activeElement.id === "setting-versioned"')

    # Import: invalid text, review, explicit confirmation, nothing activated.
    d.button("Importar e revisar")
    d.wait("document.querySelector('dialog .config-review')?.innerText.includes('Agente Importado')")
    text = d.js("return document.querySelector('dialog .config-review').innerText")
    for part in ("Importar não ativa agentes", "node servidor.js", "executar comandos", "Fica ativo após a importação", "Arquivos e destinos"):
        assert part in text, part
    assert "Comandos e MCP para agentes: Desativado → Ativado" in text, text
    assert "Agentes em modo de escrita: Ativado → Desativado" in text, text
    shot(d, "inc016-import-1280")
    importar = "[...document.querySelectorAll('dialog footer button')].find(b=>b.textContent==='Importar configuração')"
    assert d.js("return " + importar + ".disabled") is True
    d.js("document.querySelector('dialog details').open = true")
    d.text("dialog textarea", "{")
    d.wait("!!document.querySelector('dialog [role=alert]')")
    assert d.js("return document.querySelector('dialog input[type=checkbox]').disabled") is True
    d.text("dialog textarea", json.dumps(incoming))
    d.wait("document.querySelector('dialog .config-review')?.innerText.includes('Agente Importado')")
    assert "Agente Importado" not in json.dumps(cli("workspace", workspace=ws)["config"]["agents"])
    d.click("dialog input[type=checkbox]")
    d.wait("!" + importar + ".disabled")
    d.js(importar + ".click()")
    d.wait("document.body.innerText.includes('Nenhum agente foi ativado')")
    config = cli("workspace", workspace=ws)["config"]
    assert any(a["id"] == "importado" for a in config["agents"]) and config["policy"]["write"] is False
    assert len(cli("runs", workspace=ws)) == runs_before, "Importar não pode iniciar execução"
    d.wait("[...document.querySelectorAll('button')].some(b=>b.textContent.includes('Usar Agente Importado'))")

    # Provider form: state, models, connection test, protected key.
    nav(d, "Provedores")
    pick(d, "Local")
    d.wait("document.querySelector('.state-badge.large')?.innerText.replace(/\\s+/g,' ').includes('Estado: Não testado')")
    d.button("Testar conexão")
    provider_result(d, "Conexão e modelo funcionando")
    d.wait("document.querySelector('.item-list').innerText.includes('Conectado')")
    d.text('select[aria-label="Modelo do teste"]', "modelo-ausente")
    d.wait("document.querySelector('.provider-result').innerText.trim() === ''")
    d.button("Testar conexão")
    provider_result(d, "Endereço ou modelo não encontrado")
    assert "HTTP 404" in body(d)
    shot(d, "inc016-providers-1280")

    pick(d, "Fechado")
    d.button("Testar conexão")
    vault = os.environ.get("ADE_TEST_ISOLATED_KEYRING") == "1"
    if vault:
        provider_result(d, "Salve a chave para esta URL")
    else:
        d.wait("['Salve a chave para esta URL','Desbloqueie-o'].some(s => document.querySelector('.provider-result')?.innerText.includes(s))")
    assert d.js("return document.querySelector('input[aria-label=\"Chave de API\"]').type") == "password"
    d.text('input[aria-label="Chave de API"]', WRONG)
    d.button("Testar conexão")
    provider_result(d, "O provedor recusou a chave")
    no_secrets(d)
    d.text('input[aria-label="Chave de API"]', KEY)
    d.wait("document.querySelector('.provider-result').innerText.trim() === ''")
    d.button("Testar conexão")
    provider_result(d, "Conexão e modelo funcionando")
    no_secrets(d)
    # A successful typed-key test must not imply that a key was saved.
    state = d.js("return document.querySelector('.state-badge.large').innerText")
    assert "Sem chave" in state or (not vault and "Cofre indisponível" in state)
    d.js("""[...document.querySelectorAll('label.field')].find(el => el.innerText.startsWith('Endereço do provedor')).querySelector('input').id='provider-test-address'""")
    address = "#provider-test-address"
    d.text(address, base + "/novo/v1")
    d.wait("""document.querySelector('input[aria-label="Chave de API"]').value === ''""")
    d.text(address, base + "/fechado/v1")
    d.wait("""document.querySelector('input[aria-label="Chave de API"]').value === ''""")
    d.text('input[aria-label="Chave de API"]', KEY)
    try:
        if vault:
            d.button("Salvar chave")
            d.wait("document.body.innerText.includes('Há uma chave no cofre do sistema')")
            assert d.js("return document.querySelector('input[aria-label=\"Chave de API\"]').value") == ""
            assert d.js("return document.querySelector('.provider-result').innerText.trim() === ''")
            d.wait("!document.querySelector('.item-list').innerText.includes('Sem chave')")
            d.button("Testar conexão")
            provider_result(d, "Conexão e modelo funcionando")
            no_secrets(d)
            pick(d, "Local")
            pick(d, "Fechado")
            d.wait("document.body.innerText.includes('Há uma chave no cofre do sistema')")
        else:
            print("Gravação da chave pulada: execute com um cofre isolado")
    finally:
        if vault and cli("credential", workspace=ws, id="fechado", check=True):
            cli("credential", workspace=ws, id="fechado", delete=True)
    d.key(CTRL, "k")
    d.wait("!!document.querySelector('dialog .palette-search input')")
    d.text("dialog .palette-search input", "Notificações")
    d.click(".palette-list button")
    d.wait("!!document.querySelector('dialog[open][aria-label*=\"Notifica\"]')")
    shown = d.js("return document.querySelector('dialog[open]').innerText")
    assert "Padrão restaurado" in shown or "Chave salva" in shown, shown
    assert KEY not in body(d) and WRONG not in body(d)
    d.key("\ue00c")

    # Small window: the navigation stays reachable and nothing scrolls sideways.
    d.screen(1000, 680)
    d.wait("!!document.querySelector('.settings-nav')")
    assert d.js("return document.documentElement.scrollWidth <= window.innerWidth")
    shot(d, "inc016-providers-1000")
    nav(d, "Arquivo do projeto")
    d.wait('document.activeElement.id === "setting-versioned"')
    shot(d, "inc016-after-1000")
    print("OK busca, restauração por projeto, importação revisada, provedor com chave protegida e teste de conexão")


if __name__ == "__main__":
    server = ThreadingHTTPServer(("127.0.0.1", 0), Provider)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    with tempfile.TemporaryDirectory(prefix="ade-settings-") as tmp, testing(Path(tmp)) as driver:
        exercise(driver, Path(tmp), server.server_address[1])
    server.shutdown()
