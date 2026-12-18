"""Verify INC-015 visual flow editor: templates, parallel nodes, SVG edges, drag/keyboard connect,
duplicate/remove, Diagram/Form/JSON sync, cycle & missing-dep rejection, approval & selective reuse."""

import json

from desktop import Path, cli, tempfile, testing


def exercise(d, data):
    ws = cli("sample")["id"]
    cli("trust", workspace=ws, trusted=True)
    log_file = data / "calls.log"
    cfg = cli("workspace", workspace=ws)["config"]
    cfg["adapters"] = [
        {
            "id": "runner",
            "name": "Executor Orbital",
            "kind": "cli",
            "command": [
                "node",
                "-e",
                f"""
                let s = '';
                process.stdin.on('data', c => s += c).on('end', () => {{
                  const fs = require('node:fs');
                  const first = (s.split('\\n').find(l => l.trim()) || 'step').slice(0, 60);
                  fs.appendFileSync({json.dumps(str(log_file))}, first + '\\n');
                  console.log('Concluido: ' + first);
                }});
                """,
            ],
        }
    ]
    cli("saveConfig", workspace=ws, config=cfg)
    cli("saveState", workspace=ws, key="layout", data={"page": "flows"})

    d.start()
    d.screen(1280, 720)
    d.wait("!!document.querySelector('.flow-library')")
    d.button("Novo fluxo")
    d.text('select[aria-label="Como deseja começar?"]', "template")
    d.text('select[aria-label="Modelo de fluxo"]', "desenvolvimento-completo")
    d.wait("document.querySelectorAll('dialog .flow-preview-steps li').length === 5")
    d.button("Criar rascunho")
    d.wait("document.querySelectorAll('.flow-sidebar .step-node').length === 5")
    d.button("Diagrama")
    d.wait("document.querySelectorAll('.flow-canvas-node').length === 5")
    d.wait("document.querySelectorAll('.flow-svg-path').length === 5")
    assert "Paralelo" in d.js("return document.querySelector('.flow-canvas-wrap').innerText")

    # 2. Switch all 5 steps to runtime 'runner' via synchronized inspector form
    for step_id in ["planejamento", "backend", "frontend", "testes", "revisao-humana"]:
        d.click(f'[data-edit-step="{step_id}"] .flow-node-select')
        d.js("""
            const sel = document.querySelector('.flow-inspector select[aria-label="Runtime da etapa"]');
            sel.value = 'runner';
            sel.dispatchEvent(new Event('change', { bubbles: true }));
        """)

    # 3. Duplicate "Backend" into parallel sibling, verify 6 nodes, then remove the duplicate
    d.click('[data-edit-step="backend"] .flow-node-select')
    d.click('.flow-inspector [title="Duplicar etapa"]')
    d.wait("document.querySelectorAll('.flow-canvas-node').length === 6")
    assert "Backend (cópia)" in d.js("return document.querySelector('.flow-canvas-wrap').innerText")
    d.click('.flow-inspector [title="Remover etapa"]')
    d.wait("document.querySelectorAll('.flow-canvas-node').length === 5")
    d.capture("inc015-diagram-1280")

    # 4. Verify sync across Diagrama, Formulário, and JSON + save & reopen
    d.button("Lista de etapas")
    d.wait("!document.querySelector('.flow-canvas-wrap') && !!document.querySelector('.config-scroll .form-body')")
    d.button("Diagrama")
    d.wait("!!document.querySelector('.flow-canvas-wrap')")
    d.button("Salvar")
    d.wait("document.body.innerText.includes('Fluxo validado e salvo.')")

    # Navigate away and back to Flows to confirm persisted spec in all 3 views
    d.click('nav [title="Explorador"]')
    d.wait("!!document.querySelector('.editor-home') || !!document.querySelector('.cm-editor')")
    d.click('nav [title="Fluxos"]')
    d.click('[data-flow="desenvolvimento-completo"]')
    d.button("Diagrama")
    d.wait("document.querySelectorAll('.flow-canvas-node').length === 5")
    d.button("JSON")
    d.wait("!!document.querySelector('dialog[open] textarea')")
    saved_json = json.loads(d.js("return document.querySelector('dialog[open] textarea').value"))
    assert len(saved_json["steps"]) == 5
    assert saved_json["steps"][3]["after"] == ["backend", "frontend"]
    assert saved_json["steps"][4]["approval"] is True

    # 5. Reject missing dependency and cycle in JSON validation dialog
    bad_dep = json.loads(json.dumps(saved_json))
    bad_dep["steps"][1]["after"] = ["inexistente"]
    d.text("dialog[open] textarea", json.dumps(bad_dep, indent=2))
    d.button("Validar e salvar")
    d.wait("!!document.querySelector('dialog[open] [role=alert]')")
    assert "inexistente" in d.js("return document.querySelector('dialog[open] [role=alert]').innerText")
    d.capture("inc015-validation-error")

    bad_cycle = json.loads(json.dumps(saved_json))
    bad_cycle["steps"][0]["after"] = ["revisao-humana"]
    d.text("dialog[open] textarea", json.dumps(bad_cycle, indent=2))
    d.button("Validar e salvar")
    d.wait("document.querySelector('dialog[open] [role=alert]')?.innerText.includes('Ciclo')")
    d.key("\ue00c")
    d.wait("!document.querySelector('dialog[open]')")

    # 6. Reject cycle via keyboard connect in Diagram
    d.click('[data-edit-step="revisao-humana"] .flow-node-actions button')
    d.wait("!!document.querySelector('.flow-connect-banner')")
    d.click('[data-edit-step="planejamento"] .flow-node-select')
    d.wait("document.body.innerText.includes('ciclo')")

    # 7. Resize to 1000x680 and confirm responsive split
    d.screen(1000, 680)
    d.wait("document.querySelector('.flow-canvas-wrap').clientWidth > 100 && document.querySelector('.flow-inspector').clientWidth > 100")
    d.capture("inc015-editor-1000")

    # 8. Execute 5-step workflow, approve human review, and selectively re-run 'testes' checking reuse
    d.screen(1280, 720)
    d.button("Executar fluxo")
    d.button("Confirmar e executar")
    d.wait("!!document.querySelector('[data-step=revisao-humana] .approval')")
    assert d.js("return document.querySelectorAll('.flow-board .completed').length") == 4
    d.click('[data-step="revisao-humana"] > button')
    d.button("Aprovar")
    d.wait("document.querySelectorAll('.flow-board .completed').length === 5")
    initial_calls = len(log_file.read_text().strip().splitlines())
    assert initial_calls == 5, initial_calls

    d.click('[data-step="testes"] > button')
    d.click('[title="Reexecutar etapa"]')
    d.wait("!!document.querySelector('[data-step=planejamento] .reused') && !!document.querySelector('[data-step=backend] .reused') && !!document.querySelector('[data-step=frontend] .reused')")
    d.wait("!!document.querySelector('[data-step=testes] .completed') && document.querySelectorAll('.flow-board .completed').length === 1")
    d.capture("inc015-monitor-reused")
    total_calls = len(log_file.read_text().strip().splitlines())
    assert total_calls == 6, total_calls
    print("OK editor visual de fluxos: diagrama, paralelismo, duplicação, sync 3 formatos, ciclos/deps, aprovação e reuso")

    exercise_library(d, ws)


def exercise_library(d, ws):
    source_id = "desenvolvimento-completo"
    target_id = "correcao-verificada"
    source = next(f for f in d.call("workspace", workspace=ws)["flows"] if f["id"] == source_id)
    d.js("document.querySelectorAll('.toast button[title=Dispensar]').forEach(button => button.click())")
    d.click('nav [title="Explorador"]')
    d.click('nav [title="Fluxos"]')
    d.screen(1000, 680)
    d.text('.flow-library input[type="search"]', "não existe")
    d.wait("document.querySelector('.flow-library [role=status]')?.innerText.includes('Nenhum')")
    d.text('.flow-library input[type="search"]', "")
    d.button("Novo fluxo")
    d.text('select[aria-label="Como deseja começar?"]', "template")
    d.text('select[aria-label="Modelo de fluxo"]', target_id)
    d.wait("document.querySelector('dialog .flow-preview-steps')?.innerText.includes('Aprovação manual')")
    d.capture("inc020-fluxo-modelo")
    d.button("Criar rascunho")
    d.wait("document.querySelectorAll('.flow-sidebar .step-node').length === 3")
    d.js("document.querySelector('.config-scroll label input').focus()")
    d.key("\ue009", "a")
    d.type_keys("Diagnostico inicial")
    d.wait("document.querySelector('.flow-sidebar button[aria-current=true]')?.innerText.includes('Diagnostico inicial')")

    d.button("Adicionar etapa")
    d.text('select[aria-label="Origem da etapa"]', "saved")
    d.text('select[aria-label="Fluxo de origem"]', source_id)
    d.text('select[aria-label="Etapa de origem"]', "revisao-humana")
    d.wait("document.querySelector('.flow-copy-preview')?.innerText.includes('Aprovação manual')")
    d.click("dialog fieldset label:nth-child(2) input")
    d.capture("inc020-fluxo-copiar-etapa")
    d.button("Inserir etapa")
    d.wait("document.querySelectorAll('.flow-sidebar .step-node').length === 4")
    d.click('[title="Mover etapa antes"]')
    d.wait("document.querySelector('.flow-sidebar .step-node:nth-of-type(3)')?.innerText.includes('Revisão humana')")
    assert d.js("return document.querySelector('.flow-sidebar button[aria-current=true]').textContent.includes('Começa após: Correção')")
    d.capture("inc020-fluxo-etapas")

    d.button("Adicionar etapa")
    d.text('select[aria-label="Origem da etapa"]', "template")
    d.text('select[aria-label="Modelo de origem"]', "revisao-paralela")
    d.text('select[aria-label="Etapa de origem"]', "seguranca")
    d.button("Inserir etapa")
    d.wait("document.querySelectorAll('.flow-sidebar .step-node').length === 5")

    d.button("Todos os fluxos")
    d.wait("document.querySelector('dialog h2')?.innerText === 'Alterações sem salvar'")
    d.button("Continuar editando")
    assert len(d.call("workspace", workspace=ws)["flows"]) == 1
    d.button("Todos os fluxos")
    d.button("Salvar e voltar")
    d.wait(f"!!document.querySelector('[data-flow={target_id}]')")
    saved = {f["id"]: f for f in d.call("workspace", workspace=ws)["flows"]}
    assert saved[source_id] == source
    steps = saved[target_id]["steps"]
    assert steps[0]["name"] == "Diagnostico inicial"
    assert steps[2]["id"] == "revisao-humana" and steps[2]["after"] == ["correcao"] and steps[2]["approval"]
    assert steps[3]["id"] == "verificacao" and steps[3]["after"] == ["correcao"]
    assert steps[4]["id"] == "seguranca" and steps[4]["after"] == []

    d.button("Novo fluxo")
    d.text('select[aria-label="Como deseja começar?"]', "saved")
    d.text('select[aria-label="Fluxo de origem"]', target_id)
    d.button("Criar rascunho")
    d.wait("document.querySelector('.flow-editor-heading input')?.value.endsWith('(cópia)')")
    d.button("Todos os fluxos")
    d.click(f'[data-flow="{target_id}"]')
    d.wait("document.querySelector('.flow-editor-toolbar [role=status]')?.innerText === 'Salvo'")
    assert d.js("return document.querySelectorAll('.flow-sidebar .step-node').length") == 5
    d.click('nav [title="Execuções"]')
    d.key("\ue009", "l")
    d.wait("!!document.querySelector('select[aria-label=\"Modo da tarefa\"] option[value=flow]')")
    d.text('select[aria-label="Modo da tarefa"]', "flow")
    d.button("Executar fluxo")
    d.text('select[aria-label="Fluxo salvo"]', target_id)
    assert d.js("return document.querySelector('select[aria-label=\"Fluxo salvo\"]').value") == target_id
    d.button("Cancelar")
    print("OK biblioteca, criação por modelo, cópia entre fluxos, dependências e rascunho protegido")


if __name__ == "__main__":
    with (
        tempfile.TemporaryDirectory(prefix="ade-inc015-") as tmp,
        testing(Path(tmp)) as driver,
    ):
        exercise(driver, Path(tmp))
