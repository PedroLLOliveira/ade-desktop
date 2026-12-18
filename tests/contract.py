"""Scenario from the plan, using two temporary Git projects and deterministic executors."""

import json
import sqlite3
import subprocess
import tempfile
import time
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


def transfer_fixture(call, ws, root):
    (root / "one.txt").write_text("base A\n")
    (root / "two.txt").write_text("base B\n")
    (root / "rules.md").write_text("Documento revisável\n")
    git(root, "init", "-q")
    git(root, "add", ".")
    git(root, "commit", "-qm", "base")
    cfg = call("workspace", workspace=ws)["config"]
    cfg["adapters"] = [
        adapter("first", "fs.writeFileSync('one.txt','entrega A');console.log('Resposta A')"),
        adapter("second", "fs.writeFileSync('two.txt','entrega B');console.log('Resposta B')"),
        adapter("receiver", "console.log(prompt.trimEnd().split('\\n').at(-1))"),
    ]
    call("saveConfig", workspace=ws, config=cfg)

    def step(id, runtime, mode="isolated", **extra):
        return {
            "id": id,
            "name": id,
            "task": {"prompt": f"Objetivo {id}", "runtime": runtime, "mode": mode},
            "after": [],
            "condition": "success",
            "approval": False,
            "attempts": 1,
            **extra,
        }

    spec = {
        "id": "reviewed-transfer",
        "name": "Investigações",
        "version": 3,
        "timeout": 90,
        "steps": [
            step("a", "first", acceptance=["Aceite A"]),
            step("b", "second"),
            step(
                "review",
                "receiver",
                mode="read",
                after=["a", "b"],
                transfer={
                    "a": ["objective", "acceptance", "documents", "patch"],
                    "b": ["answer", "checks", "base"],
                },
            ),
        ],
    }
    spec["steps"][0]["task"]["sources"] = [{"root": 0, "path": "rules.md"}]
    return cfg, spec


def flow_wait(call, ws, id, step, state):
    for _ in range(480):
        batch = call("flowState", workspace=ws, id=id)
        if batch["nodes"][step]["state"] == state:
            return batch
        assert not batch["finished"], batch
        time.sleep(0.05)
    raise AssertionError(batch)


def transfer_contract(path):
    with Client(path) as c:
        ws = c.ws
        cfg, spec = transfer_fixture(c.call, ws, c.project)

        def start(**extra):
            return c.call("flowStart", workspace=ws, spec=spec, **extra)["id"]

        def preview(id):
            return c.call("flowTransferPreview", workspace=ws, id=id, step="review")

        def approve(id, token=None, step="review", approval=None):
            node = c.call("flowState", workspace=ws, id=id)["nodes"][step]
            return c.call(
                "flowApprove", workspace=ws, id=id, step=step, allow=True,
                approval=approval or node["approvalId"], token=token,
            )

        def refused(action, message):
            try:
                action()
            except RuntimeError as error:
                assert message in str(error), error
            else:
                raise AssertionError("Esperava recusa: " + message)

        id = start()
        waiting = flow_wait(c.call, ws, id, "review", "approval")
        a, b = (waiting["nodes"][s]["run"] for s in ("a", "b"))
        refused(lambda: approve(id, ""), "Revise a transferência")
        old = preview(id)
        check = c.call(
            "verify",
            id=b,
            command=(
                'node -e "console.log(\'OPENAI_API_KEY=fixture-sensitive-value\');'
                'console.log(\'Authorization: Bearer fixture-bearer-value\')"'
            ),
        )
        assert check["code"] == 0, check
        refused(lambda: approve(id, old["token"]), "mudou")
        before_destination_change = preview(id)
        cfg["adapters"][-1]["command"][-1] += ";"
        c.call("saveConfig", workspace=ws, config=cfg)
        refused(lambda: approve(id, before_destination_change["token"]), "mudou")
        before_policy = preview(id)
        cfg["policy"]["denyFlowTransfers"] = True
        c.call("saveConfig", workspace=ws, config=cfg)
        refused(lambda: approve(id, before_policy["token"]), "recusada pela política")
        assert c.call("flowState", workspace=ws, id=id)["nodes"]["review"]["runs"] == []
        cfg["policy"]["denyFlowTransfers"] = False
        c.call("saveConfig", workspace=ws, config=cfg)
        reviewed = preview(id)
        assert reviewed["destination"]["runtime"] == "receiver"
        assert "fixture-sensitive-value" not in reviewed["prompt"]
        assert "fixture-bearer-value" not in reviewed["prompt"]
        assert "[REMOVIDO]" in reviewed["prompt"]
        approve(id, reviewed["token"])
        run = flow_wait(c.call, ws, id, "review", "completed")["nodes"]["review"]["run"]
        received = json.loads(c.call("details", id=run)["result"])
        assert received == [row for row in reviewed["items"] if row["content"] is not None]
        assert "Resposta A" not in str(received) and "entrega B" not in str(received)
        assert "Documento revisável" in str(received) and "Resposta B" in str(received)
        lineage = c.call("runLineage", workspace=ws, id=run)
        assert lineage["mode"] == "reviewed"
        assert {row["item"]["run"] for row in lineage["items"]} == {a, b}
        assert all(row["item"]["version"] for row in lineage["items"])
        assert any(row["item"]["reference"] == "rules.md" for row in lineage["items"])

        selection = spec["steps"][2].pop("transfer")
        defaults = c.call("flowPreview", workspace=ws, spec=spec)
        assert defaults["review"]["sharing"] == {}
        unshared = start(id=id, step="review")
        without = flow_wait(c.call, ws, unshared, "review", "completed")["nodes"]["review"]["run"]
        received_without_transfer = c.call("details", id=without)["result"]
        assert received_without_transfer.strip() == "Objetivo review", repr(received_without_transfer)
        assert c.call("runLineage", workspace=ws, id=without)["mode"] == "noSelection"
        spec["steps"][2]["transfer"] = selection

        integration = c.call("combine", workspace=ws, ids=[a, b])["runs"][0]["id"]
        links = c.call("runLineage", workspace=ws, id=a)["links"]
        assert any(link["role"] == "integratedReview" and link["id"] == integration for link in links)
        assert any(link["role"] == "receivedBy" and link["id"] == run for link in links)
        assert {link["id"] for link in c.call("runLineage", workspace=ws, id=integration)["links"]} == {a, b}

        retry = start(id=id, step="b")
        waiting = flow_wait(c.call, ws, retry, "review", "approval")
        assert waiting["nodes"]["a"]["state"] == "reused" and waiting["nodes"]["a"]["run"] == a
        new_b = waiting["nodes"]["b"]["run"]
        assert new_b != b
        (path / "state" / "runs" / a / "patch.diff").unlink()
        history = c.call("runLineage", workspace=ws, id=run)
        assert any(row["item"]["kind"] == "patch" and row["availability"] == "removed" for row in history["items"])
        reviewed = preview(retry)
        removed = next(row for row in reviewed["items"] if row["item"]["kind"] == "patch")
        assert removed["item"]["availability"] == "removed" and removed["content"] is None
        approve(retry, reviewed["token"])
        new_run = flow_wait(c.call, ws, retry, "review", "completed")["nodes"]["review"]["run"]
        links = c.call("runLineage", workspace=ws, id=new_run)["links"]
        assert {(link["id"], link["role"]) for link in links} >= {(a, "input"), (new_b, "input"), (run, "retryOf")}

        continued = c.call(
            "start", workspace=ws, runtime="receiver", prompt="Continuação", previous=b, handoff="answer"
        )["id"]
        assert c.terminal(continued)["status"] == "completed"
        assert c.call("runLineage", workspace=ws, id=continued)["links"][0]["role"] == "continuedFrom"
        assert any(
            link["id"] == continued and link["role"] == "continuedIn"
            for link in c.call("runLineage", workspace=ws, id=b)["links"]
        )

        # Hold the ACP handshake open until the configuration changes after approval.
        ready, proceed = path / "ready", path / "proceed"
        fixture = """
const fs=require('fs');
const {createInterface}=require('readline');
(async()=>{for await(const line of createInterface({input:process.stdin})){
  const {method,id,params}=JSON.parse(line);
  const send=(body)=>console.log(JSON.stringify({jsonrpc:'2.0',...body}));
  if(method==='initialize'){
    fs.writeFileSync(process.argv[1],'ready');
    while(!fs.existsSync(process.argv[2])) await new Promise(r=>setTimeout(r,20));
    send({id,result:{protocolVersion:1,agentCapabilities:{}}});
  }
  if(method==='session/new')send({id,result:{sessionId:'controlled'}});
  if(method==='session/prompt'){
    send({method:'session/update',params:{sessionId:'controlled',update:{
      sessionUpdate:'subagent_update',sessionId:'announced',title:'Subagente do fixture'
    }}});
    send({method:'session/update',params:{sessionId:'controlled',update:{
      sessionUpdate:'agent_message_chunk',content:{type:'text',text:params.prompt[0].text}
    }}});
    send({id,result:{stopReason:'end_turn'}});
  }
}})();
"""
        cfg["adapters"][-1] = {
            "id": "receiver", "name": "receiver", "kind": "acp",
            "command": ["node", "-e", fixture, str(ready), str(proceed)],
        }
        c.call("saveConfig", workspace=ws, config=cfg)
        late = start()
        flow_wait(c.call, ws, late, "review", "approval")
        approve(late, preview(late)["token"])
        for _ in range(200):
            if ready.exists():
                break
            time.sleep(0.02)
        assert ready.exists()
        cfg["adapters"][-1]["command"].append("changed")
        c.call("saveConfig", workspace=ws, config=cfg)
        proceed.touch()
        stopped = flow_wait(c.call, ws, late, "review", "approval")["nodes"]["review"]
        assert "Revisão da transferência necessária" in stopped["error"]
        assert "transfer" not in c.call("run", id=stopped["run"])
        assert c.call("details", id=stopped["run"])["result"] == ""
        approve(late, preview(late)["token"])
        delivered = flow_wait(c.call, ws, late, "review", "completed")["nodes"]["review"]["run"]
        assert c.call("run", id=delivered)["transfer"]["version"] == 1
        assert any(event["kind"] == "subagent" for event in c.call("events", id=delivered))
        assert all(link["role"] != "child" for link in c.call("runLineage", workspace=ws, id=delivered)["links"])

        # The checkout revision is part of a review even if no patch is selected.
        spec["steps"][2]["transfer"]["a"].remove("patch")
        interrupted = start()
        waiting = flow_wait(c.call, ws, interrupted, "review", "approval")
        obsolete = preview(interrupted)["token"]
        obsolete_id = waiting["nodes"]["review"]["approvalId"]
        c.call("flowCancel", workspace=ws, id=interrupted)
        flow_wait(c.call, ws, interrupted, "review", "cancelled")
        c.call("flowResume", workspace=ws, id=interrupted)
        resumed = flow_wait(c.call, ws, interrupted, "review", "approval")
        for source in ("a", "b"):
            assert resumed["nodes"][source]["state"] == "reused"
            assert resumed["nodes"][source]["run"] == waiting["nodes"][source]["run"]
        refused(lambda: approve(interrupted, obsolete, approval=obsolete_id), "aprovação mudou")
        refused(lambda: approve(interrupted, obsolete), "mudou")
        approved_checkout = preview(interrupted)["token"]
        checkout_file = c.project / "one.txt"
        original_text = checkout_file.read_text()
        checkout_file.write_text("mudança depois da prévia")
        refused(lambda: approve(interrupted, approved_checkout), "mudou")
        checkout_file.write_text(original_text)
        approve(interrupted, preview(interrupted)["token"])
        flow_wait(c.call, ws, interrupted, "review", "completed")
        spec["steps"][2]["transfer"]["a"].append("patch")

        spec["steps"][1]["approval"] = True
        incompatible = start()
        flow_wait(c.call, ws, incompatible, "a", "completed")
        original = flow_wait(c.call, ws, incompatible, "b", "approval")
        (c.project / "one.txt").write_text("outra base")
        git(c.project, "commit", "-qam", "mudança de base")
        approve(incompatible, step="b")
        for _ in range(100):
            changed = c.call("flowState", workspace=ws, id=incompatible)["nodes"]["b"]
            if changed["state"] == "approval" and changed["inputHash"] != original["nodes"]["b"]["inputHash"]:
                break
            time.sleep(0.05)
        else:
            raise AssertionError(changed)
        approve(incompatible, step="b")
        flow_wait(c.call, ws, incompatible, "review", "approval")
        refused(lambda: preview(incompatible), "Bases de código incompatíveis")
        assert c.call("flowState", workspace=ws, id=incompatible)["nodes"]["review"]["runs"] == []
        c.call("flowCancel", workspace=ws, id=incompatible)
        flow_wait(c.call, ws, incompatible, "review", "cancelled")
        with sqlite3.connect(path / "state" / "ade.sqlite3") as db:
            db.execute("UPDATE runs SET data=json_set(data,'$.finished',1) WHERE id=?", (a,))
        protected = c.call("purgePreview", workspace=ws)
        assert protected["flowAttempts"] == 1 and a not in protected["attempts"]
        assert a not in c.call("purge", workspace=ws, confirm=True, token=protected["token"])

        # Drop only this fixture's flow checkpoints, keeping its run history for the lineage check.
        with sqlite3.connect(path / "state" / "ade.sqlite3") as db:
            db.execute("DELETE FROM state WHERE workspace=? AND key GLOB 'flow:*'", (ws,))
        eligible = c.call("purgePreview", workspace=ws)
        assert a in eligible["attempts"]
        assert a in c.call("purge", workspace=ws, confirm=True, token=eligible["token"])
        lineage = c.call("runLineage", workspace=ws, id=run)
        assert any(link["id"] == a and link["run"] is None for link in lineage["links"])
        assert all(row["availability"] == "removed" for row in lineage["items"] if row["item"]["run"] == a)
        print("OK CLI: seleção por origem, bloqueios, transferência, integração e reaproveitamento")


def exercise_proposal_continuation(path):
    root0 = path / "orbita"
    root1 = path / "outro"
    repo(
        root0,
        {
            "orbita.mjs": "export const ORBITA = 1;\n",
            "obsoleto.txt": "remover\n",
        },
    )
    repo(root1, {"cliente.txt": "raiz 1\n"})

    with Client(path) as c:
        ws = c.call("open", roots=[str(root0), str(root1)], name="Proposta")["id"]
        c.call("trust", workspace=ws, trusted=True)
        cfg = c.call("workspace", workspace=ws)["config"]
        cfg["adapters"] = [
            adapter(
                "maker",
                """fs.mkdirSync('src',{recursive:true});
                fs.writeFileSync('src/limite.mjs','export const limite = v => v > 0;\\n');
                fs.writeFileSync('orbita.mjs','export const ORBITA = 2;\\n');
                fs.unlinkSync('obsoleto.txt');
                console.log('Proposta 1 criada');""",
            ),
            adapter(
                "follower",
                """const content = fs.readFileSync('src/limite.mjs','utf8');
                if(!content.includes('v > 0')) throw Error('Arquivo proposto ausente');
                if(fs.existsSync('obsoleto.txt')) throw Error('Exclusão perdida');
                fs.writeFileSync('src/limite.mjs','export const validarAltitude = v => Number.isFinite(v) && v >= 0;\\n');
                console.log('Proposta 2 atualizada');""",
            ),
        ]
        cfg["agents"] = [
            {"name": a["name"], "id": a["id"], "runtime": a["id"]}
            for a in cfg["adapters"]
        ]
        c.call("saveConfig", workspace=ws, config=cfg)

        first = c.call(
            "start",
            workspace=ws,
            agent="maker",
            mode="isolated",
            root=0,
            prompt="Criar src/limite.mjs",
        )["id"]
        assert c.terminal(first)["status"] == "completed"

        # Original intacto antes de continuar
        assert not (root0 / "src/limite.mjs").exists()
        assert (root0 / "obsoleto.txt").exists()

        # Tentativa de outra raiz deve falhar
        try:
            c.call("proposalCheck", workspace=ws, id=first, root=1)
            raise AssertionError("proposalCheck aceitou outra raiz")
        except RuntimeError:
            pass

        check = c.call("proposalCheck", workspace=ws, id=first, root=0)
        assert check["available"] and not check["expired"] and not check["requiresDecision"]

        child = c.call(
            "start",
            workspace=ws,
            agent="follower",
            mode="isolated",
            root=0,
            previous=first,
            proposalFrom=first,
            proposalVersion=check["version"],
            proposalConflict="fail",
            prompt="Aceitar zero e validar NaN",
        )["id"]
        end_child = c.terminal(child)
        assert end_child["status"] == "completed", end_child
        assert end_child["proposalFrom"] == first

        # Original continua intacto e pai permanece acessível
        assert not (root0 / "src/limite.mjs").exists()
        assert "v > 0" in c.call("diff", id=first, path="src/limite.mjs")["after"]

        # Filha preserva adição atualizada, edição e exclusão
        changes = {item["path"]: item["kind"] for item in c.call("changes", id=child)}
        assert changes == {
            "src/limite.mjs": "added",
            "orbita.mjs": "modified",
            "obsoleto.txt": "deleted",
        }, changes

        # Conflito no original exige decisão
        (root0 / "orbita.mjs").write_text("export const ORBITA = 999;\n")
        conflict_check = c.call("proposalCheck", workspace=ws, id=first, root=0)
        assert conflict_check["requiresDecision"]
        assert conflict_check["conflicts"][0]["path"] == "orbita.mjs"

        try:
            c.call(
                "start",
                workspace=ws,
                agent="follower",
                mode="isolated",
                root=0,
                previous=first,
                proposalFrom=first,
                proposalConflict="fail",
                prompt="Sem decidir conflito",
            )
            raise AssertionError("start sem decisão aceitou conflito")
        except RuntimeError:
            pass

        kept = c.call(
            "start",
            workspace=ws,
            agent="follower",
            mode="isolated",
            root=0,
            previous=first,
            proposalFrom=first,
            proposalConflict="keepProposal",
            prompt="Manter proposta em conflito",
        )["id"]
        assert c.terminal(kept)["status"] == "completed"
        print("OK continuação de proposta isolada, outra raiz, conflito e preservação do original")


if __name__ == "__main__":
    with tempfile.TemporaryDirectory(prefix="ade-contract-") as tmp:
        exercise(Path(tmp))
    with tempfile.TemporaryDirectory(prefix="ade-transfer-") as tmp:
        transfer_contract(Path(tmp))
    with tempfile.TemporaryDirectory(prefix="ade-contract-prop-") as tmp:
        exercise_proposal_continuation(Path(tmp))
