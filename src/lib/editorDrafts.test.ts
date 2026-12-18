import { describe, expect, it } from 'vitest'
import { discardDraft, draftKey, loadDrafts, saveDraft, useDrafts, type DraftInput } from './editorDrafts'

function temporaryStorage() {
  const data: Record<string, string> = {}
  return Object.defineProperties(data, {
    getItem: { value: (key: string) => data[key] ?? null },
    setItem: {
      value: (key: string, value: string) => {
        data[key] = value
      },
    },
    removeItem: {
      value: (key: string) => {
        delete data[key]
      },
    },
  }) as unknown as Storage
}

const scope = { home: '/state', workspace: 'project', root: 0, folder: '/first', destination: 'local' }

describe('rascunhos locais', () => {
  it('reabre duas raízes, dois destinos e duas conversas com cópias distintas', () => {
    const storage = temporaryStorage()
    const draft: DraftInput = {
      ...scope,
      kind: 'file',
      text: 'primeiro buffer',
      base: 'original',
      hash: 'base-hash',
      source: { root: 0, path: 'index.ts' },
    }
    const entries: DraftInput[] = [
      draft,
      {
        ...draft,
        root: 1,
        folder: '/second',
        source: { ...draft.source, root: 1 },
        text: 'segundo buffer',
      },
      { ...draft, destination: 'ssh', source: { ...draft.source, remote: 'ssh', remoteKey: 'old-key' } },
      { ...draft, destination: 'ssh', source: { ...draft.source, remote: 'ssh', remoteKey: 'new-key' } },
      { ...scope, kind: 'task', attempt: '', text: 'tarefa pendente' },
      { ...scope, kind: 'reply', attempt: 'first', text: 'primeira resposta' },
      { ...scope, kind: 'reply', attempt: 'second', text: 'segunda resposta' },
      { ...scope, workspace: 'other', kind: 'reply', attempt: 'first', text: 'outro workspace' },
    ]
    entries.forEach((entry) => saveDraft(entry, storage))
    useDrafts.setState({ entries: [] })
    loadDrafts(storage)
    expect(useDrafts.getState().entries.map(draftKey)).toEqual(entries.map(draftKey))
    discardDraft(entries[5], storage)
    loadDrafts(storage)
    expect(storage.getItem(draftKey(entries[5]))).toBeNull()
    expect(useDrafts.getState().entries.map(draftKey)).toContain(draftKey(entries[6]))
  })

  it('remove cópias expiradas sem apagar outros dados locais', () => {
    const storage = temporaryStorage()
    const draft: DraftInput = { ...scope, kind: 'task', attempt: '', text: 'privado' }
    storage.setItem('other-setting', 'value')
    saveDraft(draft, storage)
    loadDrafts(storage, Date.now() + 8 * 24 * 60 * 60 * 1000)
    expect(storage.getItem(draftKey(draft))).toBeNull()
    expect(storage.getItem('other-setting')).toBe('value')
    expect(useDrafts.getState().entries).toEqual([])
  })
})
