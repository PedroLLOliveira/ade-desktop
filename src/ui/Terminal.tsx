import { guardTerminalComposition } from '../lib/terminalInput'
import { composingText } from '../lib/shortcuts'
import { useEffect, useRef } from 'react'
import { Terminal as XTerm } from '@xterm/xterm'
import { FitAddon } from '@xterm/addon-fit'
import '@xterm/xterm/css/xterm.css'
import { call, on } from '../lib/bridge'
import { fail, get } from '../lib/store'
import type { TerminalSession } from '../lib/types'

export default function Terminal({ session, active }: { session: TerminalSession; active: boolean }) {
  const host = useRef<HTMLDivElement>(null)
  const view = useRef<XTerm | null>(null)
  useEffect(() => {
    const terminal = new XTerm({
      allowProposedApi: false,
      fontFamily: '"JetBrains Mono Variable",monospace',
      fontSize: 13,
      lineHeight: 1.24,
      cursorBlink: true,
      cursorStyle: 'bar',
      scrollback: 5000,
      theme: {
        background: '#111417',
        foreground: '#d5dae1',
        cursor: '#69ddbc',
        selectionBackground: '#304956',
        black: '#171a1c',
        red: '#f78d8d',
        green: '#65d5ae',
        yellow: '#e8c584',
        blue: '#86beff',
        magenta: '#c19fea',
        cyan: '#80d7dc',
        white: '#dce3e4',
      },
    })
    view.current = terminal
    const fit = new FitAddon()
    terminal.loadAddon(fit)
    terminal.open(host.current!)
    terminal.textarea?.setAttribute('aria-label', 'Entrada do terminal')
    terminal.textarea?.setAttribute(
      'aria-description',
      'Para sair do terminal, pressione Escape e depois Tab ou Shift Tab.',
    )
    const releaseInput = terminal.textarea && guardTerminalComposition(terminal.textarea)
    const id = session.id
    let disposed = false,
      started = false,
      exited = false
    let queue = Promise.resolve()
    const unsub: (() => void)[] = []
    function fitNow() {
      if (!disposed && host.current?.offsetWidth && host.current?.offsetHeight) fit.fit()
    }
    const resize = new ResizeObserver(fitNow)
    resize.observe(host.current!)
    fitNow()
    terminal.onData((data) => {
      if (!started || exited) return
      queue = queue.then(() => call<void>('ptyWrite', { id, data })).catch(fail)
    })
    terminal.onResize(({ cols, rows }) => {
      if (started && !exited) void call('ptyResize', { id, cols, rows }).catch(fail)
    })
    let tabEscape = 0
    terminal.attachCustomKeyEventHandler((e) => {
      if (composingText(e) || e.getModifierState('AltGraph')) {
        tabEscape = 0
        return true
      }
      if (e.type === 'keydown') {
        if (e.key === 'Escape') tabEscape = performance.now() + 2000
        else if (!['Shift', 'Control', 'Alt', 'Meta'].includes(e.key)) {
          const leave = (e.key === 'Tab' || e.code === 'Tab') && performance.now() < tabEscape
          tabEscape = 0
          if (leave) return false
        }
      }
      if (e.ctrlKey && e.shiftKey && e.key.toLowerCase() === 'c') {
        if (e.type === 'keydown') void navigator.clipboard.writeText(terminal.getSelection()).catch(fail)
        return false
      }
      if (e.ctrlKey && e.shiftKey && e.key.toLowerCase() === 'v') {
        if (e.type === 'keydown')
          void navigator.clipboard
            .readText()
            .then((text) => terminal.paste(text))
            .catch(fail)
        return false
      }
      return true
    })
    async function start() {
      const listeners = await Promise.all([
        on<{ id: string; bytes: number[] }>('pty', (v) => {
          if (v.id === id && !disposed) terminal.write(new Uint8Array(v.bytes))
        }),
        on<{ id: string; status: number }>('ptyExit', (v) => {
          if (v.id === id && !disposed) {
            exited = true
            terminal.writeln('\r\n\x1b[90mProcesso encerrado · saída ' + v.status + '\x1b[0m')
          }
        }),
      ])
      if (disposed) {
        listeners.forEach((f) => f())
        return
      }
      unsub.push(...listeners)
      await call('ptyStart', {
        workspace: get().workspace!.id,
        ...session,
        cols: terminal.cols,
        rows: terminal.rows,
      })
      started = true
      if (disposed) {
        await call('ptyClose', { id })
        return
      }
      if (get().terminalId === id) {
        fitNow()
        terminal.focus()
      }
    }
    void start().catch((e) => {
      if (!disposed) terminal.writeln('\x1b[31m' + String(e) + '\x1b[0m')
    })
    return () => {
      disposed = true
      resize.disconnect()
      unsub.forEach((f) => f())
      if (started && !exited) void call('ptyClose', { id }).catch(fail)
      releaseInput?.()
      terminal.dispose()
      view.current = null
    }
  }, [session])
  useEffect(() => {
    if (active) view.current?.focus()
  }, [active])
  return <div className="terminal-host" ref={host} hidden={!active} />
}
