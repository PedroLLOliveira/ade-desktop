// WebKitGTK can commit a dead key with keydown(229), insertFromComposition
// and compositionend, without a preceding compositionstart. xterm 6.0 sends
// the textarea change on 229. Its second handler would resend the old buffer.
export function guardTerminalComposition(textarea: HTMLTextAreaElement) {
  const listeners = new AbortController()
  const capture = { capture: true, signal: listeners.signal }
  let active = false
  let imeKey = false
  let committed = false
  textarea.addEventListener(
    'compositionstart',
    () => {
      active = true
    },
    capture,
  )
  textarea.addEventListener(
    'keydown',
    (e) => {
      imeKey = e.keyCode === 229
      committed = false
    },
    capture,
  )
  textarea.addEventListener(
    'input',
    (e) => {
      committed = imeKey && (e as InputEvent).inputType === 'insertFromComposition'
    },
    capture,
  )
  textarea.addEventListener(
    'compositionend',
    (e) => {
      if (!active && committed) e.stopImmediatePropagation()
      active = imeKey = committed = false
    },
    capture,
  )
  return () => listeners.abort()
}
