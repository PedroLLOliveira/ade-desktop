import { Component, lazy, Suspense, useEffect, useLayoutEffect, useState, type ReactNode } from 'react'
import { getCurrentWebview } from '@tauri-apps/api/webview'
import { getCurrentWindow } from '@tauri-apps/api/window'
import { call, confirmAction, desktop, on } from './lib/bridge'
import { hasTaskDraft, visibleAuxiliary } from './lib/drafts'
import {
  activeRun,
  canLeave,
  editTab,
  fail,
  get,
  init,
  interfaceZoom,
  keyOf,
  layout,
  message,
  openWorkspace,
  persist,
  refreshGit,
  selectRun,
  set,
  syncWorkspaceTrust,
  updateRun,
  useApp,
} from './lib/store'
import { dapEvent, resetDebug, useDebug } from './lib/protocol'
import type { Diagnostic, Run, Source, TextFile } from './lib/types'
import { Header, PaletteView, Rail, shortcuts, StatusBar } from './ui/Navigation'
import { Welcome } from './ui/Welcome'
import { DraftsButton } from './ui/Drafts'
import { OrbitaGuide } from './ui/OrbitaGuide'
import { HarnessNotice } from './ui/Harness'
import { Button, DraftConfirmDialog, InputPrompt, Resizer, Spinner, Toasts } from './ui/common'
import Runs, { Assistant } from './ui/Runs'
import Editor from './ui/Editor'
import Sidebar from './ui/Sidebar'
import Bottom from './ui/Bottom'
import { useRemoteWatch } from './ui/Remote'
const Review = lazy(() => import('./ui/Review'))
const SaveConflict = lazy(() => import('./ui/Review').then((module) => ({ default: module.SaveConflict })))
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
  useLayoutEffect(() => {
    let gitTimer: number | undefined, eventTimer: number | undefined
    let reading = false,
      polling = false,
      stopped = false
    const pending = new Set<string>()
    let pendingWorkspace: string | undefined
    const openFiles = () => get().tabs.filter((tab) => !tab.remote)
    const updateFiles = async (workspace: string, sources: Source[]) => {
      if (stopped || get().workspace?.id !== workspace) return
      if (pendingWorkspace !== workspace) pending.clear()
      pendingWorkspace = workspace
      for (const source of sources) pending.add(keyOf(source))
      if (reading) return
      reading = true
      try {
        while (pending.size && !stopped) {
          const ids = new Set(pending)
          pending.clear()
          const current = pendingWorkspace
          if (!current || get().workspace?.id !== current) return
          for (const { id, root, path, hash } of openFiles()) {
            if (!ids.has(id)) continue
            const disk = await call<TextFile>('read', { workspace: current, root, path }).catch(() => null)
            if (stopped || get().workspace?.id !== current) break
            const tab = get().tabs.find((t) => t.id === id)
            if (!tab || tab.hash !== hash) continue
            if (disk?.hash === tab.hash) {
              if (tab.external) editTab(id, { external: false })
            } else if (tab.dirty || !disk) {
              if (!tab.external) editTab(id, { external: true })
            } else {
              editTab(id, { content: disk.content, base: disk.content, hash: disk.hash, external: false })
            }
          }
        }
      } finally {
        reading = false
      }
    }
    const pollOpenFiles = async () => {
      const workspace = get().workspace?.id
      const files = openFiles().map(({ root, path, hash }) => ({ root, path, hash }))
      if (!workspace || !files.length || polling) return
      polling = true
      try {
        const sources = await call<Source[]>('watchOpen', { workspace, files })
        await updateFiles(workspace, sources)
      } finally {
        polling = false
      }
    }
    const listeners = [
      on<Run>('run', (run) => {
        if (run.workspace !== get().workspace?.id) return
        if (run.status === 'waiting' && get().runs.find((r) => r.id === run.id)?.status !== 'waiting') {
          message(run.agent + ' aguarda sua autorização.')
          if (!get().layout.selection && !get().taskOpen && !hasTaskDraft(get().task, get().layout))
            selectRun(run.id)
        }
        updateRun(run)
      }),
      on<{ id: string }>('event', (e) => {
        const { selection, bottom } = get().layout
        if (bottom !== 'events' || e.id !== selection || eventTimer !== undefined) return
        eventTimer = window.setTimeout(() => {
          eventTimer = undefined
          set((s) => ({ events: s.events + 1 }))
        }, 100)
      }),
      on<{ workspace: string; root: number; paths: string[]; rescan: boolean }>('files', (e) => {
        if (e.workspace !== get().workspace?.id) return
        const paths = new Set(e.paths)
        const sources = openFiles().filter(({ root, path }) => {
          if (root !== e.root) return false
          if (e.rescan || paths.has('')) return true
          for (let part = path; part;) {
            if (paths.has(part)) return true
            const slash = part.lastIndexOf('/')
            part = slash < 0 ? '' : part.slice(0, slash)
          }
          return false
        })
        void updateFiles(e.workspace, sources).catch(fail)
        set((s) => ({ refresh: s.refresh + 1 }))
        if (get().layout.root === e.root) {
          clearTimeout(gitTimer)
          gitTimer = window.setTimeout(() => {
            if (get().workspace?.id === e.workspace && get().layout.root === e.root)
              void refreshGit().catch(fail)
          }, 250)
        }
      }),
      on<{ workspace: string; message: string }>('watchError', (e) => {
        if (e.workspace === get().workspace?.id) fail(e.message)
      }),
      on<Source & { workspace: string; environment: string; rows: Diagnostic[] }>('diagnostics', (ev) => {
        if (ev.workspace !== get().workspace?.id) return
        set((s) => ({
          diagnostics: [
            ...s.diagnostics.filter(
              (d) => d.environment !== ev.environment || d.root !== ev.root || d.path !== ev.path,
            ),
            ...ev.rows,
          ].slice(-3000),
        }))
      }),
      on<Parameters<typeof dapEvent>[0]>('dap', dapEvent),
      on<{ id: string; error?: string; workspace: string }>('protocolExit', (e) => {
        if (e.id === useDebug.getState().active) resetDebug()
        if (get().diagnostics.some((row) => row.server === e.id))
          set((s) => ({ diagnostics: s.diagnostics.filter((row) => row.server !== e.id) }))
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
    const flushDraft = () => {
      if (get().workspace) void persist().catch(fail)
    }
    const visibility = () => {
      if (document.visibilityState === 'hidden') flushDraft()
    }
    const beforeUnload = (e: BeforeUnloadEvent) => {
      if (!desktop && (get().tabs.some((t) => t.dirty) || !!get().task.excerpt)) {
        e.preventDefault()
        e.returnValue = ''
      }
    }
    // A run can complete before the response to "start" reaches the WebView.
    // Reconcile open jobs if IPC notifications were missed or another process owns the run.
    const reconcile = setInterval(() => {
      void syncWorkspaceTrust().then(pollOpenFiles).catch(fail)
      const { workspace, runs } = get()
      if (workspace && runs.some(activeRun)) {
        void call<Run[]>('runs', { workspace: workspace.id, limit: 150 })
          .then((rows) => rows.forEach(updateRun))
          .catch(fail)
      }
    }, 2500)
    window.addEventListener('unhandledrejection', error)
    window.addEventListener('keydown', shortcuts, true)
    window.addEventListener('pagehide', flushDraft)
    document.addEventListener('visibilitychange', visibility)
    window.addEventListener('beforeunload', beforeUnload)
    void init()
    return () => {
      listeners.forEach((p) => void p.then((unlisten) => unlisten()))
      stopped = true
      clearTimeout(gitTimer)
      clearTimeout(eventTimer)
      clearInterval(reconcile)
      window.removeEventListener('keydown', shortcuts, true)
      window.removeEventListener('unhandledrejection', error)
      window.removeEventListener('pagehide', flushDraft)
      document.removeEventListener('visibilitychange', visibility)
      window.removeEventListener('beforeunload', beforeUnload)
    }
  }, [])
}
function Workbench({ width, height }: { width: number; height: number }) {
  useRemoteWatch()
  const opts = useApp((s) => s.layout)
  const page = useApp((s) => s.page)
  const maximized = useApp((s) => s.maximized)
  const [labOpened, keepLab] = useState(false)
  useEffect(() => {
    if (page === 'lab') keepLab(true)
  }, [page])
  const { sidebar, assistant } = visibleAuxiliary(opts, width)
  const workspaceShown = page === 'editor' || page === 'review'
  const review = page === 'review'
  const showSide = opts.showSide && (maximized === 'sidebar' || (!maximized && sidebar))
  const showAssistant = opts.assistant && (maximized === 'assistant' || (!maximized && assistant))
  const showBottom = opts.showBottom && (!maximized || maximized === 'bottom')
  const sideMax = Math.min(460, width * 0.29)
  const assistantMax = Math.min(620, width * (showSide ? 0.35 : 0.46))
  const bottomMax = height * 0.7
  const sideWidth = Math.min(opts.sideWidth, sideMax)
  const assistantWidth = Math.min(opts.assistantWidth, assistantMax)
  const bottomHeight = Math.min(opts.bottomHeight, bottomMax)
  return (
    <div className="workspace">
      <Rail />
      <main className="main-area" id="conteudo-principal" tabIndex={-1} aria-label="Conteúdo do projeto">
        <div className="workbench" hidden={!workspaceShown} data-maximized={maximized}>
          {opts.showSide && <Sidebar hidden={!showSide} width={sideWidth} />}
          {showSide && !maximized && (
            <Resizer
              label="Largura da barra lateral"
              value={sideWidth}
              max={sideMax}
              min={Math.min(165, sideMax)}
              onChange={(value) => layout({ sideWidth: value })}
            />
          )}
          <section
            className="center"
            aria-label="Área de edição"
            hidden={!!maximized && maximized !== 'editor' && maximized !== 'bottom'}
          >
            <div className="document-region" hidden={maximized === 'bottom'}>
              <Boundary>
                <Editor
                  review={review}
                  reviewContent={
                    (opts.reviewOpen || review) && (
                      <Suspense fallback={<Spinner />}>
                        <Review />
                      </Suspense>
                    )
                  }
                />
              </Boundary>
            </div>
            {showBottom && !maximized && (
              <Resizer
                vertical
                reverse
                label="Altura do painel inferior"
                value={bottomHeight}
                min={Math.min(100, bottomMax)}
                max={bottomMax}
                onChange={(value) => layout({ bottomHeight: value })}
              />
            )}
            <Bottom hidden={!showBottom} height={bottomHeight} />
          </section>
          {showAssistant && !maximized && (
            <Resizer
              reverse
              label="Largura do agente"
              value={assistantWidth}
              min={Math.min(286, assistantMax)}
              max={assistantMax}
              onChange={(value) => layout({ assistantWidth: value })}
            />
          )}
          {opts.assistant && <Assistant hidden={!showAssistant} width={assistantWidth} />}
        </div>
        <Boundary key={page}>
          <Suspense fallback={<Spinner />}>
            {page === 'agents' && <Settings agents />}
            {page === 'settings' && <Settings />}
            {page === 'runs' && <Runs />}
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
      </main>
    </div>
  )
}

export default function App() {
  useEvents()
  const ws = useApp((s) => s.workspace)
  const loading = useApp((s) => s.loading)
  const modal = useApp((s) => s.modal)
  const draftPrompt = useApp((s) => s.draftPrompt)
  const conflict = useApp((s) => s.draftConflict)
  const density = useApp((s) => (s.layout.density === 'compact' ? 'compact' : 'comfortable'))
  const palette = useApp((s) => s.palette)
  const [viewport, resize] = useState({ width: innerWidth, height: innerHeight })
  useEffect(() => {
    const listener = () => resize({ width: innerWidth, height: innerHeight })
    window.addEventListener('resize', listener)
    return () => window.removeEventListener('resize', listener)
  }, [])
  const zoom = useApp((s) => interfaceZoom(s.layout.zoom))
  useEffect(() => {
    if (desktop)
      void getCurrentWebview()
        .setZoom(zoom)
        .then(() => window.dispatchEvent(new Event('resize')))
        .catch(fail)
  }, [zoom])
  if (loading && !ws)
    return (
      <div className="app" data-density={density}>
        <Spinner />
      </div>
    )
  return (
    <div className="app" data-density={density}>
      {!loading && (
        <button
          className="skip-content"
          onClick={() => document.getElementById('conteudo-principal')?.focus()}
        >
          Ir para o conteúdo principal
        </button>
      )}
      <Header width={viewport.width} drafts={<DraftsButton />} />
      <Boundary>
        {loading ? (
          <Spinner />
        ) : ws ? (
          <>
            <HarnessNotice key={ws.id} />
            <OrbitaGuide key={ws.id} />
            <Workbench key={ws.id} {...viewport} />
          </>
        ) : (
          <Welcome />
        )}
      </Boundary>
      <StatusBar />
      {palette && <PaletteView key={palette} kind={palette} />}
      {modal && <InputPrompt />}
      {draftPrompt && <DraftConfirmDialog />}
      {conflict && (
        <Boundary>
          <Suspense fallback={<Spinner />}>
            <SaveConflict />
          </Suspense>
        </Boundary>
      )}
      <Toasts />
    </div>
  )
}
