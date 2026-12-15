import { describe, expect, it } from 'vitest'
import {
  questionReady,
  questionValue,
  togglePick,
  describeApproval,
  unwrapShell,
  formAnswer,
  formFields,
  interactionKind,
  mergeRun,
  liveOutput,
  missingFields,
  pendingPermission,
} from './runs'
import type { Run, RunEvent } from './types'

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
