"""Large diff, paginated event log and review after closing the window."""

from desktop import ROOT, Path, cli, json, tempfile, testing, time


def measure(driver):
    ws = cli("sample")
    file = Path(ws["roots"][0]) / "catalogo.txt"
    original = "".join(f"entrada {i:05}\n" for i in range(12000))
    file.write_text(original)
    cli("trust", workspace=ws["id"], trusted=True)
    cfg = cli("workspace", workspace=ws["id"])["config"]
    script = """
      process.stdin.resume()
      const fs = require('node:fs')
      const data=fs.readFileSync('catalogo.txt','utf8').split('\\n')
      for(let i=10;i<12000;i+=12)data[i]='EDITADO '+i
      fs.writeFileSync('catalogo.txt',data.join('\\n'))
      for(let i=0;i<6000;i++)console.log('registro '+i+' '+'x'.repeat(70))
    """
    cfg["adapters"] = [
        {
            "name": "Catálogo",
            "id": "catalog",
            "kind": "cli",
            "command": ["node", "-e", script],
        }
    ]
    cli("saveConfig", workspace=ws["id"], config=cfg)
    start = time.perf_counter()
    done = cli(
        "start",
        workspace=ws["id"],
        runtime="catalog",
        mode="isolated",
        prompt="Atualizar catálogo",
    )
    elapsed = time.perf_counter() - start
    run = done["run"]
    assert run["status"] == "completed" and "registro 5999" in done["result"]
    assert file.read_text() == original
    assert len(cli("events", id=run["id"], limit=500)) == 500
    cli(
        "saveState",
        workspace=ws["id"],
        key="layout",
        data={"selection": run["id"], "tabs": [{"root": 0, "path": "README.md"}]},
    )
    driver.start()
    driver.click('nav [title="Execuções"]')
    driver.wait("document.body.innerText.includes('Página 1 de')")
    driver.click(".run-view .show-more")
    driver.button("Eventos anteriores")
    driver.wait("document.body.innerText.includes('Mais recentes')")
    driver.button("Mais recentes")
    t = time.perf_counter()
    driver.click('nav [title="Revisão"]')
    driver.wait("!!document.querySelector('.diff-scroll .diff-row.plus')", 25)
    render = time.perf_counter() - t
    driver.wait("document.body.innerText.includes('Revisar aplicação (1000)')")
    assert driver.js("return document.querySelectorAll('.diff-row').length") < 110
    driver.js(
        "const el=document.querySelector('.diff-scroll');el.scrollTop=el.scrollHeight"
    )
    driver.wait(
        "document.querySelector('.diff-scroll').innerText.includes('EDITADO 11998')"
    )
    driver.capture("large-diff")
    info = driver.call("resources")
    report = {
        "lines": 12000,
        "hunks": 1000,
        "events": 6000,
        "executionSeconds": round(elapsed, 3),
        "reviewSeconds": round(render, 3),
        "visibleRows": driver.js(
            "return document.querySelectorAll('.diff-row').length"
        ),
        "appMiB": round(info["appKiB"] / 1024, 2),
    }
    (ROOT / ".local/stress.json").write_text(json.dumps(report, indent=2))
    print("OK", report)


if __name__ == "__main__":
    with (
        tempfile.TemporaryDirectory(prefix="ade-large-") as data,
        testing(Path(data)) as driver,
    ):
        measure(driver)
