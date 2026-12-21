import { taskIdOf } from './runs'
import type {
  Comment,
  CommentSide,
  Config,
  FileDiff,
  HunkLine,
  ProposalConflictPolicy,
  Run,
  TaskRequest,
} from './types'

export interface LineTarget {
  side: CommentSide
  line: number
  text: string
}

export interface LineRangeSelection {
  scope: 'line' | 'range'
  side: CommentSide
  line: number
  endLine: number | null
}

const MAX_SNIPPET_BYTES = 900

function truncateUtf8(text: string, maxBytes: number): string {
  const encoder = new TextEncoder()
  if (encoder.encode(text).length <= maxBytes) return text
  let end = text.length
  while (end > 0 && encoder.encode(text.slice(0, end)).length > maxBytes) {
    end -= Math.max(1, Math.floor((end - 1) / 8))
  }
  while (end > 0 && encoder.encode(text.slice(0, end)).length > maxBytes) {
    end--
  }
  return text.slice(0, end)
}

export function lineTargetOf(line: HunkLine, preferredSide?: CommentSide): LineTarget | null {
  if (preferredSide === 'old' && line.old != null) {
    return { side: 'old', line: line.old, text: line.text }
  }
  if (preferredSide === 'new' && line.new != null) {
    return { side: 'new', line: line.new, text: line.text }
  }
  if (line.kind === '-' && line.old != null) {
    return { side: 'old', line: line.old, text: line.text }
  }
  if (line.new != null) {
    return { side: 'new', line: line.new, text: line.text }
  }
  if (line.old != null) {
    return { side: 'old', line: line.old, text: line.text }
  }
  return null
}

export function buildLineRange(anchor: LineTarget, target: LineTarget): LineRangeSelection | null {
  if (anchor.side !== target.side) return null
  const start = Math.min(anchor.line, target.line)
  const end = Math.max(anchor.line, target.line)
  if (start === end) {
    return { scope: 'line', side: anchor.side, line: start, endLine: null }
  }
  return { scope: 'range', side: anchor.side, line: start, endLine: end }
}

export function formatSideLabel(side: CommentSide | null | undefined): string {
  if (side === 'old') return 'Anterior'
  if (side === 'new') return 'Proposta'
  return 'Lado indefinido'
}

export function formatCommentAnchor(c: Pick<Comment, 'scope' | 'side' | 'line' | 'endLine'>): string {
  if (c.scope === 'file' || c.line == null || c.line <= 0) {
    return 'Arquivo inteiro'
  }
  const sideLabel = formatSideLabel(c.side)
  if (c.scope === 'range' && c.endLine != null && c.endLine > c.line) {
    return `${sideLabel} · L${c.line}–L${c.endLine}`
  }
  return `${sideLabel} · L${c.line}`
}

export function formatCommentStatus(c: Pick<Comment, 'delivery' | 'resolution'>): {
  deliveryLabel: string
  resolutionLabel: string
} {
  return {
    deliveryLabel: c.delivery === 'sent' ? 'Enviado' : 'Pendente',
    resolutionLabel: c.resolution === 'resolved' ? 'Resolvido' : 'Aberto',
  }
}

export function isCommentOutdated(
  c: Pick<Comment, 'version' | 'outdated'>,
  currentVersion?: string,
): boolean {
  if (currentVersion) return c.version !== currentVersion
  return Boolean(c.outdated)
}

export function commentIncludesHunkLine(
  c: Pick<Comment, 'scope' | 'side' | 'line' | 'endLine' | 'version' | 'outdated'>,
  line: HunkLine,
  currentVersion?: string,
): boolean {
  if (isCommentOutdated(c, currentVersion)) return false
  if (c.scope === 'file' || c.line == null || c.side == null) return false
  const lineNumber = c.side === 'old' ? line.old : line.new
  if (lineNumber == null) return false
  if (c.scope === 'range' && c.endLine != null && c.endLine > c.line) {
    return lineNumber >= c.line && lineNumber <= c.endLine
  }
  return lineNumber === c.line
}

export function commentAnchorsAtHunkLine(
  c: Pick<Comment, 'scope' | 'side' | 'line' | 'endLine' | 'version' | 'outdated'>,
  line: HunkLine,
  currentVersion?: string,
): boolean {
  if (isCommentOutdated(c, currentVersion)) return false
  if (c.scope === 'file' || c.line == null || c.side == null) return false
  if (c.side === 'old' && line.kind === '+') return false
  if (c.side === 'new' && line.kind === '-') return false
  const lineNumber = c.side === 'old' ? line.old : line.new
  return lineNumber === c.line
}

export function extractDiffSnippet(
  diff: FileDiff,
  side: CommentSide,
  startLine: number,
  endLine?: number | null,
): string | null {
  const end = endLine != null && endLine > startLine ? endLine : startLine
  const collected: string[] = []
  const seen = new Set<number>()
  for (const hunk of diff.hunks) {
    for (const row of hunk.lines) {
      const n = side === 'old' ? row.old : row.new
      if (n == null || n < startLine || n > end || seen.has(n)) continue
      if (side === 'old' && row.kind === '+') continue
      if (side === 'new' && row.kind === '-') continue
      seen.add(n)
      collected.push(`${n}: ${row.text}`)
    }
  }
  if (!collected.length) {
    const source = side === 'old' ? diff.before : diff.after
    if (source != null) {
      const lines = source.split('\n')
      for (let n = startLine; n <= end; n++) {
        if (n >= 1 && n <= lines.length) {
          collected.push(`${n}: ${lines[n - 1]}`)
        }
      }
    }
  }
  if (!collected.length) return null
  return truncateUtf8(collected.join('\n'), MAX_SNIPPET_BYTES)
}

export const DEFAULT_REVIEW_ADJUST_PROMPT =
  'Aplique os ajustes solicitados nos comentários de revisão selecionados.'

export function formatCommentLines(c: Pick<Comment, 'scope' | 'line' | 'endLine'>): string {
  if (c.scope === 'file' || c.line == null || c.line <= 0) {
    return 'Arquivo inteiro'
  }
  if (c.scope === 'range' && c.endLine != null && c.endLine > c.line) {
    return `L${c.line}–L${c.endLine}`
  }
  return `L${c.line}`
}

export function commentSendEligibility(
  c: Pick<Comment, 'version' | 'outdated' | 'resolution' | 'delivery' | 'inFlightRunId' | 'visibility'>,
  currentVersion?: string,
): { eligible: boolean; reason?: string } {
  if (c.visibility === 'private')
    return { eligible: false, reason: 'Comentário marcado como “Só para mim”.' }
  if (isCommentOutdated(c, currentVersion)) {
    return { eligible: false, reason: 'Comentário de versão anterior não pode ser enviado.' }
  }
  if (c.resolution === 'resolved') {
    return { eligible: false, reason: 'Comentário resolvido. Reabra antes de solicitar ajuste.' }
  }
  if (c.delivery === 'sent') {
    return { eligible: false, reason: 'Comentário já enviado anteriormente.' }
  }
  if (c.inFlightRunId) {
    return { eligible: false, reason: 'Comentário já está em envio em outra tentativa.' }
  }
  return { eligible: true }
}

export function selectEligiblePendingIds(comments: Comment[], currentVersion?: string): string[] {
  return comments
    .filter((c) => commentSendEligibility(c, currentVersion || c.currentVersion || undefined).eligible)
    .map((c) => c.id)
}

export function selectBatchPendingIds(comments: Comment[]): string[] {
  return selectEligiblePendingIds(
    comments
      .filter((c) => c.visibility === 'batch' && !!c.currentVersion)
      .sort((a, b) => (a.path || '').localeCompare(b.path || '') || (a.line || 0) - (b.line || 0)),
  )
}

export function pruneSelectedCommentIds(selectedIds: string[], comments: Comment[]): string[] {
  const byId = new Map(comments.map((c) => [c.id, c]))
  const out: string[] = []
  const seen = new Set<string>()
  for (const id of selectedIds) {
    if (seen.has(id)) continue
    const c = byId.get(id)
    if (!c) continue
    if (!commentSendEligibility(c, c.currentVersion || undefined).eligible) continue
    seen.add(id)
    out.push(id)
  }
  return out
}

export function countSelectedByPath(comments: Comment[], selectedIds: string[]): Record<string, number> {
  const selected = new Set(selectedIds)
  const counts: Record<string, number> = {}
  for (const c of comments) {
    if (!selected.has(c.id) || !c.path) continue
    counts[c.path] = (counts[c.path] || 0) + 1
  }
  return counts
}

export function buildReviewAdjustRequest(args: {
  run: Run
  detailsRequest?: Partial<TaskRequest>
  config?: Config
  commentIds: string[]
  proposalVersion?: string
  conflictPolicy?: ProposalConflictPolicy
  prompt?: string
}): TaskRequest {
  const { run, detailsRequest, config, commentIds, proposalVersion, conflictPolicy, prompt } = args
  const uniqueIds: string[] = []
  const seen = new Set<string>()
  for (const id of commentIds) {
    if (id && !seen.has(id)) {
      seen.add(id)
      uniqueIds.push(id)
    }
  }
  const resolvedAgent =
    detailsRequest !== undefined
      ? (detailsRequest.agent ?? '')
      : (config?.agents.find((a) => a.id === run.agent || a.name === run.agent)?.id ?? '')
  return {
    workspace: run.workspace,
    root: run.root,
    taskId: taskIdOf(run),
    agent: resolvedAgent,
    profile: detailsRequest?.profile ?? run.profile,
    runtime: detailsRequest?.runtime || run.runtime,
    provider: detailsRequest?.provider ?? '',
    model: detailsRequest?.model ?? run.model,
    environment: detailsRequest?.environment || run.environment,
    mode: 'isolated',
    previous: run.id,
    proposalFrom: run.id,
    ...(proposalVersion ? { proposalVersion } : {}),
    ...(conflictPolicy ? { proposalConflict: conflictPolicy } : {}),
    reviewComments: uniqueIds,
    prompt: prompt?.trim() || DEFAULT_REVIEW_ADJUST_PROMPT,
    resume: false,
    inputs: [],
    required: detailsRequest?.required ? [...detailsRequest.required] : [],
    sources: [],
    directApproved: false,
    handoff: detailsRequest?.handoff,
  }
}

export function summarizeComments(comments: Comment[], currentVersion?: string) {
  let open = 0
  let resolved = 0
  let sent = 0
  let outdated = 0
  for (const c of comments) {
    if (c.resolution === 'resolved') resolved++
    else open++
    if (c.delivery === 'sent') sent++
    if (isCommentOutdated(c, currentVersion)) outdated++
  }
  return { total: comments.length, open, resolved, sent, outdated }
}
