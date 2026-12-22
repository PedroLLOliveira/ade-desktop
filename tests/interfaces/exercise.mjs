import { invoke } from '@tauri-apps/api/core'
import { listen, emit } from '@tauri-apps/api/event'
import { EditorView, keymap, lineNumbers } from '@codemirror/view'
import { history } from '@codemirror/commands'
import { javascript } from '@codemirror/lang-javascript'
import { Terminal } from '@xterm/xterm'
import '@xterm/xterm/css/xterm.css'
import './style.css'

const call = (action, payload = {}) => invoke('dispatch', { action, payload })
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const nextPaint = () =>
  new Promise((resolve) =>
    requestAnimationFrame(() => requestAnimationFrame(() => resolve(performance.now()))),
  )
const assert = (ok, label) => {
  if (!ok) throw new Error(label)
}
async function wait(label, condition) {
  const until = performance.now() + 20000
  do {
    if (await condition()) return
    await delay(20)
  } while (performance.now() < until)
  throw new Error('Timeout: ' + label)
}
const $ = (selector) => document.querySelector(selector)

async function pty(workspace) {
  const terminal = new Terminal({ cols: 64, rows: 10, fontSize: 13 })
  terminal.open($('#terminal'))
  let writes = Promise.resolve()
  const id = 'compare'
  const stop = await listen('ade:pty', ({ payload }) => {
    if (payload.id === id) terminal.write(new Uint8Array(payload.bytes))
  })
  terminal.onData((data) => {
    writes = writes.then(() => call('ptyWrite', { id, data }))
  })
  await call('ptyStart', { workspace, id, environment: 'local', root: 0, cols: 64, rows: 10 })
  const lines = () => {
    const buffer = terminal.buffer.active
    return Array.from({ length: buffer.length }, (_, n) => buffer.getLine(n)?.translateToString(true) || '')
  }
  await wait('prompt', () => lines().some((line) => line.trim()))
  terminal.paste('node -p "40+2"')
  terminal.input('\r', true)
  await wait('terminal', () => lines().some((line) => line.trim() === '42'))
  return async () => {
    await writes
    stop()
    await call('ptyClose', { id })
    terminal.dispose()
  }
}

async function measure(mount, update) {
  const meta = await call('bootstrap')
  const workspace = meta.active
  const path = 'src/orbita.mjs'
  const { content, hash } = await call('read', { workspace, path })
  mount()
  await wait('mount', () => $('#editor'))
  let saving
  const save = (view) => {
    saving = call('write', { workspace, path, hash, content: view.state.doc.toString() })
    return true
  }
  const editor = new EditorView({
    parent: $('#editor'),
    doc: content,
    extensions: [
      lineNumbers(),
      history(),
      javascript(),
      EditorView.contentAttributes.of({ 'aria-label': 'Código do Órbita' }),
      EditorView.updateListener.of((change) => {
        if (change.docChanged) update(4, 'Caracteres ' + change.state.doc.length)
      }),
      keymap.of([{ key: 'Mod-s', run: save }]),
    ],
  })
  editor.focus()
  await nextPaint()
  assert(editor.hasFocus, 'focus')
  await emit('comparison-ready')
  const closePty = await pty(workspace)
  const after = [0, 0, 0, 0],
    text = ['', '', '', ''],
    ids = []
  let stop = false
  let stream
  async function receive() {
    while (!stop) {
      await Promise.all(
        ids.map(async (id, index) => {
          const rows = await call('events', { id, after: after[index], limit: 250 })
          if (!rows.length) return
          after[index] = rows.at(-1).seq
          const chunk = rows
            .filter((e) => e.kind === 'message' || e.kind === 'delta')
            .map((e) => e.data.text)
            .join('\n')
          if (!chunk) return
          text[index] = (text[index] + chunk).slice(-1024)
          update(index, text[index])
        }),
      )
      await delay(80)
    }
  }
  try {
    await delay(2000)
    const { processes } = await call('resources')
    const sample = processes.filter((p) => ['desktop', 'webview', 'auxiliary'].includes(p.kind))
    const memory =
      sample.length && sample.every((p) => p.pssKiB != null)
        ? sample.reduce((total, p) => total + p.pssKiB, 0) / 1024
        : null
    for (let i = 0; i < 4; i++) {
      const run = await call('start', {
        workspace,
        mode: 'read',
        runtime: 'playback',
        prompt: 'Sessão ' + (i + 1),
      })
      ids.push(run.id)
    }
    stream = receive()
    const active = () => {
      const outputs = [...document.querySelectorAll('article pre')]
      return outputs.length === 4 && outputs.every((el) => el.textContent.includes('Evento'))
    }
    await wait('conversation', active)
    const previous = [...after]
    const input = editor.contentDOM
    editor.focus()
    input.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }))
    const prefix = '// Órbita · Ação '
    assert(document.execCommand('insertText', false, prefix), 'composition')
    input.dispatchEvent(new CompositionEvent('compositionend', { data: prefix, bubbles: true }))
    await nextPaint()
    const samples = []
    for (let i = 0; i < 20; i++) {
      for (const key of 'abcde') {
        const begin = performance.now()
        input.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }))
        assert(document.execCommand('insertText', false, key), 'input')
        samples.push(nextPaint().then((end) => end - begin))
        await delay(20)
      }
      await delay(65)
    }
    const edits = await Promise.all(samples)
    input.dispatchEvent(
      new KeyboardEvent('keydown', {
        key: 's',
        code: 'KeyS',
        keyCode: 83,
        bubbles: true,
        cancelable: true,
        ctrlKey: meta.os !== 'macos',
        metaKey: meta.os === 'macos',
      }),
    )
    assert(saving, 'save shortcut')
    await saving
    const final = (await call('read', { workspace, path })).content
    assert(final === prefix + 'abcde'.repeat(20) + content, 'saved edit')
    await wait('counter', () => $('#status').textContent === 'Caracteres ' + final.length)
    assert(active() && after.every((n, i) => n > previous[i]), 'live updates')
    for (const id of ids) assert((await call('run', { id })).status === 'running', 'live sessions')
    assert(
      document.querySelectorAll('aside[aria-label="Conversas"] article h2').length === 4 &&
        $('main section[aria-label="Código"] [aria-label="Código do Órbita"]') &&
        $('output#status') &&
        $('#terminal[aria-label="Terminal"]'),
      'structure',
    )
    return {
      webview: navigator.userAgent.match(/(?:Edg|AppleWebKit)\/[\d.]+/g) ?? [],
      idlePssMiB: memory,
      typing: edits,
      events: after,
      shortcut: meta.os === 'macos' ? 'Cmd+S' : 'Ctrl+S',
    }
  } finally {
    stop = true
    await Promise.allSettled(ids.map((id) => call('cancel', { id })))
    await closePty()
    editor.destroy()
    await stream
  }
}

export function exercise(mount, update, variant) {
  measure(mount, update).then(
    (value) => emit('comparison-finished', { variant, value }),
    (error) => emit('comparison-finished', { error: String(error) }),
  )
}
