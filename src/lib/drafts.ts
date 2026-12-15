import { create } from 'zustand'
import type { Source } from './types'

type Scope = { home: string; workspace: string; root: number; folder: string; destination: string }
export type Draft = Scope & { text: string; updated: number } & (
    | { kind: 'file'; source: Source; base: string; hash: string }
    | { kind: 'task' | 'reply'; attempt: string }
  )
export type DraftInput = Omit<Draft, 'updated' | 'kind'> &
  (
    | { kind: 'file'; source: Source; base: string; hash: string }
    | { kind: 'task' | 'reply'; attempt: string }
  )

const prefix = 'ade:draft:v1:'
const retention = 7 * 24 * 60 * 60 * 1000
export function draftKey(draft: DraftInput) {
  const scope = [draft.home, draft.workspace, draft.root, draft.folder, draft.destination, draft.kind]
  const address =
    draft.kind === 'file' ? [draft.source.remoteKey ?? '', draft.source.path] : [draft.attempt]
  return prefix + JSON.stringify([...scope, ...address])
}

export const useDrafts = create<{ entries: Draft[] }>(() => ({ entries: [] }))

export function loadDrafts(storage = localStorage, now = Date.now()) {
  const entries: Draft[] = []
  for (const key of Object.keys(storage).filter((key) => key.startsWith(prefix))) {
    try {
      const draft: Draft = JSON.parse(storage.getItem(key)!)
      if (draft.updated >= now - retention && draftKey(draft) === key && typeof draft.text === 'string') {
        entries.push(draft)
        continue
      }
    } catch {
      // An invalid record can be removed independently of the rest of the workspace.
    }
    storage.removeItem(key)
  }
  useDrafts.setState({ entries })
}

export function saveDraft(input: DraftInput, storage = localStorage) {
  const draft = { ...input, updated: Date.now() }
  const key = draftKey(draft)
  storage.setItem(key, JSON.stringify(draft))
  useDrafts.setState((state) => ({
    entries: [...state.entries.filter((entry) => draftKey(entry) !== key), draft],
  }))
}

export function discardDraft(input: DraftInput, storage = localStorage) {
  const key = draftKey(input)
  storage.removeItem(key)
  useDrafts.setState((state) => ({ entries: state.entries.filter((entry) => draftKey(entry) !== key) }))
}
