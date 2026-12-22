import { create } from 'zustand'
import { call } from './bridge'
import { currentTab, fail, get, message, openFile, settings, trust } from './store'
import type { SearchResult, Tab } from './types'
import { languageName } from './languages'

export const languageServer = (tab: Tab) => {
  if (tab.remote && tab.remote !== get().layout.environment) return undefined
  if (
    !tab.remote &&
    get().config?.environments.some(
      (e) => e.id === get().layout.environment && !['local', 'docker'].includes(e.kind),
    )
  )
    return undefined
  const ext = tab.path.split('.').at(-1)?.toLowerCase()
  return get().config?.adapters.find(
    (a) =>
      !a.disabled &&
      a.kind === 'lsp' &&
      a.extensions.some((x) => x.replace(/^\./, '').toLowerCase() === ext || x === '*'),
  )
}
export async function lsp<T>(method: string, tab = currentTab(), extra: Record<string, unknown> = {}) {
  if (!tab) throw Error('Abra um arquivo para consultar o servidor de linguagem.')
  const adapter = languageServer(tab)
  if (!adapter) {
    settings('adapters')
    throw Error('Configure um adaptador LSP para este tipo de arquivo.')
  }
  const s = get()
  if (!s.workspace?.trusted) throw Error('Autorize o projeto para executar o servidor de linguagem.')
  return call<T>('lsp', {
    workspace: s.workspace.id,
    root: tab.root,
    environment: s.layout.environment,
    path: tab.path,
    id: adapter.id,
    content: tab.content,
    language: languageName(tab.path).toLowerCase().replace(' ', ''),
    method,
    ...s.cursor,
    ...extra,
  })
}
export async function restartLanguageServer() {
  if (!(await trust())) return
  await lsp('restart')
  message('Servidor de linguagem reiniciado para a raiz e o ambiente ativos.')
}

export async function definition() {
  if (!(await trust())) return
  const tab = currentTab()
  const workspace = get().workspace?.id
  const environment = get().layout.environment
  const pos = await lsp<SearchResult>('definition', tab)
  if (
    get().workspace?.id !== workspace ||
    get().layout.environment !== environment ||
    currentTab()?.id !== tab?.id
  )
    return
  await openFile({ ...pos, remote: tab?.remote, remoteKey: tab?.remoteKey }, pos.line, pos.column)
}
type Frame = { id: number; name: string; line: number; source?: { path?: string } }
type DapState = {
  active: string
  busy: boolean
  stopped: boolean
  root: number
  environment: string
  thread: number
  frames: Frame[]
  output: string
  breakpoints: string
}
const initial: DapState = {
  active: '',
  busy: false,
  stopped: false,
  root: 0,
  environment: '',
  thread: 1,
  frames: [],
  output: '',
  breakpoints: '',
}
export const useDebug = create<DapState>(() => initial)
const update = useDebug.setState
const state = useDebug.getState
export async function dap<T = unknown>(method: string, params: Record<string, unknown> = {}) {
  const d = state()
  if (!d.active) throw Error('O depurador não está em execução')
  return call<T>('dap', {
    workspace: get().workspace?.id,
    id: d.active,
    root: d.root,
    environment: d.environment,
    method,
    params: { threadId: d.thread, ...params },
  })
}
export async function debugStart(id: string, program: string) {
  const tab = currentTab()
  if (!tab) return message('Abra o arquivo de entrada.', true)
  if (tab.remote) return message('Inicie a depuração pelo arquivo da raiz local correspondente.', true)
  if (tab.dirty) return message('Salve o arquivo antes de depurar.', true)
  if (!(await trust())) return
  const breakpoints = state()
    .breakpoints.split(',')
    .map((v) => Number(v.trim()))
    .filter((n) => Number.isInteger(n) && n > 0)
  const environment = get().layout.environment
  update({ busy: true, output: '', root: tab.root, environment, frames: [], stopped: false })
  try {
    const info = await call<{ id: string }>('debugStart', {
      workspace: get().workspace!.id,
      root: tab.root,
      path: tab.path,
      program: program.trim(),
      id,
      environment,
      breakpoints,
    })
    update({ active: info.id })
    if (state().stopped) await refreshStack()
  } finally {
    update({ busy: false })
  }
}
export function resetDebug() {
  update(initial)
}
async function refreshStack() {
  const session = state().active
  if (!session) return
  const rows = await dap<{ stackFrames: Frame[] }>('stackTrace', { startFrame: 0, levels: 40 })
  if (session === state().active && state().stopped) update({ frames: rows.stackFrames })
}
export async function debugStop() {
  const session = state().active
  try {
    await dap('disconnect', { terminateDebuggee: true })
  } finally {
    if (session === state().active) resetDebug()
  }
}
export function dapEvent(v: {
  workspace: string
  id: string
  event: string
  body?: { threadId?: number; output?: string }
}) {
  const s = state()
  if (v.workspace !== get().workspace?.id || (!s.busy && s.active !== v.id)) return
  if (v.event === 'stopped') {
    update({ thread: v.body?.threadId || 1, stopped: true })
    void refreshStack().catch(fail)
  } else if (v.event === 'continued') update({ stopped: false, frames: [] })
  else if (v.event === 'output') update({ output: (s.output + (v.body?.output || '')).slice(-64000) })
  else if (v.event === 'terminated' || v.event === 'exited') {
    if (s.active) void debugStop().catch(() => {})
    update({ frames: [], stopped: false })
  }
}
