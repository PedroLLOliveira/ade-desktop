import { create } from 'zustand'
import { shallow } from 'zustand/shallow'
import { mergeRun, pruneRecord, pushNavEntry, resolveTaskSelection, taskIdOf } from './runs'
import { call, confirmAction, describe, pickFolders } from './bridge'
import { discardDraft, draftKey, loadDrafts, saveDraft, useDrafts, type DraftInput } from './editorDrafts'
import { scrub } from './privacy'
import {
  baseEmptyTask,
  baselineTask,
  cloneTask,
  describeDraft,
  hasTaskDraft,
  harnessProfile,
  isComposerVisible,
  visibleAuxiliary,
  restoreWorkspaceDraft,
  serializeWorkspaceDraft,
} from './drafts'
import type {
  Bootstrap,
  Config,
  Details,
  Diagnostic,
  EditorExcerpt,
  Git,
  Lab,
  Layout,
  Mode,
  Page,
  ProposalCheck,
  ProposalConflictPolicy,
  Restored,
  Run,
  Side,
  Source,
  Tab,
  TaskContext,
  TaskNavEntry,
  TaskRequest,
  TaskSection,
  TerminalSession,
  TextFile,
  Workflow,
  Workspace,
  EditorPosition,
  WorkbenchPanel,
} from './types'

export const basename = (s: string) => s.replace(/\\/g, '/').split('/').at(-1) || s
export const keyOf = ({ root, path, remote, remoteKey }: Source) =>
  (remote ? 'remote:' + remote + ':' + remoteKey + ':' : '') + root + ':' + path
export function fileCall<T>(
  workspace: string,
  source: Source,
  op: string,
  payload: Record<string, unknown> = {},
) {
  const { root, path, remote, remoteKey } = source
  const address = { workspace, root, path, ...payload }
  return remote
    ? call<T>('remote', { ...address, environment: remote, remoteKey, op })
    : call<T>(op, address)
}
export const short = (s: string | null | undefined) => s?.slice(0, 8) || '—'
export const elapsed = (ms: number) =>
  ms < 1000
    ? ms + ' ms'
    : ms < 60000
      ? (ms / 1000).toFixed(1) + ' s'
      : Math.floor(ms / 60000) + ' min ' + Math.round((ms % 60000) / 1000) + ' s'
export const timestamp = (n: number) =>
  new Date(n).toLocaleString('pt-BR', {
    day: '2-digit',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
  })
export const activeRun = (run?: Run) =>
  !!run && ['running', 'waiting', 'queued', 'delegating', 'cancelling'].includes(run.status)
export const runtimeList = [
  { id: 'claude', name: 'Claude Code' },
  { id: 'opencode', name: 'OpenCode' },
  { id: 'codex', name: 'Codex' },
  { id: 'builtin', name: 'Runtime ADE' },
]
export const runtimeOptions = (cfg: Config) => [
  ...runtimeList,
  ...cfg.adapters.filter((a) => !a.disabled && ['acp', 'cli', 'provider'].includes(a.kind)),
]
export const emptyTask: TaskRequest = baseEmptyTask
export const zoomLevels = Array.from({ length: 13 }, (_, i) => (8 + i) / 10)
export const interfaceZoom = (zoom = 1) => Math.min(2, Math.max(0.8, zoom))
export const defaultLayout: Layout = {
  side: 'files',
  showSide: true,
  sideWidth: 235,
  assistant: true,
  assistantWidth: 340,
  bottom: 'terminal',
  showBottom: false,
  bottomHeight: 218,
  tabs: [],
  active: '',
  second: '',
  split: false,
  root: 0,
  environment: 'local',
  fontSize: 14,
  wrap: false,
  explorer: [],
  selection: '',
  activeTask: '',
  taskSelections: {},
  taskSections: {},
  activeFlow: '',
  defaults: {},
}
const emptyLab: Lab = { versions: [], cases: [], evaluations: [] }
type Toast = { id: number; text: string; error: boolean }
type InputDialog = {
  title: string
  label: string
  initial: string
  multiline: boolean
  resolve: (text: string | null) => void
}
export type DraftPrompt = {
  title: string
  body: string
  summary: string[]
  actionLabel: string
  hasExcerpt: boolean
  confirm: () => void
  cancel: () => void
}
export type Palette =
  'commands' | 'files' | 'shortcuts' | 'folders' | 'workspace' | 'symbols' | 'history' | 'notifications'
type State = {
  boot?: Bootstrap
  loading: boolean
  workspace?: Workspace
  layout: Layout
  // Persist with the layout, without invalidating every layout subscriber per key.
  editorPositions?: Layout['editorPositions']
  config?: Config
  lab: Lab
  flows: Workflow[]
  page: Page
  palette?: Palette
  modal?: InputDialog
  toasts: Toast[]
  notifications: Toast[]
  maximized?: WorkbenchPanel
  tabs: Tab[]
  focused: 'active' | 'second'
  jump?: { id: string; line: number; column: number }
  cursor: { line: number; column: number }
  runs: Run[]
  replies: Record<string, string>
  taskContext?: TaskContext
  taskContextLoading: boolean
  navBack: TaskNavEntry[]
  navForward: TaskNavEntry[]
  git?: Git
  refresh: number
  task: TaskRequest
  recoverableDraft?: TaskRequest
  draftPrompt?: DraftPrompt
  taskError?: string
  taskOpen: boolean
  taskFocus: number
  assistantHistory: boolean
  closedTabs: Source[]
  draftConflict?: { tab: Tab; disk: TextFile; merged: string; conflict: boolean }
  terminals: TerminalSession[]
  terminalId: string
  diagnostics: Diagnostic[]
  output: string
  events: number
  settingsTab: string
  settingsTarget?: string
}
export const useApp = create<State>(() => ({
  loading: true,
  layout: defaultLayout,
  page: 'editor',
  toasts: [],
  notifications: [],
  tabs: [],
  focused: 'active',
  cursor: { line: 1, column: 1 },
  runs: [],
  replies: {},
  taskContextLoading: false,
  navBack: [],
  navForward: [],
  refresh: 0,
  task: emptyTask,
  taskOpen: false,
  taskFocus: 0,
  assistantHistory: false,
  closedTabs: [],
  terminals: [],
  terminalId: '',
  diagnostics: [],
  output: '',
  events: 0,
  lab: emptyLab,
  flows: [],
  settingsTab: 'general',
}))
export const get = useApp.getState
export const set = useApp.setState
export type TabHeader = Omit<Tab, 'base' | 'content'>

// Header and attachment controls need identity and dirty state, never the buffer text.
export function tabHeaderSelector() {
  let lastTabs: Tab[] | undefined
  let headers: TabHeader[] = []
  return ({ tabs }: Pick<State, 'tabs'>) => {
    if (tabs === lastTabs) return headers
    lastTabs = tabs
    const next = tabs.map(({ base: _base, content: _content, ...header }) => header)
    if (next.length !== headers.length || next.some((header, i) => !shallow(header, headers[i])))
      headers = next
    return headers
  }
}

export const layout = (patch: Partial<Layout>) =>
  set((s) => ({
    layout: {
      ...s.layout,
      ...(patch.assistant ? { auxiliary: 'assistant' } : patch.showSide ? { auxiliary: 'sidebar' } : {}),
      ...patch,
    },
    ...((patch.assistant && s.maximized && s.maximized !== 'assistant') ||
    (s.maximized === 'sidebar' && patch.showSide === false) ||
    (s.maximized === 'assistant' && patch.assistant === false) ||
    (s.maximized === 'bottom' && patch.showBottom === false)
      ? { maximized: undefined }
      : {}),
  }))

export const toggleMaximized = (panel: WorkbenchPanel) =>
  set((s) => ({ maximized: s.maximized === panel ? undefined : panel }))

export function recordEditorPosition(key: string, position: EditorPosition) {
  const saved = get().editorPositions
  const previous = saved?.[key]
  if (
    previous &&
    previous.anchor === position.anchor &&
    previous.head === position.head &&
    previous.top === position.top &&
    previous.left === position.left
  )
    return
  set({ editorPositions: pruneRecord(saved, key, position, 100) })
}

export const settingsDrafts = new Map<
  string,
  { selected?: string; item: unknown; json: boolean; raw: string }
>()
export function message(text: string, error = false) {
  const safe = error ? scrub(text) : text
  const id = Date.now() + Math.random()
  const notice = { id, text: safe, error }
  set((s) => ({
    toasts: [...s.toasts.filter((t) => t.text !== safe).slice(-2), notice],
    notifications: [...s.notifications.filter((t) => t.text !== safe).slice(-29), notice],
  }))
  window.setTimeout(
    () => set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) })),
    error ? 8500 : 3500,
  )
}
export function fail(error: unknown) {
  message(describe(error), true)
}
export const requestText = (title: string, label: string, initial = '', multiline = false) =>
  new Promise<string | null>((resolve) => set({ modal: { title, label, initial, multiline, resolve } }))
export function navigate(page: Page, record = true) {
  const state = get()
  if (!state.workspace && page !== 'editor') {
    set({ palette: 'workspace' })
    return
  }
  const from = record && page !== state.page ? currentNavEntry() : undefined
  if (page === 'review' && !state.layout.reviewOpen) layout({ reviewOpen: true })
  if (record && page === 'flows' && state.page !== 'flows' && state.layout.activeFlow) {
    layout({ activeFlow: '' })
  }
  set({
    page,
    palette: undefined,
    ...(page !== state.page ? { maximized: undefined } : {}),
    ...(from ? { navBack: pushNavEntry(state.navBack, from), navForward: [] } : {}),
  })
}
export function closeReviewTab() {
  if (get().page === 'review') navigate('editor')
  layout({ reviewOpen: false })
}
export function showSide(side: Side, toggle = true) {
  const s = get()
  if (!s.workspace) {
    set({ palette: 'workspace' })
    return
  }
  const dock = s.page === 'editor' || s.page === 'review'
  const visible =
    dock && visibleAuxiliary(s.layout, innerWidth).sidebar && (!s.maximized || s.maximized === 'sidebar')
  if (!dock) navigate('editor')
  if (s.maximized && s.maximized !== 'sidebar') set({ maximized: undefined })
  layout({ showSide: !toggle || !visible || s.layout.side !== side, side })
}
export function settings(tab = 'general', target?: string) {
  const s = get()
  if (s.page === 'settings' && (s.settingsTab !== tab || s.settingsTarget !== target)) {
    set({ navBack: pushNavEntry(s.navBack, currentNavEntry()), navForward: [] })
  }
  navigate('settings')
  set({ settingsTab: tab, settingsTarget: target })
}
let saveTimer: number | undefined
let layoutWrite = Promise.resolve()
let draftTimer: number | undefined
export async function persistDraft() {
  window.clearTimeout(draftTimer)
  draftTimer = undefined
  const { workspace, task, recoverableDraft, replies, layout, taskOpen } = get()
  if (!workspace) return
  await call('saveState', {
    workspace: workspace.id,
    key: 'draft',
    data: serializeWorkspaceDraft({ task, recoverableDraft, replies, layout, taskOpen }),
  })
}
export async function persistLayout() {
  window.clearTimeout(saveTimer)
  saveTimer = undefined
  const { workspace, layout, editorPositions, tabs, page, navBack, navForward, focused, settingsTab } =
    get()
  if (!workspace) return
  const { harnessBindings: _harnessBindings, ...savedLayout } = layout
  const data = {
    ...savedLayout,
    editorPositions,
    page,
    navBack,
    navForward,
    focused,
    settingsTab,
    tabs: tabs.map(({ root, path, remote, remoteKey }) => ({ root, path, remote, remoteKey })),
  }
  // Keep a later navigation or close from being overwritten by an older IPC write.
  const next = layoutWrite.then(() => call('saveState', { workspace: workspace.id, key: 'layout', data }))
  layoutWrite = next.catch(() => {})
  await next
}
export async function persist() {
  window.clearTimeout(saveTimer)
  window.clearTimeout(draftTimer)
  saveTimer = undefined
  draftTimer = undefined
  const { workspace } = get()
  if (!workspace) return
  await Promise.all([persistLayout(), persistDraft()])
}
useApp.subscribe((s, old) => {
  if (s.loading || !s.workspace || old.workspace?.id !== s.workspace.id) return
  if (
    old.layout !== s.layout ||
    old.editorPositions !== s.editorPositions ||
    old.tabs.length !== s.tabs.length ||
    old.page !== s.page ||
    old.navBack !== s.navBack ||
    old.navForward !== s.navForward ||
    old.focused !== s.focused ||
    old.settingsTab !== s.settingsTab
  ) {
    const structuralLayout =
      old.layout.selection !== s.layout.selection ||
      old.layout.activeTask !== s.layout.activeTask ||
      old.layout.taskSelections !== s.layout.taskSelections ||
      old.layout.taskSections !== s.layout.taskSections ||
      old.layout.activeFlow !== s.layout.activeFlow ||
      old.page !== s.page
    window.clearTimeout(saveTimer)
    if (structuralLayout) {
      saveTimer = undefined
      void persistLayout().catch(fail)
    } else {
      saveTimer = window.setTimeout(() => void persist().catch(fail), 320)
    }
  }
  const draftChanged =
    old.task !== s.task ||
    old.replies !== s.replies ||
    old.recoverableDraft !== s.recoverableDraft ||
    old.taskOpen !== s.taskOpen
  if (draftChanged) {
    const structural =
      old.recoverableDraft !== s.recoverableDraft ||
      old.taskOpen !== s.taskOpen ||
      old.task.sources !== s.task.sources ||
      old.task.githubUrl !== s.task.githubUrl ||
      old.task.inputs !== s.task.inputs ||
      old.task.previous !== s.task.previous ||
      old.task.proposalFrom !== s.task.proposalFrom ||
      old.task.proposalVersion !== s.task.proposalVersion ||
      old.task.proposalConflict !== s.task.proposalConflict ||
      old.task.resume !== s.task.resume ||
      old.task.handoff !== s.task.handoff ||
      old.task.agent !== s.task.agent ||
      old.task.profile !== s.task.profile ||
      old.task.runtime !== s.task.runtime ||
      old.task.provider !== s.task.provider ||
      old.task.model !== s.task.model ||
      old.task.mode !== s.task.mode ||
      old.task.root !== s.task.root ||
      old.task.environment !== s.task.environment ||
      old.task.required !== s.task.required ||
      (old.task.prompt !== s.task.prompt && !s.task.prompt.trim())
    window.clearTimeout(draftTimer)
    if (structural) {
      draftTimer = undefined
      void persistDraft().catch(fail)
    } else {
      draftTimer = window.setTimeout(() => void persistDraft().catch(fail), 150)
    }
  }
})
export async function syncWorkspaceTrust() {
  const current = get().workspace
  if (!current) return
  const workspace = await call<Workspace>('trustStatus', { workspace: current.id })
  const latest = get().workspace
  if (latest !== current && latest !== undefined) return latest.id === current.id ? latest : undefined
  if (!latest) return
  if (workspace.trustEpoch !== current.trustEpoch) {
    set({ workspace, git: undefined, terminals: [], diagnostics: [] })
  } else if (workspace.trusted !== current.trusted) {
    set({ workspace })
  }
  return workspace
}
export async function trust() {
  const ws = await syncWorkspaceTrust()
  if (!ws) return false
  if (ws.trusted) return true
  if (
    !(await confirmAction(
      'Permitir Git, terminais, ferramentas e agentes em ' +
        ws.name +
        '? Processos locais podem acessar seus arquivos e a rede. Só autorize projetos que você conhece.',
      'Confiar no workspace',
    ))
  )
    return false
  return authorizeWorkspace(ws.id, ws.trustEpoch)
}
export async function authorizeWorkspace(id: string, trustEpoch = get().workspace?.trustEpoch) {
  if (get().workspace?.id !== id) return false
  const workspace = await call<Workspace>('trust', { workspace: id, trusted: true, trustEpoch })
  if (get().workspace?.id !== id) return false
  set({ workspace })
  await refreshGit().catch(fail)
  return true
}
export async function saveConfig(config: Config, feedback = true) {
  const workspace = get().workspace!.id
  const next = await call<Config>('saveConfig', { workspace, config })
  if (
    JSON.stringify(next.adapters) !== JSON.stringify(get().config?.adapters) ||
    JSON.stringify(next.environments) !== JSON.stringify(get().config?.environments)
  )
    await call('stopServers')
  set({ config: next })
  const s = get()
  if (!next.environments.some((e) => !e.disabled && e.id === s.layout.environment)) setEnvironment('local')
  if (s.task.agent && !next.agents.some((a) => a.id === s.task.agent))
    setTask({ agent: '', runtime: 'claude', model: '', provider: '' })
  if (s.task.profile && !next.profiles.some((p) => p.id === s.task.profile)) setTask({ profile: '' })
  if (feedback) message('Configuração salva para as próximas execuções.')
  return next
}
export async function saveLab(lab: Lab) {
  const workspace = get().workspace!.id
  await call('saveState', { workspace, key: 'lab', data: lab })
  if (get().workspace?.id === workspace) set({ lab })
}
export async function saveFlows(flows: Workflow[]) {
  const workspace = get().workspace!.id
  await call('saveState', { workspace, key: 'flows', data: flows })
  if (get().workspace?.id === workspace) set({ flows })
}
export async function refreshGit() {
  const {
    workspace,
    layout: { root },
  } = get()
  if (!workspace?.trusted) {
    set({ git: undefined })
    return
  }
  const git = await call<Git>('git', { workspace: workspace.id, root, op: 'status' })
  if (get().workspace?.id === workspace.id && get().layout.root === root) set({ git })
}
export function setRoot(root: number) {
  const state = get()
  if (!state.workspace?.roots[root]) return
  const binding = state.layout.harnessBindings?.[root]
  const previous = state.layout.harnessBindings?.[state.task.root]
  const environment =
    state.task.environment === (previous?.environment || 'local')
      ? binding?.environment || 'local'
      : state.task.environment
  const profile = harnessProfile(state.layout, root, state.task.profile || undefined)
  const runtime =
    !state.task.agent && state.task.runtime === (previous?.runtime || baseEmptyTask.runtime)
      ? binding?.runtime || state.layout.defaults.runtime || baseEmptyTask.runtime
      : state.task.runtime
  layout({ root, environment })
  setTask({ root, profile, runtime, environment })
  void refreshGit().catch(fail)
}
export function setEnvironment(environment: string) {
  layout({ environment })
  setTask({ environment })
}
export async function reload() {
  const boot = await call<Bootstrap>('bootstrap')
  set({ boot })
  return boot
}
export async function init() {
  try {
    loadDrafts()
  } catch (error) {
    draftError(error)
  }
  try {
    const boot = await reload()
    if (boot.active) await activate(boot.active)
  } catch (error) {
    fail(error)
  } finally {
    set({ loading: false })
  }
}
const toTab = (source: Source, file: TextFile): Tab => ({
  ...file,
  ...source,
  id: keyOf(source),
  base: file.content,
  dirty: false,
})
export async function canLeave() {
  const prefix = get().workspace?.id + '/'
  const unsaved = [...settingsDrafts.keys()].filter((k) => k.startsWith(prefix))
  if (
    unsaved.length &&
    !(await confirmAction(
      'Há configurações sem salvar. Descartar as edições ao sair deste workspace?',
      'Descartar',
    ))
  )
    return false
  if (
    get().tabs.some((tab) => tab.dirty) &&
    !(await confirmAction(
      'Existem alterações sem salvar. Os rascunhos locais ficam disponíveis por 7 dias.',
      'Continuar',
    ))
  )
    return false
  if (
    get().task.excerpt &&
    !(await confirmAction(
      'Há um trecho selecionado do editor anexado à tarefa. Por privacidade, trechos de buffers não são gravados em disco. Descartar o trecho ao sair?',
      'Descartar trecho',
    ))
  )
    return false
  for (const key of unsaved) settingsDrafts.delete(key)
  return true
}
async function closeTerminals() {
  await call('stopServers')
  await Promise.all(get().terminals.map((t) => call('ptyClose', { id: t.id }).catch(fail)))
  set({ terminals: [], terminalId: '' })
}
export async function activate(id: string, sample = false) {
  if (!sample && get().workspace?.id === id) {
    navigate('editor')
    return
  }
  await persist()
  set({ loading: true, palette: undefined })
  try {
    const data = await call<Restored>('workspace', { workspace: id })
    const options = { ...defaultLayout, ...data.layout, harnessBindings: data.harnessBindings }
    if (
      options.defaults.profile &&
      !data.config.profiles.some((profile) => profile.id === options.defaults.profile)
    )
      options.defaults = { ...options.defaults, profile: '' }
    const harnessEnvironment = data.harnessBindings?.[options.root]?.environment
    if (!data.layout?.environment && harnessEnvironment) options.environment = harnessEnvironment
    if (data.layout?.activeFlow === undefined && data.layout?.flowSelection?.batch) {
      options.activeFlow = data.layout.flowSelection.batch
    }
    const sources =
      sample && !options.tabs.length
        ? [
            { root: 0, path: 'src/orbita.mjs' },
            { root: 0, path: 'README.md' },
          ]
        : options.tabs
    const restoring = Promise.allSettled(
      sources.slice(0, 50).map(async (s) => {
        try {
          return toTab(s, await fileCall<TextFile>(id, s, 'read'))
        } catch (error) {
          if (!s.remote || !s.remoteKey) throw error
          return {
            ...toTab(s, { ...s, content: '', hash: '' }),
            remoteUnloaded: true,
            remoteError: describe(error),
          }
        }
      }),
    )
    const [restored, runs] = await Promise.all([
      restoring,
      call<Run[]>('runs', { workspace: id, limit: 150 }),
    ])
    const tabs = restored.flatMap((result) => (result.status === 'fulfilled' ? [result.value] : []))
    if (!tabs.some((t) => t.id === options.active)) options.active = tabs[0]?.id || ''
    if (!tabs.some((t) => t.id === options.second)) {
      options.second = ''
      options.split = false
    }
    if (!data.config.environments.some((e) => !e.disabled && e.id === options.environment))
      options.environment = 'local'
    if (!data.workspace.roots[options.root]) options.root = 0
    if (sample && !data.layout) options.explorer = ['0:src', '0:tests', '0:docs']
    const restoredDraft = restoreWorkspaceDraft(data.draft, data.workspace, data.config, options)
    if (get().workspace || get().terminals.length) await closeTerminals()
    if (runs.length === 150) {
      const active = await call<Run[]>('runs', { workspace: id, active: true, limit: 500 })
      for (const run of active) if (!runs.some((row) => row.id === run.id)) runs.push(run)
    }
    if (options.selection && !runs.some((r) => r.id === options.selection)) {
      const previous = await call<Run>('run', { id: options.selection }).catch(() => null)
      if (previous?.workspace === id) runs.push(previous)
      else options.selection = ''
    }
    const selectedRun = runs.find((r) => r.id === options.selection)
    if (selectedRun) {
      options.activeTask = taskIdOf(selectedRun)
      options.taskSelections = pruneRecord(options.taskSelections, options.activeTask, selectedRun.id)
    } else if (options.activeTask && !runs.some((r) => taskIdOf(r) === options.activeTask)) {
      const check = await call<TaskContext>('task', { workspace: id, taskId: options.activeTask }).catch(
        () => null,
      )
      if (!check || check.workspace !== id) options.activeTask = ''
    }
    taskReqSeq++
    const { editorPositions, ...workspaceLayout } = options
    set({
      workspace: data.workspace,
      layout: workspaceLayout,
      editorPositions,
      config: data.config,
      lab: data.lab || emptyLab,
      flows: data.flows || [],
      tabs,
      page: isPage(options.page) ? options.page : 'editor',
      settingsTab: settingsSection(options.settingsTab),
      settingsTarget: undefined,
      maximized: undefined,
      notifications: [],
      toasts: [],
      task: restoredDraft.task,
      recoverableDraft: restoredDraft.recoverableDraft,
      draftPrompt: undefined,
      taskError: undefined,
      taskOpen: restoredDraft.taskOpen,
      assistantHistory: false,
      closedTabs: [],
      draftConflict: undefined,
      focused: options.split && options.focused === 'second' ? 'second' : 'active',
      runs,
      replies: restoredDraft.replies,
      taskContext: undefined,
      taskContextLoading: false,
      navBack: restoreNav(options.navBack),
      navForward: restoreNav(options.navForward),
      output: '',
      diagnostics: [],
      git: undefined,
      refresh: get().refresh + 1,
    })
    if (options.activeTask) void loadTaskContext(options.activeTask)
    void call('watch', { workspace: id }).catch(fail)
    void refreshGit().catch(fail)
    // Reopening the already active workspace uses the bootstrap just fetched by init.
    if (get().boot?.active !== id || sample) await reload()
  } finally {
    set({ loading: false })
  }
}
export async function openWorkspace(roots?: string[], multiple = false, append = false) {
  const dirs = roots ?? (await pickFolders(multiple))
  if (!dirs.length || !(await canLeave())) return
  const ws = await call<Workspace>('open', {
    roots: append ? [...new Set([...(get().workspace?.roots || []), ...dirs])] : dirs,
  })
  await activate(ws.id)
}
export async function sample() {
  if (!(await canLeave())) return
  const ws = await call<Workspace>('sample')
  await activate(ws.id, true)
  if (get().layout.orbitaStep === undefined) {
    layout({ orbitaStep: 0 })
    await persistLayout()
  }
}
export async function createWorkspace() {
  const [parent] = await pickFolders()
  if (!parent || !(await canLeave())) return
  const name = await requestText('Criar projeto', 'Nome da nova pasta em ' + parent)
  if (!name?.trim()) return
  const w = await call<Workspace>('createWorkspace', { parent, name: name.trim() })
  await activate(w.id)
}
export async function closeWorkspace() {
  if (!(await canLeave())) return
  await persist()
  await closeTerminals()
  await call('closeWorkspace')
  taskReqSeq++
  set({
    workspace: undefined,
    maximized: undefined,
    notifications: [],
    toasts: [],
    config: undefined,
    git: undefined,
    layout: defaultLayout,
    editorPositions: undefined,
    tabs: [],
    runs: [],
    replies: {},
    taskContext: undefined,
    taskContextLoading: false,
    navBack: [],
    navForward: [],
    page: 'editor',
    task: emptyTask,
    recoverableDraft: undefined,
    draftPrompt: undefined,
    taskError: undefined,
    taskOpen: false,
    assistantHistory: false,
  })
  await reload()
}
export async function openFile(source: Source, line = 0, column = 1, pane?: 'active' | 'second') {
  const { workspace } = get()
  if (!workspace) return
  const id = keyOf(source)
  try {
    if (!get().tabs.some((t) => t.id === id)) {
      const file = await fileCall<TextFile>(workspace.id, source, 'read')
      if (workspace.id !== get().workspace?.id) return
      if (!get().tabs.some((t) => t.id === id))
        set((s) => ({
          tabs: [
            ...s.tabs,
            toTab(
              { root: source.root, path: source.path, remote: source.remote, remoteKey: source.remoteKey },
              file,
            ),
          ],
        }))
    }
    const s = get()
    const target = pane ?? (s.layout.split ? s.focused : 'active')
    const prev = s.page !== 'editor' || s.layout[s.focused] !== id ? currentNavEntry() : undefined
    const recent = {
      root: source.root,
      path: source.path,
      remote: source.remote,
      remoteKey: source.remoteKey,
    }
    layout({
      [target]: id,
      recentFiles: [recent, ...(s.layout.recentFiles || []).filter((file) => keyOf(file) !== id)].slice(
        0,
        20,
      ),
      ...(target === 'second' ? { split: true } : {}),
    })
    if (s.layout.root !== source.root) setRoot(source.root)
    set({
      page: 'editor',
      ...(s.page !== 'editor' || (s.maximized && s.maximized !== 'editor') ? { maximized: undefined } : {}),
      ...(prev ? { navBack: pushNavEntry(s.navBack, prev), navForward: [] } : {}),
      focused: target,
      palette: undefined,
      jump: line ? { id, line, column } : undefined,
    })
  } catch (e) {
    fail(e)
  }
}
export function currentTab() {
  const s = get()
  return s.tabs.find((t) => t.id === s.layout[s.focused])
}
type EditorUpdate = { cursor?: State['cursor']; viewport?: { key: string; position: EditorPosition } }
export function editTab(id: string, patch: Partial<Tab>, { cursor, viewport }: EditorUpdate = {}) {
  const initial = get().tabs.find((tab) => tab.id === id)
  if (!initial) return
  const wasDirty = initial.dirty
  set((s) => ({
    ...(cursor ? { cursor } : {}),
    ...(viewport
      ? { editorPositions: pruneRecord(s.editorPositions, viewport.key, viewport.position, 100) }
      : {}),
    tabs: s.tabs.map((t) => {
      if (t.id !== id) return t
      const next = { ...t, ...patch }
      next.dirty = next.content !== next.base
      return next
    }),
  }))
  const tab = get().tabs.find((item) => item.id === id)
  if (!tab || tab.remoteUnloaded || (patch.content === undefined && patch.base === undefined)) return
  const draft = fileDraft(tab)
  if (!draft) return
  const previous = useDrafts.getState().entries.find((entry) => draftKey(entry) === draftKey(draft))
  if (tab.dirty) storeDraft(draft)
  else if (wasDirty && previous) storeDraft(draft, true)
}
export async function saveTab(tab = currentTab()) {
  const workspace = get().workspace?.id
  if (!tab || !workspace || !tab.dirty || tab.remoteUnloaded) return
  if (tab.remoteError) return message('Reconecte o ambiente antes de salvar.', true)
  try {
    const result = await fileCall<{ hash: string }>(workspace, tab, 'write', {
      content: tab.content,
      hash: tab.hash,
    })
    if (get().workspace?.id !== workspace) return
    editTab(tab.id, { hash: result.hash, base: tab.content, external: false })
    void refreshGit().catch(fail)
  } catch (error) {
    if (get().workspace?.id !== workspace) return
    if (!describe(error).includes('CONFLITO')) {
      if (tab.remote) editTab(tab.id, { remoteError: describe(error) })
      fail(error)
      return
    }
    const disk = await fileCall<TextFile | null>(workspace, tab, 'read', { missingOk: true })
    if (!disk) {
      if (
        !(await confirmAction(
          'O arquivo ' + tab.path + ' foi removido fora da ADE. Recriar com o conteúdo deste editor?',
          'Recriar',
        ))
      )
        return
      const file = await fileCall<{ hash: string }>(workspace, tab, 'write', { content: tab.content })
      if (workspace === get().workspace?.id)
        editTab(tab.id, { hash: file.hash, base: tab.content, external: false })
      return
    }
    const merged = await call<{ merged: string; conflict: boolean }>('merge', {
      base: tab.base,
      current: disk.content,
      proposed: tab.content,
    })
    if (get().workspace?.id === workspace && get().tabs.find((t) => t.id === tab.id) === tab)
      set({ draftConflict: { tab, disk, ...merged } })
  }
}
export async function closeTab(id: string) {
  const s = get(),
    index = s.tabs.findIndex((tab) => tab.id === id)
  if (index < 0) return
  if (
    s.tabs[index].dirty &&
    !(await confirmAction('Descartar as alterações em ' + s.tabs[index].path + '?', 'Descartar'))
  )
    return
  const tabs = get().tabs.filter((t) => t.id !== id)
  const fallback = tabs[Math.max(0, index - 1)]?.id || ''
  const active = s.layout.active === id ? fallback : s.layout.active
  const second = s.layout.second === id ? '' : s.layout.second
  const { root, path, remote, remoteKey } = s.tabs[index]
  const draft = fileDraft(s.tabs[index])
  if (s.tabs[index].dirty && draft) storeDraft(draft, true)
  set({
    tabs,
    focused: 'active',
    closedTabs: [{ root, path, remote, remoteKey }, ...s.closedTabs.filter((t) => keyOf(t) !== id)].slice(
      0,
      16,
    ),
  })
  layout({ active, second, split: !!second && s.layout.split })
}
export async function reopenTab() {
  const { closedTabs } = get()
  if (!closedTabs.length) return message('Nenhuma aba fechada neste projeto.')
  set({ closedTabs: closedTabs.slice(1) })
  await openFile(closedTabs[0])
}
export async function saveAll() {
  const workspace = get().workspace?.id
  for (const { id } of get().tabs.filter((t) => t.dirty)) {
    if (get().workspace?.id !== workspace) return
    const current = get().tabs.find((t) => t.id === id)
    if (!current) continue
    await saveTab(current)
    if (get().tabs.find((t) => t.id === id)?.dirty) return
  }
}
export async function goToLine() {
  const tab = currentTab()
  if (!tab) return message('Abra um arquivo para navegar.')
  const text = await requestText('Ir para linha', 'Linha ou linha:coluna', String(get().cursor.line))
  if (!text) return
  if (!/^[1-9]\d*(?::[1-9]\d*)?$/.test(text.trim()))
    throw Error('Use uma linha positiva, por exemplo 15 ou 15:2.')
  const [line, column = 1] = text.trim().split(':').map(Number)
  if (line > tab.content.split('\n').length || !Number.isSafeInteger(column))
    throw Error('Posição fora do arquivo.')
  if (get().tabs.includes(tab)) await openFile(tab, line, column)
}
export function toggleAssistant() {
  const s = get()
  const editor = s.page === 'editor' || s.page === 'review'
  const visible =
    editor &&
    visibleAuxiliary(s.layout, innerWidth).assistant &&
    (!s.maximized || s.maximized === 'assistant')
  if (!editor) navigate('editor')
  if (s.maximized && s.maximized !== 'assistant') set({ maximized: undefined })
  layout({ assistant: !visible })
}
export function sendSelection() {
  if (get().page !== 'editor' || !currentTab()) return message('Abra um arquivo e selecione o código.')
  window.dispatchEvent(new CustomEvent('ade:selection', { detail: get().focused }))
}
export async function newFile(dir = '', root = get().layout.root, folder = false) {
  const workspace = get().workspace?.id
  if (!workspace) return
  const path = await requestText(
    folder ? 'Criar pasta' : 'Novo arquivo',
    'Caminho relativo à raiz',
    dir ? dir + '/' : '',
  )
  if (!path?.trim()) return
  await call(folder ? 'mkdir' : 'write', { workspace, path, root, content: '' })
  set((s) => ({ refresh: s.refresh + 1 }))
  if (!folder) await openFile({ path, root })
}
export function toggleSplit() {
  const s = get()
  if (!s.layout.active) return
  const split = !s.layout.split
  const second = s.layout.second || s.tabs.find((t) => t.id !== s.layout.active)?.id || s.layout.active
  set({ focused: split ? 'second' : 'active' })
  layout({ split, second })
}
export function setTask(patch: Partial<TaskRequest>) {
  const previous = get().task
  const task = { ...previous, ...patch }
  const before = taskDraft(previous)
  const after = taskDraft(task)
  if (patch.prompt === undefined && before && after && draftKey(before) !== draftKey(after))
    task.prompt = ''
  set({ task, taskError: undefined })
  if (patch.prompt !== undefined && after) storeDraft(after, !task.prompt)
}

function scope(root: number, destination: string) {
  const { workspace, boot } = get()
  const folder = workspace?.roots[root]
  if (workspace && boot && folder)
    return { home: boot.home, workspace: workspace.id, root, folder, destination }
}

function fileDraft(tab: Tab): DraftInput | undefined {
  const address = scope(tab.root, tab.remote || 'local')
  if (!address) return
  const { root, path, remote, remoteKey } = tab
  return {
    ...address,
    kind: 'file',
    source: { root, path, remote, remoteKey },
    text: tab.content,
    base: tab.base,
    hash: tab.hash,
  }
}

function taskDraft(task: TaskRequest): DraftInput | undefined {
  const address = scope(task.root, task.environment || 'local')
  if (address && address.workspace === task.workspace)
    return { ...address, kind: 'task', attempt: task.previous || '', text: task.prompt }
}

let draftStorageFailed = false
function draftError(error: unknown) {
  if (draftStorageFailed) return
  draftStorageFailed = true
  fail('Rascunhos locais indisponíveis: ' + describe(error))
}

function storeDraft(draft: DraftInput, clear = false) {
  try {
    if (clear) discardDraft(draft)
    else saveDraft(draft)
    draftStorageFailed = false
  } catch (error) {
    draftError(error)
  }
}

export function setReply(run: Run, text: string) {
  const address = scope(run.root, run.environment || 'local')
  if (address?.workspace !== run.workspace) return
  set((s) => ({ replies: { ...s.replies, [run.id]: text } }))
  storeDraft({ ...address, kind: 'reply', attempt: run.id, text }, !text)
}
export function clearTaskError() {
  set({ taskError: undefined })
}
export function attachExcerpt(root: number, excerpt: EditorExcerpt) {
  const s = get()
  if (!s.workspace) return
  set({
    task: {
      ...s.task,
      workspace: s.workspace.id,
      root,
      environment: 'local',
      intent: 'implement',
      mode: 'read',
      excerpt,
    },
    taskOpen: true,
    assistantHistory: false,
    taskError: undefined,
    taskFocus: s.taskFocus + 1,
  })
  layout({ assistant: true, selection: '' })
  navigate('editor')
}
export function recoverDraft() {
  const s = get()
  if (!s.workspace || !s.recoverableDraft) return
  const restored = { ...cloneTask(s.recoverableDraft), workspace: s.workspace.id }
  const swap = hasTaskDraft(s.task, s.layout) ? cloneTask(s.task) : undefined
  set({
    task: restored,
    recoverableDraft: swap,
    taskOpen: true,
    assistantHistory: false,
    taskError: undefined,
    taskFocus: s.taskFocus + 1,
  })
  layout({ assistant: true, selection: '' })
}
export function dismissRecoverableDraft() {
  set({ recoverableDraft: undefined })
}
export function newTask(
  patch: Partial<TaskRequest> = {},
  options: { navigateTo?: Page; force?: boolean } = {},
) {
  const s = get()
  if (!s.workspace) {
    set({ palette: 'workspace' })
    return
  }
  if (s.draftPrompt) return
  const hasPatch = Object.keys(patch).length > 0
  const hasDraft = hasTaskDraft(s.task, s.layout)
  const visible = isComposerVisible(s)
  const openComposer = (nextTask?: TaskRequest, recoverable?: TaskRequest) => {
    const current = get()
    set({
      ...(nextTask ? { task: nextTask, taskError: undefined } : {}),
      ...(recoverable !== undefined ? { recoverableDraft: recoverable } : {}),
      draftPrompt: undefined,
      taskOpen: true,
      assistantHistory: false,
      taskFocus: current.taskFocus + 1,
    })
    layout({ assistant: true, selection: '' })
    if (options.navigateTo) navigate(options.navigateTo)
  }
  if (!options.force && hasDraft && !hasPatch && !visible) {
    openComposer()
    return
  }
  if (!options.force && hasDraft && (hasPatch || visible)) {
    const summary = describeDraft(s.task, s.layout, s.config)
    set({
      draftPrompt: {
        title: hasPatch ? 'Substituir rascunho atual?' : 'Descartar rascunho atual?',
        body: 'O rascunho atual será guardado para recuperação até o próximo descarte ou envio.',
        summary,
        actionLabel: hasPatch ? 'Substituir rascunho' : 'Descartar e nova tarefa',
        hasExcerpt: !!s.task.excerpt,
        confirm: () => {
          const cur = get()
          if (!cur.workspace) {
            set({ draftPrompt: undefined })
            return
          }
          const preserved = cloneTask(cur.task)
          const next = { ...baselineTask(cur.workspace.id, cur.layout), ...patch }
          openComposer(next, preserved)
        },
        cancel: () => {
          const cur = get()
          set({ draftPrompt: undefined, taskFocus: cur.taskFocus + 1 })
        },
      },
    })
    return
  }
  const next = { ...baselineTask(s.workspace.id, s.layout), ...patch }
  const recoverable = options.force && hasDraft ? cloneTask(s.task) : undefined
  openComposer(next, recoverable)
}
let taskReqSeq = 0
export function activeTaskId(): string {
  const s = get()
  const selected = s.runs.find((r) => r.id === s.layout.selection)
  return taskIdOf(selected) || s.layout.activeTask || s.taskContext?.taskId || ''
}
export function currentNavEntry(): TaskNavEntry {
  const s = get()
  const tid = activeTaskId()
  return {
    page: s.page,
    ...(s.page === 'editor'
      ? {
          editorTab: s.layout[s.focused],
          editorPane: s.focused,
          label: currentTab()?.path,
        }
      : {}),
    ...(s.page === 'settings' ? { settingsTab: s.settingsTab, settingsTarget: s.settingsTarget } : {}),
    taskOpen: s.taskOpen,
    ...(tid ? { taskId: tid } : {}),
    ...(s.layout.selection ? { runId: s.layout.selection } : {}),
    ...(s.layout.activeFlow ? { flowId: s.layout.activeFlow } : {}),
    ...(tid && s.layout.taskSections?.[tid] ? { section: s.layout.taskSections[tid] } : {}),
  }
}
function settingsSection(tab: unknown) {
  return typeof tab === 'string' && ['general', 'environments', 'providers', 'adapters'].includes(tab)
    ? tab
    : 'general'
}
function isPage(page: unknown): page is Page {
  return (
    typeof page === 'string' &&
    ['editor', 'review', 'settings', 'agents', 'runs', 'lab', 'flows'].includes(page)
  )
}
function restoreNav(value: unknown): TaskNavEntry[] {
  return Array.isArray(value) ? value.filter((entry) => entry && isPage(entry.page)).slice(-24) : []
}
export async function loadTaskContext(taskId = activeTaskId()) {
  const workspace = get().workspace?.id
  if (!workspace || !taskId) {
    set({ taskContext: undefined, taskContextLoading: false })
    return
  }
  const seq = ++taskReqSeq
  set({ taskContextLoading: true })
  try {
    const ctx = await call<TaskContext>('task', { workspace, taskId })
    if (seq !== taskReqSeq || get().workspace?.id !== workspace) return
    if (!ctx || !Array.isArray(ctx.runs)) {
      set({ taskContext: undefined, taskContextLoading: false })
      return
    }
    const currentTask = activeTaskId()
    if (currentTask && currentTask !== ctx.taskId && currentTask !== taskId) return
    set((s) => {
      let runs = s.runs
      for (const r of ctx.runs) runs = mergeRun(runs, r)
      return { taskContext: ctx, taskContextLoading: false, runs }
    })
    return ctx
  } catch {
    if (seq === taskReqSeq) set({ taskContextLoading: false })
  }
}
export function setTaskSection(taskId: string, section: TaskSection) {
  if (!taskId) return
  layout({ taskSections: pruneRecord(get().layout.taskSections, taskId, section) })
}
export function selectRun(
  id: string,
  open = false,
  options: { taskId?: string; section?: TaskSection; pushHistory?: boolean } = {},
) {
  const s = get()
  const prev = options.pushHistory ? currentNavEntry() : undefined
  const existing = s.runs.find((r) => r.id === id)
  const resolvedTask = options.taskId || taskIdOf(existing) || s.layout.activeTask || ''
  layout({
    selection: id,
    assistant: true,
    ...(resolvedTask
      ? {
          activeTask: resolvedTask,
          taskSelections: pruneRecord(s.layout.taskSelections, resolvedTask, id),
          ...(options.section
            ? { taskSections: pruneRecord(s.layout.taskSections, resolvedTask, options.section) }
            : {}),
        }
      : {}),
  })
  set((cur) => ({
    taskOpen: false,
    assistantHistory: false,
    ...(open ? { page: 'runs' as const, palette: undefined } : {}),
    ...(prev ? { navBack: pushNavEntry(cur.navBack, prev), navForward: [] } : {}),
  }))
  if (!existing) {
    void call<Run>('run', { id })
      .then((run) => {
        if (!run || run.workspace !== get().workspace?.id) return
        updateRun(run)
        if (get().layout.selection !== id) return
        const tid = options.taskId || taskIdOf(run)
        if (tid) {
          layout({
            activeTask: tid,
            taskSelections: pruneRecord(get().layout.taskSelections, tid, run.id),
            ...(options.section
              ? { taskSections: pruneRecord(get().layout.taskSections, tid, options.section) }
              : {}),
          })
          void loadTaskContext(tid)
        }
      })
      .catch(fail)
  } else if (resolvedTask) {
    void loadTaskContext(resolvedTask)
  }
}
export function selectTask(
  taskId: string,
  preferredRunId?: string,
  open = false,
  options: { section?: TaskSection; pushHistory?: boolean } = {},
) {
  const s = get()
  const saved = s.layout.taskSelections?.[taskId]
  const runId = resolveTaskSelection(s.runs, taskId, preferredRunId || saved)
  if (runId) {
    selectRun(runId, open, {
      taskId,
      section: options.section,
      pushHistory: options.pushHistory ?? true,
    })
    return
  }
  const prev = (options.pushHistory ?? true) ? currentNavEntry() : undefined
  const workspace = s.workspace?.id
  if (!workspace) return
  void call<TaskContext>('task', { workspace, taskId })
    .then((ctx) => {
      if (!ctx || get().workspace?.id !== workspace) return
      set((cur) => {
        let runs = cur.runs
        for (const r of ctx.runs) runs = mergeRun(runs, r)
        return {
          runs,
          taskContext: ctx,
          ...(prev ? { navBack: pushNavEntry(cur.navBack, prev), navForward: [] } : {}),
        }
      })
      const target = preferredRunId || saved || ctx.activeRunId || ctx.runs[0]?.id
      if (target) {
        selectRun(target, open, { taskId: ctx.taskId, section: options.section, pushHistory: false })
      } else {
        layout({
          activeTask: ctx.taskId,
          ...(ctx.latestFlowId ? { activeFlow: ctx.latestFlowId } : {}),
          ...(options.section
            ? { taskSections: pruneRecord(get().layout.taskSections, ctx.taskId, options.section) }
            : {}),
        })
        if (open) navigate('runs', false)
      }
    })
    .catch(fail)
}
export function openTaskReview(runId?: string) {
  const prev = currentNavEntry()
  const s = get()
  const target = runId || s.layout.selection
  const run = s.runs.find((r) => r.id === target)
  const tid = taskIdOf(run) || activeTaskId()
  set((cur) => ({ navBack: pushNavEntry(cur.navBack, prev), navForward: [] }))
  if (target) {
    layout({
      selection: target,
      ...(tid
        ? {
            activeTask: tid,
            taskSelections: pruneRecord(get().layout.taskSelections, tid, target),
          }
        : {}),
    })
  }
  navigate('review', false)
}
export function openTaskFlow(flowId?: string) {
  const prev = currentNavEntry()
  set((cur) => ({ navBack: pushNavEntry(cur.navBack, prev), navForward: [] }))
  if (flowId) layout({ activeFlow: flowId })
  navigate('flows', false)
}
export function openTaskRuns(taskId?: string, runId?: string, section?: TaskSection) {
  if (taskId) {
    selectTask(taskId, runId, true, { section, pushHistory: true })
    return
  }
  if (runId) {
    selectRun(runId, true, { section, pushHistory: true })
    return
  }
  const prev = currentNavEntry()
  set((cur) => ({ navBack: pushNavEntry(cur.navBack, prev), navForward: [], taskOpen: false }))
  navigate('runs', false)
}
function applyNavEntry(entry: TaskNavEntry) {
  const s = get()
  const tid = entry.taskId || ''
  const pane = entry.editorPane === 'second' && s.layout.split ? 'second' : 'active'
  const tab = s.tabs.find((item) => item.id === entry.editorTab)
  layout({
    selection: entry.runId || '',
    activeTask: tid,
    ...(tab ? { [pane]: tab.id } : {}),
    ...(entry.page === 'review' ? { reviewOpen: true } : {}),
    ...(entry.flowId !== undefined ? { activeFlow: entry.flowId } : {}),
    ...(tid && entry.runId
      ? { taskSelections: pruneRecord(s.layout.taskSelections, tid, entry.runId) }
      : {}),
    ...(tid && entry.section
      ? { taskSections: pruneRecord(s.layout.taskSections, tid, entry.section) }
      : {}),
  })
  set({
    taskOpen: !!entry.taskOpen,
    assistantHistory: false,
    page: entry.page,
    palette: undefined,
    maximized: undefined,
    ...(tab ? { focused: pane } : {}),
    ...(entry.page === 'settings'
      ? { settingsTab: settingsSection(entry.settingsTab), settingsTarget: entry.settingsTarget }
      : {}),
  })
  if (tab && tab.root !== s.layout.root) setRoot(tab.root)
  if (tid) void loadTaskContext(tid)
  else {
    taskReqSeq++
    set({ taskContext: undefined, taskContextLoading: false })
  }
}
export function openHistoryEntry(entry: TaskNavEntry) {
  set((s) => ({ navBack: pushNavEntry(s.navBack, currentNavEntry()), navForward: [] }))
  applyNavEntry(entry)
}
export function goBack() {
  const s = get()
  if (!s.navBack.length) return
  const target = s.navBack.at(-1)!
  const current = currentNavEntry()
  set({
    navBack: s.navBack.slice(0, -1),
    navForward: pushNavEntry(s.navForward, current),
  })
  applyNavEntry(target)
}
export function goForward() {
  const s = get()
  if (!s.navForward.length) return
  const target = s.navForward.at(-1)!
  const current = currentNavEntry()
  set({
    navForward: s.navForward.slice(0, -1),
    navBack: pushNavEntry(s.navBack, current),
  })
  applyNavEntry(target)
}
export function updateRun(run: Run) {
  if (run.workspace !== get().workspace?.id) return
  set((s) => ({ runs: mergeRun(s.runs, run) }))
  const tid = taskIdOf(run)
  if (
    !['queued', 'running', 'waiting', 'delegating', 'cancelling'].includes(run.status) &&
    tid &&
    get().taskContext?.taskId === tid
  ) {
    void loadTaskContext(tid)
  }
}
export async function startReviewAdjustments(request: TaskRequest): Promise<Run | undefined> {
  if (request.workspace !== get().workspace?.id) throw Error('O workspace da tarefa mudou.')
  if (!request.proposalFrom) throw Error('Proposta de origem ausente.')
  if (!request.reviewComments?.length) throw Error('Selecione ao menos um comentário.')
  if (!(await trust())) return
  const run = await call<Run>('start', { ...request, directApproved: false })
  if (run.workspace !== get().workspace?.id) return run
  updateRun(run)
  if (run.status === 'blocked' || run.status === 'failed') {
    throw Error(run.error || 'Não foi possível iniciar a tentativa de ajuste.')
  }
  const tid = taskIdOf(run)
  openTaskRuns(tid, run.id, 'conversation')
  if (tid) void loadTaskContext(tid)
  return run
}
export async function startTask(task = get().task, options: { fromComposer?: boolean } = {}) {
  const composerTask = get().task
  const fromComposer = options.fromComposer ?? task === composerTask
  if (task.workspace !== get().workspace?.id) throw Error('O workspace da tarefa mudou.')
  if (fromComposer) set({ taskError: undefined })
  if (!(await trust())) return
  const directTrustEpoch = get().workspace?.trustEpoch
  if (
    task.mode === 'direct' &&
    !(await confirmAction(
      'O agente poderá alterar o checkout atual. Arquivos abertos serão verificados antes de salvar.',
      'Executar no checkout',
    ))
  )
    return
  if (task.workspace !== get().workspace?.id) throw Error('O workspace da tarefa mudou.')
  let run: Run
  try {
    run = await call<Run>('start', { ...task, directApproved: task.mode === 'direct', directTrustEpoch })
  } catch (error) {
    if (fromComposer) set({ taskError: describe(error) })
    throw error
  }
  if (run.workspace !== get().workspace?.id) return run
  updateRun(run)
  if (run.status === 'blocked' || run.status === 'failed') {
    const reason = scrub(run.error || 'Não foi possível iniciar a tarefa.')
    if (fromComposer) set({ taskOpen: true, assistantHistory: false, taskError: reason })
    message(reason, true)
    return run
  }
  selectRun(run.id, false, { taskId: taskIdOf(run) })
  if (fromComposer && get().task === composerTask) {
    const draft = taskDraft(task)
    if (draft) storeDraft(draft, true)
    const { agent, profile, runtime, provider, model } = task
    layout({ defaults: { agent, profile, runtime, provider, model } })
    set({
      task: baselineTask(run.workspace, get().layout),
      recoverableDraft: undefined,
      taskError: undefined,
    })
  }
  if (get().page !== 'editor') navigate('runs')
  return run
}
export function dirtyPathsForRoot(root: number): string[] {
  return get()
    .tabs.filter((t) => !t.remote && t.root === root && t.dirty)
    .map((t) => t.path)
}
export async function checkProposal(
  run: Pick<Run, 'id' | 'root'>,
  options: { root?: number; mode?: Mode; version?: string } = {},
): Promise<ProposalCheck> {
  const workspace = get().workspace?.id
  if (!workspace) throw Error('Workspace não selecionado.')
  const root = options.root ?? run.root
  return call<ProposalCheck>('proposalCheck', {
    workspace,
    id: run.id,
    root,
    mode: options.mode ?? 'isolated',
    ...(options.version ? { version: options.version } : {}),
    dirtyPaths: dirtyPathsForRoot(root),
  })
}
export async function continueFromProposal(
  run: Run,
  options: {
    version?: string
    conflictPolicy?: ProposalConflictPolicy
    prompt?: string
    withoutCopy?: boolean
  } = {},
) {
  let req: Partial<TaskRequest> | undefined
  try {
    const details = await call<Details>('details', { id: run.id })
    req = details.input?.request
  } catch {
    req = undefined
  }
  const withoutCopy = !!options.withoutCopy
  newTask({
    ...req,
    taskId: taskIdOf(run),
    webEvidence: undefined,
    webApproval: undefined,
    workspace: run.workspace,
    root: run.root,
    environment: req?.environment || run.environment,
    agent: req?.agent || run.agent,
    profile: req?.profile || run.profile,
    runtime: req?.runtime || run.runtime,
    provider: req?.provider || '',
    model: req?.model || run.model,
    intent: 'implement',
    mode: 'isolated',
    excerpt: undefined,
    sources: [],
    prompt: options.prompt ?? '',
    previous: run.id,
    proposalFrom: withoutCopy ? undefined : run.id,
    proposalVersion: withoutCopy ? undefined : options.version,
    proposalConflict: withoutCopy ? undefined : (options.conflictPolicy ?? 'fail'),
    handoff: req?.handoff,
    resume: false,
    inputs: [],
    directApproved: false,
  })
}
export async function continueTask(run: Run, resume = false, adjustment?: string) {
  const { input, run: current, artifacts } = await call<Details>('details', { id: run.id })
  if (get().workspace?.id !== current.workspace) return
  const stillRunning = adjustment !== undefined && activeRun(current)
  const proposalFrom =
    adjustment !== undefined &&
    !stillRunning &&
    current.mode === 'isolated' &&
    current.started &&
    artifacts.includes('base.json') &&
    !artifacts.includes('remote-base.json')
      ? current.id
      : undefined
  newTask({
    ...input?.request,
    taskId: taskIdOf(current),
    workspace: current.workspace,
    excerpt: undefined,
    sources: [],
    prompt: stillRunning
      ? `${input?.request.prompt || current.prompt}\n\nAjuste:\n${adjustment}`
      : adjustment || '',
    previous: stillRunning ? '' : current.id,
    handoff: resume ? 'full' : adjustment !== undefined ? 'answer' : input?.request.handoff,
    resume,
    inputs: [],
    directApproved: false,
    ...(adjustment === undefined
      ? {}
      : {
          proposalFrom,
          proposalVersion: undefined,
          proposalConflict: proposalFrom ? 'fail' : undefined,
          reviewComments: undefined,
        }),
  })
}
export async function openTerminal(create = false) {
  if (!(await trust())) return
  if (get().page !== 'review') navigate('editor')
  if (get().maximized !== 'bottom') set({ maximized: undefined })
  layout({ bottom: 'terminal', showBottom: true })
  const s = get()
  if (create || !s.terminals.length) {
    const session = { id: crypto.randomUUID(), root: s.layout.root, environment: s.layout.environment }
    set({ terminals: [...s.terminals, session], terminalId: session.id })
  }
}
export function output(title: string, content: string) {
  set({ output: title + '\n\n' + content })
  layout({ showBottom: true, bottom: 'output' })
}
