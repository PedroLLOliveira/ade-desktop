"""Keyboard-only Órbita journey and accessibility checks in the real WebKitGTK window."""

import json

from desktop import Driver
from tutorial_window import exercise_tutorial

TAB, CTRL, SHIFT, ENTER, ESC = "\ue004", "\ue009", "\ue008", "\ue007", "\ue00c"
UP, DOWN = "\ue013", "\ue015"


class KeyboardDriver(Driver):
    def reach(self, target):
        self.wait(f"!!({target})")
        for _ in range(160):
            current = self.js(f"""
                const target = {target};
                const active = document.activeElement;
                if (target === active) return 'target';
                if (active.matches('body, html')) return 'tab';
                const direction = active.compareDocumentPosition(target) & Node.DOCUMENT_POSITION_PRECEDING ? 'back' : 'tab';
                return active.matches('.cm-content, .xterm-helper-textarea') ? 'escape-' + direction : direction;
            """)
            if current == "target":
                return
            if current.startswith("escape-"):
                self.key(ESC)
            self.key(*((SHIFT, TAB) if current.endswith("back") else (TAB,)))
        raise AssertionError(f"Foco inacessível por teclado: {target}; foco atual: " + self.js("return document.activeElement.outerHTML"))

    def focus(self, selector):
        self.reach(f"document.querySelector({json.dumps(selector)})")

    def click(self, selector):
        self.focus(selector)
        checkbox = self.js("return document.activeElement.type === 'checkbox'")
        self.key(" " if checkbox else ENTER)

    def button(self, label):
        self.reach(
            "[...document.querySelectorAll('button')].find(b=>b.offsetWidth && !b.disabled && "
            f"b.textContent.trim()==={json.dumps(label)})"
        )
        self.key(ENTER)

    def text(self, selector, value):
        self.focus(selector)
        control = self.js("return document.activeElement.tagName")
        if control == "SELECT":
            delta = self.js("""
                const s = document.activeElement;
                return [...s.options].findIndex(o=>o.value===arguments[0]) - s.selectedIndex;
            """, value)
            for _ in range(abs(delta)):
                self.key(DOWN if delta > 0 else UP)
            self.wait(f"document.activeElement.value === {json.dumps(value)}")
        else:
            self.key(CTRL, "a")
            self.type_keys(value)


def palette(d, command):
    d.key(CTRL, "k")
    d.wait("document.activeElement.matches('.palette-search input')")
    d.type_keys(command)
    d.wait("!!document.querySelector('.palette-list button')")
    target = (
        "[...document.querySelectorAll('.palette-list button')].find(b => "
        "b.querySelector('span').firstChild.textContent.trim() === " + json.dumps(command) + ")"
    )
    d.reach(target)
    d.key(ENTER)


def view(d, label, selector):
    d.click(f'nav.rail [title="{label}"]')
    d.wait(f"!!document.querySelector({json.dumps(selector)})?.getClientRects().length")
    return d.js("""
        const el = document.querySelector(arguments[0]);
        return {view: arguments[1], width: el.clientWidth, scroll: el.scrollWidth};
    """, selector, label)


def measure(d):
    return d.js("""
        const css = getComputedStyle(document.documentElement);
        const lum = hex => {
          const channels = hex.trim().slice(1).match(/../g).map(x => parseInt(x, 16) / 255)
            .map(x => x <= .04045 ? x / 12.92 : ((x + .055) / 1.055) ** 2.4);
          return channels[0] * .2126 + channels[1] * .7152 + channels[2] * .0722;
        };
        const ratio = (fg, bg) => {
          const values = [fg, bg].map(name => lum(css.getPropertyValue('--' + name))).sort((a,b)=>b-a);
          return Number(((values[0]+.05)/(values[1]+.05)).toFixed(2));
        };
        const pairs = [['text','code'],['muted','surface'],['faint','surface'],['on-accent','mint'],
          ['warn','warning-surface'],['red','danger-surface'],['success','surface'],
          ['blue','surface'],['focus','surface'],['control-border','surface']];
        return Object.fromEntries(pairs.map(pair => [pair.join('/'), ratio(...pair)]));
    """)


def composition(d, key, control=False):
    for composing, code in [(True, 13), (False, 229)]:
        assert d.js("""
            return document.activeElement.dispatchEvent(new KeyboardEvent('keydown', {
                key: arguments[0], ctrlKey: arguments[1], isComposing: arguments[2],
                keyCode: arguments[3], bubbles: true, cancelable: true,
            }))
        """, key, control, composing, code), key


def audit(d):
    # Ctrl+K belongs to the terminal. Escape then Tab moves focus back to the app.
    d.focus(".xterm-helper-textarea")
    assert d.js("return document.activeElement.getAttribute('aria-label') === 'Entrada do terminal'")
    d.key(CTRL, "k")
    assert d.js("return !document.querySelector('dialog') && document.activeElement.matches('.xterm-helper-textarea')")
    d.key(CTRL, "u")  # Discard control characters echoed by a non-readline shell.
    d.type_keys("printf 'AÇÃO %s' 'válida'")
    d.key(ENTER)
    d.wait("document.querySelector('.xterm-rows').innerText.includes('AÇÃO válida')")
    d.key(ESC)
    d.key(TAB)
    assert d.js("return !document.activeElement.matches('.xterm-helper-textarea')")
    # Pressing escape in the editor gives the next Tab to the workbench.
    palette(d, "Voltar ao editor")
    d.focus(".cm-content")
    assert d.js("return document.activeElement.getAttribute('aria-label').includes('orbita.mjs')")
    content = d.js("return document.activeElement.innerText")
    composition(d, "k", True)
    assert d.js("return document.activeElement.innerText") == content
    assert d.js("return !document.querySelector('dialog')")
    d.type_keys("// Ação válida")
    d.wait("document.querySelector('.cm-content').innerText.includes('Ação válida')")
    d.key(CTRL, "z")
    d.wait("!document.querySelector('.cm-content').innerText.includes('Ação válida')")
    d.key(ESC)
    d.key(TAB)
    assert d.js("return !document.activeElement.matches('.cm-content')")

    # Palette focus stays inside the modal and returns to its keyboard opener.
    d.focus(".command-toggle")
    d.key(ENTER)
    d.wait("document.activeElement.matches('.palette-search input')")
    d.wait("!!document.querySelector('.palette-list button')")
    composition(d, "Enter")
    assert d.js("return document.activeElement.matches('.palette-search input')")
    d.focus("dialog header button")
    d.key(SHIFT, TAB)
    assert d.js("return !!document.activeElement.closest('dialog')")
    d.key(ESC)
    d.wait("document.activeElement.matches('.command-toggle')")

    d.screen(1000, 680)
    d.key(CTRL, ",")
    d.wait("!!document.querySelector('.settings-section')")
    palette(d, "Densidade da interface")
    d.text('select[aria-label="Densidade da interface"]', "compact")
    d.wait("document.querySelector('.app').dataset.density === 'compact'")
    compact_height = d.js('return document.querySelector(arguments[0]).offsetHeight', 'select[aria-label="Zoom da interface"]')
    d.text('select[aria-label="Densidade da interface"]', "comfortable")
    comfortable_height = d.js('return document.querySelector(arguments[0]).offsetHeight', 'select[aria-label="Zoom da interface"]')
    assert 24 <= compact_height < comfortable_height
    for _ in range(10):
        d.key(CTRL, "=")
    d.wait("innerWidth <= 510 && document.querySelector('.statusbar').innerText.includes('200%')")
    assert d.js("return document.documentElement.scrollWidth <= innerWidth")
    d.capture("inc018-settings-200-1000")

    reports = []
    for label, selector in [
        ("Explorador", ".sidebar"), ("Buscar no projeto", ".sidebar"), ("Git", ".sidebar"),
        ("Depurar", ".sidebar"), ("Agentes", ".config-edit"), ("Execuções", ".run-view"),
        ("Fluxos", ".main-area > .page:not([hidden]) .page-title"),
        ("Laboratório de IA", ".main-area > .page:not([hidden]) .page-title"),
        ("Revisão", ".diff-view"), ("Configurações", ".settings-main"),
    ]:
        report = view(d, label, selector)
        reports.append(report)
        assert d.js("return document.documentElement.scrollWidth <= innerWidth"), label
        if label == "Fluxos":
            assert report["scroll"] <= report["width"], report
            d.capture("inc018-flows-200-1000")
    d.click('nav.rail [title="Notificações"]')
    d.wait("document.querySelector('dialog')?.innerText.includes('Notificações')")
    d.key(ESC)
    d.wait("document.activeElement.title === 'Notificações'")
    target = d.js("""
        const b = document.activeElement.getBoundingClientRect();
        const rail = document.querySelector('.rail').getBoundingClientRect();
        return [b.width,b.height,b.top >= rail.top && b.bottom <= rail.bottom + 1];
    """)
    assert target[0] >= 24 and target[1] >= 24 and target[2], target
    viewport = d.js("return [innerWidth, innerHeight]")
    rail = d.js("const rail = document.querySelector('.rail'); return [rail.clientHeight, rail.scrollHeight]")

    d.screen(1280, 720)
    d.wait("innerWidth >= 635 && innerWidth <= 645")
    palette(d, "Voltar ao editor")
    d.capture("inc018-editor-200-1280")
    contrast = measure(d)
    assert all(r >= (3 if key.split('/')[0] in {'focus','control-border'} else 4.5) for key, r in contrast.items()), contrast
    d.key(CTRL, "0")
    d.wait("innerWidth >= 1280")
    print(json.dumps({"zoom": 200, "viewport": viewport, "barra": rail, "contraste": contrast, "alvo": target[:2], "densidade": [compact_height, comfortable_height], "telas": reports}, ensure_ascii=False))


if __name__ == "__main__":
    exercise_tutorial(KeyboardDriver, audit)
