import type { Run, RunEvent, Step, TaskMetrics, TaskNavEntry } from './types'

export function flowLevels(steps: Step[]) {
  const levels: Step[][] = []
  const placed = new Set<string>()
  let left = steps
  while (left.length) {
    const next = left.filter((s) => s.after.every((id) => placed.has(id)))
    if (!next.length) return [...levels, left]
    levels.push(next)
    next.forEach((s) => placed.add(s.id))
    left = left.filter((s) => !placed.has(s.id))
  }
  return levels
}

export function runActivity(events: RunEvent[]) {
  const labels: Record<string, string> = {
    context: 'Preparação do contexto',
    snapshot: 'Base de trabalho registrada',
    process: 'Executor iniciado',
    turn: 'Turno do agente iniciado',
    plan: 'Plano atualizado',
    delta: 'Resposta em preparação',
    message: 'Mensagem do agente',
    log: 'Registro do executor',
    permission: 'Decisão solicitada',
    decision: 'Decisão registrada',
    tool: 'Ferramenta acionada',
    toolResult: 'Resultado de ferramenta',
    toolUpdate: 'Atividade de ferramenta',
    changes: 'Alterações registradas',
    checkStarted: 'Verificação iniciada',
    browserStarted: 'Navegação da entrega iniciada',
    check: 'Verificação concluída',
    redirectStatus: 'Situação do ajuste atualizada',
    cancelRequested: 'Cancelamento solicitado',
  }
  const own = events.filter((e) => !e.data.child).reverse()
  const last = own.find((e) => labels[e.kind])
  const checks = own.filter((e) => e.kind === 'check')
  const finished = new Set(checks.map((e) => e.data.operation))
  const check = own.find((e) => e.kind === 'checkStarted' && !finished.has(e.data.operation))
  const plan = own.find((e) => e.kind === 'plan')?.data.steps
  const steps = Array.isArray(plan) ? plan : []
  const currentStep = steps.find((s) => ['in_progress', 'inProgress', 'running'].includes(s?.status))
  const file = own.find((e) => e.kind === 'tool' || e.kind === 'toolUpdate')?.data
  const files = own.find((e) => e.kind === 'changes')?.data.count
  return {
    last: last && { label: labels[last.kind], ts: last.ts },
    cancelRequested: own.some((e) => e.kind === 'cancelRequested'),
    path: file?.path || (Array.isArray(file?.locations) && file.locations[0]?.path) || undefined,
    check: typeof check?.data.command === 'string' ? check.data.command : undefined,
    checked: checks.length,
    checkFailures: checks.filter((e) => e.data.code !== 0 || e.data.uncertain).length,
    plan: steps.length
      ? { done: steps.filter((s) => s?.status === 'completed').length, total: steps.length }
      : undefined,
    step: currentStep?.content || currentStep?.title,
    files: typeof files === 'number' ? files : undefined,
    baseReady: own.some((e) => e.kind === 'snapshot' && !e.data.remote),
  }
}

// A status notification can precede its matching permission event. Never
// offer a previous request again while the new one is still in transit.
export function pendingPermission(events: RunEvent[]) {
  for (let i = events.length - 1; i >= 0; i--) {
    const event = events[i]
    if (event.data.child) continue
    if (event.kind === 'decision') return
    if (event.kind === 'permission') return event
  }
}

// Streamed text updates the preview but cannot change the task plan, permissions,
// files or checks. Look at the entire event batch, including rows before a delta.
export function taskContextRevision(events: RunEvent[] = []) {
  for (let i = events.length - 1; i >= 0; i--) {
    const { kind, seq } = events[i]
    if (kind !== 'delta' && kind !== 'message' && kind !== 'log') return seq
  }
  return 0
}

// Bound reflow in the live preview. Finished answers and paged events remain
// available independently. A CLI message can already contain its line ending.
export function liveOutput(events: RunEvent[], limit = 4096) {
  const kind = events.some((e) => e.kind === 'delta' && !e.data.child && e.data.text) ? 'delta' : 'message'
  let remaining = limit
  const parts: string[] = []
  let truncated = false
  for (let i = events.length - 1; i >= 0; i--) {
    const e = events[i]
    if (e.kind !== kind || e.data.child || !e.data.text) continue
    let part = String(e.data.text)
    if (kind === 'message' && parts.length && !part.endsWith('\n')) part += '\n'
    if (part.length > remaining) {
      truncated = true
      let start = part.length - remaining
      if (/[\uDC00-\uDFFF]/.test(part.charAt(start))) start++
      parts.push(part.slice(start))
      break
    }
    remaining -= part.length
    parts.push(part)
  }
  return { text: parts.reverse().join(''), truncated }
}

export function mergeRun(runs: Run[], run: Run) {
  const current = runs.find((r) => r.id === run.id)
  if (current && (current.revision >= run.revision || (current.finished !== null && run.finished === null)))
    return runs
  return [run, ...runs.filter((r) => r.id !== run.id)].sort((a, b) => b.created - a.created)
}

export type InteractionKind = 'approval' | 'question' | 'elicitation' | 'authorization'

export const resolutions: Record<string, string> = {
  approved: 'Permitido',
  denied: 'Recusado',
  answered: 'Respondido',
  expired: 'Expirou sem resposta',
  cancelled: 'Cancelado',
}

// A pending request is the last `permission` event with no later `decision`.
// Past requests keep their final state so the conversation never hides one.
export function interactionKind(event: RunEvent): InteractionKind {
  const kind = String(event.data.kind || 'approval')
  return ['question', 'elicitation', 'authorization'].includes(kind)
    ? (kind as InteractionKind)
    : 'approval'
}

export interface FormField {
  key: string
  label: string
  type: 'text' | 'number' | 'boolean' | 'choice'
  options: string[]
  required: boolean
}

// Reads the simple MCP elicitation schema (flat object of primitives).
export function formFields(schema: unknown): FormField[] {
  const root = schema as {
    properties?: Record<string, Record<string, unknown>>
    required?: string[]
  } | null
  return Object.entries(root?.properties ?? {}).map(([key, p]) => {
    const options = Array.isArray(p.enum) ? p.enum.map(String) : []
    const type =
      options.length > 0
        ? 'choice'
        : p.type === 'boolean'
          ? 'boolean'
          : p.type === 'number' || p.type === 'integer'
            ? 'number'
            : 'text'
    return {
      key,
      label: String(p.title || key),
      type,
      options,
      required: !!root?.required?.includes(key),
    }
  })
}

// Builds the structured answer, leaving out untouched optional fields.
export function formAnswer(fields: FormField[], values: Record<string, string | boolean>) {
  const out: Record<string, string | number | boolean> = {}
  for (const f of fields) {
    const v = values[f.key]
    if (v === undefined || v === '') continue
    out[f.key] = f.type === 'number' ? Number(v) : f.type === 'boolean' ? v === true : String(v)
  }
  return out
}

export function missingFields(fields: FormField[], values: Record<string, string | boolean>) {
  return fields.filter((f) => f.required && f.type !== 'boolean' && (values[f.key] ?? '') === '')
}

// Removes the `zsh -lc '...'` wrapper agents add, so the user reads the command itself.
export function unwrapShell(command: string) {
  const match = /^(?:\S*\/)?(?:ba|z|da)?sh\s+-l?c\s+(['"])([\s\S]*)\1$/.exec(command.trim())
  if (!match) return command
  return match[1] === "'" ? match[2].replace(/'\\''/g, "'") : match[2].replace(/\\(["\\$`])/g, '$1')
}

export interface ApprovalView {
  reason: string
  code: string
  facts: [string, string][]
}

const text = (v: unknown) => (typeof v === 'string' ? v : v == null ? '' : JSON.stringify(v))

// Turns the provider payload of an approval into something readable. Unknown
// shapes simply show fewer lines; the raw payload stays available.
export function describeApproval(request: Record<string, unknown>): ApprovalView {
  const input = (request.input ?? {}) as Record<string, unknown>
  const argv = Array.isArray(request.argv) ? request.argv.map(String).join(' ') : ''
  const code = unwrapShell(text(request.command) || argv || text(input.command))
  const facts: [string, string][] = []
  const add = (label: string, value: unknown) => {
    const v = text(value)
    if (v && v !== '{}' && v !== '[]') facts.push([label, v])
  }
  add('Ferramenta', request.tool && !request.server ? request.tool : '')
  add(
    'Conector',
    request.server ? `${text(request.server)}${request.tool ? ' · ' + text(request.tool) : ''}` : '',
  )
  add('Diretório', request.cwd)
  add('Arquivo', request.path ?? input.file_path ?? input.path)
  add('Pasta liberada', request.grantRoot)
  if (Array.isArray(request.changes))
    add('Arquivos', request.changes.map((c) => text((c as Record<string, unknown>)?.path ?? c)).join(', '))
  add('Rede', request.network)
  add('Permissões pedidas', request.permissions)
  add('Agente', request.agent)
  add('Entrega', request.delivery)
  return { reason: text(request.reason), code, facts }
}

export interface QuestionPick {
  picked: string[]
  other: string
}

// Single choice: typed text wins over a clicked option. Multiple choice keeps
// every clicked option and appends the typed text.
export function questionValue(multi: boolean, pick: QuestionPick): string | string[] {
  const other = pick.other.trim()
  if (multi) return other ? [...pick.picked, other] : pick.picked
  return other || pick.picked[0] || ''
}

export function questionReady(multi: boolean, pick: QuestionPick) {
  const value = questionValue(multi, pick)
  return Array.isArray(value) ? value.length > 0 : value !== ''
}

export function togglePick(multi: boolean, picked: string[], label: string) {
  if (!multi) return [label]
  return picked.includes(label) ? picked.filter((l) => l !== label) : [...picked, label]
}

export function taskIdOf(run?: Pick<Run, 'taskId' | 'session'> | null): string {
  if (!run) return ''
  return run.taskId || run.session || ''
}

export function taskRunsOf(runs: Run[], taskId: string): Run[] {
  if (!taskId) return []
  return runs
    .filter((r) => taskIdOf(r) === taskId)
    .sort((a, b) => b.created - a.created || b.attempt - a.attempt)
}

export function resolveTaskSelection(
  runs: Run[],
  taskId: string,
  preferredRunId?: string,
  fallbackRunId?: string,
): string {
  const members = taskRunsOf(runs, taskId)
  if (!members.length) return preferredRunId || fallbackRunId || ''
  if (preferredRunId && members.some((r) => r.id === preferredRunId)) return preferredRunId
  const waiting = members.find((r) => r.status === 'waiting')
  if (waiting) return waiting.id
  if (fallbackRunId && members.some((r) => r.id === fallbackRunId)) return fallbackRunId
  return members[0].id
}

export function isReviewableRun(run?: Run): boolean {
  return (
    !!run &&
    run.mode === 'isolated' &&
    !['running', 'waiting', 'queued', 'delegating', 'cancelling'].includes(run.status) &&
    run.status !== 'blocked' &&
    run.started !== null
  )
}

export function resolveReviewRun(
  runs: Run[],
  selectedRunId: string,
  activeTaskId?: string,
): { run?: Run; taskRuns: Run[] } {
  const reviewable = runs.filter(isReviewableRun)
  if (!reviewable.length) return { run: undefined, taskRuns: [] }
  if (!activeTaskId) {
    const run = reviewable.find((r) => r.id === selectedRunId) || reviewable[0]
    return { run, taskRuns: reviewable }
  }
  const taskRuns = reviewable.filter((r) => taskIdOf(r) === activeTaskId)
  if (!taskRuns.length) return { run: undefined, taskRuns: [] }
  const run = taskRuns.find((r) => r.id === selectedRunId) || taskRuns[0]
  return { run, taskRuns }
}

export function pruneRecord<T>(
  record: Record<string, T> | undefined,
  key: string,
  value: T,
  max = 60,
): Record<string, T> {
  const next: Record<string, T> = {}
  const entries = Object.entries(record || {}).filter(([k]) => k !== key)
  for (const [k, v] of entries.slice(-(max - 1))) next[k] = v
  next[key] = value
  return next
}

export function pushNavEntry(stack: TaskNavEntry[], entry: TaskNavEntry, max = 24): TaskNavEntry[] {
  const last = stack.at(-1)
  if (
    last &&
    last.page === entry.page &&
    last.taskId === entry.taskId &&
    last.runId === entry.runId &&
    last.flowId === entry.flowId &&
    last.section === entry.section &&
    last.editorTab === entry.editorTab &&
    last.editorPane === entry.editorPane &&
    last.settingsTab === entry.settingsTab &&
    last.settingsTarget === entry.settingsTarget &&
    last.taskOpen === entry.taskOpen
  ) {
    return stack
  }
  return [...stack.slice(-(max - 1)), entry]
}

export function aggregateTaskMetrics(runs: Run[], now = Date.now()): TaskMetrics {
  let startedRuns = 0
  let durationSum = 0
  let tokensKnown = false
  let tokensSum = 0
  let costKnownRuns = 0
  let costSum = 0
  let toolCalls = 0
  let pendingApprovals = 0
  for (const r of runs) {
    if (r.started !== null) {
      startedRuns += 1
      durationSum += Math.max(0, (r.finished ?? now) - r.started)
    }
    if (r.tokens !== null) {
      tokensKnown = true
      tokensSum += r.tokens
    }
    if (r.cost !== null) {
      costKnownRuns += 1
      costSum += r.cost
    }
    toolCalls += r.toolCalls || 0
    if (r.status === 'waiting') pendingApprovals += 1
  }
  return {
    durationMs: startedRuns > 0 ? durationSum : null,
    startedRuns,
    tokens: tokensKnown ? tokensSum : null,
    cost: costKnownRuns > 0 ? costSum : null,
    costKnownRuns,
    toolCalls,
    attempts: runs.length,
    pendingApprovals,
  }
}

export function proposedFlow(result: string | undefined, flows: { id: string }[]) {
  const matches = Array.from(
    result?.matchAll(/^ADE_FLOW:[ \t]*([a-zA-Z0-9_-][a-zA-Z0-9_.-]{0,95})[ \t]*\r?$/gm) ?? [],
  )
  const id = matches.length === 1 ? matches[0][1] : undefined
  return id && flows.some((flow) => flow.id === id) ? id : undefined
}

export const adjustmentLabels = {
  queued: 'Aguardando envio',
  delivered: 'Entregue ao runtime',
  failed: 'Falha na entrega',
  ended: 'Execução encerrada',
}

type AdjustmentMessage = {
  id: string
  text: string
  state: keyof typeof adjustmentLabels
  turn?: number
}

export function adjustmentMessages(events: RunEvent[], finished: boolean): AdjustmentMessage[] {
  const messages = new Map<string, AdjustmentMessage>()
  for (const { kind, data } of events) {
    if (typeof data.id !== 'string') continue
    if (kind === 'redirect' && typeof data.text === 'string') {
      messages.set(data.id, { id: data.id, text: data.text, state: 'queued' })
    } else if (kind === 'redirectStatus') {
      const item = messages.get(data.id)
      if (item && (data.state === 'delivered' || data.state === 'failed' || data.state === 'ended')) {
        item.state = data.state
        if (typeof data.turn === 'number') item.turn = data.turn
      }
    }
  }
  return Array.from(messages.values(), (item): AdjustmentMessage =>
    finished && item.state === 'queued' ? { ...item, state: 'ended' } : item,
  ).reverse()
}
