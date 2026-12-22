import { describe, expect, it } from 'vitest'
import { describeFlowLimits } from './flowLimits'

describe('limites efetivos', () => {
  const limits = { timeout: 3, maxCost: 0.04, concurrentSteps: 1, delegationDepth: 0, rateLimitRetries: 1 }
  it('explica a reserva máxima e o único reenvio elegível', () => {
    const text = describeFlowLimits(limits)
    expect(text).toContain('US$ 0.04')
    expect(text).toContain('uma etapa por vez')
    expect(text).toContain('sem delegação pela ADE')
    expect(text).toContain('1 reenvio por HTTP 429')
  })
  it('não inventa um teto para o executor externo', () => {
    const text = describeFlowLimits({ ...limits, maxCost: null, concurrentSteps: 3, rateLimitRetries: 0 })
    expect(text).not.toContain('US$')
    expect(text).toContain('3 etapas simultâneas')
    expect(text).toContain('sem reenvio automático pela ADE')
  })
})
