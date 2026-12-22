"""Check opt-in update controls without network. --online reads the public release catalog."""

import sys

from desktop import Path, cli, tempfile, testing

CONTROL = 'button[title="Versão e atualizações"]'
CHANNEL = 'dialog select[aria-label="Canal de atualização"]'


def exercise(d, online):
    d.start()
    d.wait("!!document.querySelector('.welcome-inner')")
    d.screen(1000, 680)
    d.click(CONTROL)
    d.wait("!!document.querySelector('dialog select')")
    version = cli("bootstrap")["version"]
    assert version in d.js("return document.querySelector('dialog').innerText")
    assert not d.js("return !!document.querySelector('dialog [role=status]')")
    d.text(CHANNEL, "managed")
    d.wait("document.querySelector('dialog [role=status]')?.innerText.includes('gerenciador de pacotes')")
    assert not d.js("return !!document.querySelector('dialog footer .primary')")
    d.key("\ue00c")
    d.wait("!document.querySelector('dialog')")
    d.click(".example-link")
    d.wait("!!document.querySelector('.cm-content')")
    d.click(CONTROL)
    d.wait("document.querySelector('dialog select')?.value==='managed'")
    d.text(CHANNEL, "stable")
    d.wait("!!document.querySelector('dialog footer .primary')")
    assert not d.js("return !!document.querySelector('dialog [role=status]')")
    if online:
        d.button("Consultar versões")
        d.wait("!!document.querySelector('dialog .update-review') || document.querySelector('dialog [role=status]')?.innerText.includes('Nenhuma versão')", secs=80)
        d.capture("update-stable")
        d.text(CHANNEL, "preview")
        d.button("Consultar versões")
        d.wait("!!document.querySelector('dialog .update-review') || document.querySelector('dialog [role=status]')?.innerText.includes('Nenhuma versão')", secs=80)
        d.capture("update-preview")
        if d.js("return !!document.querySelector('dialog .update-review')"):
            d.click("dialog details summary")
            d.capture("update-integrity")
            d.button("Adiar")
            d.wait("!document.querySelector('dialog')")
    print("OK versão, canais, consentimento e instalação gerenciada", flush=True)


if __name__ == "__main__":
    with tempfile.TemporaryDirectory(prefix="ade-updates-") as tmp, testing(Path(tmp)) as driver:
        exercise(driver, "--online" in sys.argv[1:])
