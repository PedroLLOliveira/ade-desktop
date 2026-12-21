import { describe, expect, it } from 'vitest'
import {
  addNextStep,
  appendCopiedStep,
  connectSteps,
  copyWorkflow,
  disconnectSteps,
  duplicateStep,
  flowEdges,
  flowTemplates,
  instantiateTemplate,
  moveStep,
  removeStep,
  validateWorkflowLocal,
} from './flows'
import type { Workflow } from './types'

function sampleFlow(): Workflow {
  return instantiateTemplate('desenvolvimento-completo', [])
}

describe('flow editor helpers', () => {
  it('copies settings and new dependencies without retaining execution context', () => {
    const source = sampleFlow()
    const step = source.steps[1]
    step.approval = true
    step.task.intent = 'implement'
    step.task.inputs = ['previous-run']
    step.task.previous = 'previous-run'
    step.task.directApproved = true
    step.task.sources = [{ root: 0, path: 'local.txt' }]
    const target = sampleFlow()
    const next = appendCopiedStep(target, step, ['frontend'])
    expect(next.steps.slice(0, -1)).toEqual(target.steps)
    expect(next.steps.at(-1)).toMatchObject({
      id: 'backend-2',
      after: ['frontend'],
      approval: true,
      task: { intent: 'implement', mode: 'isolated', prompt: step.task.prompt },
    })
    expect(next.steps.at(-1)?.task).not.toHaveProperty('inputs')
    expect(next.steps.at(-1)?.task).not.toHaveProperty('previous')
    expect(next.steps.at(-1)?.task).not.toHaveProperty('directApproved')
    expect(next.steps.at(-1)?.task).not.toHaveProperty('sources')
    expect(step.after).toEqual(['planejamento'])
    expect(step.task.inputs).toEqual(['previous-run'])
    expect(validateWorkflowLocal(next)).toEqual([])
    const copied = copyWorkflow(source, 'another-flow')
    expect(copied.steps[3].after).toEqual(['backend', 'frontend'])
    expect(copied.steps[1].task).not.toHaveProperty('inputs')
  })

  it('validates all built-in templates with zero issues', () => {
    for (const tpl of flowTemplates) {
      const wf = instantiateTemplate(tpl.id, [])
      expect(validateWorkflowLocal(wf)).toEqual([])
    }
    const second = instantiateTemplate('desenvolvimento-completo', ['desenvolvimento-completo'])
    expect(second.id).toBe('desenvolvimento-completo-2')
  })

  it('clears transfer and verification references when a dependency leaves the target flow', () => {
    const source = { ...sampleFlow(), version: 3 as const }
    const step = source.steps[1]
    step.transfer = { planejamento: ['patch'] }
    step.verification = { source: 'planejamento', command: 'node --test' }
    const moved = appendCopiedStep(source, step, ['frontend']).steps.at(-1)
    expect(moved).toMatchObject({ after: ['frontend'], transfer: undefined, verification: undefined })
    const disconnected = disconnectSteps(source, 'planejamento', step.id).steps[1]
    expect(disconnected).toMatchObject({ after: [], transfer: {}, verification: undefined })
    expect(step.verification?.source).toBe('planejamento')
  })

  it('detects cycles, unknown dependencies, missing prompts, and budget requirements', () => {
    const wf = sampleFlow()
    const cycled: Workflow = {
      ...wf,
      steps: wf.steps.map((s) => (s.id === 'planejamento' ? { ...s, after: ['revisao-humana'] } : s)),
    }
    expect(validateWorkflowLocal(cycled).some((i) => i.message.includes('Ciclo'))).toBe(true)

    const missingDep: Workflow = {
      ...wf,
      steps: wf.steps.map((s) => (s.id === 'backend' ? { ...s, after: ['inexistente'] } : s)),
    }
    expect(validateWorkflowLocal(missingDep).some((i) => i.message.includes('inexistente'))).toBe(true)

    const badRetry: Workflow = {
      ...wf,
      steps: wf.steps.map((s) => (s.id === 'backend' ? { ...s, attempts: 2 } : s)),
    }
    expect(validateWorkflowLocal(badRetry).some((i) => i.message.includes('orçamento'))).toBe(true)

    const emptyPrompt: Workflow = {
      ...wf,
      steps: wf.steps.map((s) => (s.id === 'backend' ? { ...s, task: { ...s.task, prompt: '   ' } } : s)),
    }
    expect(validateWorkflowLocal(emptyPrompt).some((i) => i.stepId === 'backend')).toBe(true)
  })

  it('connects and disconnects steps while blocking self-loops and cycles', () => {
    const wf = sampleFlow()
    const selfConn = connectSteps(wf, 'backend', 'backend')
    expect(selfConn.error).toBeTruthy()
    expect(selfConn.spec).toBe(wf)

    const cycleConn = connectSteps(wf, 'revisao-humana', 'planejamento')
    expect(cycleConn.error).toContain('ciclo')
    expect(cycleConn.spec).toBe(wf)

    const validConn = connectSteps(wf, 'backend', 'revisao-humana')
    expect(validConn.error).toBeUndefined()
    expect(validConn.spec.steps.find((s) => s.id === 'revisao-humana')?.after).toContain('backend')

    const disconnected = disconnectSteps(validConn.spec, 'backend', 'revisao-humana')
    expect(disconnected.steps.find((s) => s.id === 'revisao-humana')?.after).not.toContain('backend')
  })

  it('duplicates, adds, reorders, removes steps, and extracts edges', () => {
    const wf = sampleFlow()
    const dup = duplicateStep(wf, 'backend')
    expect(dup.spec.steps[dup.newIndex].id).toBe('backend-copia')
    expect(dup.spec.steps[dup.newIndex].after).toEqual(['planejamento'])

    const added = addNextStep(dup.spec, ['backend-copia'], 'builtin')
    expect(added.spec.steps[added.newIndex].after).toEqual(['backend-copia'])

    const moved = moveStep(added.spec, added.newIndex, 0)
    expect(moved.steps[0].id).toBe(added.spec.steps[added.newIndex].id)

    const removed = removeStep(moved, 'backend-copia')
    expect(removed.steps.some((s) => s.id === 'backend-copia')).toBe(false)
    expect(removed.steps.every((s) => !s.after.includes('backend-copia'))).toBe(true)

    expect(flowEdges(wf.steps)).toEqual([
      { from: 'planejamento', to: 'backend', condition: 'success' },
      { from: 'planejamento', to: 'frontend', condition: 'success' },
      { from: 'backend', to: 'testes', condition: 'success' },
      { from: 'frontend', to: 'testes', condition: 'success' },
      { from: 'testes', to: 'revisao-humana', condition: 'success' },
    ])
  })
})
