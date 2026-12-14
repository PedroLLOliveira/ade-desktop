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
