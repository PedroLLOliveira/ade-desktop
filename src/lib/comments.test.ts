import { describe, expect, it } from 'vitest'
import {
  buildLineRange,
  buildReviewAdjustRequest,
  commentAnchorsAtHunkLine,
  commentIncludesHunkLine,
  commentSendEligibility,
  countSelectedByPath,
  DEFAULT_REVIEW_ADJUST_PROMPT,
  extractDiffSnippet,
  formatCommentAnchor,
  formatCommentLines,
  formatCommentStatus,
  isCommentOutdated,
  lineTargetOf,
  pruneSelectedCommentIds,
  selectEligiblePendingIds,
  selectBatchPendingIds,
  summarizeComments,
} from './comments'
import type { Comment, Config, FileDiff, HunkLine, Run } from './types'

function makeComment(overrides: Partial<Comment> = {}): Comment {
  return {
    id: 'c-1',
    version: 'v1',
    scope: 'line',
    side: 'new',
    line: 2,
    endLine: null,
    author: 'Você',
    authorKind: 'user',
    text: 'Ajustar',
    delivery: 'pending',
    resolution: 'open',
    status: 'pending',
    ts: 1000,
    replies: [],
    ...overrides,
  }
}

describe('comments helpers', () => {
  it('distinguishes opposite sides on the same line number without mixing', () => {
    const removedLine: HunkLine = { kind: '-', old: 2, new: null, text: 'const old = 1' }
    const addedLine: HunkLine = { kind: '+', old: null, new: 2, text: 'const next = 2' }
    const contextLine: HunkLine = { kind: ' ', old: 2, new: 2, text: 'const same = 0' }

    expect(lineTargetOf(removedLine)).toEqual({ side: 'old', line: 2, text: 'const old = 1' })
    expect(lineTargetOf(addedLine)).toEqual({ side: 'new', line: 2, text: 'const next = 2' })
    expect(lineTargetOf(contextLine, 'old')).toEqual({ side: 'old', line: 2, text: 'const same = 0' })

    const oldComment = makeComment({ id: 'c-old', side: 'old', line: 2 })
    const newComment = makeComment({ id: 'c-new', side: 'new', line: 2 })

    expect(formatCommentAnchor(oldComment)).toBe('Anterior · L2')
    expect(formatCommentAnchor(newComment)).toBe('Proposta · L2')

    expect(commentAnchorsAtHunkLine(oldComment, removedLine, 'v1')).toBe(true)
    expect(commentAnchorsAtHunkLine(oldComment, addedLine, 'v1')).toBe(false)
    expect(commentAnchorsAtHunkLine(newComment, addedLine, 'v1')).toBe(true)
    expect(commentAnchorsAtHunkLine(newComment, removedLine, 'v1')).toBe(false)
    expect(commentAnchorsAtHunkLine(oldComment, contextLine, 'v1')).toBe(true)
    expect(commentAnchorsAtHunkLine(newComment, contextLine, 'v1')).toBe(true)
  })

  it('builds single-side ranges in forward or reverse order and rejects cross-side ranges', () => {
    const a = { side: 'new' as const, line: 4, text: 'a' }
    const b = { side: 'new' as const, line: 2, text: 'b' }
    const c = { side: 'old' as const, line: 2, text: 'c' }

    expect(buildLineRange(b, a)).toEqual({ scope: 'range', side: 'new', line: 2, endLine: 4 })
    expect(buildLineRange(a, b)).toEqual({ scope: 'range', side: 'new', line: 2, endLine: 4 })
    expect(buildLineRange(b, b)).toEqual({ scope: 'line', side: 'new', line: 2, endLine: null })
    expect(buildLineRange(a, c)).toBeNull()

    const rangeComment = makeComment({ scope: 'range', side: 'new', line: 2, endLine: 4 })
    expect(formatCommentAnchor(rangeComment)).toBe('Proposta · L2–L4')
    expect(commentIncludesHunkLine(rangeComment, { kind: '+', old: null, new: 3, text: 'x' }, 'v1')).toBe(
      true,
    )
    expect(commentIncludesHunkLine(rangeComment, { kind: '-', old: 3, new: null, text: 'x' }, 'v1')).toBe(
      false,
    )
  })

  it('formats file-level comments without L0 and preserves legacy unknown side without inventing one', () => {
    const fileComment = makeComment({ scope: 'file', side: null, line: null, endLine: null })
    expect(formatCommentAnchor(fileComment)).toBe('Arquivo inteiro')
    expect(formatCommentAnchor(fileComment)).not.toContain('L0')

    const legacyLine = makeComment({ scope: 'line', side: null, line: 5, legacy: true })
    expect(formatCommentAnchor(legacyLine)).toBe('Lado indefinido · L5')
    expect(commentAnchorsAtHunkLine(legacyLine, { kind: '+', old: null, new: 5, text: 'x' }, 'v1')).toBe(
      false,
    )
    expect(commentIncludesHunkLine(legacyLine, { kind: '-', old: 5, new: null, text: 'x' }, 'v1')).toBe(
      false,
    )
  })

  it('identifies outdated versions, statuses, extracts snippets, and summarizes comments', () => {
    const diff: FileDiff = {
      path: 'src/a.ts',
      version: 'v2',
      before: 'a\nb\nc',
      after: 'a\nx\ny\nz',
      hunks: [
        {
          id: 0,
          start: 2,
          lines: [
            { kind: '-', old: 2, new: null, text: 'b' },
            { kind: '+', old: null, new: 2, text: 'x' },
            { kind: '+', old: null, new: 3, text: 'y' },
          ],
        },
      ],
      comments: [],
    }

    expect(extractDiffSnippet(diff, 'new', 2, 3)).toBe('2: x\n3: y')
    expect(extractDiffSnippet(diff, 'old', 2, 2)).toBe('2: b')

    const outdated = makeComment({
      id: '1',
      version: 'v1',
      delivery: 'sent',
      resolution: 'open',
      status: 'sent',
    })
    const resolved = makeComment({
      id: '2',
      version: 'v2',
      delivery: 'sent',
      resolution: 'resolved',
      status: 'resolved',
    })
    const pending = makeComment({
      id: '3',
      version: 'v2',
      delivery: 'pending',
      resolution: 'open',
      status: 'pending',
    })

    expect(isCommentOutdated(outdated, 'v2')).toBe(true)
    expect(isCommentOutdated(resolved, 'v2')).toBe(false)
    expect(formatCommentStatus(pending)).toEqual({ deliveryLabel: 'Pendente', resolutionLabel: 'Aberto' })
    expect(formatCommentStatus(resolved)).toEqual({
      deliveryLabel: 'Enviado',
      resolutionLabel: 'Resolvido',
    })
    expect(summarizeComments([outdated, resolved, pending], 'v2')).toEqual({
      total: 3,
      open: 2,
      resolved: 1,
      sent: 2,
      outdated: 1,
    })
  })

  it('checks send eligibility, selects/prunes pending comments, and builds request without duplicating text', () => {
    const eligible = makeComment({
      id: 'c-ok',
      path: 'src/limite.mjs',
      version: 'v2',
      scope: 'line',
      side: 'new',
      line: 1,
      text: 'REV621 Renomear função',
    })
    const outdated = makeComment({
      id: 'c-old',
      path: 'src/limite.mjs',
      version: 'v1',
      currentVersion: 'v2',
      outdated: true,
    })
    const resolved = makeComment({
      id: 'c-res',
      path: 'src/limite.mjs',
      version: 'v2',
      resolution: 'resolved',
      status: 'resolved',
    })
    const sent = makeComment({
      id: 'c-sent',
      path: 'src/limite.mjs',
      version: 'v2',
      delivery: 'sent',
      status: 'sent',
      sentRunId: 'run-child',
    })
    const inFlight = makeComment({
      id: 'c-flight',
      path: 'src/outro.mjs',
      version: 'v2',
      inFlightRunId: 'run-active',
    })
    const fileNote = makeComment({
      id: 'c-file',
      path: 'src/outro.mjs',
      version: 'v2',
      scope: 'file',
      side: null,
      line: null,
      text: 'Nota privada',
    })

    expect(commentSendEligibility(eligible, 'v2').eligible).toBe(true)
    expect(commentSendEligibility(outdated, 'v2').eligible).toBe(false)
    expect(commentSendEligibility(resolved, 'v2').eligible).toBe(false)
    expect(commentSendEligibility(sent, 'v2').eligible).toBe(false)
    expect(commentSendEligibility(inFlight, 'v2').eligible).toBe(false)
    expect(commentSendEligibility(fileNote, 'v2').eligible).toBe(true)

    expect(formatCommentLines(eligible)).toBe('L1')
    expect(formatCommentLines(fileNote)).toBe('Arquivo inteiro')
    expect(formatCommentLines(makeComment({ scope: 'range', line: 2, endLine: 5 }))).toBe('L2–L5')

    const all = [eligible, outdated, resolved, sent, inFlight, fileNote]
    expect(selectEligiblePendingIds(all, 'v2')).toEqual(['c-ok', 'c-file'])
    expect(pruneSelectedCommentIds(['c-ok', 'c-ok', 'c-sent', 'c-missing', 'c-file'], all)).toEqual([
      'c-ok',
      'c-file',
    ])
    expect(countSelectedByPath(all, ['c-ok', 'c-file'])).toEqual({
      'src/limite.mjs': 1,
      'src/outro.mjs': 1,
    })
    expect(
      selectBatchPendingIds([
        { ...eligible, visibility: 'batch', currentVersion: 'v2' },
        { ...fileNote, visibility: 'batch', currentVersion: 'v2' },
        { ...fileNote, id: 'private', visibility: 'private', currentVersion: 'v2' },
        { ...sent, visibility: 'batch', currentVersion: 'v2' },
        eligible,
      ]),
    ).toEqual(['c-ok', 'c-file'])

    const run: Run = {
      revision: 1,
      id: 'run-prop',
      session: 'sess-1',
      taskId: 'task-1',
      workspace: 'ws-1',
      root: 0,
      prompt: 'Implementar limite',
      agent: 'Agente',
      runtime: 'builtin',
      model: 'mock',
      environment: 'local',
      profile: '',
      mode: 'isolated',
      status: 'completed',
      created: 1,
      started: 2,
      finished: 3,
      attempt: 1,
      parent: null,
      previous: null,
      nativeId: null,
      base: null,
      error: null,
      exitCode: 0,
      tokens: 10,
      cost: 0,
      toolCalls: 1,
      pid: null,
      flow: null,
      step: null,
      summary: 'ok',
      fingerprint: null,
    }
    const reqCustomAgent = buildReviewAdjustRequest({
      run,
      detailsRequest: { agent: '', runtime: 'builtin', model: 'mock', provider: 'test' },
      commentIds: ['c-ok', 'c-ok'],
      proposalVersion: 'v2',
      conflictPolicy: 'fail',
    })
    expect(reqCustomAgent.agent).toBe('')
    expect(reqCustomAgent.provider).toBe('test')
    expect(reqCustomAgent.taskId).toBe('task-1')
    expect(reqCustomAgent.previous).toBe('run-prop')
    expect(reqCustomAgent.proposalFrom).toBe('run-prop')
    expect(reqCustomAgent.reviewComments).toEqual(['c-ok'])
    expect(reqCustomAgent.prompt).toBe(DEFAULT_REVIEW_ADJUST_PROMPT)
    expect(reqCustomAgent.prompt).not.toContain('REV621')

    const cfg = {
      agents: [{ id: 'limites', name: 'Agente' }],
    } as unknown as Config
    const reqFallback = buildReviewAdjustRequest({
      run,
      config: cfg,
      commentIds: ['c-ok'],
    })
    expect(reqFallback.agent).toBe('limites')
  })
})
