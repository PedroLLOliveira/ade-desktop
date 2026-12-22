"""Inspect stdio MCP without a model, including permissions and process cleanup."""
import json
import os
import tempfile
import time
import uuid
from pathlib import Path

from driver import Client, ROOT


def reject(action, text):
    try:
        action()
    except RuntimeError as error:
        assert text in str(error), error
    else:
        raise AssertionError('Expected rejection: ' + text)


def exercise(c, data):
    cfg = c.call('workspace', workspace=c.ws)['config']
    cfg['policy']['commands'] = True
    pids, effect = data / 'pids.json', data / 'effect.txt'

    def configure(mode='compatible'):
        cfg['adapters'] = [{
            'id': 'inspect', 'name': 'Inspeção', 'kind': 'mcp',
            'command': ['node', str(ROOT / 'tests/fixtures/mcp-inspector.mjs'), mode, str(pids), str(effect)],
        }]
        c.call('saveConfig', workspace=c.ws, config=cfg)
        pids.unlink(missing_ok=True)
        effect.unlink(missing_ok=True)

    def inspect(op='catalog', **values):
        return c.call('mcpInspect', workspace=c.ws, root=0, environment='local',
                      id='inspect', request=str(uuid.uuid4()), op=op, **values)

    def stopped():
        for pid in json.loads(pids.read_text()):
            for _ in range(100):
                try:
                    os.kill(pid, 0)
                    status = Path(f'/proc/{pid}/stat')
                    if status.exists() and status.read_text().split(') ')[1].startswith('Z'):
                        break
                except (FileNotFoundError, ProcessLookupError):
                    break
                time.sleep(.02)
            else:
                raise AssertionError(f'Process still running: {pid}')

    configure()
    displayed = {
        'command': cfg['adapters'][0]['command'],
        'root': str(c.project.resolve()),
        'environment': next(env for env in cfg['environments'] if env['id'] == 'local'),
    }
    for changed in ({'command': ['outro']}, {'root': 'outra'},
                    {'environment': {**displayed['environment'], 'path': 'outra'}}):
        reject(lambda: inspect(expectedDestination={**displayed, **changed}), 'destino mudou')
        assert not pids.exists()
    catalog = inspect(expectedDestination=displayed)
    assert catalog['ok'] and catalog['catalog']['protocol'] == '2025-11-25', catalog
    assert len(catalog['catalog']['tools']) == 1
    assert catalog['catalog']['resources'][0]['uri'] == 'fixture://readme'
    assert catalog['catalog']['prompts'][0]['name'] == 'review'
    assert catalog['catalog']['resourceTemplates'][0]['uriTemplate'] == 'fixture://{path}'
    stopped()
    target = {k: catalog[k] for k in ('key', 'target')}
    args = {**target, 'tool': 'echo', 'arguments': {'value': 'CONFIDENCIAL_DO_USUARIO'}}
    assert inspect('validate', **args)['stage'] == 'validated'
    assert not effect.exists()
    reject(lambda: inspect('call', **args), 'Confirme')
    for bad in ({}, {'value': 1}, {'value': ''}, {'value': 'ok', 'extra': True}):
        result = inspect('call', **{**args, 'arguments': bad}, confirmed=True)
        assert not result['ok'] and result['stage'] == 'schema', result
        assert not effect.exists()
        stopped()
    result = inspect('call', **args, confirmed=True)
    assert result['ok'] and result['result']['content'][0]['text'] == args['arguments']['value']
    assert effect.read_text() == args['arguments']['value']
    stopped()

    # Changing a saved command must reject the old approval before starting the new executable.
    configure('toolError')
    reject(lambda: inspect('call', **args, confirmed=True), 'destino mudou')
    assert not pids.exists() and not effect.exists()

    configure('drift')
    catalog = inspect()
    effect.write_text('catálogo alterado')
    result = inspect('call', **{k: catalog[k] for k in ('key', 'target')},
                     tool='echo', arguments={'value': 'efeito indevido'}, confirmed=True)
    assert result['stage'] == 'negotiation' and not result['ok'], result
    assert effect.read_text() == 'catálogo alterado'
    stopped()
    configure('noTools')
    catalog = inspect()
    assert catalog['ok'] and catalog['catalog']['tools'] == [], catalog
    stopped()

    configure('noTemplates')
    catalog = inspect()
    assert catalog['ok'] and catalog['catalog']['resourceTemplates'] == [], catalog
    stopped()

    for mode, stage in [('incompatible', 'negotiation'), ('invalid', 'transport'),
                        ('exit', 'transport'), ('cursor', 'transport'), ('timeout', 'timeout')]:
        configure(mode)
        result = inspect()
        assert not result['ok'] and result['stage'] == stage, (mode, result)
        assert 'CONFIDENCIAL' not in json.dumps(result)
        stopped()

    for mode, stage in [('external', 'schema'), ('badSchema', 'schema'),
                        ('rpcError', 'execution'), ('badResult', 'execution'),
                        ('toolError', 'execution'), ('callTimeout', 'timeout')]:
        configure(mode)
        catalog = inspect()
        result = inspect('call', **{k: catalog[k] for k in ('key', 'target')},
                         tool='echo', arguments={'value': 'value'}, confirmed=True)
        assert not result['ok'] and result['stage'] == stage, (mode, result)
        assert 'CONFIDENCIAL' not in json.dumps(result)
        stopped()

    cfg['policy']['concurrency'] = 1
    configure('timeout')
    request = str(uuid.uuid4())
    c.proc.stdin.write(json.dumps({'id': 'inspection', 'method': 'mcpInspect', 'params': {
        'workspace': c.ws, 'root': 0, 'environment': 'local', 'id': 'inspect',
        'request': request, 'op': 'catalog',
    }}) + '\n')
    c.proc.stdin.flush()
    for _ in range(100):
        if pids.exists():
            break
        time.sleep(.02)
    assert pids.exists()
    reject(inspect, 'Limite de inspeções')
    reject(lambda: c.call('mcpInspectCancel', workspace='different', request=request), 'outro workspace')
    c.call('mcpInspectCancel', workspace=c.ws, request=request)
    result = c.wait(lambda row: row.get('id') == 'inspection')['result']
    assert result['stage'] == 'cancelled', result
    stopped()

    configure()
    cfg['policy']['commands'] = False
    c.call('saveConfig', workspace=c.ws, config=cfg)
    reject(inspect, 'política bloqueia')
    assert not pids.exists()
    cfg['policy']['commands'] = True
    cfg['policy']['offline'] = True
    c.call('saveConfig', workspace=c.ws, config=cfg)
    reject(inspect, 'sem rede')
    cfg['policy']['offline'] = False
    cfg['policy']['requireSandbox'] = True
    c.call('saveConfig', workspace=c.ws, config=cfg)
    reject(inspect, 'contêiner')
    cfg['policy']['requireSandbox'] = False
    cfg['adapters'][0]['disabled'] = True
    c.call('saveConfig', workspace=c.ws, config=cfg)
    reject(inspect, 'Ative')
    cfg['adapters'][0]['disabled'] = False
    c.call('saveConfig', workspace=c.ws, config=cfg)
    c.call('trust', workspace=c.ws, trusted=False)
    reject(inspect, 'Autorize')
    c.call('trust', workspace=c.ws, trusted=True)
    cfg['adapters'][0]['command'] = ['ade-executable-absent']
    c.call('saveConfig', workspace=c.ws, config=cfg)
    assert inspect()['stage'] == 'initialization'

    report = json.dumps({'format': 'ade.mcp-inspection/1', 'result': 'revisado'})
    export = dict(workspace=c.ws, folder=str(data), content=report)
    reject(lambda: c.call('mcpInspectExport', **export), 'Revise')
    saved = c.call('mcpInspectExport', **export, reviewed=True)
    assert Path(saved).read_text() == report
    assert c.call('runs', workspace=c.ws) == []
    for path in (data / 'state').rglob('*'):
        if path.is_file():
            assert b'CONFIDENCIAL_DO_' not in path.read_bytes(), path
    print('OK MCP: catálogos, schema offline, confirmação, efeitos, erros, timeout, cancelamento, políticas, exportação e encerramento da árvore')


if __name__ == '__main__':
    with tempfile.TemporaryDirectory(prefix='ade-mcp-inspector-') as tmp:
        data = Path(tmp)
        with Client(data) as client:
            exercise(client, data)
