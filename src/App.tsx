import { Component, lazy, Suspense, useEffect, useState, type ReactNode } from 'react'
import { getCurrentWindow } from '@tauri-apps/api/window'
import { call, confirmAction, desktop, on } from './lib/bridge'
import {
  activeRun,
  canLeave,
  editTab,
  fail,
  get,
  init,
  keyOf,
  layout,
  message,
  openWorkspace,
  persist,
  refreshGit,
  selectRun,
  set,
  updateRun,
  useApp,
} from './lib/store'
import { dapEvent, resetDebug, useDebug } from './lib/protocol'
import type { Diagnostic, Run, Source, TextFile } from './lib/types'
import { Header, PaletteView, Rail, shortcuts, StatusBar } from './ui/Navigation'
import { Welcome } from './ui/Welcome'
import { Button, InputPrompt, Resizer, Spinner, Toasts } from './ui/common'
import Runs, { Assistant } from './ui/Runs'
import Review, { SaveConflict } from './ui/Review'
import Sidebar from './ui/Sidebar'
import Bottom from './ui/Bottom'
import { useRemoteWatch } from './ui/Remote'
const Editor = lazy(() => import('./ui/Editor'))
const Settings = lazy(() => import('./ui/Settings'))
const Flows = lazy(() => import('./ui/Flows'))
const Lab = lazy(() => import('./ui/Lab'))

class Boundary extends Component<{ children: ReactNode }, { error?: string }> {
  state: { error?: string } = {}
  static getDerivedStateFromError(error: Error) {
    return { error: error.message }
  }
  render() {
    if (this.state.error)
      return (
        <div className="empty">
          <h2>Não foi possível exibir o painel</h2>
          <pre>{this.state.error}</pre>
          <Button
            onClick={() => {
              set({ page: 'editor' })
              this.setState({ error: undefined })
            }}
          >
            Voltar ao editor
          </Button>
        </div>
      )
    return this.props.children
  }
}

function useEvents() {
  useEffect(() => {
    let fileTimer: number | undefined, eventTimer: number | undefined
    const files = new Map<string, Source>()
    const refresh = async () => {
      const ws = get().workspace
      if (!ws) return
      const pending = Array.from(files.values())
      files.clear()
      set((s) => ({ refresh: s.refresh + 1 }))
      void refreshGit().catch(fail)
      for (const source of pending) {
        const id = keyOf(source)
        if (!get().tabs.some((t) => t.id === id)) continue
        const disk = await call<TextFile>('read', { workspace: ws.id, ...source }).catch(() => null)
        const tab = get().tabs.find((t) => t.id === id)
        if (!tab || get().workspace?.id !== ws.id || tab.hash === disk?.hash) continue
        if (tab.dirty || !disk) editTab(id, { external: true })
        else editTab(id, { content: disk.content, base: disk.content, hash: disk.hash, external: false })
      }
    }
    const listeners = [
      on<Run>('run', (run) => {
        if (run.workspace !== get().workspace?.id) return
        if (run.status === 'waiting' && get().runs.find((r) => r.id === run.id)?.status !== 'waiting') {
          message(run.agent + ' aguarda sua autorização.')
          if (!get().layout.selection && !get().taskOpen && !get().task.prompt.trim()) selectRun(run.id)
        }
        updateRun(run)
      }),
      on<{ id: string }>('event', (e) => {
        if (e.id !== get().layout.selection || eventTimer !== undefined) return
        eventTimer = window.setTimeout(() => {
          eventTimer = undefined
          set((s) => ({ events: s.events + 1 }))
        }, 100)
      }),
      on<Source & { workspace: string }>('file', (e) => {
        if (e.workspace !== get().workspace?.id) return
        if (files.size < 1000) files.set(keyOf(e), { root: e.root, path: e.path })
        clearTimeout(fileTimer)
        fileTimer = window.setTimeout(() => void refresh().catch(fail), 250)
      }),
      on<Source & { workspace: string; rows: Diagnostic[] }>('diagnostics', (ev) => {
        if (ev.workspace !== get().workspace?.id) return
        set((s) => ({
          diagnostics: [...s.diagnostics.filter((d) => keyOf(d) !== keyOf(ev)), ...ev.rows].slice(-3000),
        }))
      }),
      on<Parameters<typeof dapEvent>[0]>('dap', dapEvent),
      on<{ id: string; error?: string; workspace: string }>('protocolExit', (e) => {
        if (e.id === useDebug.getState().active) resetDebug()
        if (e.workspace === get().workspace?.id && e.error) fail(e.error)
      }),
    ]
    if (desktop) {
      const win = getCurrentWindow()
      listeners.push(
        win.onCloseRequested(async (e) => {
          e.preventDefault()
          if (
            (await call<number>('pending')) > 0 &&
            !(await confirmAction(
              'Há tarefas ou fluxos em andamento. Cancelar e fechar a ADE?',
              'Cancelar e fechar',
            ))
          )
            return
          if (!(await canLeave())) return
          await persist().catch(fail)
          await call('shutdown')
          await win.destroy()
        }),
      )
      listeners.push(
        win.onDragDropEvent((e) => {
          if (e.payload.type === 'drop' && e.payload.paths.length)
            void openWorkspace(e.payload.paths).catch(fail)
        }),
      )
    }
    const error = (event: PromiseRejectionEvent) => {
      event.preventDefault()
      fail(event.reason)
    }
    // A run can complete before the response to "start" reaches the WebView.
    // Reconcile open jobs if IPC notifications were missed or another process owns the run.
    const reconcile = setInterval(() => {
      const { workspace, runs } = get()
      if (workspace && runs.some(activeRun)) {
        void call<Run[]>('runs', { workspace: workspace.id, limit: 150 })
          .then((rows) => rows.forEach(updateRun))
          .catch(fail)
      }
    }, 2500)
    window.addEventListener('unhandledrejection', error)
    window.addEventListener('keydown', shortcuts)
    void init()
    return () => {
      listeners.forEach((p) => void p.then((unlisten) => unlisten()))
      clearTimeout(fileTimer)
      clearTimeout(eventTimer)
      clearInterval(reconcile)
      window.removeEventListener('keydown', shortcuts)
      window.removeEventListener('unhandledrejection', error)
    }
  }, [])
}
function Workbench() {
  useRemoteWatch()
  const opts = useApp((s) => s.layout)
  const page = useApp((s) => s.page)
  const [width, resize] = useState(innerWidth)
  const [labOpened, keepLab] = useState(false)
  useEffect(() => {
    if (page === 'lab') keepLab(true)
  }, [page])
  useEffect(() => {
    const listener = () => resize(innerWidth)
    window.addEventListener('resize', listener)
    return () => window.removeEventListener('resize', listener)
  }, [])
  const showSide = opts.showSide
  const assistant = opts.assistant && (!showSide || width > 1000)
  return (
    <div className="workspace">
      <Rail />
      <div className="main-area">
        <div className="workbench" hidden={page !== 'editor'}>
          {showSide && (
            <>
              <Sidebar />
              <Resizer
                label="Largura da barra lateral"
                value={opts.sideWidth}
                max={Math.min(460, width * 0.32)}
                onChange={(sideWidth) => layout({ sideWidth })}
              />
            </>
          )}
          <main className="center">
            <Boundary>
              <Suspense fallback={<Spinner />}>
                <Editor />
              </Suspense>
            </Boundary>
            {opts.showBottom && (
              <Resizer
                vertical
                reverse
                label="Altura do painel inferior"
                value={opts.bottomHeight}
                min={100}
                max={innerHeight * 0.7}
                onChange={(bottomHeight) => layout({ bottomHeight })}
              />
            )}
            <Bottom />
          </main>
          {assistant && (
            <>
              <Resizer
                reverse
                label="Largura do agente"
                value={opts.assistantWidth}
                min={286}
                max={Math.min(620, width * 0.48)}
                onChange={(assistantWidth) => layout({ assistantWidth })}
              />
              <Assistant />
            </>
          )}
        </div>
        <Boundary key={page}>
          <Suspense fallback={<Spinner />}>
            {page === 'agents' && <Settings agents />}
            {page === 'settings' && <Settings />}
            {page === 'runs' && <Runs />}
            {page === 'review' && <Review />}
            {page === 'flows' && <Flows />}
          </Suspense>
        </Boundary>
        {(labOpened || page === 'lab') && (
          <div className="page" hidden={page !== 'lab'}>
            <Boundary>
              <Suspense fallback={<Spinner />}>
                <Lab />
              </Suspense>
            </Boundary>
          </div>
        )}
      </div>
    </div>
  )
}

export default function App() {
  useEvents()
  const ws = useApp((s) => s.workspace)
  const loading = useApp((s) => s.loading)
  const modal = useApp((s) => s.modal)
  const conflict = useApp((s) => s.draftConflict)
  const palette = useApp((s) => s.palette)
  return (
    <div className="app">
      <Header />
      <Boundary>{loading ? <Spinner /> : ws ? <Workbench key={ws.id} /> : <Welcome />}</Boundary>
      <StatusBar />
      {palette && <PaletteView key={palette} kind={palette} />}
      {modal && <InputPrompt />}
      {conflict && <SaveConflict />}
      <Toasts />
    </div>
  )
}
