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
it.each(['PRIVATE KEY', 'ENCRYPTED PRIVATE KEY', 'RSA PRIVATE KEY', 'OPENSSH PRIVATE KEY'])(
  'remove o bloco PEM %s inteiro',
  (kind) => {
    expect(scrub(`antes\n-----BEGIN ${kind}-----\nSYNTHETIC_KEY\n-----END ${kind}-----\ndepois`)).toBe(
      'antes\n[CHAVE REMOVIDA]\ndepois',
    )
  },
)
it('remove valores completos com aspas escapadas e nomes comuns de credenciais', () => {
  const sample = JSON.stringify({
    password: 'inicio "SYNTHETIC_PASSWORD" fim',
    client_secret: 'SYNTHETIC_CLIENT',
    access_token: 'SYNTHETIC_ACCESS',
    refresh_token: 'SYNTHETIC_REFRESH',
    'x-api-key': 'SYNTHETIC_API',
    database_password: 'SYNTHETIC_DATABASE',
  })
  expect(scrub(sample)).not.toContain('SYNTHETIC_')
  expect(scrub("senha='inicio \\'SYNTHETIC_PASSWORD\\' fim' depois")).toBe('senha=[REMOVIDO] depois')
})
it('remove Basic, Bearer e credenciais de URLs sem deixar sufixos', () => {
  expect(scrub('Authorization: Basic dXNlcjpwYXNz+/==')).toBe('Authorization: [REMOVIDO]')
  expect(scrub('Bearer abcdef+/._~-= fim')).toBe('[REMOVIDO] fim')
  expect(scrub('https://usuario:SYNTHETIC_PASSWORD@localhost:8000/api')).toBe(
    'https://[REMOVIDO]@localhost:8000/api',
  )
})
it('preserva texto comum e ainda exige revisão de marcadores privados desconhecidos', () => {
  expect(scrub('Órbita: resultado SYNTHETIC_PRIVATE, 42 tokens e tokenização.')).toBe(
    'Órbita: resultado SYNTHETIC_PRIVATE, 42 tokens e tokenização.',
  )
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
it('inclui somente versão e sistema do diagnóstico na prévia revisável', () => {
  const details = {
    run: { id: 'abc', prompt: 'token=SYNTHETIC_PROMPT' },
    result: '-----BEGIN PRIVATE KEY-----\nSYNTHETIC_KEY\n-----END PRIVATE KEY-----',
    events: [
      {
        seq: 1,
        ts: 1,
        kind: 'check',
        data: {
          command: 'curl -H "Authorization: Bearer abcdef+/==" localhost',
          code: 7,
          stderr: 'SYNTHETIC_ERROR',
        },
      },
    ],
  } as unknown as Details
  const boot = {
    version: '0.5.0',
    os: 'linux',
    home: 'SYNTHETIC_HOME',
    recent: [{ name: 'SYNTHETIC_PROJECT' }],
    tools: { node: 'SYNTHETIC_PATH' },
  }
  const draft = exportDraft(details, boot)
  const report = JSON.parse(draft)
  expect(report.app).toEqual({ version: '0.5.0', os: 'linux' })
  expect(report.run.id).toBe('abc')
  expect(report.events[0].code).toBe(7)
  expect(draft).not.toMatch(/SYNTHETIC_|abcdef/)
  expect(JSON.parse(exportDraft(details)).app).toBeUndefined()
})
