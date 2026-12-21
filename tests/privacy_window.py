"""Exercise report and Lab review with disposable data from two workspaces."""

import json
import sqlite3
import tempfile
from pathlib import Path

from desktop import cli, testing


def markers(label):
    return {
        field: f"SYNTHETIC_{label}_{field.upper()}"
        for field in ("document", "answer", "tool", "title", "error", "prompt", "comment", "reply")
    }


def create_run(root, marker):
    root.mkdir()
    (root / "context.txt").write_text(marker["document"])
    (root / "fixture.cjs").write_text(
        "const values = " + json.dumps(marker) + "\n"
        "if (process.argv[2] === 'check') {\n"
        "  console.log(values.tool); console.error(values.error); process.exit(7)\n"
        "}\n"
        "require('node:fs').readFileSync(0, 'utf8');\n"
        "console.log('token=synthetic_fixture_token ' + values.answer);\n"
        "console.log('-----BEGIN PRIVATE KEY-----\\nsynthetic_fixture_key\\n-----END PRIVATE KEY-----');\n"
        "console.log(JSON.stringify({client_secret: 'synthetic_fixture_client', password: 'inicio \\\"synthetic_fixture_password\\\" fim'}));\n"
    )
    workspace = cli("open", roots=[str(root)])["id"]
    cli("trust", workspace=workspace, trusted=True)
    config = cli("workspace", workspace=workspace)["config"]
    config["adapters"] = [
        {
            "id": "fixture",
            "kind": "cli",
            "name": "Fixture",
            "command": ["node", "fixture.cjs"],
        }
    ]
    cli("saveConfig", workspace=workspace, config=config)
    run = cli(
        "start",
        workspace=workspace,
        runtime="fixture",
        mode="read",
        prompt=f"senha=synthetic_fixture_password {marker['prompt']}",
        sources=[{"root": 0, "path": "context.txt"}],
    )["run"]
    assert run["status"] == "completed", run
    cli(
        "sessionEdit",
        workspace=workspace,
        id=run["id"],
        patch={"title": marker["title"]},
    )
    check = cli("verify", id=run["id"], command="node fixture.cjs check")
    assert check["code"] == 7 and marker["tool"] in check["stdout"]
    assert marker["error"] in check["stderr"]
    details = cli("details", id=run["id"])
    assert details["input"]["documents"][0]["text"] == marker["document"]
    assert marker["answer"] in details["result"]
    (comment,) = cli(
        "comment", id=run["id"], path="context.txt", version="v1",
        scope="file", visibility="private", text=marker["comment"],
    )
    cli("commentReply", id=run["id"], commentId=comment["id"], text=marker["reply"])
    return workspace, run, comment["id"]


def assert_records(data, ws, run, comment, present):
    """Check logical deletion in the live database and in ADE's managed files."""
    assert (data / "state" / "runs" / run["id"]).exists() == present
    with sqlite3.connect(data / "state" / "ade.sqlite3") as db:
        for table, column, key in [
            ("runs", "id", run["id"]),
            ("events", "run", run["id"]),
            ("comments", "run", run["id"]),
            ("comment_replies", "comment_id", comment),
            ("comment_visibility", "comment_id", comment),
            ("session_labels", "workspace", ws),
        ]:
            row = db.execute(f"SELECT 1 FROM {table} WHERE {column}=? LIMIT 1", (key,)).fetchone()
            assert bool(row) == present, table


def preview(driver, label):
    driver.wait(
        "document.querySelector('dialog h2')?.textContent === " + json.dumps(label)
    )
    driver.wait("document.activeElement === document.querySelector('dialog textarea')")
    return driver.js("return document.querySelector('dialog textarea').value")


def open_review(driver, label):
    driver.js(
        """window.reviewOpener = Array.from(document.querySelectorAll('button'))
            .find(button => button.offsetWidth && button.textContent.trim() === arguments[0]);
        window.reviewOpener.focus()""",
        label,
    )
    driver.key("\ue007")


def closed_review(driver):
    driver.wait(
        "!document.querySelector('dialog') && document.activeElement === window.reviewOpener"
    )


def exercise(driver, data):
    first, second = markers("FIRST"), markers("SECOND")
    workspace, run, comment = create_run(data / "first", first)
    other, other_run, other_comment = create_run(data / "second", second)
    cli("workspace", workspace=workspace)

    driver.start()
    driver.click('nav [title="Execuções"]')
    driver.click(f'.session-item[data-session="{run["session"]}"] > .run-row')
    driver.wait(
        "document.querySelector('.session-item.current b')?.textContent === "
        + json.dumps(first["title"])
    )
    rename = '.session-item.current [title="Renomear conversa"]'
    driver.js("document.querySelector(arguments[0]).focus()", rename)
    driver.key("\ue007")
    driver.wait("document.activeElement === document.querySelector('dialog input')")
    for composing, code in ((True, 13), (False, 229)):
        driver.js(
            """document.activeElement.dispatchEvent(new KeyboardEvent('keydown', {
                key: 'Enter', bubbles: true, isComposing: arguments[0], keyCode: arguments[1]
            }))""",
            composing,
            code,
        )
        driver.wait("!!document.querySelector('dialog[open] input')")
    driver.key("\ue00c")
    driver.wait("!document.querySelector('dialog')")
    assert driver.js("return document.activeElement === document.querySelector(arguments[0])", rename)
    driver.key("\ue007")
    driver.wait("document.activeElement === document.querySelector('dialog input')")
    driver.key("\ue007")
    driver.wait("!document.querySelector('dialog')")
    assert (
        driver.js("return document.querySelector('.session-item.current b').textContent")
        == first["title"]
    )

    open_review(driver, "Exportar")
    draft = preview(driver, "Revisar exportação")
    report = json.loads(draft)
    assert report["app"]["version"] == cli("bootstrap")["version"]
    assert report["app"]["os"] == cli("bootstrap")["os"]
    assert set(report["app"]) == {"version", "os"}
    assert report["run"]["id"] == run["id"]
    assert first["prompt"] in report["prompt"] and first["answer"] in report["result"]
    assert "[REMOVIDO]" in report["prompt"] and "[REMOVIDO]" in report["result"]
    assert "synthetic_fixture_" not in draft
    for marker in (
        first["document"],
        first["tool"],
        first["title"],
        first["error"],
        first["comment"],
        first["reply"],
        *second.values(),
    ):
        assert marker not in draft, marker
    assert any(
        event["kind"] == "check" and event["code"] == 7 for event in report["events"]
    )
    driver.key("\ue007")
    driver.wait("!!document.querySelector('dialog[open] textarea')")
    driver.key("\ue004")
    driver.wait("document.activeElement?.textContent === 'Cancelar'")
    driver.key("\ue007")
    closed_review(driver)
    driver.key("\ue007")
    preview(driver, "Revisar exportação")
    driver.key("\ue00c")
    closed_review(driver)
    assert not any(event["kind"] == "exported" for event in cli("events", id=run["id"]))

    # Export explicitly reviewed content to a disposable folder outside ADE.
    report["prompt"], report["result"] = "Revisado", "Exemplo sintético"
    exported = Path(cli("export", id=run["id"], reviewed=True, folder=str(data), content=json.dumps(report)))
    assert json.loads(exported.read_text()) == report
    assert not any(marker in exported.read_text() for marker in (*first.values(), *second.values()))

    open_review(driver, "Criar caso")
    entry = preview(driver, "Revisar entrada do caso")
    assert first["prompt"] in entry and "[REMOVIDO]" in entry
    driver.text("dialog textarea", "Entrada revisada")
    driver.button("Confirmar")
    expected = preview(driver, "Revisar resultado esperado")
    assert first["answer"] in expected and "[REMOVIDO]" in expected
    assert "synthetic_fixture_" not in expected
    driver.key("\ue00c")
    closed_review(driver)
    assert not (cli("workspace", workspace=workspace).get("lab") or {}).get("cases")

    open_review(driver, "Criar caso")
    preview(driver, "Revisar entrada do caso")
    driver.text("dialog textarea", "Entrada revisada")
    driver.button("Confirmar")
    preview(driver, "Revisar resultado esperado")
    driver.text("dialog textarea", "Resultado revisado")
    driver.button("Confirmar")
    driver.wait("document.querySelectorAll('.lab-case').length === 1")
    (case,) = cli("workspace", workspace=workspace)["lab"]["cases"]
    assert (case["input"], case["expected"]) == (
        "Entrada revisada",
        "Resultado revisado",
    )
    assert not (cli("workspace", workspace=other).get("lab") or {}).get("cases")
    assert second["answer"] in cli("details", id=other_run["id"])["result"]
    with sqlite3.connect(data / "state" / "ade.sqlite3") as db:
        db.execute("UPDATE runs SET data=json_set(data,'$.finished',0)", ())

    driver.click('nav [title="Configurações"]')
    driver.button("Limpar expiradas")
    dialog = driver.wait("document.querySelector('dialog')?.innerText")
    assert "Revisar limpeza do workspace" in dialog and run["id"] in dialog
    assert other_run["id"] not in dialog
    driver.button("Cancelar")
    assert cli("run", id=run["id"])["id"] == run["id"]
    assert_records(data, workspace, run, comment, True)
    assert_records(data, other, other_run, other_comment, True)
    driver.button("Limpar expiradas")
    driver.button("Excluir dados")
    driver.wait("document.body.innerText.includes('1 tentativa removida')")
    assert cli("runs", workspace=workspace) == []
    assert_records(data, workspace, run, comment, False)
    assert_records(data, other, other_run, other_comment, True)
    assert json.loads(exported.read_text()) == report
    assert (data / "first" / "context.txt").read_text() == first["document"]
    assert cli("run", id=other_run["id"])["id"] == other_run["id"]
    assert cli("workspace", workspace=workspace)["lab"]["cases"]

    print(
        "OK prévias revisáveis, teclado, foco, composição, Laboratório e limpeza isolada entre workspaces",
        flush=True,
    )


if __name__ == "__main__":
    with (
        tempfile.TemporaryDirectory(prefix="ade-privacy-") as tmp,
        testing(Path(tmp)) as driver,
    ):
        exercise(driver, Path(tmp))
