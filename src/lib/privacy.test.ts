import { expect, it } from 'vitest'
import { describe } from './bridge'
import { scrub, exportDraft } from './privacy'
import type { Details } from './types'

it('redige credenciais comuns e e-mails antes da revisão humana', () => {
  const sample =
    'password: "senha longa" user@exemplo.org Bearer abcdefghi token=01234567 github_pat_01234567'
  expect(scrub(sample)).not.toMatch(/longa|exemplo\.org|abcdefghi|01234567/)
})
it('redige chaves de provedores, headers, Basic auth e credenciais em URL', () => {
  const sample =
    'sk-ant-SECRETO123 sk-proj-PROJ456 AIzaSyDummyKeyValue1234567890 Basic dXNlcjpzZW5oYQ== x-api-key: "segredo_hdr" https://alice:senha123@api.exemplo.invalid/v1?api_key=XYZ999'
  const clean = scrub(sample)
  expect(clean).not.toMatch(/SECRETO123|PROJ456|DummyKeyValue|dXNlcjpzZW5oYQ|segredo_hdr|senha123|XYZ999/)
  expect(describe(new Error('HTTP 401 Bearer FAKE_TOKEN_772'))).not.toContain('FAKE_TOKEN_772')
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
