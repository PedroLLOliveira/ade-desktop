import type { Evaluation, Run, TestCase } from './types'

// Store a digest instead of duplicating the inputs inside every evaluation.
export async function comparisonKey(c: TestCase, criterion: string) {
  const bytes = new TextEncoder().encode(JSON.stringify([c.input, c.expected, criterion]))
  const hash = await crypto.subtle.digest('SHA-256', bytes)
  return Array.from(new Uint8Array(hash), (byte) => byte.toString(16).padStart(2, '0')).join('')
}

export function runMetrics(run: Run) {
  const { agent, model, runtime, started, finished, tokens, cost, toolCalls } = run
  return { agent, model, runtime, started, finished, tokens, cost, toolCalls }
}

// Evaluations are saved newest first. A missing criterion on an older result
// cannot establish a regression. An inconclusive result is not a new baseline.
export function previousResults(evaluations: Evaluation[]) {
  const history = new Map<string, Evaluation>()
  const latest = new Map<string, Evaluation>()
  for (let i = evaluations.length - 1; i >= 0; i--) {
    const ev = evaluations[i]
    if (!ev.comparison) continue
    const key = JSON.stringify([ev.agent, ev.caseId, ev.comparison])
    const previous = latest.get(key)
    if (previous) history.set(ev.id, previous)
    if (ev.passed !== null) latest.set(key, ev)
  }
  return history
}
