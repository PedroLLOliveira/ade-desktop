"""Inspect the AT-SPI tree with Orca running on the same isolated graphical session."""

import os
import shutil
import subprocess
import time
from pathlib import Path

import gi

from accessibility_window import KeyboardDriver, CTRL, ENTER, ESC, SHIFT, TAB
from desktop import tempfile, testing
from tutorial_window import next_step

gi.require_version("Atspi", "2.0")
from gi.repository import Atspi, GLib


def descendants(node, depth=0):
    if depth > 28:
        return
    yield node
    for index in range(node.get_child_count()):
        child = node.get_child_at_index(index)
        if child is not None:
            yield from descendants(child, depth + 1)


def focused_named(expected):
    for app in descendants(Atspi.get_desktop(0)):
        try:
            if expected in (app.get_name() or "") and app.get_state_set().contains(Atspi.StateType.FOCUSED):
                return app.get_role_name(), app.get_name()
        except GLib.Error:
            continue
    return None


def prove_focus(name):
    for _ in range(15):
        if item := focused_named(name):
            print("AT-SPI:", *item)
            # AT-SPI focus precedes Orca processing the corresponding announcement.
            # Keep the control mounted until the reader has handled the focus event.
            time.sleep(3)
            return
        time.sleep(0.15)
    raise AssertionError(f"Foco ausente na árvore AT-SPI: {name}")


def exercise(d):
    d.start()
    d.screen(1280, 720)
    d.wait("!!document.querySelector('.example-link')")
    if shutil.which("xdotool") and os.environ.get("XDG_SESSION_TYPE") == "x11":
        subprocess.run(["xdotool", "search", "--onlyvisible", "--name", "^ADE$", "windowfocus"], check=True)
    time.sleep(2)
    d.key(TAB)
    d.wait("document.activeElement.matches('.skip-content')")
    prove_focus("Ir para o conteúdo principal")
    d.key(ENTER)
    d.wait("document.activeElement.id === 'conteudo-principal'")
    d.focus(".example-link")
    prove_focus("Experimentar o ADE sem chave")
    d.key(ENTER)
    d.wait("!!document.querySelector('.orbita-guide')")
    next_step(d, "Executar uma tarefa local")
    d.key(CTRL, ",")
    d.focus('input[aria-label="Buscar configurações"]')
    prove_focus("Buscar configurações")
    d.type_keys("quebra de linha")
    d.wait("document.querySelector('.setting-results')?.innerText.includes('Quebrar linhas longas')")
    d.key(ESC)
    d.wait("document.querySelector('input[aria-label=\"Buscar configurações\"]').value === ''")
    d.focus(".command-toggle")
    d.key(ENTER)
    d.wait("document.activeElement.matches('.palette-search input')")
    time.sleep(2)
    d.focus("dialog header button")
    d.key(TAB)
    prove_focus("Filtrar opções")
    d.key(ESC)
    d.wait("document.activeElement.matches('.command-toggle')")
    time.sleep(0.5)
    d.key(SHIFT, TAB)
    d.key(TAB)
    prove_focus("Buscar arquivos e comandos")
    time.sleep(0.4)


if __name__ == "__main__":
    log = Path(os.environ["ADE_ORCA_LOG"])
    with tempfile.TemporaryDirectory(prefix="ade-reader-") as data, testing(Path(data), KeyboardDriver) as driver:
        exercise(driver)
    speeches = [line for line in log.read_text(errors="replace").splitlines() if "SPEECH DISPATCHER: Speaking" in line]
    for expected in ("Ir para o", "Experimentar", "Buscar configura", "Filtrar opções"):
        assert any(expected in line for line in speeches), (expected, speeches[-25:])
    print("Orca: foco e pedidos de fala confirmados no log da sessão")
