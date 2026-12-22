"""Use the MCP inspector from settings with a real synthetic stdio server."""
from desktop import Path, cli, json, tempfile, testing

ROOT = Path(__file__).resolve().parents[1]


def exercise(d, data):
    ws = cli('sample')['id']
    cli('trust', workspace=ws, trusted=True)
    cfg = cli('workspace', workspace=ws)['config']
    cfg['policy']['commands'] = True
    effect = data / 'effect.txt'
    cfg['adapters'] = [{
        'id': 'inspector', 'name': 'MCP de teste', 'kind': 'mcp',
        'command': ['node', str(ROOT / 'tests/fixtures/mcp-inspector.mjs'),
                    'compatible', str(data / 'pids.json'), str(effect)],
    }]
    cli('saveConfig', workspace=ws, config=cfg)
    d.start()
    d.click('nav [title="Configurações"]')
    d.button('Adaptadores')
    d.button('Inspecionar MCP')
    d.button('Consultar catálogos')
    d.wait("document.querySelector('.mcp-inspector')?.innerText.includes('2025-11-25')")
    d.wait("document.querySelector('.mcp-inspector')?.innerText.includes('Eco ou efeito simulado')")
    assert d.js("return [...document.querySelectorAll('.mcp-inspector button')].find(b=>b.textContent==='Executar chamada de teste').disabled")
    d.text('.mcp-inspector textarea', '{"value":42,"token":"sintetico-sem-prefixo"}')
    d.button('Validar parâmetros')
    d.wait("document.querySelector('.mcp-inspector')?.innerText.includes('Schema e parâmetros')")
    assert not effect.exists()
    d.button('Revisar e exportar relatório')
    d.wait("!!document.querySelector('dialog[aria-label=\"Revisar exportação MCP\"] textarea')")
    cleaned = d.js("return document.querySelector('dialog[aria-label=\"Revisar exportação MCP\"] textarea').value")
    assert 'sintetico-sem-prefixo' not in cleaned
    assert json.loads(cleaned)['input']['arguments']['token'] == '[REMOVIDO]'
    d.button('Cancelar')
    d.wait("!document.querySelector('dialog[aria-label=\"Revisar exportação MCP\"]')")
    secret = 'sk-MCPtestSensitive123456'
    d.text('.mcp-inspector textarea', json.dumps({'value': secret}))
    d.button('Validar parâmetros')
    d.wait("document.querySelector('.mcp-inspector')?.innerText.includes('Parâmetros válidos')")
    d.click('.mcp-inspector input[type=checkbox]')
    d.button('Executar chamada de teste')
    d.wait("document.querySelector('.mcp-inspector')?.innerText.includes('Resultado da chamada')")
    assert effect.read_text() == secret
    assert d.js("return document.querySelector('.mcp-inspector input[type=checkbox]').checked") is False
    d.button('Revisar e exportar relatório')
    d.wait("document.querySelector('dialog[aria-label=\"Revisar exportação MCP\"] textarea') !== null")
    report = d.js("return document.querySelector('dialog[aria-label=\"Revisar exportação MCP\"] textarea').value")
    assert secret not in report and '[REMOVIDO]' in report
    assert json.loads(report)['format'] == 'ade.mcp-inspection/1'
    d.button('Cancelar')
    d.wait("!document.querySelector('dialog[aria-label=\"Revisar exportação MCP\"]')")
    assert d.js("return document.querySelector('.mcp-inspector').closest('dialog').open")
    d.button('Consultar catálogos')
    d.wait("document.querySelector('.mcp-inspector textarea')?.value === '{}'")
    assert not d.js("return document.querySelector('.mcp-inspector input[type=checkbox]').checked")
    d.key('\ue00c')
    d.wait("!document.querySelector('.mcp-inspector')")
    print('OK janela: catálogos, validação, autorização por chamada e revisão sanitizada da exportação')


if __name__ == '__main__':
    with tempfile.TemporaryDirectory(prefix='ade-mcp-window-') as tmp, testing(Path(tmp)) as driver:
        exercise(driver, Path(tmp))
