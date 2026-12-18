"""Check shared component states and contrast in the Linux Tauri window."""

import json
import math
import re

from desktop import Path, cli, tempfile, testing

TAB = "\ue004"
SHIFT = "\ue008"
ESC = "\ue00c"

FLOW = {
    "id": "aparencia",
    "name": "Validação visual local",
    "version": 1,
    "timeout": 30,
    "steps": [
        {
            "id": "local",
            "name": "Conferir contexto",
            "after": [],
            "condition": "success",
            "approval": False,
            "attempts": 1,
            "task": {"prompt": "Conferir", "root": 42, "mode": "read"},
        }
    ],
}


def luminance(color):
    channels = [float(n) / 255 for n in re.findall(r"[\d.]+", color)]
    assert len(channels) == 3, color
    linear = [n / 12.92 if n <= 0.04045 else ((n + 0.055) / 1.055) ** 2.4 for n in channels]
    return sum(n * weight for n, weight in zip(linear, (0.2126, 0.7152, 0.0722)))


def color_pair(d, selector):
    return d.js(
        """const el = document.querySelector(arguments[0]);
        const s = getComputedStyle(el);
        return {color:s.color, background:s.backgroundColor, border:s.borderTopColor,
                outline:s.outlineColor, outlineStyle:s.outlineStyle, outlineWidth:s.outlineWidth,
                surface:getComputedStyle(el.closest('dialog') || el.closest('.page') || el.parentElement).backgroundColor};
        """,
        selector,
    )


def measure(label, foreground, background, minimum, results):
    light, dark = sorted([luminance(foreground), luminance(background)], reverse=True)
    value = (light + 0.05) / (dark + 0.05)
    results[label] = {"pares": [foreground, background], "contraste": round(value, 2)}
    assert value >= minimum, (label, foreground, background, value, minimum)


def hover(d, selector):
    rect = d.js(
        "const r=document.querySelector(arguments[0]).getBoundingClientRect(); return [r.x+r.width/2, r.y+r.height/2]",
        selector,
    )
    d.request(
        "/actions",
        {
            "actions": [
                {
                    "type": "pointer",
                    "id": "mouse",
                    "parameters": {"pointerType": "mouse"},
                    "actions": [
                        {
                            "type": "pointerMove",
                            "x": math.floor(rect[0]),
                            "y": math.floor(rect[1]),
                            "origin": "viewport",
                            "duration": 50,
                        }
                    ],
                }
            ]
        },
    )


def assert_active(d, selector):
    d.wait(f"document.activeElement.matches({json.dumps(selector)})")


def exercise(d):
    results = {}
    ws = cli("sample")["id"]
    cli("saveState", workspace=ws, key="flows", data=[FLOW])
    d.start()
    d.click('nav [title="Configurações"]')
    sizes = []
    for density, size in [("comfortable", (1280, 720)), ("compact", (1000, 680))]:
        d.screen(*size)
        d.wait("!!document.querySelector(" + json.dumps('select[aria-label="Densidade da interface"]') + ")")
        d.text('select[aria-label="Densidade da interface"]', density)
        d.wait(f'document.querySelector(".app")?.dataset.density === "{density}"')
        box = d.js(
            """const el = document.querySelector('select[aria-label="Densidade da interface"]');
            return [el.getBoundingClientRect().height, parseFloat(getComputedStyle(el).fontSize)]"""
        )
        sizes.append(box)
        assert d.js("return document.querySelector('nav [aria-current=page]').title") == "Configurações"
        d.capture(f"inc009-after-{density}")

        # The palette opens from the keyboard and lets Tab reach the actual commands.
        d.js("document.querySelector('.command-toggle').focus()")
        d.key(" ")
        assert_active(d, "dialog .palette-search input")
        assert d.js(
            "return document.activeElement.getAttribute('aria-label')"
        ) == "Filtrar opções"
        d.key("\ue015")  # ArrowDown keeps focus in the search field.
        assert_active(d, "dialog .palette-search input")
        assert d.js("return document.querySelector('.palette-list button:nth-child(2)').getAttribute('aria-current')") == "true"
        d.key(TAB)
        assert_active(d, "dialog .palette-list button:first-child")
        d.key(SHIFT, TAB)
        assert_active(d, "dialog .palette-search input")
        d.capture(f"inc009-after-dialog-{density}")
        d.key(ESC)
        d.wait("!document.querySelector('dialog[open]')")
        assert_active(d, ".command-toggle")
    assert sizes[0][0] > sizes[1][0] and sizes[0][1] > sizes[1][1], sizes

    checkbox = ".settings-section input[type=checkbox]"
    normal = color_pair(d, checkbox)
    measure("borda checkbox", normal["border"], normal["surface"], 3.0, results)
    d.click(checkbox)
    assert d.js("return document.querySelector(arguments[0]).checked", checkbox)
    checked = color_pair(d, checkbox)
    indicator = d.js(
        "return getComputedStyle(document.querySelector(arguments[0]), '::after').borderBottomColor",
        checkbox,
    )
    measure("marca checkbox", indicator, checked["background"], 3.0, results)
    d.click(checkbox)

    # Preference survives reopening, including for layouts saved before the new key.
    d.wait("!!document.querySelector('.settings-section')")
    assert d.call("workspace", workspace=ws)["layout"]["density"] == "compact"
    d.close()
    d.start()
    d.wait('document.querySelector(".app")?.dataset.density === "compact"')
    d.click('nav [title="Execuções"]')
    d.button("Criar tarefa")

    # Walk through a complete production dialog with the keyboard.
    d.js("Array.from(document.querySelectorAll('button')).find(b => b.offsetWidth && b.textContent.trim() === 'Anexar').focus()")
    d.key(" ")
    d.wait("!!document.querySelector('.sheet-options')")
    d.js("document.querySelector('.sheet-options button:last-child').focus()")
    d.key(" ")
    assert_active(d, "dialog input")
    d.type_keys("README.md")
    d.key(TAB)
    assert_active(d, "dialog footer button:first-child")
    d.key(TAB)
    assert_active(d, "dialog footer button:last-child")
    d.key(TAB)
    assert_active(d, "dialog header button")
    d.key(SHIFT, TAB)
    assert_active(d, "dialog footer button:last-child")
    d.key(" ")
    d.wait("!document.querySelector('dialog[open]')")
    assert d.js("return !!document.querySelector('.attachments [aria-label=\"Remover anexo README.md\"]')")

    d.text('select[aria-label="Modo da tarefa"]', "flow")
    d.button("Executar fluxo")
    d.wait("!!document.querySelector('dialog[open] select')")
    primary = "dialog footer .primary"
    secondary = "dialog footer .button:first-child"
    field = "dialog select"
    for label, selector in [("primário", primary), ("secundário", secondary), ("campo", field)]:
        style = color_pair(d, selector)
        measure(label, style["color"], style["background"], 4.5, results)
        if label != "primário":
            measure(f"borda {label}", style["border"], style["surface"], 3.0, results)
    surface = color_pair(d, field)["surface"]
    muted = d.js(
        "return getComputedStyle(document.querySelector('dialog .select > svg')).color"
    )
    measure("ícone do seletor", muted, color_pair(d, field)["background"], 3.0, results)
    colors = d.js(
        """const el = document.createElement('span'); const dialog = document.querySelector('dialog');
        dialog.append(el); const colors = {};
        for (const variable of ['--text','--muted','--faint','--blue','--success','--warn','--red','--purple','--mint-hover']) {
          el.style.color = 'var(' + variable + ')'; colors[variable] = getComputedStyle(el).color;
        }
        el.remove();
        return colors;"""
    )
    for label, color in colors.items():
        if label != '--mint-hover':
            measure(label, color, surface, 4.5, results)
    # The Footer control is focusable through Tab; verify the painted ring on both fills.
    d.js("document.querySelector('dialog select').focus()")
    for _ in range(5):
        d.key(TAB)
        if d.js("return document.activeElement.matches(arguments[0])", secondary):
            break
    assert_active(d, secondary)
    focused = color_pair(d, secondary)
    assert focused["outlineStyle"] == "solid" and focused["outlineWidth"] == "2px"
    measure("foco secundário", focused["outline"], focused["background"], 3.0, results)
    d.key(TAB)
    assert_active(d, primary)
    focused = color_pair(d, primary)
    measure("foco primário", focused["outline"], focused["background"], 3.0, results)
    hover(d, primary)
    d.wait(f'document.querySelector({json.dumps(primary)}).matches(":hover")')
    d.wait(f"getComputedStyle(document.querySelector({json.dumps(primary)})).backgroundColor === {json.dumps(colors['--mint-hover'])}")
    hovered = color_pair(d, primary)
    measure("hover primário", hovered["color"], hovered["background"], 4.5, results)

    d.text(field, "")
    d.wait(f'document.querySelector({json.dumps(primary)}).disabled')
    d.wait(f"getComputedStyle(document.querySelector({json.dumps(primary)})).backgroundColor === {json.dumps(surface)}")
    disabled = color_pair(d, primary)
    assert disabled["background"] != focused["background"]
    measure("primário desabilitado", disabled["color"], disabled["background"], 4.5, results)
    d.capture("inc009-disabled")
    d.text(field, FLOW["id"])

    # Capture the transient DOM state before the real preview response arrives.
    d.js(
        """const button = document.querySelector(arguments[0]);
        const watcher = new MutationObserver(() => {
          if (button.getAttribute('aria-busy') === 'true') {
            window.previewBusy = {disabled: button.disabled, spinner: !!button.querySelector('.spin')};
            watcher.disconnect();
          }
        });
        watcher.observe(button, {attributes: true, attributeFilter: ['aria-busy']});""",
        primary,
    )
    d.button("Revisar execução")
    d.wait("!!window.previewBusy")
    assert d.js("return window.previewBusy") == {"disabled": True, "spinner": True}
    d.wait("!!document.querySelector('dialog [role=alert].error-block')")
    error = color_pair(d, "dialog .error-block")
    measure("mensagem de erro", error["color"], error["background"], 4.5, results)
    d.capture("inc009-error")
    d.key(ESC)
    d.wait("!document.querySelector('dialog[open]')")
    print(json.dumps({"contrastes": results, "densidades_altura_fonte": sizes, "carregamento": d.js("return window.previewBusy")}, ensure_ascii=False, indent=2))
    print("OK densidades, teclado, foco, hover, desabilitado, carregamento e erro")


if __name__ == "__main__":
    with tempfile.TemporaryDirectory(prefix="ade-inc009-") as tmp, testing(Path(tmp)) as driver:
        exercise(driver)
