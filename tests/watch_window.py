"""External edits in two local roots, including an excluded directory."""

from desktop import Path, cli, tempfile, testing


def exercise(driver, data):
    first, second = data / "first", data / "second"
    generated = first / "target/result.txt"
    external = second / "src/main.txt"
    for path in (generated, external):
        path.parent.mkdir(parents=True)
        path.write_text("initial")

    ws = cli("open", roots=[str(first), str(second)])["id"]
    cli(
        "saveState",
        workspace=ws,
        key="layout",
        data={
            "tabs": [
                {"root": 0, "path": "target/result.txt"},
                {"root": 1, "path": "src/main.txt"},
            ],
            "active": "0:target/result.txt",
            "explorer": ["1:src"],
        },
    )
    driver.start()
    buffer = "document.querySelector('.cm-content .cm-line')?.textContent"
    warning = "document.querySelector('.breadcrumbs .warning')?.innerText"
    driver.wait(f"{buffer} === 'initial'")
    generated.write_text("generated edit")
    driver.wait(f"{buffer} === 'generated edit'")

    driver.click('.file-tab[title="src/main.txt"]')
    external.write_text("external edit")
    driver.wait(f"{buffer} === 'external edit'")
    driver.js("document.querySelector('.cm-content').focus()")
    driver.key("\ue009", "a")
    driver.type_keys("local draft")
    driver.wait("!!document.querySelector('.file-tab.selected .dirty')")
    external.write_text("external conflict")
    driver.wait(f"{warning} === 'Alterado no disco'")
    assert driver.js(f"return {buffer}") == "local draft"
    assert external.read_text() == "external conflict"

    external.parent.rename(second / "renamed")
    assert not external.exists()
    assert (second / "renamed/main.txt").read_text() == "external conflict"
    assert driver.js(f"return {buffer}") == "local draft"
    print("OK edição externa, arquivo excluído aberto e buffer sujo em duas raízes")


if __name__ == "__main__":
    with tempfile.TemporaryDirectory(prefix="ade-watch-") as temp, testing(Path(temp)) as driver:
        exercise(driver, Path(temp))
