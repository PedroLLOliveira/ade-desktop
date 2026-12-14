import { describe, expect, it } from 'vitest'
import { mergeRun, liveOutput, pendingPermission } from './runs'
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
