import { create } from 'zustand'
import { mergeRun } from './runs'
import { canteiroForChat, type Batch } from './flows'
import { call, confirmAction, describe, pickFolders } from './bridge'
import { discardDraft, draftKey, loadDrafts, saveDraft, useDrafts, type DraftInput } from './drafts'
import type {
  Bootstrap,
  Config,
  Details,
  Diagnostic,
  Git,
  Lab,
  Layout,
  Page,
  Restored,
  Run,
  Side,
  Source,
  Tab,
  TaskRequest,
  TerminalSession,
  TextFile,
  Workflow,
  Workspace,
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
export const emptyTask: TaskRequest = {
  workspace: '',
  root: 0,
  prompt: '',
  agent: '',
  profile: '',
  environment: 'local',
  runtime: 'claude',
  provider: '',
  model: '',
  mode: 'read',
  previous: '',
  resume: false,
  inputs: [],
  required: [],
  sources: [],
  directApproved: false,
}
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
export type Palette = 'commands' | 'files' | 'shortcuts' | 'folders' | 'workspace' | 'symbols'
type State = {
  boot?: Bootstrap
  loading: boolean
  workspace?: Workspace
  layout: Layout
  config?: Config
  lab: Lab
  flows: Workflow[]
  page: Page
  palette?: Palette
  modal?: InputDialog
  toasts: Toast[]
  tabs: Tab[]
  focused: 'active' | 'second'
  jump?: { id: string; line: number; column: number }
  cursor: { line: number; column: number }
  runs: Run[]
  replies: Record<string, string>
  git?: Git
  refresh: number
  task: TaskRequest
  taskOpen: boolean
  taskFocus: number
  closedTabs: Source[]
  draftConflict?: { tab: Tab; disk: TextFile; merged: string; conflict: boolean }
  terminals: TerminalSession[]
  terminalId: string
  diagnostics: Diagnostic[]
  output: string
  events: number
  settingsTab: string
}
export const useApp = create<State>(() => ({
  loading: true,
  layout: defaultLayout,
  page: 'editor',
  toasts: [],
  tabs: [],
  focused: 'active',
  cursor: { line: 1, column: 1 },
  runs: [],
  replies: {},
  refresh: 0,
  task: emptyTask,
  taskOpen: false,
  taskFocus: 0,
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
export const layout = (patch: Partial<Layout>) =>
  set((s) => ({
    layout: {
      ...s.layout,
      ...(innerWidth <= 1000
        ? patch.assistant
          ? { showSide: false }
          : patch.showSide
            ? { assistant: false }
            : {}
        : {}),
      ...patch,
    },
  }))
export const settingsDrafts = new Map<
  string,
  { selected?: string; item: unknown; json: boolean; raw: string }
>()
export function message(text: string, error = false) {
  const id = Date.now() + Math.random()
  set((s) => ({ toasts: [...s.toasts.filter((t) => t.text !== text).slice(-2), { id, text, error }] }))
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
export function navigate(page: Page) {
  if (!get().workspace && page !== 'editor') {
    set({ palette: 'workspace' })
    return
  }
  set({ page, palette: undefined })
}
export function showSide(side: Side, toggle = true) {
  const s = get()
  if (!s.workspace) {
    set({ palette: 'workspace' })
    return
  }
  navigate('editor')
  layout({ showSide: !toggle || s.page !== 'editor' || s.layout.side !== side || !s.layout.showSide, side })
}
export function settings(tab = 'general') {
  set({ settingsTab: tab })
  navigate('settings')
}
export async function persist() {
  const { workspace, layout, tabs } = get()
  if (!workspace) return
  await call('saveState', {
    workspace: workspace.id,
    key: 'layout',
    data: {
      ...layout,
      tabs: tabs.map(({ root, path, remote, remoteKey }) => ({ root, path, remote, remoteKey })),
    },
  })
}
let saveTimer: number | undefined
useApp.subscribe((s, old) => {
  if (s.loading || !s.workspace || (old.layout === s.layout && old.tabs.length === s.tabs.length)) return
  window.clearTimeout(saveTimer)
  saveTimer = window.setTimeout(() => void persist().catch(fail), 320)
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
  if (get().workspace?.id !== ws.id) return false
  const workspace = await call<Workspace>('trust', {
    workspace: ws.id,
    trusted: true,
    trustEpoch: ws.trustEpoch,
  })
  if (get().workspace?.id !== ws.id) return false
  set({ workspace })
  await refreshGit()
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
  await call('saveState', { workspace: get().workspace!.id, key: 'flows', data: flows })
  set({ flows })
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
  if (!get().workspace?.roots[root]) return
  layout({ root })
  setTask({ root })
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
    const options = { ...defaultLayout, ...data.layout }
    if (innerWidth <= 1000 && options.showSide && options.assistant) options.assistant = false
    const sources =
      sample && !options.tabs.length
        ? [
            { root: 0, path: 'src/orbita.mjs' },
            { root: 0, path: 'README.md' },
          ]
        : options.tabs
    const restored = await Promise.allSettled(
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
    const task = {
      ...emptyTask,
      ...options.defaults,
      workspace: id,
      root: options.root,
      environment: options.environment,
    }
    await closeTerminals()
    const runs = await call<Run[]>('runs', { workspace: id, limit: 150 })
    if (runs.length === 150) {
      const active = await call<Run[]>('runs', { workspace: id, active: true, limit: 500 })
      for (const run of active) if (!runs.some((row) => row.id === run.id)) runs.push(run)
    }
    if (options.selection && !runs.some((r) => r.id === options.selection)) {
      const previous = await call<Run>('run', { id: options.selection }).catch(() => null)
      if (previous?.workspace === id) runs.push(previous)
    }
    if (!runs.some((r) => r.id === options.selection)) options.selection = ''
    set({
      workspace: data.workspace,
      layout: options,
      config: data.config,
      lab: data.lab || emptyLab,
      flows: data.flows || [],
      tabs,
      page: 'editor',
      task,
      taskOpen: false,
      closedTabs: [],
      draftConflict: undefined,
      focused: 'active',
      runs,
      replies: {},
      output: '',
      diagnostics: [],
      git: undefined,
      refresh: get().refresh + 1,
    })
    void call('watch', { workspace: id }).catch(fail)
    void refreshGit().catch(fail)
    await reload()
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
  set({
    workspace: undefined,
    config: undefined,
    git: undefined,
    layout: defaultLayout,
    tabs: [],
    runs: [],
    replies: {},
    page: 'editor',
    task: emptyTask,
    taskOpen: false,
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
    layout({ [target]: id, ...(target === 'second' ? { split: true } : {}) })
    if (s.layout.root !== source.root) setRoot(source.root)
    set({
      page: 'editor',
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
export function editTab(id: string, patch: Partial<Tab>) {
  const wasDirty = get().tabs.find((tab) => tab.id === id)?.dirty
  set((s) => ({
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
  const visible = s.page === 'editor' && s.layout.assistant && (!s.layout.showSide || innerWidth > 1000)
  navigate('editor')
  layout({ assistant: !visible })
}
export function sendSelection() {
  if (!currentTab()) return message('Abra um arquivo e selecione o código.')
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
  set({ task })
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
export function newTask(patch: Partial<TaskRequest> = {}) {
  const s = get()
  set({
    task: {
      ...emptyTask,
      ...s.layout.defaults,
      workspace: s.workspace?.id || '',
      root: s.layout.root,
      environment: s.layout.environment,
      ...patch,
    },
    taskOpen: true,
    taskFocus: s.taskFocus + 1,
  })
  layout({ assistant: true, selection: '', flowChat: undefined })
}
export function selectRun(id: string, open = false) {
  layout({ selection: id, assistant: true, flowChat: undefined })
  set({ taskOpen: false, ...(open ? { page: 'runs' as const } : {}) })
  if (!get().runs.some((r) => r.id === id)) void call<Run>('run', { id }).then(updateRun).catch(fail)
}
export function selectFlowChat(id: string | undefined) {
  layout({ flowChat: id, assistant: true })
  set({ taskOpen: false })
}

export async function startCanteiro(message: string, objective: string, root: number, workspace: string) {
  if (!objective) throw Error('Descreva a tarefa depois de /canteiro.')
  if (get().workspace?.id !== workspace || !(await trust())) return
  const { config, flows } = get()
  if (!config || get().workspace?.id !== workspace) return
  const spec = canteiroForChat(config, flows, message.trim(), objective, root)
  const batch = await call<Batch>('flowStart', { workspace, spec })
  if (get().workspace?.id === workspace) selectFlowChat(batch.id)
  return batch
}

export function updateRun(run: Run) {
  if (run.workspace !== get().workspace?.id) return
  set((s) => ({ runs: mergeRun(s.runs, run) }))
}
export async function startTask(task = get().task) {
  const fromComposer = task === get().task
  if (task.workspace !== get().workspace?.id) throw Error('O workspace da tarefa mudou.')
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
  const run = await call<Run>('start', {
    ...task,
    directApproved: task.mode === 'direct',
    directTrustEpoch,
  })
  if (run.workspace !== get().workspace?.id) return run
  const { agent, profile, runtime, provider, model } = task
  layout({ defaults: { agent, profile, runtime, provider, model } })
  updateRun(run)
  selectRun(run.id)
  if (fromComposer && task === get().task)
    setTask({
      prompt: '',
      sources: [],
      inputs: [],
      previous: '',
      handoff: 'full',
      resume: false,
      directApproved: false,
      excerpt: undefined,
      webEvidence: undefined,
      webApproval: undefined,
    })
  if (get().page !== 'editor') navigate('runs')
  return run
}
export async function continueTask(run: Run, resume = false) {
  const { input } = await call<Details>('details', { id: run.id })
  newTask({
    ...input?.request,
    webEvidence: undefined,
    webApproval: undefined,
    workspace: run.workspace,
    excerpt: undefined,
    sources: [],
    prompt: '',
    previous: run.id,
    handoff: resume ? 'full' : input?.request.handoff,
    resume,
    inputs: [],
    directApproved: false,
  })
}
export async function openTerminal(create = false) {
  if (!(await trust())) return
  navigate('editor')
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
