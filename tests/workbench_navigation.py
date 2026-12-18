"""INC-010 verification against the Linux desktop with two temporary projects."""

import json
import time

from desktop import Path, cli, tempfile, testing

CTRL, ALT = "\ue009", "\ue00a"
ROOT_FILE = "navegacao-inc010.txt"


def state(d, ws):
    return d.call("workspace", workspace=ws)["layout"] or {}


def palette(d, text):
    d.key(CTRL, "k")
    d.wait("!!document.querySelector('dialog .palette-search input')")
    d.text("dialog .palette-search input", text)


def escape(d):
    d.key("\ue00c")
    d.wait("!document.querySelector('dialog[open]')")


def visible(d, selector):
    d.wait(f"!!document.querySelector({json.dumps(selector)})?.offsetWidth")


def press_focused(d, selector, *keys):
    d.js("document.querySelector(arguments[0]).focus()", selector)
    d.key(*keys)


def exercise(d, temp):
    other = temp / "outro-projeto"
    other.mkdir()
    (other / "outro.txt").write_text("outro projeto")
    other_ws = cli("open", roots=[str(other)], name="Outro projeto")["id"]
    sample = cli("sample")
    ws = sample["id"]
    root = Path(sample["roots"][0])
    (root / ROOT_FILE).write_text("".join(f"Linha independente {i:03}\n" for i in range(1, 251)))
    cli("trust", workspace=ws, trusted=True)
    cfg = cli("workspace", workspace=ws)["config"]
    cfg["adapters"].append({
        "id": "nav-local", "name": "Revisão local", "kind": "cli",
        "command": ["sh", "-c", "echo 'alteração local' > proposta-inc010.txt"],
    })
    cli("saveConfig", workspace=ws, config=cfg)
    cli("start", workspace=ws, runtime="nav-local", mode="isolated", prompt="Revisão de navegação")

    d.start()
    d.screen(1280, 720)
    visible(d, ".workbench .editor")
    d.js("document.querySelector('.command-toggle').focus()")
    palette(d, ROOT_FILE)
    d.wait(f'document.querySelector(".palette-list button")?.textContent.includes("{ROOT_FILE}")')
    d.click(".palette-list button")
    visible(d, ".cm-editor")
    d.key(CTRL, "g")
    d.wait("!!document.querySelector('dialog input')")
    d.text("dialog input", "160:4")
    d.button("Confirmar")
    d.wait("document.querySelector('.statusbar')?.innerText.includes('Ln 160, Col 4')")
    scroll = d.js("return document.querySelector('.cm-scroller').scrollTop")
    assert scroll > 1000

    # Cycle through a review tab and Settings while retaining the live editor view.
    d.click('nav [title="Revisão"]')
    visible(d, ".review-tab.selected")
    d.wait("document.body.innerText.includes('proposta-inc010.txt')")
    for w, h in [(1280, 720), (1000, 680)]:
        d.screen(w, h)
        d.wait("""(() => {
          const tools = document.querySelector('.diff-tools');
          if (!tools) return false;
          const bounds = tools.getBoundingClientRect();
          return [...tools.querySelectorAll('button')].every(button =>
            button.getBoundingClientRect().right <= bounds.right);
        })()""")
        d.capture(f"inc010-review-{w}")
    d.screen(1280, 720)
    assert "Ln 160" not in d.js("return document.querySelector('.statusbar').innerText")
    d.key(CTRL, ",")
    visible(d, ".settings-section")
    assert "Ln 160" not in d.js("return document.querySelector('.statusbar').innerText")
    d.key("\ue00c")
    visible(d, ".review-tab.selected")
    d.key(ALT, "\ue012")
    visible(d, ".cm-editor")
    d.wait("document.activeElement.matches('.cm-content')")
    assert d.js("return document.querySelector('.statusbar').innerText").find("Ln 160, Col 4") >= 0
    assert abs(d.js("return document.querySelector('.cm-scroller').scrollTop") - scroll) <= 2
    d.key(ALT, "\ue014")
    visible(d, ".review-tab.selected")
    d.click(f'.file-tab[title="{ROOT_FILE}"]')
    visible(d, ".cm-editor")
    d.key(CTRL, "\ue004")
    visible(d, ".review-tab.selected")
    d.key(CTRL, "\ue004")
    visible(d, ".cm-editor")

    # Search for an option by name across commands, files and settings.
    palette(d, "densidade da interface")
    d.wait("document.querySelector('.palette-list button')?.textContent.includes('Densidade da interface')")
    d.click(".palette-list button")
    d.wait('document.activeElement.id === "setting-appearance"')
    d.button("Voltar ao editor")
    visible(d, ".cm-editor")
    d.click('[title="Histórico e arquivos recentes"]')
    d.wait("document.querySelector('dialog .palette-list')?.innerText.includes('navegacao-inc010.txt')")
    escape(d)

    press_focused(d, f'.file-tab[title="{ROOT_FILE}"]', "\ue008", "\ue03a")
    d.button("Abrir na outra divisão")
    d.wait("document.querySelectorAll('.cm-editor').length === 2")
    d.click('.editor-pane:first-child [title="Fechar divisão"]')
    visible(d, ".cm-editor")

    # Keyboard resizer and temporary panel maximization retain the configured width.
    side = '[role="separator"][aria-label="Largura da barra lateral"]'
    width = d.js("return document.querySelector('.sidebar').offsetWidth")
    press_focused(d, side, "\ue014")
    d.wait(f"document.querySelector('.sidebar').offsetWidth === {width + 8}")
    for panel, name in [("sidebar", "barra lateral"), ("assistant", "agente"), ("editor", "editor")]:
        d.click(f'[title="Maximizar {name}"]')
        d.wait(f'document.querySelector(".workbench").dataset.maximized === "{panel}"')
        d.click(f'[title="Restaurar {name}"]')
        d.wait("!document.querySelector('.workbench').dataset.maximized")
    assert d.js("return document.querySelector('.sidebar').offsetWidth") == width + 8
    d.click('[title="Painel inferior"]')
    visible(d, ".bottom")
    d.click('[title="Maximizar painel inferior"]')
    d.wait('document.querySelector(".workbench").dataset.maximized === "bottom"')
    assert not d.js("return document.querySelector('.cm-editor').offsetWidth")
    d.click('[title="Restaurar painel inferior"]')
    visible(d, ".cm-editor")

    d.screen(1000, 680)
    visible(d, ".sidebar")
    assert not d.js("return document.querySelector('.assistant').offsetWidth")
    d.click('[title="Painel do agente"]')
    visible(d, ".assistant")
    assert not d.js("return document.querySelector('.sidebar').offsetWidth")
    visible(d, ".cm-editor")
    d.capture("inc010-after-1000")
    for w, h in [(1280, 720), (1600, 1000)]:
        d.screen(w, h)
        visible(d, ".assistant")
        visible(d, ".sidebar")
        assert d.js("return document.querySelector('.center').offsetWidth") >= 500
        assert d.js("return document.documentElement.scrollWidth === innerWidth")
        d.capture(f"inc010-after-{w}")

    d.key(CTRL, "=")
    d.wait("document.querySelector('.statusbar')?.innerText.includes('110%') && innerWidth < 1600")
    d.capture("inc010-zoom-110")
    d.key(CTRL, "0")
    d.wait("innerWidth === 1600")

    d.click('nav [title="Atalhos de teclado"]')
    d.click('[title="Editar atalho de Alternar quebra de linha"]')
    d.key(CTRL, "s")
    d.wait('document.querySelector("dialog [role=alert]")?.innerText.includes("já está atribuída")')
    d.capture("inc010-shortcut-collision")
    d.key(CTRL, ALT, "j")
    d.wait("!document.querySelector('dialog .shortcut-edit')")
    escape(d)
    wrap = d.js("return !!document.querySelector('.cm-lineWrapping')")
    d.key(CTRL, ALT, "j")
    d.wait(f"!!document.querySelector('.cm-lineWrapping') === {json.dumps(not wrap)}")
    d.key(ALT, "z")
    assert d.js("return !!document.querySelector('.cm-lineWrapping')") is not wrap

    palette(d, "Reabrir aba fechada")
    d.click("dialog .palette-list button")
    d.click('nav [title="Notificações"]')
    d.wait('document.querySelector("dialog")?.innerText.includes("Nenhuma aba fechada")')
    escape(d)

    # Reload the same saved workspace, then open a separate project.
    d.wait("document.querySelector('.statusbar')?.innerText.includes('Ln 160, Col 4')")
    saved_scroll = d.js("return document.querySelector('.cm-scroller').scrollTop")
    deadline = time.monotonic() + 5
    while state(d, ws).get("shortcuts", {}).get("Alt Z") != "Ctrl Alt J":
        assert time.monotonic() < deadline
        time.sleep(0.05)
    assert state(d, ws)["sideWidth"] == width + 8
    d.close()
    d.start()
    d.screen(1600, 1000)
    visible(d, f'.file-tab.selected[title="{ROOT_FILE}"]')
    visible(d, ".review-tab")
    visible(d, ".bottom")
    visible(d, ".assistant")
    visible(d, ".sidebar")
    d.wait("document.querySelector('.statusbar')?.innerText.includes('Ln 160, Col 4')")
    d.wait(f"Math.abs(document.querySelector('.cm-scroller').scrollTop - {saved_scroll}) < 3")
    assert d.js("return document.querySelector('.sidebar').offsetWidth") == width + 8
    assert state(d, ws)["navBack"]
    d.click('.titlebar [title="Voltar"]')
    d.click('.titlebar [title="Avançar"]')
    visible(d, f'.file-tab.selected[title="{ROOT_FILE}"]')
    d.wait("document.querySelector('.statusbar')?.innerText.includes('Ln 160, Col 4')")

    d.click(".workspace-switch")
    d.wait('document.querySelector("dialog .palette-list")?.innerText.includes("Outro projeto")')
    d.js(
        "Array.from(document.querySelectorAll('dialog .palette-list button')).find(b => b.textContent.startsWith('Outro projeto')).click()"
    )
    d.wait("document.querySelector('.workspace-switch')?.innerText.trim() === 'Outro projeto'")
    assert state(d, other_ws).get("shortcuts") is None
    assert not d.js(f"return document.querySelector('.tabs').innerText.includes('{ROOT_FILE}')")
    d.click(".workspace-switch")
    d.wait('document.querySelector("dialog .palette-list")?.innerText.includes("Órbita")')
    d.js("Array.from(document.querySelectorAll('dialog .palette-list button')).find(b => b.textContent.startsWith('Órbita')).click()")
    visible(d, f'.file-tab.selected[title="{ROOT_FILE}"]')
    d.wait("document.querySelector('.statusbar')?.innerText.includes('Ln 160, Col 4')")
    assert state(d, ws)["shortcuts"]["Alt Z"] == "Ctrl Alt J"
    print("OK três tamanhos, painéis e zoom, revisão em aba, histórico, cursor e rolagem, atalhos e projetos isolados")


if __name__ == "__main__":
    with tempfile.TemporaryDirectory(prefix="ade-inc010-") as temp, testing(Path(temp)) as driver:
        exercise(driver, Path(temp))
