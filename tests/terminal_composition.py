"""Press real X11 dead keys in an isolated WebKitGTK display."""

import os
import subprocess
import sys

from desktop import Path, cli, tempfile, testing


def exercise(driver):
    ws = cli("sample")["id"]
    cli("trust", workspace=ws, trusted=True)
    cli(
        "saveState", workspace=ws, key="layout",
        data={"tabs": [{"root": 0, "path": "src/orbita.mjs"}]},
    )
    driver.start()
    driver.wait("document.querySelector('.cm-content')?.innerText.includes('periodoOrbital')")
    subprocess.run(["setxkbmap", "us", "-variant", "intl"], check=True)
    subprocess.run(
        ["xdotool", "search", "--onlyvisible", "--name", "^ADE$", "windowfocus"],
        check=True,
    )
    driver.focus(".cm-content")
    driver.type_keys("// Ação ")
    subprocess.run(["xdotool", "key", "--delay", "90", "dead_acute", "e"], check=True)
    driver.wait("document.querySelector('.cm-content').innerText.startsWith('// Ação é')")
    driver.click('button[title="Abrir terminal"]')
    driver.wait("!!document.querySelector('.xterm-rows')?.innerText.trim()")
    driver.focus(".xterm-helper-textarea")
    # A non-empty buffer catches xterm sending previous text again on compositionend.
    driver.type_keys("printf 'AÇÃO %s' 'v")
    subprocess.run(["xdotool", "key", "--delay", "90", "dead_acute", "a"], check=True)
    driver.type_keys("lida'")
    driver.key("\ue007")
    driver.wait("document.querySelector('.xterm-rows').innerText.includes('AÇÃO válida')")
    print("OK acento com tecla morta no editor e no terminal, sem repetição da entrada")


if __name__ == "__main__":
    if sys.argv[1:] == ["--isolated-display"]:
        with tempfile.TemporaryDirectory(prefix="ade-ime-") as data, testing(Path(data)) as driver:
            exercise(driver)
    else:
        # Never change the keyboard map on the developer's display.
        subprocess.run(
            ["xvfb-run", "-a", "-s", "-screen 0 1600x1000x24",
             sys.executable, "-u", __file__, "--isolated-display"],
            check=True,
            env={**os.environ, "SHELL": "/bin/sh", "PS1": "$ "},
        )
