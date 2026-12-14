"""Scenario from the plan, using two temporary Git projects and deterministic executors."""

import subprocess
import tempfile
from pathlib import Path

from driver import Client


def git(root, *args):
    subprocess.run(
        [
            "git",
            "-c",
            "core.hooksPath=/dev/null",
            "-c",
            "commit.gpgsign=false",
            "-c",
            "user.email=teste@example.invalid",
            "-c",
            "user.name=Teste",
            *args,
        ],
        cwd=root,
        check=True,
    )


def repo(root, files):
    root.mkdir()
    for file, content in files.items():
        (root / file).write_text(content)
    git(root, "init", "-q")
    git(root, "add", ".")
    git(root, "commit", "-qm", "base")


def adapter(id, body):
    program = "const fs=require('fs');const prompt=fs.readFileSync(0,'utf8');" + body
    return {"kind": "cli", "id": id, "name": id, "command": ["node", "-e", program]}


def exercise(path):
    api = path / "api"
    client = path / "client"
    repo(
        api,
        {
            "contract.md": "Decidir o campo do nome.",
            "response.json": '{"name":"Ada"}\n',
        },
    )
    repo(
        client,
        {
            "read.cjs": "module.exports = data => data.name\n",
            "check.cjs": """
const fs=require('fs')
const path=require('path')
const api=fs.existsSync(path.join(__dirname,'../root-0'))?'../root-0':'../api'
const data=JSON.parse(fs.readFileSync(path.join(__dirname,api,'response.json')))
if(require('./read.cjs')(data)!=='Ada'){console.log('Falha de contrato');process.exit(5)}
console.log('Contrato aprovado')
""",
        },
    )
    with Client(path) as c:
        ws = c.call("open", roots=[str(api), str(client)], name="Aplicação")["id"]
        c.call("trust", workspace=ws, trusted=True)
        cfg = c.call("workspace", workspace=ws)["config"]
        cfg["adapters"] = [
            adapter(
                "reader", "console.log('Arquivos: '+fs.readdirSync('.').join(', '))"
            ),
            adapter(
                "api",
                "fs.writeFileSync('response.json',JSON.stringify({nomeCompleto:'Ada'}));console.log('Resposta atualizada')",
            ),
            adapter(
                "old",
                "fs.writeFileSync('read.cjs','module.exports = data => data.nome\\n');console.log('Cliente atualizado')",
            ),
            adapter(
                "fixed",
                """if(!prompt.includes('Falha de contrato')||!prompt.includes('nomeCompleto')||!prompt.includes('data.nome'))throw Error('Histórico incompleto')
             fs.writeFileSync('read.cjs','module.exports = data => data.nomeCompleto\\n')
             console.log('Contrato corrigido')""",
            ),
        ]
        cfg["profiles"] = [
            {
                "id": "team",
                "name": "Equipe",
                "sources": [{"root": 0, "path": "contract.md"}],
            }
        ]
        cfg["agents"] = [
            {"name": a["name"], "id": a["id"], "runtime": a["id"]}
            for a in cfg["adapters"]
        ]
        c.call("saveConfig", workspace=ws, config=cfg)

        def start(root, agent, mode="isolated", **extra):
            task = c.call(
                "start",
                workspace=ws,
                agent=agent,
                mode=mode,
                root=root,
                prompt="Verifique o contrato de saída",
                profile="team",
                **extra,
            )
            assert task["status"] != "blocked", task
            return task["id"]

        def completed(id):
            end = c.terminal(id)
            assert end["status"] == "completed", end

        investigations = [start(i, "reader", "read") for i in (0, 1)]
        for id in investigations:
            completed(id)
        old = c.call("read", workspace=ws, root=0, path="contract.md")
        c.call(
            "write",
            workspace=ws,
            root=0,
            path="contract.md",
            hash=old["hash"],
            content="Decisão manual: o campo passa a ser nomeCompleto.",
        )
        first = start(0, "api", inputs=investigations)
        second = start(1, "old", inputs=investigations)
        completed(first)
        completed(second)
        command = "node root-1/check.cjs"
        pair = c.call("combine", workspace=ws, ids=[first, second], command=command)
        assert (
            pair["check"]["code"] == 5
            and "Falha de contrato" in pair["check"]["stdout"]
        ), pair
        bad = pair["runs"][1]
        changed = start(1, "fixed", previous=second, inputs=[bad["id"], first])
        completed(changed)
        run = c.call("run", id=changed)
        assert (
            run["previous"] == second
            and run["attempt"] == 2
            and run["session"] != c.call("run", id=second)["session"]
        )
        final = c.call("combine", workspace=ws, ids=[first, changed], command=command)
        assert final["check"]["code"] == 0, final
        assert (api / "response.json").read_text() == '{"name":"Ada"}\n'
        assert (
            client / "read.cjs"
        ).read_text() == "module.exports = data => data.name\n"
        print(
            "OK duas raízes e duas investigações, decisão manual, falha de contrato, troca só do cliente e validação integrada"
        )
    with Client(path) as reopened:
        for run in final["runs"]:
            id = run["id"]
            paths = reopened.call("changes", id=id)
            assert len(paths) == 1, paths
            file = paths[0]["path"]
            diff = reopened.call("diff", id=id, path=file)
            selection = {
                "id": id,
                "path": file,
                "hunks": [h["id"] for h in diff["hunks"]],
                "version": diff["version"],
            }
            reopened.call(
                "comment",
                id=id,
                path=file,
                version=diff["version"],
                line=1,
                text="Contrato validado",
            )
            assert (
                reopened.call("diff", id=id, path=file)["comments"][0]["version"]
                == diff["version"]
            )
            preview = reopened.call("review", **selection)
            assert not preview["conflict"]
            reopened.call("apply", **selection, token=preview["token"])
        subprocess.run(["node", "check.cjs"], cwd=client, check=True)
        assert (
            reopened.call("details", id=second)["result"]
            != reopened.call("details", id=changed)["result"]
        )
        print(
            "OK histórico preservado, comentário por versão, aplicação e teste final após reinício"
        )


if __name__ == "__main__":
    with tempfile.TemporaryDirectory(prefix="ade-contract-") as tmp:
        exercise(Path(tmp))
