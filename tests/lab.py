"""Laboratório pela janela nativa, incluindo investigação de uma regressão."""

from desktop import Driver, Path, cli, tempfile, testing
from models import AGENTS, CASES, endpoint, provider


def exercise(driver: Driver, server):
    workspace = cli("sample")
    ws = workspace["id"]
    cli("trust", workspace=ws, trusted=True)
    cfg = cli("workspace", workspace=ws)["config"]
    cfg.update(agents=AGENTS, providers=[provider(server)])
    cli("saveConfig", workspace=ws, config=cfg)
    cli(
        "saveState",
        workspace=ws,
        key="lab",
        data={"versions": [], "cases": CASES, "evaluations": []},
    )
    driver.start()
    driver.click('nav [title="Laboratório de IA"]')
    driver.wait("document.querySelectorAll('.lab-config .check-list input').length===2")
    for i in [1, 2]:
        driver.click(f".lab-config .check-list label:nth-child({i}) input")
    for n, name in enumerate(["Classifique", "Teste de regressão"]):
        driver.text(".lab-config textarea", name + " · {{entrada}}")
        driver.button("Avaliar conjunto")
        driver.wait(
            f"document.querySelectorAll('.lab-scroll tbody tr').length==={4 + 4 * n}",
            25,
        )
        print(
            "Versão",
            n + 1,
            driver.js("return document.querySelector('.lab-scroll tbody').innerText"),
        )
    driver.wait(
        "document.querySelector('.lab-scroll tbody').innerText.includes('Regressão')"
    )
    driver.capture("lab-results")
    driver.js(
        """Array.from(document.querySelectorAll('tbody tr')).find(r=>r.innerText.includes('Regressão'))
        .querySelector('[title="Detalhes da avaliação"]').click()"""
    )
    driver.wait(
        "document.querySelector('dialog')?.innerText.includes('Execução anterior')"
    )
    driver.wait(
        "document.querySelector('.evaluation-reason')?.innerText.includes('ausente')"
    )
    driver.key("\ue00c")
    driver.wait("!document.querySelector('dialog')")
    driver.js(
        "Array.from(document.querySelectorAll('tbody tr')).find(r=>r.innerText.includes('Regressão')).querySelector('button').click()"
    )
    driver.wait("document.body.innerText.includes('Júpiter')")
    driver.capture("regression")
    driver.close()
    driver.start()
    driver.click('nav [title="Laboratório de IA"]')
    driver.wait("document.querySelectorAll('.lab-scroll tbody tr').length===8")
    assert len(server.requests) == 8
    print("OK versões, comparação, inspeção da execução e recuperação após reiniciar")


if __name__ == "__main__":
    with (
        endpoint() as server,
        tempfile.TemporaryDirectory(prefix="ade-lab-") as data,
        testing(Path(data)) as driver,
    ):
        exercise(driver, server)
