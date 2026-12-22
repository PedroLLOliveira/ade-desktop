"""Check migration, backup and rollback with real CLIs and temporary data."""

import argparse
import json
import os
import shutil
import sqlite3
import subprocess
import tempfile
from contextlib import closing
from pathlib import Path


def backup_restore(current, directory):
    directory.mkdir(parents=True, exist_ok=True)
    home = directory / "state"
    source = home / "ade.sqlite3"
    backup = directory / "backup"
    restored = directory / "restored"

    def run(action, *args, state=home, ok=True, **options):
        proc = subprocess.run(
            [str(current), action, *map(str, args)],
            env={**os.environ, "ADE_HOME": str(state)},
            capture_output=True,
            timeout=30,
            **options,
        )
        assert (proc.returncode == 0) == ok, proc.stderr.decode()
        return proc

    def dump(path):
        with closing(sqlite3.connect(path)) as db:
            return list(db.iterdump())

    ws = json.loads(run("open", json.dumps({"roots": [str(directory)]})).stdout)["id"]
    run("saveState", json.dumps({"workspace": ws, "key": "layout", "data": {"selection": "example"}}))
    with closing(sqlite3.connect(source)) as db, db:
        db.executescript("""
            PRAGMA user_version=0;
            CREATE TABLE upgrade_fixture(data BLOB NOT NULL);
            INSERT INTO upgrade_fixture VALUES(zeroblob(65536));
        """)
    expected = dump(source)

    if os.name == "posix":
        import resource
        import signal

        def no_space():
            signal.signal(signal.SIGXFSZ, signal.SIG_IGN)
            resource.setrlimit(resource.RLIMIT_FSIZE, (4096, 4096))

        run("bootstrap", ok=False, preexec_fn=no_space)
        with closing(sqlite3.connect(source)) as db, db:
            assert db.execute("PRAGMA user_version").fetchone() == (0,)
        assert dump(source) == expected

    run("bootstrap")
    migration, = home.glob("ade-schema-0-*.sqlite3")
    assert dump(migration) == expected
    assert dump(source) == expected
    with closing(sqlite3.connect(source)) as db, db:
        assert db.execute("PRAGMA user_version").fetchone() == (3,)

    artifact = home / "runs/example/checks.json"
    artifact.parent.mkdir(parents=True)
    artifact.write_text('[{"status":"passed"}]')
    (artifact.parent / "work").mkdir()
    (artifact.parent / "work/external.txt").write_text("external")
    # Simulate a process interrupted after opening its private staging directory.
    abandoned = directory / ".ade-backup-interrupted"
    abandoned.mkdir()
    (abandoned / "ade.sqlite3").write_bytes(b"partial")
    run("restore", abandoned, state=restored, ok=False)
    assert not restored.exists()
    run("backup", backup)
    if os.name == "posix":
        run("backup", directory / "full", ok=False, preexec_fn=no_space)
        assert not (directory / "full").exists()
    run("backup", backup, ok=False)
    run("restore", backup, state=restored)
    assert dump(restored / source.name) == expected
    assert (restored / "runs/example/checks.json").read_bytes() == artifact.read_bytes()
    assert not (restored / "runs/example/work").exists()
    assert json.loads(run("workspace", json.dumps({"workspace": ws}), state=restored).stdout)["layout"]["selection"] == "example"
    partial = directory / "partial"
    shutil.copytree(backup, partial)
    (partial / "runs/example/checks.json").unlink()
    run("restore", partial, state=directory / "rejected", ok=False)
    assert not (directory / "rejected").exists()
    altered = directory / "altered"
    shutil.copytree(backup, altered)
    (altered / "runs/example/checks.json").write_text("[]")
    run("restore", altered, state=directory / "rejected", ok=False)
    assert not (directory / "rejected").exists()
    assert dump(backup / source.name) == expected
    restored_before = dump(restored / source.name)
    run("restore", backup, state=restored, ok=False)
    assert dump(restored / source.name) == restored_before
    assert (restored / "runs/example/checks.json").read_bytes() == artifact.read_bytes()

    with closing(sqlite3.connect(source)) as db, db:
        db.execute("PRAGMA user_version=999")
    run("bootstrap", ok=False)
    with closing(sqlite3.connect(source)) as db, db:
        assert db.execute("PRAGMA user_version").fetchone() == (999,)
    print("OK migração, backup, restauração, cópia incompleta, limite de escrita e versão futura")


def exercise(old, current, state):
    def request(binary, method, home=state, **payload):
        raw = subprocess.check_output(
            [str(binary), method, "-"],
            input=json.dumps(payload).encode(),
            env={**os.environ, "ADE_HOME": str(home)},
            timeout=20,
        )
        return json.loads(raw)

    def before(method, **payload):
        return request(old, method, **payload)

    def after(method, **payload):
        return request(current, method, **payload)

    version = before("bootstrap")["version"]
    assert version in {"0.2.0", "0.3.0", "0.4.0", "0.4.1", "0.4.2", "0.4.3"}, version
    ws = before("sample")["id"]
    before("trust", workspace=ws, trusted=True)
    document = before("read", workspace=ws, path="README.md")
    edited = document["content"] + "\nEdição preservada durante a atualização.\n"
    before("write", workspace=ws, path="README.md", content=edited, hash=document["hash"])
    cfg = before("workspace", workspace=ws)["config"]
    cfg["adapters"] = [
        {
            "kind": "cli",
            "name": "Teste local",
            "id": "exemplo",
            "command": [
                "node",
                "-e",
                "require('fs').readFileSync(0); console.log('Resultado preservado')",
            ],
        }
    ]
    before("saveConfig", workspace=ws, config=cfg)
    task = dict(workspace=ws, mode="read", runtime="exemplo")
    first = before("start", **task, prompt="Histórico do Órbita")["run"]
    second = before("start", **task, prompt="Próxima etapa", previous=first["id"])[
        "run"
    ]
    assert first["status"] == second["status"] == "completed"
    before(
        "saveState",
        workspace=ws,
        key="layout",
        data={"selection": first["id"], "tabs": [{"root": 0, "path": "README.md"}]},
    )
    # Exercise more than the 150 most recent attempts loaded by the window.
    for index in range(150):
        run = before("start", **task, prompt=f"Exemplo {index}")["run"]
        assert run["status"] == "completed"
    # Older versions have no backup command: preserve the closed profile before migration.
    rollback = state.parent / "rollback"
    shutil.copytree(state, rollback)
    current_version = after("bootstrap")["version"]
    assert after("read", workspace=ws, path="README.md")["content"] == edited
    layout = after("workspace", workspace=ws)["layout"]
    assert layout["selection"] == first["id"]
    assert after("details", id=first["id"])["result"].strip() == "Resultado preservado"
    sessions = after("sessions", workspace=ws, limit=30, offset=150)
    assert sessions["count"] == 151 and len(sessions["sessions"]) == 1
    row = sessions["sessions"][0]
    assert row["run"]["id"] == second["id"] and row["total"] == 2
    match = after("sessions", workspace=ws, query="HISTÓRICO DO ÓRBITA")
    assert match["count"] == 1 and match["sessions"][0]["run"]["id"] == first["id"]
    after(
        "sessionEdit",
        workspace=ws,
        id=second["id"],
        patch={"title": "Projeto Órbita", "pinned": True},
    )
    third = after(
        "start", **task, previous=second["id"], prompt="Mais um passo", handoff="answer"
    )["run"]
    assert third["status"] == "completed" and third["session"] == second["session"]
    pin = after("sessions", workspace=ws, scope="pinned")["sessions"][0]
    assert pin["title"] == "Projeto Órbita" and pin["total"] == 3
    assert len(after("runs", workspace=ws, session=first["session"])) == 3
    backup, restored = state.parent / "legacy-backup", state.parent / "legacy-restored"
    subprocess.run([current, "backup", backup], env={**os.environ, "ADE_HOME": str(state)}, check=True)
    subprocess.run([current, "restore", backup], env={**os.environ, "ADE_HOME": str(restored)}, check=True)
    for action, payload in (
        ("workspace", {"workspace": ws}),
        ("sessions", {"workspace": ws, "scope": "pinned"}),
        ("details", {"id": first["id"]}),
        ("details", {"id": third["id"]}),
    ):
        actual = request(current, action, home=restored, **payload)
        expected = after(action, **payload)
        if action == "workspace":
            # Opening a workspace updates its last-access time in each profile.
            actual["workspace"].pop("updated")
            expected["workspace"].pop("updated")
        elif action == "details":
            # The canonical Rust path can expand /var on macOS and short names on Windows.
            # Compare identities, still requiring separate run directories in both profiles.
            migrated = Path(expected.pop("directory"))
            copy = Path(actual.pop("directory"))
            assert copy.samefile(restored / "runs" / payload["id"])
            assert migrated.samefile(state / "runs" / payload["id"])
            assert not copy.samefile(migrated)
        assert actual == expected, (action, actual, expected)
    for original in (state / "runs").glob("*/*"):
        if original.is_file() and original.name != "owner.lock":
            assert (restored / original.relative_to(state)).read_bytes() == original.read_bytes()
    assert request(old, "bootstrap", home=rollback)["version"] == version
    assert request(old, "workspace", home=rollback, workspace=ws)["layout"]["selection"] == first["id"]
    assert request(old, "details", home=rollback, id=first["id"])["result"].strip() == "Resultado preservado"
    assert request(old, "read", home=rollback, workspace=ws, path="README.md")["content"] == edited
    print(
        f"OK ADE {version} → {current_version}, 152 tentativas antigas, paginação, busca, layout e nova continuação"
    )


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("old", type=Path, nargs="?")
    parser.add_argument("current", type=Path)
    args = parser.parse_args()
    with tempfile.TemporaryDirectory(prefix="ade-upgrade-") as tmp:
        directory = Path(tmp)
        backup_restore(args.current.resolve(), directory)
        if args.old:
            exercise(args.old.resolve(), args.current.resolve(), directory / "legacy")
