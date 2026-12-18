import { describe, expect, it } from 'vitest'
import {
  anchoredCommentsForLine,
  anchoredCommentsForSplitRow,
  buildSplitRows,
  diffStats,
  isFileReviewed,
} from './review'
import type { Comment, Hunk } from './types'

const hunks: Hunk[] = [
  {
    id: 0,
    start: 1,
    lines: [
      { kind: ' ', old: 1, new: 1, text: 'const a = 1' },
      { kind: '-', old: 2, new: null, text: 'const b = 2' },
      { kind: '-', old: 3, new: null, text: 'const c = 3' },
      { kind: '+', old: null, new: 2, text: 'let b = 20' },
      { kind: ' ', old: 4, new: 3, text: 'return a + b' },
      { kind: '+', old: null, new: 4, text: '// extra' },
    ],
  },
]

function makeComment(overrides: Partial<Comment>): Comment {
  return {
    id: 'c1',
    runId: 'r1',
    path: 'a.js',
    version: 'v1',
    scope: 'line',
    side: 'new',
    line: 2,
    endLine: null,
    author: 'Você',
    authorKind: 'user',
    status: 'pending',
    resolution: 'open',
    delivery: 'pending',
    snippet: null,
    text: 'Ajustar',
    ts: 1,
    replies: [],
    ...overrides,
  }
}

describe('review helpers', () => {
  it('computes diff addition and deletion counts', () => {
    expect(diffStats(hunks)).toEqual({ added: 2, removed: 2 })
    expect(diffStats([])).toEqual({ added: 0, removed: 0 })
  })

  it('pairs consecutive deletions and additions in split rows', () => {
    const rows = buildSplitRows(hunks)
    expect(rows[0]).toEqual({ kind: 'hunk', hunkId: 0, start: 1 })
    expect(rows[1]).toMatchObject({ kind: 'pair', left: { old: 1 }, right: { new: 1 } })
    expect(rows[2]).toMatchObject({ kind: 'pair', left: { old: 2 }, right: { new: 2 } })
    expect(rows[3]).toMatchObject({ kind: 'pair', left: { old: 3 }, right: null })
    expect(rows[4]).toMatchObject({ kind: 'pair', left: { old: 4 }, right: { new: 3 } })
    expect(rows[5]).toMatchObject({ kind: 'pair', left: null, right: { new: 4 } })
  })

  it('validates reviewed state against current file diff version', () => {
    const map = { 'a.js': 'v1', 'b.js': 'v2' }
    expect(isFileReviewed(map, 'a.js', 'v1')).toBe(true)
    expect(isFileReviewed(map, 'a.js', 'v2')).toBe(false)
    expect(isFileReviewed(map, 'c.js', 'v1')).toBe(false)
    expect(isFileReviewed(map, 'a.js', undefined)).toBe(false)
  })

  it('anchors single-line, range, and split comments without duplicates', () => {
    const cSingleNew = makeComment({ id: 'c-new', scope: 'line', side: 'new', line: 2 })
    const cRangeOld = makeComment({ id: 'c-range', scope: 'range', side: 'old', line: 2, endLine: 3 })
    const cFile = makeComment({ id: 'c-file', scope: 'file', side: null, line: null })
    const cOutdated = makeComment({ id: 'c-old-ver', version: 'v0', scope: 'line', side: 'new', line: 2 })
    const list = [cSingleNew, cRangeOld, cFile, cOutdated]

    expect(anchoredCommentsForLine(list, hunks[0].lines[3], 'v1').map((c) => c.id)).toEqual(['c-new'])
    expect(anchoredCommentsForLine(list, hunks[0].lines[1], 'v1').map((c) => c.id)).toEqual([])
    expect(anchoredCommentsForLine(list, hunks[0].lines[2], 'v1').map((c) => c.id)).toEqual(['c-range'])

    expect(
      anchoredCommentsForSplitRow(list, hunks[0].lines[1], hunks[0].lines[3], 'v1').map((c) => c.id),
    ).toEqual(['c-new'])
    expect(anchoredCommentsForSplitRow(list, hunks[0].lines[2], null, 'v1').map((c) => c.id)).toEqual([
      'c-range',
    ])
    expect(anchoredCommentsForSplitRow(list, hunks[0].lines[0], hunks[0].lines[0], 'v1')).toEqual([])
  })
})
