import { invoke, isTauri } from '@tauri-apps/api/core'
import { listen } from '@tauri-apps/api/event'
import { getCurrentWindow } from '@tauri-apps/api/window'
import { open, ask } from '@tauri-apps/plugin-dialog'
import { scrub } from './privacy'

declare global {
  interface Window {
    __adeTest?: {
      dispatch: (action: string, payload: unknown) => Promise<unknown>
      folders: () => Promise<string[]>
    }
  }
}
export const desktop = isTauri()
export async function call<T = void>(action: string, payload: unknown = {}): Promise<T> {
  if (desktop) return invoke<T>('dispatch', { action, payload })
  if (import.meta.env.DEV && window.__adeTest)
    return window.__adeTest.dispatch(action, payload) as Promise<T>
  throw Error('Use a janela desktop do ADE. O navegador não tem acesso aos seus projetos.')
}
export async function on<T>(name: string, fn: (v: T) => void): Promise<() => void> {
  if (desktop) return listen<T>('ade:' + name, (e) => fn(e.payload))
  const cb = (e: Event) => fn((e as CustomEvent).detail as T)
  window.addEventListener('ade:' + name, cb)
  return () => window.removeEventListener('ade:' + name, cb)
}
export async function pickFolders(multiple = false, title?: string) {
  if (!desktop) return import.meta.env.DEV && window.__adeTest ? window.__adeTest.folders() : []
  const paths = await open({
    directory: true,
    multiple,
    title: title || (multiple ? 'Escolher pastas do workspace' : 'Abrir pasta'),
  })
  return !paths ? [] : Array.isArray(paths) ? paths : [paths]
}
export async function confirmAction(message: string, label = 'Confirmar', title = 'ADE') {
  if (!desktop) return window.confirm(message)
  return ask(message, { title, kind: 'warning', okLabel: label, cancelLabel: 'Cancelar' })
}
export const windowControl = (action: 'minimize' | 'toggleMaximize' | 'close') => {
  if (desktop) void getCurrentWindow()[action]()
}
export const describe = (e: unknown) => scrub(e instanceof Error ? e.message : String(e))
