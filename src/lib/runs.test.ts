import { describe, expect, it } from 'vitest'
import {
  questionReady,
  adjustmentMessages,
  questionValue,
  togglePick,
  describeApproval,
  unwrapShell,
  formAnswer,
  formFields,
  interactionKind,
  mergeRun,
  liveOutput,
  taskContextRevision,
  runActivity,
  flowLevels,
  missingFields,
  pendingPermission,
  aggregateTaskMetrics,
  pruneRecord,
  proposedFlow,
  pushNavEntry,
  resolveReviewRun,
  resolveTaskSelection,
  taskIdOf,
  taskRunsOf,
} from './runs'
import type { Run, RunEvent, Step } from './types'

it('deriva o progresso da tentativa pelos eventos e ignora atividades de sessões filhas', () => {
  const rows: RunEvent[] = [
    {
      seq: 1,
      ts: 100,
      kind: 'plan',
      data: { steps: [{ status: 'completed' }, { status: 'in_progress', content: 'Validar' }] },
    },
    { seq: 2, ts: 200, kind: 'tool', data: { path: 'src/orbita.mjs' } },
    { seq: 3, ts: 300, kind: 'checkStarted', data: { operation: 'a', command: 'Teste A' } },
    { seq: 4, ts: 400, kind: 'check', data: { operation: 'a', code: 1 } },
    { seq: 5, ts: 500, kind: 'checkStarted', data: { operation: 'b', command: 'Teste B' } },
    { seq: 6, ts: 600, kind: 'changes', data: { child: 'outra', count: 10 } },
  ]
  expect(runActivity(rows)).toMatchObject({
    last: { label: 'Verificação iniciada', ts: 500 },
    checked: 1,
    checkFailures: 1,
    check: 'Teste B',
    plan: { done: 1, total: 2 },
    step: 'Validar',
    path: 'src/orbita.mjs',
    files: undefined,
  })
  expect(runActivity([])).toMatchObject({
    last: undefined,
    check: undefined,
    plan: undefined,
    files: undefined,
  })
})

it('mantém etapas paralelas no mesmo nível e junta dependências no nível seguinte', () => {
  const steps = [
    { id: 'testes', after: ['api', 'interface'] },
    { id: 'interface', after: ['plano'] },
    { id: 'plano', after: [] },
    { id: 'api', after: ['plano'] },
  ] as Step[]
  expect(flowLevels(steps).map((level) => level.map((s) => s.id))).toEqual([
    ['plano'],
    ['interface', 'api'],
    ['testes'],
  ])
})

const stream = (text: string, kind = 'message', child = false): RunEvent => ({
  data: { text, child },
  kind,
  seq: 1,
  ts: 1,
})
it('não mostra uma autorização já respondida enquanto chega o próximo pedido', () => {
  const first = stream('Primeira', 'permission')
  const decision = stream('Sim', 'decision')
  const next = stream('Segunda', 'permission')
  expect(pendingPermission([first, stream('Filha', 'permission', true)])).toBe(first)
  expect(pendingPermission([first, decision, stream('Mensagem')])).toBeUndefined()
  expect(pendingPermission([first, decision, next])).toBe(next)
})

it('preserva quebras da CLI e separa mensagens sem uma quebra final', () => {
  expect(liveOutput([stream('uma\n'), stream('duas'), stream('três')])).toEqual({
    text: 'uma\nduas\ntrês',
    truncated: false,
  })
})
it('monta a cauda do fluxo principal sem cortar pares substitutos Unicode', () => {
  const events = [stream('abc😀', 'delta'), stream('aux', 'delta', true), stream('def', 'delta')]
  expect(liveOutput(events, 4)).toEqual({ text: 'def', truncated: true })
  expect(liveOutput(events, 6)).toEqual({ text: 'c😀def', truncated: true })
})

describe('eventos e resposta de start podem chegar fora de ordem', () => {
  const first = { id: '1', revision: 0, finished: null, status: 'queued', created: 10 } as Run
  const started = { ...first, revision: 1, status: 'running' } as Run
  const done = { ...first, revision: 7, finished: 20, status: 'completed' } as Run
  it('conserva o término mesmo que a resposta de entrada na fila chegue depois', () => {
    const rows = [done]
    expect(mergeRun(rows, first)).toBe(rows)
    expect(mergeRun(rows, started)).toBe(rows)
  })
  it('atualiza a tentativa, sem duplicar itens nem reordenar as anteriores', () => {
    const rows = [{ ...first, id: '2', created: 30 }, first]
    expect(mergeRun(mergeRun(rows, started), done)).toEqual([rows[0], done])
  })
})

it('lê o esquema do conector e monta só o que foi preenchido', () => {
  const fields = formFields({
    type: 'object',
    required: ['titulo'],
    properties: {
      titulo: { type: 'string' },
      nivel: { type: 'string', enum: ['a', 'b'] },
      ativo: { type: 'boolean' },
      qtd: { type: 'integer' },
    },
  })
  expect(fields.map((f) => f.type)).toEqual(['text', 'choice', 'boolean', 'number'])
  expect(missingFields(fields, {}).map((f) => f.key)).toEqual(['titulo'])
  expect(formAnswer(fields, { titulo: 'x', qtd: '3', ativo: true, nivel: '' })).toEqual({
    titulo: 'x',
    qtd: 3,
    ativo: true,
  })
  expect(formFields(null)).toEqual([])
})
it('classifica pedidos antigos sem tipo como aprovação', () => {
  const event = (kind?: string): RunEvent => ({ seq: 1, ts: 1, kind: 'permission', data: { kind } })
  expect(interactionKind(event())).toBe('approval')
  expect(interactionKind(event('authorization'))).toBe('authorization')
  expect(interactionKind(event('desconhecido'))).toBe('approval')
})

it('mostra o comando sem o invólucro do shell e os fatos principais', () => {
  expect(unwrapShell("/usr/bin/zsh -lc 'mkdir ~/x'")).toBe('mkdir ~/x')
  expect(unwrapShell("bash -c 'echo '\\''oi'\\'''")).toBe("echo 'oi'")
  expect(unwrapShell('ls -la')).toBe('ls -la')
  const view = describeApproval({
    command: "/usr/bin/zsh -lc 'mkdir ~/x'",
    cwd: '/repo',
    network: null,
    reason: 'Você autoriza?',
  })
  expect(view).toEqual({ reason: 'Você autoriza?', code: 'mkdir ~/x', facts: [['Diretório', '/repo']] })
  expect(describeApproval({ tool: 'Bash', input: { command: 'gh issue create' } })).toMatchObject({
    code: 'gh issue create',
    facts: [['Ferramenta', 'Bash']],
  })
  expect(describeApproval({ argv: ['git', 'push'] }).code).toBe('git push')
  expect(describeApproval({}).facts).toEqual([])
})

it('combina escolhas e texto livre conforme o tipo de pergunta', () => {
  expect(togglePick(false, ['a'], 'b')).toEqual(['b'])
  expect(togglePick(true, ['a'], 'b')).toEqual(['a', 'b'])
  expect(togglePick(true, ['a', 'b'], 'a')).toEqual(['b'])
  expect(questionValue(false, { picked: ['a'], other: '' })).toBe('a')
  expect(questionValue(false, { picked: ['a'], other: ' outra ' })).toBe('outra')
  expect(questionValue(true, { picked: ['a', 'b'], other: 'c' })).toEqual(['a', 'b', 'c'])
  expect(questionReady(true, { picked: [], other: '' })).toBe(false)
  expect(questionReady(false, { picked: [], other: '' })).toBe(false)
  expect(questionReady(false, { picked: [], other: 'x' })).toBe(true)
})

describe('helpers de tarefa unificada e navegação', () => {
  const mk = (over: Partial<Run>): Run =>
    ({
      revision: 1,
      id: 'r1',
      session: 's1',
      workspace: 'ws-1',
      root: 0,
      prompt: 'Tarefa',
      agent: 'a',
      runtime: 'claude',
      model: '',
      environment: 'local',
      profile: '',
      mode: 'read',
      status: 'completed',
      created: 10,
      started: 10,
      finished: 25,
      attempt: 1,
      parent: null,
      previous: null,
      nativeId: null,
      base: null,
      error: null,
      exitCode: 0,
      tokens: null,
      cost: null,
      toolCalls: 0,
      pid: null,
      flow: null,
      step: null,
      summary: '',
      fingerprint: null,
      ...over,
    }) as Run

  it('agrupa por taskId mesmo com troca de runtime/session e seleciona tentativa ativa', () => {
    const r1 = mk({ id: 'r1', session: 's1', taskId: 't1', attempt: 1, created: 10 })
    const r2 = mk({ id: 'r2', session: 's2', taskId: 't1', attempt: 2, created: 20, status: 'waiting' })
    const other = mk({ id: 'r3', session: 's3', taskId: 't2', attempt: 1, created: 30, mode: 'isolated' })

    expect(taskIdOf(r1)).toBe('t1')
    expect(taskIdOf({ session: 'legacy' })).toBe('legacy')
    expect(taskRunsOf([r1, other, r2], 't1').map((r) => r.id)).toEqual(['r2', 'r1'])
    expect(resolveTaskSelection([r1, r2, other], 't1', 'r1')).toBe('r1')
    expect(resolveTaskSelection([r1, r2, other], 't1')).toBe('r2')
    expect(resolveTaskSelection([r1, other], 't1')).toBe('r1')
  })

  it('isola a revisão na tarefa ativa sem misturar cópias isoladas de outra tarefa', () => {
    const t1Read = mk({ id: 'r1', taskId: 't1', mode: 'read' })
    const t2Iso = mk({ id: 'r2', taskId: 't2', mode: 'isolated' })
    expect(resolveReviewRun([t1Read, t2Iso], 'r1', 't1')).toEqual({ run: undefined, taskRuns: [] })
    expect(resolveReviewRun([t1Read, t2Iso], 'r2', 't2').run?.id).toBe('r2')
    expect(resolveReviewRun([t1Read, t2Iso], 'r1').run?.id).toBe('r2')
  })

  it('mantém histórico de navegação deduplicado, registros podados e métricas somente conhecidas', () => {
    const stack = pushNavEntry([], { page: 'runs', taskId: 't1', runId: 'r1' })
    const dedup = pushNavEntry(stack, { page: 'runs', taskId: 't1', runId: 'r1' })
    expect(dedup).toHaveLength(1)
    const next = pushNavEntry(dedup, { page: 'review', taskId: 't1', runId: 'r1' }, 2)
    expect(next).toHaveLength(2)

    const pruned = pruneRecord({ a: '1', b: '2' }, 'c', '3', 2)
    expect(Object.keys(pruned)).toEqual(['b', 'c'])

    const unknownMetrics = aggregateTaskMetrics([
      mk({ started: null, finished: null, cost: null, tokens: null, toolCalls: 2 }),
    ])
    expect(unknownMetrics.durationMs).toBeNull()
    expect(unknownMetrics.cost).toBeNull()
    expect(unknownMetrics.tokens).toBeNull()
    expect(unknownMetrics.toolCalls).toBe(2)

    const knownMetrics = aggregateTaskMetrics([
      mk({ started: 100, finished: 250, cost: 0.01, tokens: 120, toolCalls: 1 }),
      mk({ started: 300, finished: 500, cost: null, tokens: 80, toolCalls: 3 }),
    ])
    expect(knownMetrics.durationMs).toBe(350)
    expect(knownMetrics.cost).toBeCloseTo(0.01)
    expect(knownMetrics.costKnownRuns).toBe(1)
    expect(knownMetrics.tokens).toBe(200)
    expect(knownMetrics.toolCalls).toBe(4)
  })
})

it('offers only an unambiguous saved flow proposed by a completed agent response', () => {
  const flows = [{ id: 'orbita' }, { id: 'outro' }]
  expect(proposedFlow('Plano sugerido.\nADE_FLOW: orbita\n', flows)).toBe('orbita')
  expect(proposedFlow('ADE_FLOW: estrangeiro', flows)).toBeUndefined()
  expect(proposedFlow('ADE_FLOW: orbita\nADE_FLOW: outro', flows)).toBeUndefined()
  expect(proposedFlow('Use ADE_FLOW: orbita', flows)).toBeUndefined()
})

it('matches adjustment delivery to its own message and closes unconfirmed messages after interruption', () => {
  const events = [
    { kind: 'redirect', data: { id: 'one', text: 'primeiro' } },
    { kind: 'redirect', data: { id: 'two', text: 'segundo' } },
    { kind: 'redirectStatus', data: { id: 'one', state: 'delivered', turn: 2 } },
    { kind: 'redirectStatus', data: { id: 'other', state: 'failed' } },
  ].map((entry, seq) => ({ ...entry, seq, ts: 0 }))
  expect(adjustmentMessages(events, false).map((item) => item.state)).toEqual(['queued', 'delivered'])
  expect(adjustmentMessages(events, true)).toEqual([
    { id: 'two', text: 'segundo', state: 'ended' },
    { id: 'one', text: 'primeiro', state: 'delivered', turn: 2 },
  ])
})

it('apresenta a identidade e a versão da entrega na autorização', () => {
  const delivery = { attempt: 'pedreiro-1', base: 'commit-base', version: 'entrega-1' }
  const view = describeApproval({ command: 'node --test', delivery })
  expect(view.code).toBe('node --test')
  expect(view.facts.find(([label]) => label === 'Entrega')?.[1]).toContain('entrega-1')
  expect(view.facts.find(([label]) => label === 'Entrega')?.[1]).toContain('pedreiro-1')
})

it('mostra a saída em tempo real sem recarregar a tarefa por trecho e mantém os eventos do lote', () => {
  const rows: RunEvent[] = [
    'plan',
    'message',
    'delta',
    'log',
    'permission',
    'delta',
    'decision',
    'message',
  ].map((kind, index) => ({ kind, data: { text: 'trecho' }, seq: index + 1, ts: index }))
  expect(taskContextRevision(rows.slice(1, 4))).toBe(0)
  expect(taskContextRevision(rows.slice(0, 4))).toBe(1)
  expect(taskContextRevision(rows.slice(0, 6))).toBe(5)
  expect(taskContextRevision(rows)).toBe(7)
  expect(liveOutput(rows).text).toBe('trechotrecho')
})
