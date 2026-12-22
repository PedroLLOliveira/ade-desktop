import { lazy, Suspense, useEffect, useId, useRef, useState, type KeyboardEvent as ReactKey } from 'react'
import {
  Bot,
  ArrowLeft,
  ArrowRight,
  Bell,
  History,
  Pencil,
  Braces,
  Bug,
  ChevronDown,
  ClipboardList,
  Download,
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
  goBack,
  goForward,
  interfaceZoom,
  closeReviewTab,
  openHistoryEntry,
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
import { definition, lsp, restartLanguageServer } from '../lib/protocol'
import { binding, composingText, keyChord, shortcutError } from '../lib/shortcuts'
import { visibleAuxiliary } from '../lib/drafts'
import type { Page, SearchResult, Side } from '../lib/types'
import { Button, Dialog, IconButton, Select } from './common'
import { ApprovalQueue } from './Sessions'
import { openSetting } from '../lib/settingsActions'
import { matchesText, settingOptions } from '../lib/settingsCatalog'

interface Command {
  label: string
  shortcut?: string
  run: () => unknown
  global?: boolean
  detail?: string
  keywords?: string
}
export const toggleTerminal = () => {
  const {
    layout: { showBottom, bottom },
    page,
    maximized,
  } = get()
  if (
    showBottom &&
    bottom === 'terminal' &&
    (page === 'editor' || page === 'review') &&
    (!maximized || maximized === 'bottom')
  ) {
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
  {
    label: 'Fechar aba',
    shortcut: 'Ctrl W',
    run: () => (get().page === 'review' ? closeReviewTab() : closeTab(currentTab()?.id || '')),
  },
  { label: 'Buscar arquivo', shortcut: 'Ctrl P', run: () => palette('files') },
  { label: 'Buscar no workspace', shortcut: 'Ctrl Shift F', run: () => showSide('search', false) },
  {
    label: 'Alternar barra lateral',
    shortcut: 'Ctrl B',
    run: () => showSide(get().layout.side),
  },
  { label: 'Dividir editor', shortcut: 'Ctrl \\', run: toggleSplit },
  { label: 'Alternar quebra de linha', shortcut: 'Alt Z', run: () => layout({ wrap: !get().layout.wrap }) },
  { label: 'Alternar terminal', shortcut: 'Ctrl `', run: toggleTerminal },
  { label: 'Novo terminal', shortcut: 'Ctrl Shift `', run: () => openTerminal(true) },
  { label: 'Git e histórico', shortcut: 'Ctrl Shift G', run: () => showSide('git', false) },
  { label: 'Símbolos do arquivo', shortcut: 'Ctrl Shift O', run: () => palette('symbols') },
  { label: 'Reiniciar servidor de linguagem', run: restartLanguageServer },
  { label: 'Ir para definição', shortcut: 'F12', run: definition },
  { label: 'Depuração', run: () => showSide('debug', false) },
  {
    label: 'Nova tarefa',
    shortcut: 'Ctrl L',
    run: () => newTask({}, { navigateTo: 'editor' }),
  },
  { label: 'Agentes e perfis', run: () => navigate('agents') },
  { label: 'Execuções', run: () => navigate('runs') },
  { label: 'Revisão', run: () => navigate('review') },
  { label: 'Fluxos', run: () => navigate('flows') },
  { label: 'Laboratório de IA', run: () => navigate('lab') },
  { label: 'Configurações', shortcut: 'Ctrl ,', run: () => settings() },
  { label: 'Fechar workspace', run: closeWorkspace },
  { label: 'Atalhos de teclado', shortcut: 'Ctrl /', run: () => palette('shortcuts'), global: true },
  { label: 'Paleta de comandos', shortcut: 'Ctrl K', run: () => palette(), global: true },
  { label: 'Voltar', shortcut: 'Alt ArrowLeft', run: goBack },
  { label: 'Avançar', shortcut: 'Alt ArrowRight', run: goForward },
  { label: 'Voltar ao editor', run: () => navigate('editor') },
  { label: 'Histórico de navegação e arquivos recentes', run: () => palette('history') },
  { label: 'Notificações', run: () => palette('notifications') },
  { label: 'Aumentar zoom da interface', shortcut: 'Ctrl =', run: () => changeZoom(0.1) },
  { label: 'Diminuir zoom da interface', shortcut: 'Ctrl -', run: () => changeZoom(-0.1) },
  { label: 'Restaurar zoom da interface', shortcut: 'Ctrl 0', run: () => layout({ zoom: 1 }) },
  ...settingOptions.map((option) => ({
    label: option.label,
    detail: 'Configurações · ' + option.category,
    keywords: [option.purpose, ...option.keywords].join(' '),
    run: () => openSetting(option),
  })),
]
function execute(c: Command) {
  set({ palette: undefined })
  try {
    void Promise.resolve(c.run()).catch(fail)
  } catch (e) {
    fail(e)
  }
}
function changeZoom(delta: number) {
  layout({ zoom: interfaceZoom(Math.round(((get().layout.zoom || 1) + delta) * 10) / 10) })
}

export function shortcuts(e: KeyboardEvent) {
  if (composingText(e) || e.getModifierState('AltGraph')) {
    // CodeMirror also binds Ctrl+K (delete to line end). Let the IME handle
    // modifier chords without running the editor keymap or cancelling text input.
    if (
      (e.ctrlKey || e.metaKey || e.altKey) &&
      e.target instanceof Element &&
      e.target.closest('.cm-content')
    )
      e.stopPropagation()
    return
  }
  if (!e.ctrlKey && !e.metaKey && !e.altKey && e.key.length === 1) return
  if (e.defaultPrevented || document.querySelector('dialog[open]')) return
  const s = get()
  if (
    e.key === 'Escape' &&
    e.target instanceof HTMLInputElement &&
    e.target.type === 'search' &&
    e.target.value
  )
    return
  if (e.key === 'Escape' && (s.maximized || s.page === 'settings')) {
    e.preventDefault()
    e.stopPropagation()
    if (s.maximized) set({ maximized: undefined })
    else if (s.navBack.length) goBack()
    else navigate('editor')
    return
  }
  const chord = keyChord(e)
  const editorSearch = e.target instanceof Element && e.target.closest('.cm-search')
  if (editorSearch && chord === 'Ctrl G') return
  const terminal = e.target instanceof Element && e.target.closest('.xterm')
  if (terminal && ![binding('Ctrl `', s.layout), binding('Ctrl Shift `', s.layout)].includes(chord)) return
  if (chord === 'Ctrl Shift P') {
    e.preventDefault()
    e.stopPropagation()
    palette()
    return
  }
  if ((chord === 'Ctrl Tab' || chord === 'Ctrl Shift Tab') && (s.tabs.length || s.layout.reviewOpen)) {
    e.preventDefault()
    e.stopPropagation()
    const tabs = s.layout.reviewOpen ? [...s.tabs, undefined] : s.tabs
    const current =
      s.page === 'review' && s.layout.reviewOpen
        ? tabs.length - 1
        : tabs.findIndex((t) => t?.id === currentTab()?.id)
    const index =
      current < 0
        ? e.shiftKey
          ? tabs.length - 1
          : 0
        : (current + (e.shiftKey ? -1 : 1) + tabs.length) % tabs.length
    const tab = tabs[index]
    if (tab) void openFile(tab)
    else navigate('review')
    return
  }
  const item = commands.find(
    (c) => c.shortcut && binding(c.shortcut, s.layout) === chord && (c.global || s.workspace),
  )
  if (item) {
    e.preventDefault()
    e.stopPropagation()
    execute(item)
  }
}

const pageLabels: Record<Page, string> = {
  editor: 'Editor',
  review: 'Revisão',
  runs: 'Execuções',
  flows: 'Fluxos',
  agents: 'Agentes e perfis',
  settings: 'Configurações',
  lab: 'Laboratório de IA',
}

function ShortcutOptions() {
  const options = useApp((s) => s.layout)
  const workspace = useApp((s) => s.workspace)
  const [editing, edit] = useState<string>()
  const [error, showError] = useState('')
  const save = (value?: string) => {
    if (!editing || !workspace) return
    const chord = value || editing
    const used = commands.flatMap((c) =>
      c.shortcut && c.shortcut !== editing ? [binding(c.shortcut, options)] : [],
    )
    const conflict = shortcutError(chord, used)
    if (conflict) {
      showError(conflict)
      return
    }
    const shortcuts = { ...options.shortcuts }
    if (!value) delete shortcuts[editing]
    else shortcuts[editing] = value
    layout({ shortcuts })
    edit(undefined)
    showError('')
  }
  return (
    <Dialog title="Atalhos de teclado" wide onClose={() => set({ palette: undefined })}>
      {editing && (
        <div className="stack shortcut-edit">
          <label className="field">
            <span>Novo atalho para {commands.find((item) => item.shortcut === editing)?.label}</span>
            <input
              ref={(input) => input?.focus()}
              readOnly
              placeholder="Pressione a combinação"
              onKeyDown={(event) => {
                if (composingText(event.nativeEvent) || event.getModifierState('AltGraph')) return
                if (event.key === 'Escape') {
                  event.preventDefault()
                  edit(undefined)
                  showError('')
                } else if (
                  event.key !== 'Tab' &&
                  !['Control', 'Shift', 'Alt', 'Meta'].includes(event.key)
                ) {
                  event.preventDefault()
                  save(keyChord(event.nativeEvent))
                }
              }}
            />
          </label>
          {error && (
            <p className="error-block" role="alert">
              {error}
            </p>
          )}
          <div className="row">
            <Button
              onClick={() => {
                edit(undefined)
                showError('')
              }}
            >
              Cancelar alteração
            </Button>
            <Button onClick={() => save()}>Restaurar padrão</Button>
          </div>
        </div>
      )}
      {!workspace && <p>Abra um projeto para personalizar os atalhos.</p>}
      <ul className="task-list">
        {commands
          .filter((item) => item.shortcut)
          .map((item) => (
            <li className="row" key={item.shortcut}>
              <span>{item.label}</span>
              <div className="grow" />
              <kbd>{binding(item.shortcut!, options)}</kbd>
              {workspace && (
                <IconButton
                  icon={Pencil}
                  title={`Editar atalho de ${item.label}`}
                  onClick={() => {
                    edit(item.shortcut)
                    showError('')
                  }}
                />
              )}
            </li>
          ))}
      </ul>
    </Dialog>
  )
}

function Notifications() {
  const rows = useApp((s) => s.notifications)
  return (
    <Dialog
      title="Notificações"
      onClose={() => set({ palette: undefined })}
      actions={
        <Button disabled={!rows.length} onClick={() => set({ notifications: [] })}>
          Limpar notificações
        </Button>
      }
    >
      <ApprovalQueue />
      {rows.length ? (
        <ul className="task-list">
          {rows
            .slice()
            .reverse()
            .map((item) => (
              <li key={item.id} className={item.error ? 'error-block' : ''}>
                <small>{new Date(item.id).toLocaleTimeString('pt-BR')}</small> {item.text}
              </li>
            ))}
        </ul>
      ) : (
        <p>Nenhuma notificação recente neste projeto.</p>
      )}
    </Dialog>
  )
}

export function PaletteView({ kind }: { kind: Palette }) {
  if (kind === 'shortcuts') return <ShortcutOptions />
  if (kind === 'notifications') return <Notifications />
  return <SearchPalette kind={kind} />
}

function SearchPalette({ kind }: { kind: Palette }) {
  const [query, change] = useState('')
  const [index, select] = useState(0)
  const [entries, load] = useState<Command[]>([])
  const [waiting, busy] = useState(false)
  const current = useRef<HTMLButtonElement>(null)
  const resultsId = useId()
  const ws = useApp((s) => s.workspace)
  const boot = useApp((s) => s.boot)
  const workbench = useApp((s) => s.layout)
  const back = useApp((s) => s.navBack)
  const forward = useApp((s) => s.navForward)
  const title = {
    commands: 'Paleta de comandos',
    files: 'Abrir arquivo',
    folders: 'Pastas do workspace',
    workspace: 'Abrir workspace',
    shortcuts: 'Atalhos de teclado',
    symbols: 'Símbolos do arquivo',
    history: 'Histórico e arquivos recentes',
    notifications: 'Notificações',
  }[kind]
  useEffect(() => {
    const globalFiles = kind === 'commands' && !!ws && query.trim().length >= 2
    if (kind !== 'files' && kind !== 'symbols' && !globalFiles) {
      load([])
      busy(false)
      return
    }
    load([])
    let active = true
    busy(true)
    const timer = setTimeout(async () => {
      try {
        const root = currentTab()?.root ?? 0
        const rows =
          kind === 'files' || globalFiles
            ? (
                await call<{ results: SearchResult[] }>('search', {
                  workspace: ws?.id,
                  query,
                  names: true,
                  limit: globalFiles ? 20 : 200,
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
  if (kind === 'history') {
    options = [
      ...(workbench.recentFiles || []).map((file) => ({
        label: basename(file.path),
        detail: file.path,
        run: () => openFile(file),
      })),
      ...[...back.slice().reverse(), ...forward.slice().reverse()].map((entry) => ({
        label: pageLabels[entry.page],
        detail: entry.label || entry.section,
        run: () => openHistoryEntry(entry),
      })),
    ]
  }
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
  else {
    options = options.filter((c) => matchesText(`${c.label} ${c.detail || ''} ${c.keywords || ''}`, query))
    if (kind === 'commands') options = [...options, ...entries]
  }
  useEffect(() => {
    current.current?.scrollIntoView({ block: 'nearest' })
  }, [index])
  const down = (e: ReactKey) => {
    if (!options.length || composingText(e.nativeEvent)) return
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault()
      select((index + options.length + (e.key === 'ArrowDown' ? 1 : -1)) % options.length)
    }
    if (e.key === 'Enter') {
      e.preventDefault()
      execute(options[index] || options[0])
    }
  }
  return (
    <Dialog title={title} onClose={() => set({ palette: undefined })}>
      <div className="palette">
        <div className="palette-search">
          <Search size={16} aria-hidden="true" />
          <input
            data-dialog-focus
            aria-label={kind === 'files' ? 'Buscar por nome ou caminho' : 'Filtrar opções'}
            aria-controls={resultsId}
            onKeyDown={down}
            placeholder={kind === 'files' ? 'Nome ou caminho…' : 'Digite para buscar…'}
            value={query}
            onChange={(e) => {
              change(e.target.value)
              select(0)
            }}
          />
          <kbd>Esc</kbd>
        </div>
        <div id={resultsId} className="palette-list scroll" aria-busy={waiting || undefined}>
          {options.map((c, i) => (
            <button
              key={i}
              ref={i === index ? current : null}
              className={i === index ? 'current' : ''}
              aria-current={i === index ? 'true' : undefined}
              onClick={() => execute(c)}
            >
              <span>
                {c.label}
                {c.detail && <small>{c.detail}</small>}
              </span>
              {c.shortcut && <kbd>{binding(c.shortcut, workbench)}</kbd>}
            </button>
          ))}
          {!options.length && <small role="status">{waiting ? 'Buscando…' : 'Nenhum resultado'}</small>}
        </div>
        <span className="sr-only" role="status">
          {options[index]?.label || ''}
        </span>
      </div>
    </Dialog>
  )
}

type NavItem = { id: Page | Side; label: string; icon: LucideIcon }
const sides: NavItem[] = [
  { id: 'files', label: 'Explorador', icon: Files },
  { id: 'search', label: 'Buscar no projeto', icon: Search },
  { id: 'git', label: 'Git', icon: GitBranch },
  { id: 'debug', label: 'Depurar', icon: Bug },
]
const pages: NavItem[] = [
  { id: 'agents', label: 'Agentes', icon: Bot },
  { id: 'runs', label: 'Execuções', icon: ClipboardList },
  { id: 'flows', label: 'Fluxos', icon: Workflow },
  { id: 'review', label: 'Revisão', icon: FileDiff },
  { id: 'lab', label: 'Laboratório de IA', icon: FlaskConical },
]
export function Rail() {
  const page = useApp((s) => s.page)
  const side = useApp((s) => s.layout.side)
  const open = useApp((s) => s.layout.showSide)
  const count = useApp((s) => s.runs.filter(activeRun).length)
  const noticeCount = useApp((s) => s.notifications.length)
  return (
    <nav className="rail" aria-label="Áreas">
      {sides.map((item) => (
        <IconButton
          key={item.id}
          icon={item.icon}
          size={20}
          title={item.label}
          aria-pressed={page === 'editor' && open && item.id === side}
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
            aria-current={page === item.id ? 'page' : undefined}
            className={page === item.id ? 'selected' : ''}
            onClick={() => navigate(item.id as Page)}
          />
          {item.id === 'runs' && count > 0 && <em>{count}</em>}
        </div>
      ))}
      <div className="grow" />
      <div>
        <IconButton title="Notificações" icon={Bell} onClick={() => palette('notifications')} />
        {noticeCount > 0 && <em>{noticeCount}</em>}
      </div>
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
        aria-current={page === 'settings' ? 'page' : undefined}
        className={page === 'settings' ? 'selected' : ''}
        onClick={() => settings()}
      />
    </nav>
  )
}
export function Header({ width, drafts }: { width: number; drafts?: React.ReactNode }) {
  const ws = useApp((s) => s.workspace)
  const opts = useApp((s) => s.layout)
  const page = useApp((s) => s.page)
  const back = useApp((s) => s.navBack.length > 0)
  const forward = useApp((s) => s.navForward.length > 0)
  const maximized = useApp((s) => s.maximized)
  const dock = page === 'editor' || page === 'review'
  const visible = visibleAuxiliary(opts, width)
  return (
    <header className="titlebar" data-tauri-drag-region>
      <div className="title-left">
        <button title="ADE" className="brand" onClick={() => navigate('editor')}>
          <span className="tiny-mark" />
          ADE
        </button>
        {ws && (
          <div className="row navigation-history">
            <IconButton title="Voltar" icon={ArrowLeft} disabled={!back} onClick={goBack} />
            <IconButton title="Avançar" icon={ArrowRight} disabled={!forward} onClick={goForward} />
            <IconButton
              title="Histórico e arquivos recentes"
              icon={History}
              onClick={() => palette('history')}
            />
          </div>
        )}
        <span className="divider" />
        <button className="workspace-switch" onClick={() => palette('workspace')} title="Abrir workspace">
          <FolderOpen size={15} />
          <span>{ws?.name || 'Abrir projeto'}</span>
          <ChevronDown size={13} />
        </button>
      </div>
      <button className="command-toggle" aria-label="Buscar arquivos e comandos" onClick={() => palette()}>
        <Search size={14} aria-hidden="true" />
        <span>Buscar arquivos e comandos…</span>
        <kbd aria-hidden="true">{binding('Ctrl K', opts)}</kbd>
      </button>
      <div className="title-right">
        {ws && (
          <>
            {drafts}
            <IconButton
              title="Barra lateral"
              icon={PanelLeft}
              className={visible.sidebar && dock && (!maximized || maximized === 'sidebar') ? 'on' : ''}
              onClick={() => showSide(opts.side)}
            />
            <IconButton
              title="Painel inferior"
              icon={PanelBottom}
              className={opts.showBottom && dock && (!maximized || maximized === 'bottom') ? 'on' : ''}
              onClick={() => {
                const shown = dock && opts.showBottom && (!maximized || maximized === 'bottom')
                if (!dock) navigate('editor')
                set({ maximized: undefined })
                layout({ showBottom: !shown })
              }}
            />
            <IconButton
              title="Painel do agente"
              icon={PanelRight}
              className={visible.assistant && dock && (!maximized || maximized === 'assistant') ? 'on' : ''}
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
function CursorPosition() {
  const cursor = useApp((s) => s.cursor)
  return (
    <span>
      Ln {cursor.line}, Col {cursor.column}
    </span>
  )
}

const Updates = lazy(() => import('./Updates'))

export function StatusBar() {
  const [updates, openUpdates] = useState(false)
  const page = useApp((s) => s.page)
  const zoom = useApp((s) => interfaceZoom(s.layout.zoom))
  const ws = useApp((s) => s.workspace)
  const config = useApp((s) => s.config)
  const environment = useApp((s) => s.layout.environment)
  const git = useApp((s) => s.git)
  const active = useApp((s) => s.layout[s.focused])
  const name = useApp((s) => s.tabs.find((t) => t.id === active)?.path)
  const boot = useApp((s) => s.boot)
  const count = useApp((s) => s.runs.filter(activeRun).length)
  return (
    <>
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
            {name && page === 'editor' && (
              <>
                <CursorPosition />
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
            <button title="Versão e atualizações" onClick={() => openUpdates(true)}>
              <Download size={14} /> ADE {boot?.version}
            </button>
            <div className="grow" />
            <button onClick={() => palette('shortcuts')}>
              <Keyboard size={14} /> Atalhos
            </button>
          </>
        )}
        {ws && (
          <button title="Restaurar zoom da interface" onClick={() => layout({ zoom: 1 })}>
            <span role="status">{Math.round(zoom * 100)}%</span>
          </button>
        )}
        {ws && (
          <button
            title="Versão e atualizações"
            aria-label="Versão e atualizações"
            onClick={() => openUpdates(true)}
          >
            <Download size={14} />
          </button>
        )}
        <button title="Configuração de atalhos" onClick={() => palette('shortcuts')}>
          <Columns2 size={13} />
        </button>
      </footer>
      {updates && boot && (
        <Suspense fallback={null}>
          <Updates version={boot.version} close={() => openUpdates(false)} />
        </Suspense>
      )}
    </>
  )
}
