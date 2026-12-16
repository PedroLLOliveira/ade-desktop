"""Exercise the exact task described in the bundled tutorial through Tauri."""

import tempfile
from pathlib import Path

from desktop import cli, testing


def exercise(driver):
    driver.start()
    driver.click(".example-link")
    driver.wait("!!document.querySelector('.assistant .task-input')")
    ws = cli("bootstrap")["active"]
    sample = cli("workspace", workspace=ws)["workspace"]
    root = Path(sample["roots"][0])
    assert not sample["trusted"]
    driver.click('nav [title="Fluxos"]')
    driver.wait(
        """document.querySelector('select[aria-label="Fluxos salvos"]')?.value === 'canteiro-orbita'"""
    )
    driver.click('nav [title="Explorador"]')
    driver.key("\ue009", "l")
    driver.text('.assistant select[aria-label="Agente"]', "limites")
    driver.text('.assistant select[aria-label="Perfil de engenharia"]', "contrato")
    driver.text('.assistant select[aria-label="Acesso"]', "isolated")
    driver.text(
        '.assistant textarea[aria-label="Tarefa"]', "Teste uma altitude negativa"
    )
    driver.button("Ver contexto")
    driver.wait(
        "document.querySelector('.context-preview')?.innerText.includes('docs/contrato.md')"
    )
    driver.wait(
        "document.querySelector('.context-preview')?.innerText.includes('Autorize este workspace')"
    )
    driver.button("Voltar")
    # The system trust prompt is outside the WebView controlled by this test.
    cli("trust", workspace=ws, trusted=True)
    driver.button("Ver contexto")
    driver.button("Executar tarefa")
    driver.wait(
        "document.querySelector('.assistant .approval')?.innerText.includes('node --test')"
    )
    driver.wait("""(()=>{
        const btn=document.querySelector('.assistant .approval button.primary').getBoundingClientRect();
        const area=document.querySelector('.assistant .thread-body').getBoundingClientRect();
        return btn.top>=area.top&&btn.bottom<=area.bottom+1
    })()""")
    driver.button("Permitir uma vez")
    driver.wait("!!document.querySelector('.thread .status.completed')")
    driver.button("Revisar")
    driver.wait("!!document.querySelector('.diff-row.plus')")
    driver.wait("!!document.querySelector('.checks summary.positive')")
    driver.wait(
        "document.querySelector('.checks pre')?.innerText.includes('altitude zero')"
    )
    driver.click('nav [title="Explorador"]')
    driver.click('nav [title="Revisão"]')
    driver.wait(
        "document.querySelector('.checks summary.positive')?.innerText.includes('node --test')"
    )
    driver.text(".checks input", "node --version")
    driver.button("Verificar")
    driver.wait(
        "document.querySelector('.checks summary.positive')?.innerText.includes('node --version')"
    )
    driver.button("Anterior")
    driver.wait(
        "document.querySelector('.checks pre')?.innerText.includes('altitude zero')"
    )
    driver.button("Próxima")
    driver.wait(
        "document.querySelector('.checks summary.positive')?.innerText.includes('node --version')"
    )
    destination = root / "tests/limites.test.mjs"
    assert not destination.exists()
    driver.click(".diff-tools .primary")
    driver.wait("!!document.querySelector('.versions')")
    driver.button("Aprovar e gravar")
    driver.wait("!document.querySelector('.versions')")
    assert destination.is_file() and "RangeError" in destination.read_text()
    print(
        "OK tutorial pela janela, prévia, autorização visível, histórico de testes e aplicação"
    )


if __name__ == "__main__":
    with (
        tempfile.TemporaryDirectory(prefix="ade-guide-") as data,
        testing(Path(data)) as driver,
    ):
        exercise(driver)
