import { useEffect, useState } from 'react'
import { ArrowUp, FilePlus2, Folder, RefreshCw, Search, Server } from 'lucide-react'
import { call, describe } from '../lib/bridge'
import { editTab, fail, fileCall, get, openFile, requestText, trust, useApp } from '../lib/store'
import type { Entry, SearchResult, Tab, TextFile } from '../lib/types'
import { Button, Dialog, FileIcon, IconButton, Spinner } from './common'

interface Connection {
  key: string
  root: string
  release: string
}
type Row = Entry & { line?: number; column?: number; text?: string }

export function RemoteBrowser() {
  const workspace = useApp((s) => s.workspace!)
  const root = useApp((s) => s.layout.root)
  const env = useApp((s) => s.config?.environments.find((e) => e.id === s.layout.environment))
  const [opened, show] = useState(false)
  const [path, go] = useState('')
  const [info, connect] = useState<Connection>()
  const [search, type] = useState('')
  const [items, display] = useState<Row[]>([])
  const [error, warn] = useState('')
  const [busy, loading] = useState(false)
  if (!env || ['local', 'docker'].includes(env.kind)) return null
  const target = { workspace: workspace.id, environment: env.id, root }
  const address = { root, path, remote: env.id, remoteKey: info?.key }
  async function list(dir: string, query = '', init = false) {
    if (busy || !(await trust())) return
    show(true)
    loading(true)
    warn('')
    try {
      const hello = !info || init ? await call<Connection>('remote', { ...target, op: 'hello' }) : info
      connect(hello)
      const opts = { ...target, remoteKey: hello.key }
      const rows = query
        ? (await call<{ results: SearchResult[] }>('remote', { ...opts, op: 'search', query })).results.map(
            (r) => ({ ...r, name: r.path, dir: false }),
          )
        : await call<Entry[]>('remote', { ...opts, op: 'list', path: dir })
      display(rows)
      go(dir)
      type(query)
    } catch (e) {
      warn(describe(e))
      display([])
    } finally {
      loading(false)
    }
  }
  async function choose(row: Row) {
    if (row.dir) return list(row.path)
    show(false)
    await openFile({ ...address, path: row.path }, row.line, row.column)
  }
  async function create() {
    if (!info) return
    const name = await requestText(
      'Criar arquivo em ' + env?.name,
      'Caminho relativo ao diretório remoto',
      path ? path + '/' : '',
    )
    if (!name) return
    await fileCall(workspace.id, { ...address, path: name }, 'write', { content: '' })
    await choose({ name, path: name, dir: false })
  }
  return (
    <>
      <button className="add-root remote-open" onClick={() => void list('', '', true).catch(fail)}>
        <Server size={14} />
        Arquivos de {env.name}
      </button>
      {opened && (
        <Dialog title={'Arquivos de ' + env.name} onClose={() => show(false)} wide>
          <div className="stack remote-window">
            <div className="row">
              <IconButton
                icon={ArrowUp}
                title="Voltar uma pasta"
                disabled={!path || busy}
                onClick={() => void list(path.split('/').slice(0, -1).join('/'))}
              />
              <code className="grow">{(info?.root || env.path) + (path ? '/' + path : '')}</code>
              <IconButton
                icon={RefreshCw}
                title="Atualizar arquivos remotos"
                disabled={busy}
                onClick={() => void list(path, '', !info)}
              />
              <IconButton
                icon={FilePlus2}
                title="Novo arquivo no ambiente"
                disabled={!info || busy}
                onClick={() => void create().catch(fail)}
              />
            </div>
            <form
              className="row"
              onSubmit={(e) => {
                e.preventDefault()
                void list(path, search)
              }}
            >
              <input
                className="grow"
                value={search}
                onChange={(e) => type(e.target.value)}
                placeholder="Buscar texto no ambiente…"
              />
              <Button type="submit" disabled={busy} icon={Search}>
                Buscar
              </Button>
            </form>
            {error && <div className="error-block">{error}</div>}
            {busy ? (
              <Spinner />
            ) : (
              <div className="scroll remote-list">
                {items.map((row) => (
                  <button
                    className="row"
                    key={row.path + ':' + row.line}
                    onClick={() => void choose(row).catch(fail)}
                  >
                    {row.dir ? <Folder size={16} /> : <FileIcon path={row.path} />}
                    <span>
                      {row.name}
                      {row.line ? ' · ' + row.line : ''}
                    </span>
                    {row.text && <small>{row.text}</small>}
                  </button>
                ))}
                {!error && !items.length && <small>Nenhum arquivo encontrado.</small>}
              </div>
            )}
            {info && (
              <small>
                Auxiliar ADE {info.release} · Ctrl S grava diretamente neste ambiente. As abas remotas são
                restauradas ao reabrir o projeto.
              </small>
            )}
          </div>
        </Dialog>
      )}
    </>
  )
}

export async function reconnectFile(tab: Tab) {
  const workspace = get().workspace?.id
  if (!workspace || !tab.remote || !tab.remoteKey) return
  const current = () => get().workspace?.id === workspace && get().tabs.find((t) => t.id === tab.id)
  try {
    const info = await call<Connection>('remote', {
      workspace,
      environment: tab.remote,
      root: tab.root,
      op: 'hello',
    })
    if (info.key !== tab.remoteKey) throw Error('O destino mudou. Abra o arquivo no ambiente desejado.')
    const disk = await fileCall<TextFile | null>(workspace, tab, 'read', { missingOk: true })
    const latest = current()
    if (!latest) return
    if (disk && (!latest.dirty || latest.remoteUnloaded)) {
      editTab(tab.id, {
        base: disk.content,
        content: disk.content,
        hash: disk.hash,
        external: false,
        remoteRoot: info.root,
        remoteError: undefined,
        remoteUnloaded: false,
      })
    } else {
      if (!disk && latest.remoteUnloaded) throw Error('O arquivo não existe mais no destino.')
      editTab(tab.id, {
        external: disk?.hash !== latest.hash,
        remoteRoot: info.root,
        remoteError: undefined,
      })
    }
  } catch (error) {
    if (current()) editTab(tab.id, { remoteError: describe(error) })
    throw error
  }
}

// Compare hashes grouped by destination and preserve dirty buffers on recovery.
export function useRemoteWatch() {
  const ws = useApp((s) => s.workspace)
  const count = useApp((s) => s.tabs.filter((t) => t.remote).length)
  useEffect(() => {
    if (!ws?.trusted || !count) return
    let stopped = false,
      busy = false
    async function tick() {
      if (busy || stopped || get().workspace?.id !== ws?.id || !ws?.trusted) return
      busy = true
      const groups = new Map<string, Tab[]>()
      for (const tab of get().tabs) {
        if (tab.remoteKey) groups.set(tab.remoteKey, [...(groups.get(tab.remoteKey) || []), tab])
      }
      try {
        for (const tabs of groups.values()) {
          try {
            for (let i = 0; i < tabs.length; i += 64) {
              const part = tabs.slice(i, i + 64)
              const hashes = await fileCall<Record<string, string | null>>(ws.id, part[0], 'watch', {
                paths: part.map((t) => t.path),
              })
              if (stopped) return
              for (const t of part) {
                const tab = get().tabs.find((v) => v.id === t.id)
                if (!tab) continue
                const hash = hashes[tab.path]
                if (!hash || tab.dirty || tab.hash === hash) {
                  if (tab.remoteUnloaded && !hash) continue
                  const external = tab.hash !== hash
                  if (tab.external !== external || tab.remoteError)
                    editTab(tab.id, { external, remoteError: undefined })
                  continue
                }
                const file = await fileCall<TextFile>(ws.id, tab, 'read')
                if (!stopped && get().tabs.find((v) => v.id === t.id) === tab)
                  editTab(tab.id, {
                    hash: file.hash,
                    base: file.content,
                    content: file.content,
                    external: false,
                    remoteError: undefined,
                    remoteUnloaded: false,
                  })
              }
            }
          } catch (error) {
            if (stopped) return
            for (const source of tabs) {
              const tab = get().tabs.find((t) => t.id === source.id)
              if (tab && tab.remoteError !== describe(error))
                editTab(tab.id, { remoteError: describe(error) })
            }
          }
        }
      } finally {
        busy = false
      }
    }
    const timer = setInterval(() => void tick(), 5000)
    return () => {
      stopped = true
      clearInterval(timer)
    }
  }, [ws?.id, ws?.trusted, count])
}
