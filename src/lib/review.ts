import { isCommentOutdated } from './comments'
import type { Comment, Hunk, HunkLine } from './types'

export type DiffViewMode = 'unified' | 'split'

export type SplitDiffRow =
  | { kind: 'hunk'; hunkId: number; start: number }
  | {
      kind: 'pair'
      hunkId: number
      left: HunkLine | null
      right: HunkLine | null
    }

export function diffStats(hunks: Hunk[]): { added: number; removed: number } {
  let added = 0
  let removed = 0
  for (const hunk of hunks) {
    for (const line of hunk.lines) {
      if (line.kind === '+') added++
      else if (line.kind === '-') removed++
    }
  }
  return { added, removed }
}

/**
 * Pairs consecutive `-` and `+` lines within each hunk for side-by-side comparison,
 * keeping context lines aligned on both columns.
 */
export function buildSplitRows(hunks: Hunk[]): SplitDiffRow[] {
  const rows: SplitDiffRow[] = []
  for (const hunk of hunks) {
    rows.push({ kind: 'hunk', hunkId: hunk.id, start: hunk.start })
    const lines = hunk.lines
    let i = 0
    while (i < lines.length) {
      const current = lines[i]
      if (current.kind === ' ') {
        rows.push({ kind: 'pair', hunkId: hunk.id, left: current, right: current })
        i++
        continue
      }
      const deleted: HunkLine[] = []
      const added: HunkLine[] = []
      while (i < lines.length && lines[i].kind === '-') {
        deleted.push(lines[i])
        i++
      }
      while (i < lines.length && lines[i].kind === '+') {
        added.push(lines[i])
        i++
      }
      const count = Math.max(deleted.length, added.length)
      for (let k = 0; k < count; k++) {
        rows.push({
          kind: 'pair',
          hunkId: hunk.id,
          left: deleted[k] ?? null,
          right: added[k] ?? null,
        })
      }
    }
  }
  return rows
}

export function isFileReviewed(reviewed: Record<string, string>, path: string, version?: string): boolean {
  if (!path || !version) return false
  return reviewed[path] === version
}

function commentMatchesHunkLine(c: Comment, line: HunkLine, currentVersion?: string): boolean {
  if (isCommentOutdated(c, currentVersion)) return false
  if (c.scope === 'file' || c.line == null || c.side == null) return false
  if (c.side === 'old' && line.kind === '+') return false
  if (c.side === 'new' && line.kind === '-') return false
  const targetLine = c.scope === 'range' && c.endLine != null && c.endLine > c.line ? c.endLine : c.line
  const lineNumber = c.side === 'old' ? line.old : line.new
  return lineNumber === targetLine
}

export function anchoredCommentsForLine(
  comments: Comment[],
  line: HunkLine,
  currentVersion?: string,
): Comment[] {
  if (!comments.length) return []
  return comments.filter((c) => commentMatchesHunkLine(c, line, currentVersion))
}

export function anchoredCommentsForSplitRow(
  comments: Comment[],
  left: HunkLine | null,
  right: HunkLine | null,
  currentVersion?: string,
): Comment[] {
  if (!comments.length) return []
  const out: Comment[] = []
  const seen = new Set<string>()
  for (const c of comments) {
    if (seen.has(c.id)) continue
    const matchLeft = left != null && c.side === 'old' && commentMatchesHunkLine(c, left, currentVersion)
    const matchRight = right != null && c.side === 'new' && commentMatchesHunkLine(c, right, currentVersion)
    if (matchLeft || matchRight) {
      seen.add(c.id)
      out.push(c)
    }
  }
  return out
}
