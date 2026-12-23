import { useEffect, useRef, useState } from 'react'
import { useVirtualizer } from '@tanstack/react-virtual'
import {
  CaseSensitive,
  Check,
  ChevronDown,
  ChevronRight,
  ChevronsDownUp,
  FilePlus2,
  Folder,
  FolderOpen,
  FolderPlus,
  GitBranch,
  GitCommitHorizontal,
  GitPullRequest,
  Minus,
  Plus,
  RefreshCw,
  Regex,
  Search,
  X,
} from 'lucide-react'
import { call, confirmAction } from '../lib/bridge'
import {
  basename,
  fail,
  get,
  keyOf,
  layout,
  message,
  newFile,
  openFile,
  openWorkspace,
  refreshGit,
  set,
  setRoot,
  useApp,
} from '../lib/store'
import type { Entry, Git, SearchResult } from '../lib/types'
import { Button, Dialog, Empty, FileIcon, IconButton, PanelMaximize, Select, TrustNotice } from './common'
import Debug from './Debug'
import { GitHubDraft } from './GitHubDraft'
import { RemoteBrowser } from './Remote'

type Row = Entry & { depth: number; root: number; open: boolean }
function Tree() {
  const roots = useApp((s) => s.workspace!.roots)
  const workspace = useApp((s) => s.workspace!.id)
  const options = useApp((s) => s.layout)
  const active = useApp((s) => s.layout[s.focused])
  const [data, setData] = useState<Record<string, Entry[]>>({})
  const tick = useApp((s) => s.refresh)
  const scroll = useRef<HTMLDivElement>(null)
  const folders = options.explorer
  const [collapsed, collapse] = useState<number[]>([])
  const [context, showContext] = useState<Row>()
  useEffect(() => {
    let live = true
    const list = roots
      .map((_, root) => ({ root, path: '' }))
      .concat(folders.map((k) => ({ root: Number(k.split(':')[0]), path: k.slice(k.indexOf(':') + 1) })))
    void Promise.all(
      list.map(async (s) => {
        try {
          return [keyOf(s), await call<Entry[]>('list', { workspace, ...s })] as const
        } catch (e) {
          if (!s.path) fail(e)
          return [keyOf(s), []] as const
        }
      }),
    ).then((rows) => {
      if (live) setData(Object.fromEntries(rows))
    })
    return () => {
      live = false
    }
  }, [folders, tick, workspace, roots])
  const rows: Row[] = []
  function walk(root: number, path: string, depth: number) {
    for (const entry of data[keyOf({ root, path })] || []) {
      const open = entry.dir && folders.includes(keyOf({ root, path: entry.path }))
      rows.push({ ...entry, root, depth, open })
      if (open) walk(root, entry.path, depth + 1)
    }
  }
  roots.forEach((name, root) => {
    const open = !collapsed.includes(root)
    rows.push({ name: basename(name), dir: true, root, path: '', depth: 0, open })
    if (open) walk(root, '', 1)
  })
  const virtual = useVirtualizer({
    count: rows.length,
    getScrollElement: () => scroll.current,
    estimateSize: () => 26,
    overscan: 10,
  })
  function select(row: Row) {
    if (!row.dir) {
      void openFile(row)
      return
    }
    if (row.root !== options.root) setRoot(row.root)
    if (!row.path) {
      collapse(row.open ? [...collapsed, row.root] : collapsed.filter((i) => i !== row.root))
      return
    }
    const key = keyOf(row)
    layout({ explorer: row.open ? folders.filter((k) => k !== key) : [...folders, key] })
  }
  return (
    <>
      <div className="side-head">
        <b>Explorador</b>
        <div className="grow" />
        <IconButton icon={FilePlus2} title="Novo arquivo" onClick={() => void newFile().catch(fail)} />
        <IconButton
          icon={FolderPlus}
          title="Nova pasta"
          onClick={() => void newFile('', options.root, true).catch(fail)}
        />
        <IconButton
          icon={RefreshCw}
          size={14}
          title="Atualizar arquivos"
          onClick={() => set({ refresh: tick + 1 })}
        />
        <IconButton
          icon={ChevronsDownUp}
          title="Recolher pastas"
          onClick={() => layout({ explorer: [] })}
        />
      </div>
      <div className="scroll tree" ref={scroll}>
        <div style={{ height: virtual.getTotalSize(), position: 'relative' }}>
          {virtual.getVirtualItems().map((item) => {
            const row = rows[item.index],
              selected = active === keyOf(row),
              Arrow = row.open ? ChevronDown : ChevronRight,
              Dir = row.open ? FolderOpen : Folder
            return (
              <button
                key={keyOf(row)}
                className={
                  'tree-item ' +
                  (selected ? 'selected ' : '') +
                  (!row.depth ? 'tree-root ' : '') +
                  (options.root === row.root ? 'current' : '')
                }
                style={{
                  paddingLeft: 8 + Math.max(row.depth - 1, 0) * 15,
                  transform: 'translateY(' + item.start + 'px)',
                }}
                title={row.path || roots[row.root]}
                onClick={() => select(row)}
                onContextMenu={(event) => {
                  event.preventDefault()
                  event.currentTarget.focus()
                  showContext(row)
                }}
                onKeyDown={(e) => {
                  if (e.key === 'ContextMenu' || (e.shiftKey && e.key === 'F10')) {
                    e.preventDefault()
                    showContext(row)
                    return
                  }
                  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
                    e.preventDefault()
                    const next =
                      e.key === 'ArrowDown'
                        ? e.currentTarget.nextElementSibling
                        : e.currentTarget.previousElementSibling
                    ;(next as HTMLElement)?.focus()
                  }
                  if (
                    row.dir &&
                    ((e.key === 'ArrowRight' && !row.open) || (e.key === 'ArrowLeft' && row.open))
                  )
                    select(row)
                }}
              >
                {row.dir ? (
                  <>
                    <Arrow size={13} />
                    {!!row.depth && <Dir size={15} />}
                  </>
                ) : (
                  <>
                    <i style={{ width: 13 }} />
                    <FileIcon path={row.path} />
                  </>
                )}
                <span>{row.name}</span>
                {row.dir && (
                  <i
                    className="hover-action"
                    title="Novo arquivo aqui"
                    onClick={(e) => {
                      e.stopPropagation()
                      if (!row.open) select(row)
                      void newFile(row.path, row.root).catch(fail)
                    }}
                  >
                    <Plus size={14} />
                  </i>
                )}
              </button>
            )
          })}
        </div>
      </div>
      <RemoteBrowser key={options.environment + '-' + options.root} />
      <button className="add-root" onClick={() => void openWorkspace(undefined, true, true).catch(fail)}>
        <Plus size={15} />
        Adicionar pasta
      </button>
      {context && (
        <Dialog
          title={basename(context.path || roots[context.root])}
          onClose={() => showContext(undefined)}
        >
          <div className="stack">
            <Button
              onClick={() => {
                showContext(undefined)
                select(context)
              }}
            >
              {context.dir ? (context.open ? 'Recolher pasta' : 'Expandir pasta') : 'Abrir arquivo'}
            </Button>
            {context.dir ? (
              <Button
                onClick={() => {
                  showContext(undefined)
                  void newFile(context.path, context.root).catch(fail)
                }}
              >
                Novo arquivo nesta pasta
              </Button>
            ) : (
              <Button
                onClick={() => {
                  showContext(undefined)
                  void openFile(context, 0, 1, 'second')
                }}
              >
                Abrir na segunda divisão
              </Button>
            )}
          </div>
        </Dialog>
      )}
    </>
  )
}

function SearchFiles() {
  const workspace = useApp((s) => s.workspace!.id)
  const [query, setQuery] = useState('')
  const [regex, setRegex] = useState(false)
  const [sensitive, setSensitive] = useState(false)
  const [rows, setRows] = useState<SearchResult[]>([])
  const [state, setState] = useState('')
  const ref = useRef<HTMLDivElement>(null)
  const virtual = useVirtualizer({
    count: rows.length,
    estimateSize: () => 54,
    getScrollElement: () => ref.current,
    overscan: 10,
  })
  useEffect(() => {
    if (!query) {
      setRows([])
      setState('')
      return
    }
    let live = true
    setState('Buscando…')
    const timer = setTimeout(
      () =>
        void call<{ results: SearchResult[]; truncated: boolean }>('search', {
          workspace,
          query,
          regex,
          sensitive,
          limit: 1000,
        })
          .then((r) => {
            if (!live) return
            setRows(r.results)
            setState(r.results.length + (r.truncated ? '+' : '') + ' resultados')
          })
          .catch((e) => {
            if (live) setState(String(e))
          }),
      250,
    )
    return () => {
      live = false
      clearTimeout(timer)
    }
  }, [query, workspace, regex, sensitive])
  return (
    <>
      <div className="side-head">
        <b>Busca no workspace</b>
      </div>
      <div className="search-box">
        <input
          autoFocus
          placeholder="Buscar texto"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        <IconButton
          title="Diferenciar maiúsculas"
          icon={CaseSensitive}
          className={sensitive ? 'active' : ''}
          onClick={() => setSensitive(!sensitive)}
        />
        <IconButton
          title="Expressão regular"
          icon={Regex}
          className={regex ? 'active' : ''}
          onClick={() => setRegex(!regex)}
        />
      </div>
      {state ? (
        <small className="side-info">{state}</small>
      ) : (
        <Empty icon={Search} title="Buscar em todas as raízes">
          Digite um trecho de código ou uma expressão regular.
        </Empty>
      )}
      <div ref={ref} className="scroll grow">
        <div style={{ position: 'relative', height: virtual.getTotalSize() }}>
          {virtual.getVirtualItems().map((item) => {
            const r = rows[item.index]
            return (
              <button
                key={item.key.toString()}
                className="search-result"
                style={{ transform: 'translateY(' + item.start + 'px)' }}
                onClick={() => void openFile(r, r.line, r.column)}
              >
                <b>
                  {r.path}:{r.line}
                </b>
                <span>{r.text}</span>
              </button>
            )
          })}
        </div>
      </div>
    </>
  )
}
export function Roots() {
  const roots = useApp((s) => s.workspace!.roots)
  const index = useApp((s) => s.layout.root)
  if (roots.length <= 1) return null
  return (
    <Select
      value={String(index)}
      label="Raiz ativa"
      options={roots.map((name, i) => ({ name: basename(name), id: String(i) }))}
      onChange={(v) => setRoot(Number(v))}
    />
  )
}
function GitFiles() {
  const repo = useApp((s) => s.git)
  const ws = useApp((s) => s.workspace!)
  const root = useApp((s) => s.layout.root)
  const [msg, changeMsg] = useState('')
  const [draftOpen, setDraftOpen] = useState(false)
  const [diff, show] = useState<{ title: string; text: string; token?: string }>()
  const [busy, working] = useState(false)
  const git = <T,>(op: string, path = '', token = '') =>
    call<T>('git', { workspace: ws.id, root, op, path, message: msg, token })
  async function op(action: string, path = '') {
    working(true)
    try {
      if (action === 'commit') {
        if (
          !diff?.token ||
          !(await confirmAction(
            'Criar um commit local com exatamente as mudanças revisadas? Os hooks do repositório ficam desativados.',
            'Criar commit',
          ))
        )
          return
        await git('commit', '', diff.token)
        changeMsg('')
        show(undefined)
        message('Commit criado.')
      } else if (['diff', 'staged', 'preview'].includes(action)) {
        const info = await git<{ text: string; token?: string }>(action, path)
        show({ title: path || 'Revisar commit', ...info })
      } else await git(action, path)
      await refreshGit()
    } catch (e) {
      fail(e)
    } finally {
      working(false)
    }
  }
  const files = (repo: Git, staged: boolean) =>
    repo.files.filter((f) => (staged ? ![' ', '?'].includes(f.index) : f.working !== ' '))
  return (
    <>
      <div className="side-head">
        <b>Controle de versão</b>
        <div className="grow" />
        <IconButton icon={RefreshCw} title="Atualizar Git" onClick={() => void refreshGit().catch(fail)} />
      </div>
      <div className="git-inner scroll">
        <Roots />
        <TrustNotice />
        {ws.trusted &&
          (repo?.git ? (
            <>
              <div className="branch-name">
                <GitBranch size={15} />
                {repo.branch}
              </div>
              <textarea
                rows={3}
                placeholder="Mensagem do commit"
                value={msg}
                onChange={(e) => changeMsg(e.target.value)}
              />
              <Button
                icon={GitCommitHorizontal}
                className="primary block"
                onClick={() => void op('preview')}
                disabled={!msg.trim() || !files(repo, true).length || busy}
              >
                Revisar commit
              </Button>
              <Button
                className="block"
                icon={GitPullRequest}
                disabled={repo.branch === 'HEAD' || !repo.head}
                onClick={() => setDraftOpen(true)}
              >
                Preparar PR em rascunho
              </Button>
              {[true, false].map((staged) => (
                <section key={String(staged)}>
                  <h3>
                    {staged ? 'Preparadas' : 'Alterações'} <span>{files(repo, staged).length}</span>
                  </h3>
                  {files(repo, staged).map((f) => (
                    <div className="git-file" key={f.path}>
                      <button title={f.path} onClick={() => void op(staged ? 'staged' : 'diff', f.path)}>
                        <FileIcon path={f.path} />
                        <span>{f.path}</span>
                        <b>{staged ? f.index : f.working}</b>
                      </button>
                      <IconButton
                        size={14}
                        disabled={busy}
                        title={staged ? 'Retirar do índice' : 'Preparar alteração'}
                        icon={staged ? Minus : Plus}
                        onClick={() => void op(staged ? 'unstage' : 'stage', f.path)}
                      />
                    </div>
                  ))}
                </section>
              ))}
              {!repo.files.length && (
                <small className="positive">
                  <Check size={14} /> Sem alterações locais
                </small>
              )}
              <h3>Histórico</h3>
              {repo.history?.map((line) => (
                <div className="commit-line" key={line} title={line}>
                  <GitCommitHorizontal size={15} />
                  {line}
                </div>
              ))}
            </>
          ) : (
            <Empty icon={GitBranch} title="Sem repositório Git">
              Abra a pasta raiz do repositório.
            </Empty>
          ))}
      </div>
      {draftOpen && (
        <GitHubDraft
          key={ws.id + ':' + root}
          workspace={ws.id}
          root={root}
          onClose={() => setDraftOpen(false)}
        />
      )}
      {diff && (
        <Dialog
          title={diff.title}
          onClose={() => show(undefined)}
          wide
          actions={
            <>
              <Button icon={X} onClick={() => show(undefined)}>
                Fechar
              </Button>
              {diff.token && (
                <Button className="primary" disabled={busy} onClick={() => void op('commit')}>
                  Criar commit
                </Button>
              )}
            </>
          }
        >
          {diff.token && <p>{msg}</p>}
          <pre className="git-diff">
            {diff.text.split('\n').map((line, i) => (
              <div key={i} className={line.startsWith('+') ? 'plus' : line.startsWith('-') ? 'minus' : ''}>
                {line || ' '}
              </div>
            ))}
          </pre>
        </Dialog>
      )}
    </>
  )
}
export default function Sidebar({ hidden, width }: { hidden: boolean; width: number }) {
  const side = useApp((s) => s.layout.side)
  return (
    <aside className="sidebar" aria-label="Barra lateral" hidden={hidden} style={{ width }}>
      {side === 'files' ? (
        <Tree />
      ) : side === 'search' ? (
        <SearchFiles />
      ) : side === 'git' ? (
        <GitFiles />
      ) : (
        <Debug key={get().workspace?.id} />
      )}
      <div className="panel-footer row">
        <PanelMaximize panel="sidebar" name="barra lateral" />
        <IconButton icon={X} title="Ocultar barra lateral" onClick={() => layout({ showSide: false })} />
      </div>
    </aside>
  )
}
