import { useEffect, useRef, useState, type KeyboardEvent as ReactKey } from 'react'
import {
  Bot,
  Braces,
  Bug,
  ChevronDown,
  ClipboardList,
  CodeXml,
  Columns2,
  FileDiff,
  Files,
  FlaskConical,
  FolderOpen,
  GitBranch,
  GitFork,
  Keyboard,
  Minus,
  PanelBottom,
  PanelLeft,
  PanelRight,
  Search,
  Settings2,
  Shield,
  ShieldCheck,
  Square,
  SquareTerminal,
  Workflow,
  X,
  type LucideIcon,
} from 'lucide-react'
import {
  activate,
  activeRun,
  basename,
  canLeave,
  closeTab,
  closeWorkspace,
  createWorkspace,
  currentTab,
  fail,
  get,
  goToLine,
  layout,
  navigate,
  newFile,
  newTask,
  openFile,
  openTerminal,
  openWorkspace,
  reopenTab,
  sample,
  saveTab,
  saveAll,
  sendSelection,
  set,
  setEnvironment,
  settings,
  showSide,
  toggleAssistant,
  toggleSplit,
  trust,
  useApp,
  type Palette,
} from '../lib/store'
import { call, windowControl } from '../lib/bridge'
import { languageName } from '../lib/languages'
import { definition, lsp } from '../lib/protocol'
import type { Page, SearchResult, Side } from '../lib/types'
import { Dialog, IconButton, Select } from './common'
import { ApprovalQueue } from './Sessions'

interface Command {
  label: string
  shortcut?: string
  run: () => unknown
  global?: boolean
  detail?: string
}
export const toggleTerminal = () => {
  const { showBottom, bottom } = get().layout
  if (showBottom && bottom === 'terminal' && get().page === 'editor') {
    layout({ showBottom: false })
    return
  }
  return openTerminal()
}
function palette(kind: Palette = 'commands') {
  set({ palette: kind })
}
const commands: Command[] = [
  { label: 'Abrir pasta', shortcut: 'Ctrl O', run: () => openWorkspace(), global: true },
  { label: 'Abrir várias pastas', run: () => openWorkspace(undefined, true), global: true },
  { label: 'Criar projeto', run: createWorkspace, global: true },
  { label: 'Adicionar pasta ao workspace', run: () => openWorkspace(undefined, true, true) },
  { label: 'Abrir projeto de exemplo', run: sample, global: true },
  { label: 'Trocar workspace', run: () => palette('workspace'), global: true },
  { label: 'Novo arquivo', shortcut: 'Ctrl N', run: () => newFile() },
  { label: 'Salvar arquivo', shortcut: 'Ctrl S', run: () => saveTab() },
  { label: 'Salvar todos os arquivos', shortcut: 'Ctrl Shift S', run: saveAll },
  { label: 'Reabrir aba fechada', shortcut: 'Ctrl Shift T', run: reopenTab },
  { label: 'Ir para linha', shortcut: 'Ctrl G', run: goToLine },
  { label: 'Enviar seleção ao agente', shortcut: 'Ctrl I', run: sendSelection },
  { label: 'Alternar painel do agente', shortcut: 'Ctrl Alt L', run: toggleAssistant },
  { label: 'Fechar aba', shortcut: 'Ctrl W', run: () => closeTab(currentTab()?.id || '') },
  { label: 'Buscar arquivo', shortcut: 'Ctrl P', run: () => palette('files') },
  { label: 'Buscar no workspace', shortcut: 'Ctrl Shift F', run: () => showSide('search', false) },
  {
    label: 'Alternar barra lateral',
    shortcut: 'Ctrl B',
    run: () => layout({ showSide: !get().layout.showSide }),
  },
  { label: 'Dividir editor', shortcut: 'Ctrl \\', run: toggleSplit },
  { label: 'Alternar quebra de linha', shortcut: 'Alt Z', run: () => layout({ wrap: !get().layout.wrap }) },
  { label: 'Alternar terminal', shortcut: 'Ctrl `', run: toggleTerminal },
  { label: 'Novo terminal', shortcut: 'Ctrl Shift `', run: () => openTerminal(true) },
  { label: 'Git e histórico', shortcut: 'Ctrl Shift G', run: () => showSide('git', false) },
  { label: 'Símbolos do arquivo', shortcut: 'Ctrl Shift O', run: () => palette('symbols') },
  { label: 'Ir para definição', shortcut: 'F12', run: definition },
  { label: 'Depuração', run: () => showSide('debug', false) },
  {
    label: 'Nova tarefa',
    shortcut: 'Ctrl L',
    run: () => {
      navigate('editor')
      newTask()
    },
  },
  { label: 'Agentes e perfis', run: () => navigate('agents') },
  { label: 'Execuções', run: () => navigate('runs') },
  { label: 'Revisão', run: () => navigate('review') },
  { label: 'Fluxos', run: () => navigate('flows') },
  { label: 'Laboratório de IA', run: () => navigate('lab') },
  { label: 'Configurações', shortcut: 'Ctrl ,', run: () => settings() },
  { label: 'Fechar workspace', run: closeWorkspace },
  { label: 'Atalhos de teclado', shortcut: 'Ctrl /', run: () => palette('shortcuts'), global: true },
]
function execute(c: Command) {
  set({ palette: undefined })
  try {
    void Promise.resolve(c.run()).catch(fail)
  } catch (e) {
    fail(e)
  }
}
export function shortcuts(e: KeyboardEvent) {
  if (e.isComposing || e.defaultPrevented || document.querySelector('dialog[open]')) return
  const ctrl = e.ctrlKey || e.metaKey
  const key = e.key.length === 1 ? e.key.toUpperCase() : e.key
  const terminal = e.target instanceof Element && e.target.closest('.xterm')
  if (terminal && !['`', '~'].includes(e.key)) return
  if ((ctrl && key === 'K') || (ctrl && e.shiftKey && key === 'P')) {
    e.preventDefault()
    palette()
    return
  }
  if (ctrl && key === 'Tab' && get().tabs.length) {
    e.preventDefault()
    const tabs = get().tabs
    const tab =
      tabs[
        (tabs.findIndex((t) => t.id === currentTab()?.id) + (e.shiftKey ? -1 : 1) + tabs.length) %
          tabs.length
      ]
    void openFile(tab)
    return
  }
  const combo =
    (ctrl ? 'Ctrl ' : '') +
    (e.altKey ? 'Alt ' : '') +
    (e.shiftKey ? 'Shift ' : '') +
    (e.code === 'Backquote' ? '`' : key)
  const item = commands.find((c) => c.shortcut === combo && (c.global || get().workspace))
  if (item) {
    e.preventDefault()
    execute(item)
  }
}
export function PaletteView({ kind }: { kind: Palette }) {
  const [query, change] = useState('')
  const [index, select] = useState(0)
  const [entries, load] = useState<Command[]>([])
  const [waiting, busy] = useState(false)
  const current = useRef<HTMLButtonElement>(null)
  const ws = useApp((s) => s.workspace)
  const boot = useApp((s) => s.boot)
  const title = {
    commands: 'Paleta de comandos',
    files: 'Abrir arquivo',
    folders: 'Pastas do workspace',
    workspace: 'Abrir workspace',
    shortcuts: 'Atalhos de teclado',
    symbols: 'Símbolos do arquivo',
  }[kind]
  useEffect(() => {
    if (kind !== 'files' && kind !== 'symbols') return
    let active = true
    busy(true)
    const timer = setTimeout(async () => {
      try {
        const root = currentTab()?.root ?? 0
        const rows =
          kind === 'files'
            ? (
                await call<{ results: SearchResult[] }>('search', {
                  workspace: ws?.id,
                  query,
                  names: true,
                  limit: 200,
                })
              ).results
            : (await lsp<(SearchResult & { name: string })[]>('symbols')).filter((r) =>
                r.name.toLowerCase().includes(query.toLowerCase()),
              )
        if (!active) return
        load(
          rows.map((r) => ({
            label: 'name' in r ? String(r.name) : basename(r.path),
            detail: r.path,
            run: () => openFile({ root: r.root ?? root, path: r.path }, r.line, r.column),
          })),
        )
      } catch (e) {
        if (active) {
          fail(e)
          set({ palette: undefined })
        }
      } finally {
        if (active) busy(false)
      }
    }, 90)
    return () => {
      active = false
      clearTimeout(timer)
    }
  }, [kind, query, ws?.id])
  let options: Command[] = commands.filter((c) => c.global || ws)
  if (kind === 'shortcuts')
    options = [
      { label: 'Paleta de comandos', shortcut: 'Ctrl K', run: () => palette() },
      ...commands.filter((c) => c.shortcut),
    ]
  if (kind === 'workspace')
    options = [
      commands[0],
      commands[1],
      commands[2],
      commands[4],
      ...(boot?.recent || []).map((w) => ({
        label: w.name,
        detail: w.roots.join(' · '),
        run: async () => {
          if (await canLeave()) await activate(w.id)
        },
      })),
    ]
  if (kind === 'files' || kind === 'symbols') options = entries
  else options = options.filter((c) => c.label.toLocaleLowerCase().includes(query.toLocaleLowerCase()))
  useEffect(() => {
    current.current?.scrollIntoView({ block: 'nearest' })
  }, [index])
  const down = (e: ReactKey) => {
    if (!options.length) return
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault()
      select((index + options.length + (e.key === 'ArrowDown' ? 1 : -1)) % options.length)
    }
    if (e.key === 'Enter') execute(options[index] || options[0])
  }
  return (
    <Dialog title={title} onClose={() => set({ palette: undefined })}>
      <div className="palette" onKeyDown={down}>
        <div className="palette-search">
          <Search size={16} />
          <input
            autoFocus
            placeholder={kind === 'files' ? 'Nome ou caminho…' : 'Digite para buscar…'}
            value={query}
            onChange={(e) => {
              change(e.target.value)
              select(0)
            }}
          />
          <kbd>Esc</kbd>
        </div>
        <div className="palette-list scroll">
          {options.map((c, i) => (
            <button
              key={i}
              ref={i === index ? current : null}
              className={i === index ? 'current' : ''}
              onClick={() => execute(c)}
            >
              <span>
                {c.label}
                {c.detail && <small>{c.detail}</small>}
              </span>
              {c.shortcut && <kbd>{c.shortcut}</kbd>}
            </button>
          ))}
          {!options.length && <small>{waiting ? 'Buscando…' : 'Nenhum resultado'}</small>}
        </div>
      </div>
    </Dialog>
  )
}

type NavItem = { id: Page | Side; label: string; icon: LucideIcon }
const sides: NavItem[] = [
  { id: 'files', label: 'Explorador', icon: Files },
  { id: 'search', label: 'Buscar (Ctrl Shift F)', icon: Search },
  { id: 'git', label: 'Git', icon: GitBranch },
  { id: 'debug', label: 'Depurar', icon: Bug },
]
const pages: NavItem[] = [
  { id: 'agents', label: 'Agentes', icon: Bot },
  { id: 'runs', label: 'Execuções', icon: ClipboardList },
  { id: 'review', label: 'Revisão', icon: FileDiff },
  { id: 'flows', label: 'Fluxos', icon: Workflow },
  { id: 'lab', label: 'Laboratório de IA', icon: FlaskConical },
]
export function Rail() {
  const page = useApp((s) => s.page)
  const side = useApp((s) => s.layout.side)
  const open = useApp((s) => s.layout.showSide)
  const count = useApp((s) => s.runs.filter(activeRun).length)
  return (
    <nav className="rail" aria-label="Áreas">
      {sides.map((item) => (
        <IconButton
          key={item.id}
          icon={item.icon}
          size={20}
          title={item.label}
          className={page === 'editor' && open && item.id === side ? 'selected' : ''}
          onClick={() => showSide(item.id as Side)}
        />
      ))}
      <hr />
      {pages.map((item) => (
        <div key={item.id}>
          <IconButton
            icon={item.icon}
            size={20}
            title={item.label}
            className={page === item.id ? 'selected' : ''}
            onClick={() => navigate(item.id as Page)}
          />
          {item.id === 'runs' && count > 0 && <em>{count}</em>}
        </div>
      ))}
      <div className="grow" />
      <IconButton
        title="Atalhos de teclado"
        size={19}
        icon={Keyboard}
        onClick={() => palette('shortcuts')}
      />
      <IconButton
        title="Configurações"
        size={20}
        icon={Settings2}
        className={page === 'settings' ? 'selected' : ''}
        onClick={() => settings()}
      />
    </nav>
  )
}
export function Header({ drafts }: { drafts?: React.ReactNode }) {
  const ws = useApp((s) => s.workspace)
  const opts = useApp((s) => s.layout)
  const page = useApp((s) => s.page)
  return (
    <header className="titlebar" data-tauri-drag-region>
      <div className="title-left">
        <button title="ADE" className="brand" onClick={() => navigate('editor')}>
          <span className="tiny-mark" />
          ADE
        </button>
        <span className="divider" />
        <button className="workspace-switch" onClick={() => palette('workspace')} title="Abrir workspace">
          <FolderOpen size={15} />
          <span>{ws?.name || 'Abrir projeto'}</span>
          <ChevronDown size={13} />
        </button>
      </div>
      <button className="command-toggle" onClick={() => palette()}>
        <Search size={14} />
        Buscar comandos…<kbd>Ctrl K</kbd>
      </button>
      <div className="title-right">
        {ws && (
          <>
            {drafts}
            <IconButton
              title="Barra lateral (Ctrl B)"
              icon={PanelLeft}
              className={opts.showSide && page === 'editor' ? 'on' : ''}
              onClick={() => {
                navigate('editor')
                layout({ showSide: !opts.showSide || page !== 'editor' })
              }}
            />
            <IconButton
              title="Painel inferior"
              icon={PanelBottom}
              className={opts.showBottom && page === 'editor' ? 'on' : ''}
              onClick={() => {
                navigate('editor')
                layout({ showBottom: !opts.showBottom || page !== 'editor' })
              }}
            />
            <IconButton
              title="Painel do agente"
              icon={PanelRight}
              className={
                opts.assistant && page === 'editor' && (!opts.showSide || innerWidth > 1000) ? 'on' : ''
              }
              onClick={toggleAssistant}
            />
            <span className="divider" />
          </>
        )}
        <IconButton title="Minimizar" icon={Minus} onClick={() => windowControl('minimize')} />
        <IconButton
          title="Maximizar ou restaurar"
          icon={Square}
          size={12}
          onClick={() => windowControl('toggleMaximize')}
        />
        <IconButton
          title="Fechar janela"
          className="close"
          icon={X}
          onClick={() => windowControl('close')}
        />
      </div>
    </header>
  )
}
export function StatusBar() {
  const ws = useApp((s) => s.workspace)
  const config = useApp((s) => s.config)
  const environment = useApp((s) => s.layout.environment)
  const git = useApp((s) => s.git)
  const cursor = useApp((s) => s.cursor)
  const active = useApp((s) => s.layout[s.focused])
  const name = useApp((s) => s.tabs.find((t) => t.id === active)?.path)
  const boot = useApp((s) => s.boot)
  const count = useApp((s) => s.runs.filter(activeRun).length)
  return (
    <footer className="statusbar">
      {ws && config ? (
        <>
          <Select
            label="Ambiente de execução"
            value={environment}
            options={config.environments.filter((env) => !env.disabled)}
            onChange={setEnvironment}
          />
          {git?.git && (
            <button onClick={() => showSide('git', false)}>
              <GitFork size={13} />
              {git.branch} {git.files.length ? '· ' + git.files.length : ''}
            </button>
          )}
          <button onClick={() => void openTerminal().catch(fail)} title="Abrir terminal">
            <SquareTerminal size={14} />
            Terminal
          </button>
          <button
            title="Permissões do workspace"
            onClick={() => (ws.trusted ? settings() : void trust().catch(fail))}
          >
            {ws.trusted ? <ShieldCheck size={13} /> : <Shield size={13} />}
            {ws.trusted ? 'Confiável' : 'Modo restrito'}
          </button>
          <div className="grow" />
          <ApprovalQueue />
          {!!count && (
            <button onClick={() => navigate('runs')}>
              <i className="pulse" />
              {count} em execução
            </button>
          )}
          {name && (
            <>
              <span>
                Ln {cursor.line}, Col {cursor.column}
              </span>
              <span>UTF-8</span>
              <button onClick={() => palette('symbols')}>
                <Braces size={13} />
                {languageName(name)}
              </button>
            </>
          )}
        </>
      ) : (
        <>
          <span>
            <CodeXml size={14} /> ADE {boot?.version}
          </span>
          <div className="grow" />
          <button onClick={() => palette('shortcuts')}>
            <Keyboard size={14} /> Atalhos
          </button>
        </>
      )}
      <button title="Configuração de atalhos" onClick={() => palette()}>
        <Columns2 size={13} />
      </button>
    </footer>
  )
}
