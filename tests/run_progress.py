"""Observe real events, partial changes and stage isolation in the Tauri window."""

from desktop import Path, cli, json, tempfile, testing, time


def exercise(d, data):
    workspace = cli("sample")
    ws = workspace["id"]
    root = Path(workspace["roots"][0])
    release = data / "liberar"
    cli("trust", workspace=ws, trusted=True)
    cfg = cli("workspace", workspace=ws)["config"]
    cfg["adapters"] = []
    scripts = {
        "main": f"""
            process.stdin.resume()
            const fs = require('node:fs')
            fs.writeFileSync('andamento.txt', 'Alteração parcial da órbita\\n')
            for(let i=0; i<80; i++) console.log('Validação orbital ' + i + ' — conferindo os dados do contrato')
            let n = 81
            const t = setInterval(() => {{
                if (fs.existsSync({json.dumps(str(release))})) process.exit(0)
                console.log('Validação orbital ' + n++)
            }}, 120)
        """,
        "parallel": "process.stdin.resume(); setTimeout(() => process.exit(0), 60000)",
        "done": "process.stdin.resume(); console.log('Contrato consultado')",
        "error": "process.stdin.resume(); console.error('Teste orbital falhou'); process.exit(5)",
    }
    for name, code in scripts.items():
        cfg["adapters"].append({"id": name, "name": name, "kind": "cli", "command": ["node", "-e", code]})
    cfg["profiles"] = [{"id": "verify", "name": "Verificação orbital", "checks": [
        "node -e \"setTimeout(() => console.log('Verificação concluída'), 2400)\""
    ]}]
    cli("saveConfig", workspace=ws, config=cfg)

    def step(key, label, runtime, *, after=(), approval=False, mode="read", profile=""):
        return {
            "id": key, "name": label, "after": list(after), "condition": "success",
            "approval": approval, "attempts": 1,
            "task": {"runtime": runtime, "prompt": label, "mode": mode, "profile": profile},
        }

    spec = {
        "id": "andamento", "name": "Validação orbital", "version": 1, "timeout": 95,
        "steps": [
            step("consulta", "Consultar contrato", "done"),
            step("validar", "Validar altitude", "main", mode="isolated", profile="verify"),
            step("paralela", "Análise paralela", "parallel"),
            step("falha", "Conferir rejeições", "error", after=("validar", "consulta"), approval=True),
        ],
    }
    cli("saveState", workspace=ws, key="flows", data=[spec])
    d.start()
    d.screen(1280, 720)
    d.click('nav [title="Fluxos"]')
    d.click(f'[data-flow="{spec["id"]}"]')
    d.button("Executar fluxo")
    d.button("Confirmar e executar")
    d.wait("!!document.querySelector('[data-step=validar] .running') && !!document.querySelector('[data-step=paralela] .running')")
    d.wait("!!document.querySelector('[data-step=consulta] .completed')")
    assert d.js("return !!document.querySelector('[data-step=falha] .pending')")

    def select(key):
        d.click(f'[data-step="{key}"] > button')

    select("paralela")
    d.wait("!!document.querySelector('.flow-detail .run-progress .status.running')")
    assert "US$" not in d.js("return document.querySelector('.flow-detail').innerText")
    assert "tokens" not in d.js("return document.querySelector('.flow-detail').innerText")
    (batch,) = d.call("flowList", workspace=ws)
    ids = {step: node.get("run") for step, node in batch["nodes"].items()}
    d.button("Cancelar execução")
    d.wait("!!document.querySelector('[data-step=paralela] .cancelled')")
    assert d.call("run", id=ids["paralela"])["status"] == "cancelled"
    assert d.call("run", id=ids["validar"])["status"] == "running"

    select("consulta")
    d.wait("!!document.querySelector('.flow-detail .flow-technical')")
    d.js("document.querySelector('[data-step=validar] > button').focus()")
    d.key(" ")
    d.wait("document.querySelector('.flow-detail h2')?.textContent === 'Validar altitude'")
    d.wait("!!document.querySelector('.flow-detail .flow-technical')")
    d.screen(980, 680)
    d.wait("document.querySelector('.flow-board').clientWidth > 100 && document.querySelector('.flow-detail').clientWidth > 100")
    assert d.js("return document.querySelectorAll('.flow-detail .run-progress').length") == 1
    assert d.js("return document.querySelectorAll('.flow-detail .run-progress [role=status]').length") == 1
    d.capture("inc012-flow-running")
    d.button("Abrir conversa")
    d.wait("!!document.querySelector('.run-view .thread .answer pre') && !!document.querySelector('.run-view .thread .run-progress .status.running')")
    d.wait("document.querySelector('.run-view .thread-body').scrollHeight > document.querySelector('.run-view .thread-body').clientHeight + 40")
    d.wait("document.querySelector('.run-view .thread-body').scrollTop > 40")
    d.js("document.querySelector('.run-view .thread-body').scrollTop = 0")
    d.wait("Array.from(document.querySelectorAll('button')).some(b => b.textContent.includes('Voltar à atividade recente'))")
    frozen = d.js("return document.querySelector('.run-view .thread .answer pre').textContent")
    previous = d.call("events", id=ids["validar"], limit=1)[0]["seq"]
    end = time.monotonic() + 4
    while d.call("events", id=ids["validar"], limit=1)[0]["seq"] <= previous + 4:
        assert time.monotonic() < end
        time.sleep(0.08)
    assert d.js("return document.querySelector('.run-view .thread-body').scrollTop") == 0
    assert d.js("return document.querySelector('.run-view .thread .answer pre').textContent") == frozen
    assert not d.js("return !!document.querySelector('.run-view .thread .event-item')")

    d.button("Ver alterações parciais")
    d.button("andamento.txt")
    d.wait("document.querySelector('dialog pre')?.innerText.includes('Alteração parcial da órbita')")
    d.capture("inc012-partial")
    assert not (root / "andamento.txt").exists()
    d.key("\ue00c")
    d.wait("!document.querySelector('dialog[open]')")
    assert d.js("return document.querySelector('.run-view .thread-body').scrollTop") == 0
    d.button("Voltar à atividade recente")
    d.wait("document.querySelector('.run-view .thread-body').scrollTop > 40")
    d.screen(1280, 720)
    d.capture("inc012-run-live")

    release.touch()
    d.wait("!!document.querySelector('.run-view .thread .run-progress .status.waiting')")
    d.button("Ver decisão pendente")
    d.button("Permitir uma vez")
    d.wait("document.querySelector('.run-view .run-progress')?.innerText.includes('Executando verificação')")
    d.capture("inc012-check")
    d.wait("!!document.querySelector('.run-view .run-progress .status.completed')")
    d.wait("document.querySelector('.run-view .run-progress')?.innerText.includes('verificação(ões) recente(s)')")
    assert not (root / "andamento.txt").exists()

    d.click('[title="Ver fluxo da tarefa"]')
    d.wait("!!document.querySelector('[data-step=falha] .approval')")
    select("falha")
    d.capture("inc012-flow-approval")
    d.button("Aprovar")
    d.wait("!!document.querySelector('[data-step=falha] .failed')")
    assert "Teste orbital falhou" in d.js("return document.querySelector('.flow-detail').innerText")
    d.capture("inc012-flow-failed")
    d.click('[title="Reexecutar etapa"]')
    d.wait("!!document.querySelector('[data-step=consulta] .reused')")
    assert d.js("return !!document.querySelector('.flow-board') && !!document.querySelector('.flow-detail')")
    d.capture("inc012-flow-reused")
    d.button("Cancelar fluxo")
    print("OK andamento, aprovação, testes, falha, reuso, métricas ausentes, prévia parcial e cancelamento isolado")


if __name__ == "__main__":
    with (
        tempfile.TemporaryDirectory(prefix="ade-inc012-") as tmp,
        testing(Path(tmp)) as driver,
    ):
        exercise(driver, Path(tmp))
