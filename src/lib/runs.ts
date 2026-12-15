import type { Run, RunEvent } from './types'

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
