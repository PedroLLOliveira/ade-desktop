import { useEffect, useState, type ReactNode } from 'react'
import { Text } from '@codemirror/state'
import { highlightTree } from '@lezer/highlight'
import { codeHighlight } from '../lib/codeHighlight'
import { language } from '../lib/languages'
import type { FileDiff, HunkLine } from '../lib/types'

type Span = { from: number; to: number; style: string }
type Lines = Map<number, Span[]>
export type ReviewSyntax = { old: Lines; new: Lines }

export function useReviewSyntax(diff: FileDiff | undefined): ReviewSyntax | undefined {
  const path = diff?.path
  const before = diff?.before
  const after = diff?.after
  const [highlighted, setHighlighted] = useState<{
    path: typeof path
    before: typeof before
    after: typeof after
    lines: ReviewSyntax
  }>()
  useEffect(() => {
    if (!path) return
    let active = true
    void language(path)
      .then((support) => {
        if (!active || !support) return
        const parser = support.language.parser
        function highlight(source: string | null | undefined): Lines {
          const spans: Lines = new Map()
          // shortcut: plain text above 512 Ki code units, upgrade if large diffs need incremental parsing.
          if (!source || source.length > 512 * 1024) return spans
          const doc = Text.of(source.replaceAll('\r\n', '\n').split('\n'))
          highlightTree(parser.parse(doc.toString()), codeHighlight, (from, to, style) => {
            while (from < to) {
              const line = doc.lineAt(from)
              const end = Math.min(to, line.to)
              if (from < end) {
                const row = spans.get(line.number) || []
                row.push({ from: from - line.from, to: end - line.from, style })
                spans.set(line.number, row)
              }
              from = end + 1
            }
          })
          return spans
        }
        setHighlighted({ path, before, after, lines: { old: highlight(before), new: highlight(after) } })
      })
      .catch(() => {
        if (active) setHighlighted(undefined)
      })
    return () => {
      active = false
    }
  }, [path, before, after])
  return highlighted?.path === path && highlighted?.before === before && highlighted?.after === after
    ? highlighted?.lines
    : undefined
}

export function ReviewCode({
  line,
  syntax,
  side,
}: {
  line: HunkLine
  syntax?: ReviewSyntax
  side: 'old' | 'new'
}) {
  const spans = syntax?.[side].get(line[side] || 0)
  if (!spans?.length) return <code>{line.text || ' '}</code>
  let end = 0
  const parts: ReactNode[] = []
  for (const { from, to, style } of spans) {
    parts.push(
      line.text.slice(end, from),
      <span key={from} className={style}>
        {line.text.slice(from, to)}
      </span>,
    )
    end = to
  }
  return (
    <code>
      {parts}
      {line.text.slice(end)}
    </code>
  )
}
