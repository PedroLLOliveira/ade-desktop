"""OTLP file to an evaluated regression case through the embedded WebView."""

import json

from desktop import ROOT, Driver, Path, cli, tempfile, testing
from models import AGENTS, CASES, endpoint, provider

SAMPLE = (ROOT / "tests/fixtures/trace-otlp.json").read_text(encoding="utf-8")
TRACE = "aabbccdd1234567890abcdef01234567"
PICKER = ".trace-import input[type=file]"


def choose(driver, contents=SAMPLE):
    driver.wait(f"!!document.querySelector('{PICKER}')")
    driver.js(
        """const transfer=new DataTransfer()
        transfer.items.add(new File([arguments[0]],'trace.json',{type:'application/json'}))
        const field=document.querySelector(arguments[1])
        field.files=transfer.files
        field.dispatchEvent(new Event('change',{bubbles:true}))""",
        contents, PICKER,
    )


def exercise(driver: Driver, server, data):
    other = data / "other"
    other.mkdir()
    second = cli("open", roots=[str(other)])["id"]
    ws = cli("sample")["id"]
    cli("trust", workspace=ws, trusted=True)
    cfg = cli("workspace", workspace=ws)["config"]
    cfg.update(agents=AGENTS[:1], providers=[provider(server)])
    cli("saveConfig", workspace=ws, config=cfg)
    driver.start()
    driver.click('nav [title="Laboratório de IA"]')
    driver.button("Importar trace")
    choose(driver, '{"metrics":[]}')
    driver.wait("document.querySelector('.trace-import [role=alert]')?.innerText.includes('resourceSpans')")
    choose(driver)
    driver.wait("document.querySelector('.trace-detail')?.innerText.includes('Tempo esgotado')")
    assert "SYNTHETIC_PRIVATE" not in driver.js("return document.querySelector('dialog').innerText")
    driver.capture("trace-import")
    driver.click(".trace-detail dd button")
    driver.wait("document.querySelector('.trace-detail')?.innerText.includes('25 de entrada')")
    driver.click(".trace-import input[type=checkbox]")
    driver.wait("document.querySelectorAll('.trace-list button').length===1")
    driver.wait("document.querySelector('.trace-detail')?.innerText.includes('buscar_planeta')")
    driver.button("Descartar")
    driver.wait("!document.querySelector('dialog')")
    assert not (cli("workspace", workspace=ws).get("lab") or {}).get("cases")
    for i in range(2):
        driver.button("Importar trace")
        choose(driver)
        driver.wait("document.querySelector('.trace-detail')?.innerText.includes('Tempo esgotado')")
        driver.button("Revisar caso")
        driver.wait("!!document.querySelector('dialog .trace-ids input')")
        assert not driver.js("return document.querySelector('dialog .trace-ids input').checked")
        entry, expected = driver.js("return [...document.querySelectorAll('dialog textarea')].map(e=>e.value)")
        assert "[REMOVIDO]" in entry and "SYNTHETIC_PRIVATE" not in entry and not expected
        if i:
            driver.click("dialog .trace-ids input")
        driver.text("dialog .field input", CASES[i]["name"])
        driver.text("dialog .field:nth-last-child(2) textarea", CASES[i]["input"])
        driver.text("dialog .field:last-child textarea", CASES[i]["expected"])
        driver.click("dialog .primary")
        driver.wait(f"!document.querySelector('dialog') && document.querySelectorAll('.lab-case').length==={i+1}")
    cases = cli("workspace", workspace=ws)["lab"]["cases"]
    assert "origin" not in cases[0]
    assert cases[1]["origin"] == {"traceId": TRACE, "spanId": "0000000000000002"}
    assert not server.requests
    driver.click(".lab-config .check-list label:nth-child(1) input")
    driver.text(".lab-config textarea", "Responda · {{entrada}}")
    driver.button("Avaliar conjunto")
    driver.wait("document.querySelectorAll('.lab-scroll tbody tr').length===2", 25)
    assert "Passou" in driver.js("return document.querySelector('.lab-scroll tbody').innerText")
    driver.close()
    driver.start()
    driver.click('nav [title="Laboratório de IA"]')
    driver.wait("document.querySelectorAll('.lab-case').length===2")
    driver.wait("document.querySelectorAll('.lab-scroll tbody tr').length===2")
    assert len(server.requests) == 2
    lab = cli("workspace", workspace=ws)["lab"]
    assert lab["cases"] == cases
    assert all(item["passed"] for item in lab["evaluations"])
    exported = cli("suiteExport", workspace=ws, version="v1")
    assert TRACE not in json.dumps([exported, server.requests])
    assert "SYNTHETIC_PRIVATE" not in json.dumps([lab, exported, server.requests])
    assert exported["cases"] == [{k: v for k, v in case.items() if k != "origin"} for case in cases]
    assert not (cli("workspace", workspace=second).get("lab") or {}).get("cases")
    print("OK OTLP local, erro de ferramenta, revisão, retenção, avaliação, exportação e isolamento")


if __name__ == "__main__":
    with (
        endpoint() as server,
        tempfile.TemporaryDirectory(prefix="ade-trace-") as data,
        testing(Path(data)) as driver,
    ):
        exercise(driver, server, Path(data))
