"""Verify INC-013 review redesign: file list, reviewed state, inline comments,
range selection, unified & side-by-side diff, hunk accept/reject, round comparison,
latest-round filter, deleted file cancel, dirty buffer apply, discard, keyboard & resize."""

from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from threading import Thread

from desktop import Path, cli, json, tempfile, testing
from models import provider


def option(d, scope, label):
    d.click(f'button[aria-label="Mais opções {scope}"]')
    d.wait("!!document.querySelector('.review-options:popover-open')")
    d.button(label)
    d.wait("!document.querySelector('.review-options:popover-open')")


def exercise(d, server):
    sample = cli("sample")
    ws = sample["id"]
    root = Path(sample["roots"][0])
    # Create a 2-hunk file and a file to be deleted in round 2
    two_hunk = root / "src/modulos.txt"
    original_two_hunk = "".join(f"linha {i}\n" for i in range(1, 21)).replace("linha 10", "FORA_DO_DIFF")
    two_hunk.write_text(original_two_hunk)
    obsolete = root / "src/obsoleto.txt"
    original_obsolete = "conteudo antigo\nremover depois\n"
    obsolete.write_text(original_obsolete)
    cli("trust", workspace=ws, trusted=True)

    cfg = cli("workspace", workspace=ws)["config"]
    cfg["providers"] = [{**provider(server), "models": ["revisor-independente"]}]
    cfg["adapters"] = [
        {
            "id": "round1",
            "name": "Rodada 1",
            "kind": "cli",
            "command": [
                "node",
                "-e",
                """
                const fs = require('node:fs');
                let txt = fs.readFileSync('src/modulos.txt', 'utf8');
                txt = txt.replace('linha 1\\n', 'LINHA_1_R1\\n');
                txt = txt.replace('linha 20\\n', 'LINHA_20_R1\\n');
                fs.writeFileSync('src/modulos.txt', txt);
                fs.appendFileSync('README.md', '\\n<!-- rod1 -->\\n');
                console.log('Rodada 1 concluida');
                """,
            ],
        },
        {
            "id": "round2",
            "name": "Rodada 2",
            "kind": "cli",
            "command": [
                "node",
                "-e",
                """
                const fs = require('node:fs');
                let txt = fs.readFileSync('src/modulos.txt', 'utf8');
                txt = txt.replace('LINHA_20_R1\\n', 'LINHA_20_R2\\n');
                fs.writeFileSync('src/modulos.txt', txt);
                fs.unlinkSync('src/obsoleto.txt');
                console.log('Rodada 2 concluida');
                """,
            ],
        },
    ]
    cli("saveConfig", workspace=ws, config=cfg)

    # Round 1
    r1 = cli("start", workspace=ws, runtime="round1", mode="isolated", prompt="Primeira rodada")["run"]
    assert r1["status"] == "completed"
    check1 = cli("proposalCheck", workspace=ws, id=r1["id"])
    assert check1["available"]

    # Round 2 continuing from round 1
    r2 = cli(
        "start",
        workspace=ws,
        runtime="round2",
        mode="isolated",
        prompt="Segunda rodada",
        proposalFrom=r1["id"],
        proposalVersion=check1["version"],
    )["run"]
    assert r2["status"] == "completed"

    cli(
        "saveState",
        workspace=ws,
        key="layout",
        data={
            "selection": r2["id"],
            "page": "review",
            "fontSize": 17,
            "tabs": [{"root": 0, "path": "README.md"}],
        },
    )

    d.start()
    d.screen(1280, 720)
    d.wait("!!document.querySelector('.change-list button') && !!document.querySelector('.diff-scroll .diff-row')")
    assert d.js("return getComputedStyle(document.querySelector('.diff-row code')).fontSize") == "17px"
    assert "Comentar arquivo" not in d.js("return document.querySelector('.diff-tools').innerText")
    assert "Descartar proposta" not in d.js("return document.querySelector('.page-title').innerText")
    trigger = 'button[aria-label="Mais opções do arquivo"]'
    d.focus(trigger)
    d.key("\ue007")
    d.wait("!!document.querySelector('.review-options:popover-open')")
    d.key("\ue004")
    d.wait("!!document.activeElement.closest('.review-options:popover-open')")
    d.key("\ue00c")
    d.wait("!document.querySelector('.review-options:popover-open')")
    assert d.js("return document.activeElement.matches(arguments[0])", trigger)

    # 1. File list shows 3 files (README.md, src/modulos.txt, src/obsoleto.txt) and reviewed count 0/3
    assert d.js("return document.querySelectorAll('.change-list > button:not(.button)').length") == 3
    assert "0/3 revisado(s)" in d.js("return document.querySelector('.change-list').innerText")

    # 2. Filter latest round ("Última rodada"): only src/modulos.txt and src/obsoleto.txt changed in round 2
    d.button("Última rodada (2)")
    d.wait("document.querySelectorAll('.change-list > button:not(.button)').length === 2")
    assert "README.md" not in d.js("return document.querySelector('.change-list').innerText")
    d.button("Última rodada (2)")
    d.wait("document.querySelectorAll('.change-list > button:not(.button)').length === 3")

    # 3. Select src/modulos.txt, verify +2 -2 stats and 2 hunks
    d.js("Array.from(document.querySelectorAll('.change-list > button')).find(b => b.innerText.includes('src/modulos.txt')).click()")
    d.wait("document.querySelector('.diff-tools b')?.textContent === 'src/modulos.txt'")
    d.wait("document.querySelectorAll('.hunk-head').length === 2")
    assert "+2" in d.js("return document.querySelector('.diff-stats').innerText")
    assert "−2" in d.js("return document.querySelector('.diff-stats').innerText")

    # 4. Mark file as reviewed and verify state in file list
    d.button("Marcar como revisado")
    d.wait("document.querySelector('.change-list')?.innerText.includes('1/3 revisado(s)')")
    assert d.js("return !!document.querySelector('.file-review-state.reviewed')")
    d.close()
    d.start()
    d.screen(1280, 720)
    d.wait("document.querySelector('.change-list')?.innerText.includes('1/3 revisado(s)')")
    d.js("Array.from(document.querySelectorAll('.change-list > button')).find(b => b.innerText.includes('src/modulos.txt')).click()")
    d.wait("!!document.querySelector('.diff-line-btn[data-side=new][data-line=\"1\"]')")

    # 5. Range selection (lines 1 to 2 on new side) and inline comment directly next to lines
    d.js("document.querySelector('.diff-line-btn[data-side=new][data-line=\"1\"]').focus()")
    d.key("\ue008", "\ue015")
    d.wait("document.querySelector('.review-inline-form')?.innerText.includes('L1–L2')")
    d.button("Cancelar")
    first, last = d.js("""
        return [1, 2].map(line => {
          const rect = document.querySelector(`.diff-line-btn[data-side=new][data-line="${line}"]`).getBoundingClientRect();
          return { x: Math.round(rect.x + rect.width / 2), y: Math.round(rect.y + rect.height / 2) };
        });
    """)
    d.request("/actions", {"actions": [{"type": "pointer", "id": "range-mouse", "actions": [
        {"type": "pointerMove", "origin": "viewport", **first},
        {"type": "pointerDown", "button": 0},
        {"type": "pointerMove", "duration": 100, "origin": "viewport", **last},
    ]}]})
    d.wait("document.querySelectorAll('.selected-range').length === 2")
    assert d.js("return !document.querySelector('.range-bar, .review-inline-form')")
    assert d.js("""
        return Math.round(document.querySelector('.diff-line-btn[data-side=new][data-line="2"]')
          .getBoundingClientRect().top + document.querySelector('.diff-line-btn[data-side=new][data-line="2"]')
          .getBoundingClientRect().height / 2)
    """) == last["y"]
    d.request("/actions", {"actions": [{"type": "pointer", "id": "range-mouse", "actions": [
        {"type": "pointerMove", "duration": 100, "origin": "viewport", "x": 100, "y": last["y"]},
        {"type": "pointerUp", "button": 0},
    ]}]})
    d.wait("document.querySelector('.review-inline-form')?.innerText.includes('L1–L2')")
    d.wait("""(() => {
          const form = document.querySelector('.review-inline-form');
          const area = form?.closest('.diff-scroll')?.getBoundingClientRect();
          const controls = form?.querySelector('button[type=submit]')?.getBoundingClientRect();
          return area && controls && controls.bottom <= area.bottom;
        })()
    """)
    d.button("Cancelar")
    d.click('.diff-line-btn[data-side="new"][data-line="1"]')
    d.wait("!!document.querySelector('.range-bar')")
    d.js("""
        document.querySelector('.diff-line-btn[data-side="new"][data-line="2"]')
          .dispatchEvent(new MouseEvent('click', {bubbles: true, shiftKey: true}));
    """)
    d.wait("document.querySelector('.review-inline-form')?.innerText.includes('L1–L2')")
    quick_comment = '.diff-scroll button[title^="Comentar "]'
    assert not d.js(f"return !!document.querySelector({json.dumps(quick_comment)})")
    option(d, "do arquivo", "Lado a lado")
    d.wait("!!document.querySelector('.diff-split-row')")
    assert d.js("return getComputedStyle(document.querySelector('.diff-split-row code')).fontSize") == "17px"
    assert not d.js(f"return !!document.querySelector({json.dumps(quick_comment)})")
    assert d.js("return document.querySelectorAll('.review-inline-form').length === 1")
    option(d, "da proposta", "Focar no diff")
    d.capture("inc020-review-comentario-inline")
    option(d, "da proposta", "Restaurar painéis")
    assert not d.js("return !!document.querySelector('dialog[open]')")
    d.wait("!!document.querySelector('.review-inline-form textarea')")
    assert d.js("""
        const select = document.querySelector('.review-inline-form select[aria-label="Destino do comentário"]');
        return [select.value, ...Array.from(select.options, option => option.text)];
    """) == ["batch", "Enviar à IA", "Só para mim"]
    d.text(".review-inline-form textarea", "Verificar nome da constante")
    d.js("Array.from(document.querySelectorAll('.change-list > button')).find(b => b.innerText.includes('README.md')).click()")
    d.wait("!!Array.from(document.querySelectorAll('.review-adjust-bar button')).find(b => b.innerText === 'Descartar rascunho')")
    d.js("Array.from(document.querySelectorAll('.change-list > button')).find(b => b.innerText.includes('src/modulos.txt')).click()")
    d.wait("document.querySelector('.review-inline-form textarea')?.value === 'Verificar nome da constante'")
    assert not d.js(f"return !!document.querySelector({json.dumps(quick_comment)})")
    d.button("Guardar comentário")
    assert len(server.requests) == 0
    d.wait("!!document.querySelector('.inline-comment-row .comment-card')")
    (comment,) = d.call("reviewComments", id=r2["id"])
    assert (comment["scope"], comment["line"], comment["endLine"]) == ("range", 1, 2)
    assert d.js(f"return !!document.querySelector({json.dumps(quick_comment)})")
    assert "Verificar nome da constante" in d.js(
        "return document.querySelector('.inline-comment-row').innerText"
    )
    option(d, "do arquivo", "Unificada")
    d.wait("!!document.querySelector('.diff-row') && !!document.querySelector('.inline-comment-row .comment-card')")
    d.capture("inc013-unified-inline")

    # Independent review sees exactly the prepared diff, with no comment or full-file content.
    option(d, "da proposta", "Focar no diff")
    option(d, "do arquivo", "Revisar diff com IA")
    d.text('select[aria-label="Modelo da revisão"]', "revisor-independente")
    d.button("Conferir envio")
    d.wait("!!document.querySelector('dialog .review-diff-output')")
    prepared = d.js("return document.querySelector('dialog .review-diff-output').textContent")
    assert "LINHA_1_R1" in prepared and "LINHA_20_R2" in prepared
    assert "FORA_DO_DIFF" not in prepared and "Verificar nome da constante" not in prepared
    assert len(server.requests) == 0
    try:
        d.call("reviewDiff", id=r2["id"], provider="test", model="revisor-independente",
               paths=["src/modulos.txt"], token="preview-obsoleta")
        raise AssertionError("A revisão aceitou uma prévia inválida")
    except RuntimeError as exc:
        assert "nova prévia" in str(exc)
    assert len(server.requests) == 0
    d.capture("inc020-review-diff-previa")
    d.button("Enviar diff para revisão")
    d.wait("document.querySelector('dialog .review-diff-output')?.innerText.includes('Achado do revisor')")
    (request,) = server.requests
    assert set(request) == {"model", "stream", "messages"}
    assert request["model"] == "revisor-independente" and request["stream"] is False
    system, user = request["messages"]
    assert system["role"] == "system" and user == {"role": "user", "content": prepared}
    d.capture("inc020-review-diff-resultado")
    d.button("Fechar")
    option(d, "da proposta", "Restaurar painéis")
    assert two_hunk.read_text() == original_two_hunk

    # 6. Switch to side-by-side ("Lado a lado") and verify inline comment remains visible
    option(d, "do arquivo", "Lado a lado")
    d.wait("!!document.querySelector('.diff-split-row') && !!document.querySelector('.inline-comment-row .comment-card')")
    d.capture("inc013-split-1280")

    # 7. Reply, edit, and resolve the inline comment
    d.js("document.querySelector('.inline-comment-row .comment-actions button').click()")
    d.wait("!!document.querySelector('dialog[open] textarea')")
    d.text("dialog[open] textarea", "Confirmado")
    d.button("Confirmar")
    d.wait("document.querySelector('.inline-comment-row')?.innerText.includes('Confirmado')")
    d.js("Array.from(document.querySelectorAll('.inline-comment-row .comment-actions button')).find(b => b.textContent.includes('Resolver')).click()")
    d.wait("document.querySelector('.inline-comment-row .comment-card')?.dataset.resolution === 'resolved'")

    # 8. Switch back to Unified and compare with previous attempt (round 1)
    option(d, "do arquivo", "Unificada")
    d.wait("!!document.querySelector('.diff-scroll .diff-row')")
    d.js(f"""
        const sel = document.querySelector('select[aria-label="Comparar com"]');
        sel.value = {r1['id']!r};
        sel.dispatchEvent(new Event('change', {{ bubbles: true }}));
    """)
    d.wait("document.querySelector('.review-compare-bar')?.innerText.includes('somente leitura')")
    d.wait("document.querySelector('.diff-scroll')?.innerText.includes('LINHA_20_R2')")
    d.capture("inc013-compare-rounds")
    d.button("Voltar à base original")
    d.wait("!document.querySelector('.review-compare-bar')?.innerText.includes('somente leitura')")

    # 9. Reject hunk 2, keep only hunk 1, apply and verify disk file has ONLY hunk 1
    d.wait("document.querySelectorAll('.hunk-head').length === 2")
    d.js("document.querySelectorAll('.hunk-head button')[1].click()")
    d.wait("document.querySelector('.diff-tools .primary')?.innerText.includes('Revisar aplicação (1)')")
    d.click(".diff-tools .primary")
    d.wait("!!document.querySelector('dialog[open] .versions')")
    d.button("Aprovar e gravar")
    d.wait("!document.querySelector('dialog[open]')")
    disk_two_hunk = two_hunk.read_text()
    assert disk_two_hunk.startswith("LINHA_1_R1\n")
    assert disk_two_hunk.endswith("\nlinha 20\n")

    # 10. Deleted file review + cancel with Escape leaves original untouched
    d.js("Array.from(document.querySelectorAll('.change-list > button')).find(b => b.innerText.includes('src/obsoleto.txt')).click()")
    d.wait("document.querySelector('.diff-tools')?.innerText.includes('Excluído')")
    d.click(".diff-tools .primary")
    d.wait("!!document.querySelector('dialog[open]') && document.querySelector('dialog[open]').innerText.includes('Confirmar exclusão')")
    d.key("\ue00c")
    d.wait("!document.querySelector('dialog[open]')")
    assert obsolete.exists() and obsolete.read_text() == original_obsolete

    # 11. Dirty editor buffer -> apply incorporates into buffer without modifying disk
    d.click(".file-tab:not(.review-tab)")
    d.wait("!!document.querySelector('.cm-content')")
    d.click(".cm-content")
    d.key("X")
    d.wait("!!document.querySelector('.file-tab .dirty')")
    readme_disk_before = (root / "README.md").read_text()
    d.click('nav [title="Revisão"]')
    d.wait("!!document.querySelector('.change-list > button:not(.button)')")
    d.js("Array.from(document.querySelectorAll('.change-list > button:not(.button)')).find(b => b.innerText.includes('README.md')).click()")
    d.wait("document.querySelector('.diff-tools b')?.textContent === 'README.md'")
    d.click(".diff-tools .primary")
    d.wait("!!document.querySelector('dialog[open]') && document.querySelector('dialog[open]').innerText.includes('Incorporar ao editor')")
    d.button("Incorporar ao editor")
    d.wait("!document.querySelector('dialog[open]')")
    assert (root / "README.md").read_text() == readme_disk_before

    # 12. Resize to 1000x680 and capture compact review layout
    d.click('nav [title="Revisão"]')
    d.wait("!!document.querySelector('.change-list > button:not(.button)')")
    d.screen(1000, 680)
    d.wait("document.querySelector('.diff-tools .primary').getBoundingClientRect().width > 0")
    d.capture("inc013-after-1000")
    target = d.js("""
        const rect = document.querySelector(arguments[0]).getBoundingClientRect();
        return {x: Math.round(rect.x + rect.width / 2), y: Math.round(rect.y + rect.height / 2)};
    """, trigger)
    d.request("/actions", {"actions": [{"type": "pointer", "id": "options-mouse", "actions": [
        {"type": "pointerMove", "origin": "viewport", **target},
        {"type": "pointerDown", "button": 0},
        {"type": "pointerUp", "button": 0},
    ]}]})
    d.wait("!!document.querySelector('.review-options:popover-open')")
    panel = d.js("return document.querySelector('.review-options:popover-open').getBoundingClientRect().toJSON()")
    assert 0 <= panel["left"] < panel["right"] <= 1000
    assert 0 <= panel["top"] < panel["bottom"] <= 680
    d.capture("inc020-review-mais-opcoes")
    heading = d.js("""
        const rect = document.querySelector('.page-title h1').getBoundingClientRect();
        return {x: Math.round(rect.x + rect.width / 2), y: Math.round(rect.y + rect.height / 2)};
    """)
    d.request("/actions", {"actions": [{"type": "pointer", "id": "options-mouse", "actions": [
        {"type": "pointerMove", "origin": "viewport", **heading},
        {"type": "pointerDown", "button": 0},
        {"type": "pointerUp", "button": 0},
    ]}]})
    d.wait("!document.querySelector('.review-options:popover-open')")
    option(d, "da proposta", "Integrar propostas")
    d.wait("document.querySelector('dialog[open]')?.innerText.includes('Revisão integrada')")
    d.key("\ue00c")
    d.wait("!document.querySelector('dialog[open]')")

    # 13. Explicit discard: cancel keeps proposal, confirm discards isolated copy without touching originals
    option(d, "da proposta", "Descartar proposta")
    d.wait("!!document.querySelector('dialog[open]') && document.querySelector('dialog[open]').innerText.includes('Confirmar descarte')")
    d.key("\ue00c")
    d.wait("!document.querySelector('dialog[open]')")
    assert d.call("proposalCheck", workspace=ws, id=r2["id"])["available"]
    option(d, "da proposta", "Descartar proposta")
    d.wait("!!document.querySelector('dialog[open]')")
    d.button("Confirmar descarte")
    d.wait("!document.querySelector('dialog[open]')")
    assert not d.call("proposalCheck", workspace=ws, id=r2["id"])["available"]
    assert obsolete.exists() and obsolete.read_text() == original_obsolete
    print("OK revisão completa: arquivos, revisado, inline, intervalo, lado a lado, rodadas, trecho parcial, exclusão, buffer sujo e descarte")


class ReviewProvider(BaseHTTPRequestHandler):
    def log_message(self, *_):
        pass

    def do_POST(self):
        assert self.path == "/v1/chat/completions"
        payload = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        self.server.requests.append(payload)
        response = json.dumps({
            "choices": [{"message": {"content": "Achado do revisor: conferir o último trecho."}, "finish_reason": "stop"}]
        }).encode()
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(response)))
        self.end_headers()
        self.wfile.write(response)


if __name__ == "__main__":
    with ThreadingHTTPServer(("127.0.0.1", 0), ReviewProvider) as server:
        server.requests = []
        thread = Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            with (
                tempfile.TemporaryDirectory(prefix="ade-inc013-") as tmp,
                testing(Path(tmp)) as driver,
            ):
                exercise(driver, server)
        finally:
            server.shutdown()
            thread.join()
