export type FlowLimits = {
  timeout: number
  maxCost: number | null
  concurrentSteps: number
  delegationDepth: number
  rateLimitRetries: number
}

export function describeFlowLimits(limits: FlowLimits) {
  return [
    `Prazo da etapa de ${limits.timeout} s`,
    limits.maxCost != null && `teto de US$ ${limits.maxCost}`,
    limits.concurrentSteps === 1 ? 'uma etapa por vez' : `até ${limits.concurrentSteps} etapas simultâneas`,
    limits.delegationDepth
      ? `profundidade de delegação até ${limits.delegationDepth}`
      : 'sem delegação pela ADE',
    limits.rateLimitRetries
      ? `até ${limits.rateLimitRetries} ${limits.rateLimitRetries === 1 ? 'reenvio' : 'reenvios'} por HTTP 429`
      : 'sem reenvio automático pela ADE',
  ]
    .filter(Boolean)
    .join(' · ')
}
