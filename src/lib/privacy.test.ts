import { expect, it } from 'vitest'
import { scrub, exportDraft } from './privacy'
import type { Details } from './types'

it('redige credenciais comuns e e-mails antes da revisão humana', () => {
  const sample =
    'password: "senha longa" user@exemplo.org Bearer abcdefghi token=01234567 github_pat_01234567'
  expect(scrub(sample)).not.toMatch(/longa|exemplo\.org|abcdefghi|01234567/)
})
it('mantém o contexto, variáveis privadas e dados brutos das ferramentas fora da exportação', () => {
  const result = exportDraft({
    run: { id: 'abc', prompt: 'ler' },
    result: 'ok',
    input: {
      request: { prompt: 'ler' },
      documents: [{ source: { root: 0, path: 'doc.md' }, hash: '123', text: 'confidencial' }],
      provider: { credential: 'privado' },
    },
    events: [{ seq: 1, ts: 1, kind: 'process', data: { argv: ['segredo'] } }],
  } as unknown as Details)
  expect(result).not.toMatch(/confidencial|privado|segredo/)
  expect(JSON.parse(result).sources[0].hash).toBe('123')
})
