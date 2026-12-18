import { describe, expect, it } from 'vitest'
import { diagnoseError } from './errors'

describe('diagnoseError', () => {
  it('classifies all expected error categories with contextual recovery actions', () => {
    expect(diagnoseError('Provedor HTTP 401 Unauthorized: invalid_api_key')).toMatchObject({
      category: 'auth',
      actions: expect.arrayContaining(['openProviders', 'switchAgent', 'retry']),
    })
    expect(diagnoseError('Provedor HTTP 429 Too Many Requests: rate limit exceeded')).toMatchObject({
      category: 'cost',
      actions: expect.arrayContaining(['openLimits', 'openProviders']),
    })
    expect(diagnoseError('Janela de contexto maior que 8 MiB')).toMatchObject({
      category: 'context',
      actions: expect.arrayContaining(['inspectContext']),
    })
    expect(diagnoseError('O patch mudou. Atualize a revisão.')).toMatchObject({
      category: 'conflict',
      actions: expect.arrayContaining(['openReview']),
    })
    expect(
      diagnoseError('spawn claude ENOENT: programa não foi encontrado', { agent: 'Claude Code' }),
    ).toMatchObject({
      category: 'dependency',
      title: 'Não foi possível iniciar Claude Code',
      actions: expect.arrayContaining(['instructions', 'switchAgent']),
    })
    expect(diagnoseError('Permissão negada para gravação no projeto')).toMatchObject({
      category: 'permission',
      actions: expect.arrayContaining(['openPermissions']),
    })
    expect(diagnoseError('BLOQUEADA: modelo indisponível')).toMatchObject({
      category: 'model',
      actions: expect.arrayContaining(['switchAgent', 'openProviders']),
    })
    expect(diagnoseError('error sending request: ECONNREFUSED 127.0.0.1:9999')).toMatchObject({
      category: 'connection',
      actions: expect.arrayContaining(['retry', 'openProviders']),
    })
    expect(diagnoseError('node terminou com código 2. Teste unitário falhou')).toMatchObject({
      category: 'tests',
      actions: expect.arrayContaining(['retry', 'openReview']),
    })
    expect(
      diagnoseError('Streaming interrompido antes da conclusão', { status: 'interrupted' }),
    ).toMatchObject({
      category: 'interrupted',
      actions: expect.arrayContaining(['retry']),
    })
    expect(diagnoseError('Falha genérica inesperada')).toMatchObject({
      category: 'unknown',
      actions: ['retry', 'switchAgent'],
    })
  })

  it('redacts secrets in technical details and fallback causes', () => {
    const diag = diagnoseError('Erro desconhecido com sk-ant-SECRETO991 e Bearer TOKEN_XYZ_123')
    expect(diag.technical).not.toContain('SECRETO991')
    expect(diag.technical).not.toContain('TOKEN_XYZ_123')
    expect(diag.cause).not.toContain('SECRETO991')
    expect(diag.cause).not.toContain('TOKEN_XYZ_123')
  })

  it('warns when the attempt already applied effects to avoid blind repetition', () => {
    const diag = diagnoseError('node terminou com código 1', { hasAppliedEffects: true })
    expect(diag.avoidRepeatWarning).toContain('já aplicou ou gravou alterações')
  })
})
