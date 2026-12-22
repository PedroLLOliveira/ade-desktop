// A stream may update across many consecutive frames. Let the editor paint
// an input first, with an upper bound even when the user keeps typing.
let lastEdit = -Infinity

export function noteEditorInput() {
  lastEdit = performance.now()
}

export function outputDelay(firstPending: number, now = performance.now(), edited = lastEdit) {
  const earliest = firstPending + 80
  const latest = firstPending + 250
  return Math.max(0, Math.min(latest, Math.max(earliest, edited + 80)) - now)
}
