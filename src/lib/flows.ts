import type { Step, Workflow } from './types'

export interface FlowValidationIssue {
  stepId?: string
  message: string
}

export interface FlowTemplate {
  id: string
  name: string
  description: string
  build: (runtime?: string) => Omit<Workflow, 'id' | 'version'>
}

const VALID_ID = /^(?!\.)[a-zA-Z0-9_.-]{1,96}$/

export function validateWorkflowLocal(spec: Workflow): FlowValidationIssue[] {
  const issues: FlowValidationIssue[] = []
  if (![1, 2, 3].includes(spec.version)) {
    issues.push({ message: 'Versão do fluxo incompatível.' })
  }
  if (!VALID_ID.test(spec.id || '')) {
    issues.push({ message: `Identificador do fluxo inválido: ${spec.id || '(vazio)'}.` })
  }
  if (!spec.name.trim()) {
    issues.push({ message: 'Defina um nome para o fluxo.' })
  }
  if (!spec.steps.length || spec.steps.length > 64) {
    issues.push({ message: 'O fluxo deve ter entre 1 e 64 etapas.' })
  }
  if (!Number.isFinite(spec.timeout) || spec.timeout < 1 || spec.timeout > 86400) {
    issues.push({ message: 'Tempo limite deve estar entre 1 e 86400 segundos.' })
  }
  if (spec.maxCost != null && (!Number.isFinite(spec.maxCost) || spec.maxCost <= 0)) {
    issues.push({ message: 'Orçamento deve ser um valor positivo em US$.' })
  }

  const ids = new Set<string>()
  const duplicates = new Set<string>()
  for (const s of spec.steps) {
    if (!VALID_ID.test(s.id || '')) {
      issues.push({ stepId: s.id, message: `Identificador inválido na etapa: ${s.id || '(vazio)'}.` })
    }
    if (ids.has(s.id)) {
      duplicates.add(s.id)
    }
    ids.add(s.id)
    if (!s.name.trim()) {
      issues.push({ stepId: s.id, message: `Defina um nome para a etapa ${s.id}.` })
    }
    if (!['success', 'failure', 'always'].includes(s.condition)) {
      issues.push({ stepId: s.id, message: `Condição inválida em ${s.name || s.id}.` })
    }
    if (!Number.isInteger(s.attempts) || s.attempts < 1 || s.attempts > 8) {
      issues.push({ stepId: s.id, message: `Tentativas devem estar entre 1 e 8 em ${s.name || s.id}.` })
    } else if (s.attempts > 1 && spec.maxCost == null) {
      issues.push({
        stepId: s.id,
        message: `Repetição de requisições (tentativas > 1) exige orçamento em US$ em ${s.name || s.id}.`,
      })
    }
    if (s.task.mode === 'direct') {
      issues.push({ stepId: s.id, message: `Fluxos exigem leitura ou cópia isolada em ${s.name || s.id}.` })
    }
    if (!(s.task.prompt || '').trim()) {
      issues.push({ stepId: s.id, message: `Objetivo e saída esperada ausentes em ${s.name || s.id}.` })
    }
  }

  for (const dup of duplicates) {
    issues.push({ stepId: dup, message: `Etapa duplicada: ${dup}.` })
  }

  for (const s of spec.steps) {
    for (const dep of s.after) {
      if (dep === s.id) {
        issues.push({ stepId: s.id, message: `A etapa ${s.name || s.id} não pode depender de si mesma.` })
      } else if (!ids.has(dep)) {
        issues.push({
          stepId: s.id,
          message: `Dependência desconhecida "${dep}" em ${s.name || s.id}.`,
        })
      }
    }
    if (s.condition === 'failure' && s.after.length === 0) {
      issues.push({
        stepId: s.id,
        message: `Condição "Em caso de falha" exige dependências em ${s.name || s.id}.`,
      })
    }
  }

  // Kahn topological check for cycles (considering only known non-self dependencies)
  if (!duplicates.size && spec.steps.length > 0) {
    const done = new Set<string>()
    let progress = true
    while (done.size < spec.steps.length && progress) {
      progress = false
      for (const s of spec.steps) {
        if (done.has(s.id)) continue
        const validDeps = s.after.filter((d) => ids.has(d))
        if (validDeps.every((d) => done.has(d))) {
          done.add(s.id)
          progress = true
        }
      }
    }
    if (done.size < spec.steps.length) {
      const cycleIds = spec.steps.filter((s) => !done.has(s.id)).map((s) => s.name || s.id)
      issues.push({
        stepId: spec.steps.find((s) => !done.has(s.id))?.id,
        message: `Ciclo de dependências no fluxo envolvendo: ${cycleIds.join(', ')}.`,
      })
    }
  }

  return issues
}

export function wouldCreateCycle(steps: Step[], sourceId: string, targetId: string): boolean {
  if (sourceId === targetId) return true
  const byId = new Map(steps.map((s) => [s.id, s]))
  const visited = new Set<string>()
  const stack = [sourceId]
  while (stack.length) {
    const current = stack.pop()!
    if (current === targetId) return true
    if (visited.has(current)) continue
    visited.add(current)
    const step = byId.get(current)
    if (!step) continue
    for (const dep of step.after) {
      stack.push(dep)
    }
  }
  return false
}

export function connectSteps(
  spec: Workflow,
  sourceId: string,
  targetId: string,
): { spec: Workflow; error?: string } {
  if (sourceId === targetId) {
    return { spec, error: 'Uma etapa não pode depender de si mesma.' }
  }
  const source = spec.steps.find((s) => s.id === sourceId)
  const target = spec.steps.find((s) => s.id === targetId)
  if (!source || !target) {
    return { spec, error: 'Etapa não encontrada para conectar.' }
  }
  if (target.after.includes(sourceId)) {
    return { spec }
  }
  if (wouldCreateCycle(spec.steps, sourceId, targetId)) {
    return {
      spec,
      error: `Conectar "${source.name}" em "${target.name}" criaria um ciclo de dependências.`,
    }
  }
  return {
    spec: {
      ...spec,
      steps: spec.steps.map((s) => (s.id === targetId ? { ...s, after: [...s.after, sourceId] } : s)),
    },
  }
}

export function disconnectSteps(spec: Workflow, sourceId: string, targetId: string): Workflow {
  return {
    ...spec,
    steps: spec.steps.map((s) =>
      s.id === targetId
        ? withDependencies(
            s,
            s.after.filter((id) => id !== sourceId),
          )
        : s,
    ),
  }
}

export function withDependencies(step: Step, after: string[]): Step {
  return {
    ...step,
    after,
    ...(step.verification && !after.includes(step.verification.source) ? { verification: undefined } : {}),
    ...(step.transfer
      ? { transfer: Object.fromEntries(Object.entries(step.transfer).filter(([id]) => after.includes(id))) }
      : {}),
  }
}

function uniqueStepId(steps: Step[], base: string): string {
  const clean = (base.replace(/[^a-zA-Z0-9_.-]/g, '-').replace(/^\.+/, '') || 'etapa').slice(0, 72)
  const existing = new Set(steps.map((s) => s.id))
  if (!existing.has(clean)) return clean
  let n = 2
  while (existing.has(`${clean}-${n}`)) n++
  return `${clean}-${n}`
}

function reusableTask(task: Step['task']): Step['task'] {
  const {
    intent,
    root,
    agent,
    prompt,
    profile,
    runtime,
    provider,
    model,
    mode,
    environment,
    required,
    handoff,
  } = task
  return {
    intent,
    root,
    agent,
    prompt,
    profile,
    runtime,
    provider,
    model,
    mode,
    environment,
    required: required && [...required],
    handoff,
  }
}

export function copyWorkflow(source: Workflow, id: string): Workflow {
  return {
    ...source,
    id,
    name: source.name + ' (cópia)',
    steps: source.steps.map((step) => ({
      ...step,
      after: [...step.after],
      task: reusableTask(step.task),
    })),
  }
}

export function appendCopiedStep(spec: Workflow, source: Step, after: string[]): Workflow {
  const step = {
    ...source,
    id: uniqueStepId(spec.steps, source.id),
    after: [...after],
    requiredTools: spec.version >= 2 ? source.requiredTools : undefined,
    acceptance: spec.version === 3 ? source.acceptance : undefined,
    transfer: undefined,
    verification: undefined,
    task: reusableTask(source.task),
  }
  return { ...spec, steps: [...spec.steps, step] }
}

export function duplicateStep(spec: Workflow, stepId: string): { spec: Workflow; newIndex: number } {
  const idx = spec.steps.findIndex((s) => s.id === stepId)
  if (idx < 0) return { spec, newIndex: 0 }
  const src = spec.steps[idx]
  const copyId = uniqueStepId(spec.steps, `${src.id}-copia`)
  const copy: Step = {
    ...src,
    id: copyId,
    name: `${src.name} (cópia)`,
    after: [...src.after],
    task: { ...src.task },
  }
  const steps = [...spec.steps.slice(0, idx + 1), copy, ...spec.steps.slice(idx + 1)]
  return { spec: { ...spec, steps }, newIndex: idx + 1 }
}

export function addNextStep(
  spec: Workflow,
  afterIds: string[],
  runtime = 'claude',
): { spec: Workflow; newIndex: number } {
  let n = spec.steps.length + 1
  const existing = new Set(spec.steps.map((s) => s.id))
  while (existing.has(`etapa-${n}`)) n++
  const step: Step = {
    id: `etapa-${n}`,
    name: `Etapa ${n}`,
    after: [...afterIds],
    condition: 'success',
    approval: false,
    attempts: 1,
    task: { prompt: '', runtime, root: 0, environment: 'local', mode: 'read' },
  }
  const steps = [...spec.steps, step]
  return { spec: { ...spec, steps }, newIndex: steps.length - 1 }
}

export function moveStep(spec: Workflow, fromIndex: number, toIndex: number): Workflow {
  if (
    fromIndex === toIndex ||
    fromIndex < 0 ||
    toIndex < 0 ||
    fromIndex >= spec.steps.length ||
    toIndex >= spec.steps.length
  ) {
    return spec
  }
  const steps = [...spec.steps]
  const [moved] = steps.splice(fromIndex, 1)
  steps.splice(toIndex, 0, moved)
  return { ...spec, steps }
}

export function removeStep(spec: Workflow, stepId: string): Workflow {
  if (spec.steps.length <= 1) return spec
  return {
    ...spec,
    steps: spec.steps
      .filter((s) => s.id !== stepId)
      .map((s) =>
        withDependencies(
          s,
          s.after.filter((id) => id !== stepId),
        ),
      ),
  }
}

export function flowEdges(
  steps: Step[],
): Array<{ from: string; to: string; condition: Step['condition'] }> {
  const byId = new Set(steps.map((s) => s.id))
  const edges: Array<{ from: string; to: string; condition: Step['condition'] }> = []
  for (const s of steps) {
    for (const dep of s.after) {
      if (byId.has(dep)) edges.push({ from: dep, to: s.id, condition: s.condition })
    }
  }
  return edges
}

export const flowTemplates: FlowTemplate[] = [
  {
    id: 'desenvolvimento-completo',
    name: 'Desenvolvimento completo',
    description: 'Planejamento, Backend e Frontend paralelos, Testes e Revisão humana.',
    build: (runtime = 'claude') => ({
      name: 'Desenvolvimento completo',
      timeout: 900,
      maxCost: null,
      steps: [
        {
          id: 'planejamento',
          name: 'Planejamento',
          after: [],
          condition: 'success',
          approval: false,
          attempts: 1,
          task: {
            prompt: 'Definir arquitetura, contratos e plano de implementação.',
            runtime,
            root: 0,
            environment: 'local',
            mode: 'read',
          },
        },
        {
          id: 'backend',
          name: 'Backend',
          after: ['planejamento'],
          condition: 'success',
          approval: false,
          attempts: 1,
          task: {
            prompt: 'Implementar regras de negócio e endpoints conforme o planejamento.',
            runtime,
            root: 0,
            environment: 'local',
            mode: 'isolated',
          },
        },
        {
          id: 'frontend',
          name: 'Frontend',
          after: ['planejamento'],
          condition: 'success',
          approval: false,
          attempts: 1,
          task: {
            prompt: 'Implementar interface e estados conforme o planejamento.',
            runtime,
            root: 0,
            environment: 'local',
            mode: 'isolated',
          },
        },
        {
          id: 'testes',
          name: 'Testes',
          after: ['backend', 'frontend'],
          condition: 'success',
          approval: false,
          attempts: 1,
          task: {
            prompt: 'Executar e ampliar testes integrados das mudanças.',
            runtime,
            root: 0,
            environment: 'local',
            mode: 'isolated',
          },
        },
        {
          id: 'revisao-humana',
          name: 'Revisão humana',
          after: ['testes'],
          condition: 'success',
          approval: true,
          attempts: 1,
          task: {
            prompt: 'Consolidar resumo final e aguardar revisão humana antes de concluir.',
            runtime,
            root: 0,
            environment: 'local',
            mode: 'read',
          },
        },
      ],
    }),
  },
  {
    id: 'correcao-verificada',
    name: 'Correção com verificação',
    description: 'Diagnóstico, correção isolada e verificação com aprovação.',
    build: (runtime = 'claude') => ({
      name: 'Correção com verificação',
      timeout: 600,
      maxCost: null,
      steps: [
        {
          id: 'diagnostico',
          name: 'Diagnóstico',
          after: [],
          condition: 'success',
          approval: false,
          attempts: 1,
          task: {
            prompt: 'Reproduzir o problema e localizar a causa raiz.',
            runtime,
            root: 0,
            environment: 'local',
            mode: 'read',
          },
        },
        {
          id: 'correcao',
          name: 'Correção',
          after: ['diagnostico'],
          condition: 'success',
          approval: false,
          attempts: 1,
          task: {
            prompt: 'Aplicar a correção em cópia isolada preservando compatibilidade.',
            runtime,
            root: 0,
            environment: 'local',
            mode: 'isolated',
          },
        },
        {
          id: 'verificacao',
          name: 'Verificação',
          after: ['correcao'],
          condition: 'success',
          approval: true,
          attempts: 1,
          task: {
            prompt: 'Validar testes de regressão e resumir alterações.',
            runtime,
            root: 0,
            environment: 'local',
            mode: 'read',
          },
        },
      ],
    }),
  },
  {
    id: 'revisao-paralela',
    name: 'Revisão paralela',
    description: 'Duas análises independentes consolidadas em um parecer único.',
    build: (runtime = 'claude') => ({
      name: 'Revisão paralela',
      timeout: 600,
      maxCost: null,
      steps: [
        {
          id: 'seguranca',
          name: 'Análise de segurança',
          after: [],
          condition: 'success',
          approval: false,
          attempts: 1,
          task: {
            prompt: 'Auditar permissões, entradas e possíveis exposições de dados.',
            runtime,
            root: 0,
            environment: 'local',
            mode: 'read',
          },
        },
        {
          id: 'qualidade',
          name: 'Análise de qualidade',
          after: [],
          condition: 'success',
          approval: false,
          attempts: 1,
          task: {
            prompt: 'Revisar clareza, cobertura de testes e riscos de regressão.',
            runtime,
            root: 0,
            environment: 'local',
            mode: 'read',
          },
        },
        {
          id: 'consolidacao',
          name: 'Consolidação',
          after: ['seguranca', 'qualidade'],
          condition: 'always',
          approval: false,
          attempts: 1,
          task: {
            prompt: 'Unificar achados prioritários das duas revisões.',
            runtime,
            root: 0,
            environment: 'local',
            mode: 'read',
          },
        },
      ],
    }),
  },
]

export function instantiateTemplate(
  templateId: string,
  existingIds: string[],
  runtime = 'claude',
): Workflow {
  const template = flowTemplates.find((t) => t.id === templateId) || flowTemplates[0]
  const used = new Set(existingIds)
  let id = template.id
  let n = 2
  while (used.has(id)) {
    id = `${template.id}-${n}`
    n++
  }
  return {
    id,
    version: 1,
    ...template.build(runtime),
  }
}
