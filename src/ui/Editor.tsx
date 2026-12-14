import { useEffect, useRef, useState, type CSSProperties } from 'react'
import {
  EditorView,
  lineNumbers,
  drawSelection,
  highlightActiveLine,
  highlightActiveLineGutter,
  keymap,
  highlightSpecialChars,
  rectangularSelection,
  dropCursor,
} from '@codemirror/view'
import { EditorState, Compartment, Annotation } from '@codemirror/state'
import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands'
import {
  autocompletion,
  completionKeymap,
  closeBrackets,
  closeBracketsKeymap,
} from '@codemirror/autocomplete'
import {
  bracketMatching,
  foldGutter,
  indentOnInput,
  foldKeymap,
  HighlightStyle,
  syntaxHighlighting,
} from '@codemirror/language'
import { highlightSelectionMatches, searchKeymap } from '@codemirror/search'
import { lintKeymap } from '@codemirror/lint'
import { tags as t } from '@lezer/highlight'
import {
  ChevronRight,
  Columns2,
  Ellipsis,
  FilePlus2,
  PanelRightClose,
  Save,
  Sparkles,
  SplitSquareHorizontal,
  X,
} from 'lucide-react'
import { language } from '../lib/languages'
import { excerptFrom } from '../lib/excerpts'
import { languageServer, lsp } from '../lib/protocol'
import {
  basename,
  closeTab,
  editTab,
  fail,
  get,
  layout,
  newFile,
  newTask,
  navigate,
  sendSelection,
  goToLine,
  openFile,
  saveTab,
  set,
  toggleSplit,
  useApp,
} from '../lib/store'
import { Button, FileIcon, IconButton } from './common'
import { reconnectFile } from './Remote'
import { EditorHome } from './Welcome'
import type { Tab } from '../lib/types'

const highlight = HighlightStyle.define([
  { tag: [t.keyword, t.controlKeyword, t.modifier, t.operatorKeyword], color: '#c3a0f4' },
  { tag: [t.variableName, t.propertyName, t.definition(t.propertyName)], color: '#d3dce5' },
  { tag: [t.function(t.variableName), t.function(t.propertyName), t.labelName], color: '#80c6ff' },
  { tag: [t.number, t.bool, t.null, t.atom, t.constant(t.variableName)], color: '#eeb483' },
  { tag: [t.typeName, t.className, t.namespace, t.tagName], color: '#efc878' },
  { tag: [t.string, t.regexp, t.special(t.string), t.attributeValue], color: '#90d4aa' },
  { tag: [t.comment, t.lineComment, t.blockComment], color: '#818c99', fontStyle: 'italic' },
  { tag: [t.heading, t.strong], color: '#6fdfc0', fontWeight: '600' },
  { tag: [t.link, t.url, t.attributeName], color: '#86bbff' },
  { tag: [t.operator, t.bracket, t.punctuation], color: '#9dafc2' },
  { tag: t.invalid, color: '#ff8795' },
])
const theme = EditorView.theme(
  {
    '&': { height: '100%', color: '#d9dfe6', backgroundColor: 'var(--code)', fontSize: 'var(--size)' },
    '&.cm-focused': { outline: '0' },
    '.cm-scroller': { fontFamily: 'var(--mono)', lineHeight: '1.66', fontVariantLigatures: 'none' },
    '.cm-content': { padding: '12px 0', caretColor: 'var(--mint)' },
    '.cm-line': { padding: '0 18px 0 6px' },
    '.cm-gutters': { background: 'var(--code)', border: 'none', padding: '0 4px 0 0', color: '#697482' },
    '.cm-lineNumbers .cm-gutterElement': { minWidth: '3.2em', padding: '0 8px' },
    '.cm-activeLine': { backgroundColor: '#ffffff08' },
    '.cm-activeLineGutter': { color: '#bccbd6', background: 'transparent' },
    '&.cm-focused .cm-cursor': { borderLeftColor: 'var(--mint)', borderLeftWidth: '2px' },
    '&.cm-focused .cm-selectionBackground,.cm-selectionBackground': { backgroundColor: '#304957' },
    '.cm-matchingBracket': { outline: '1px solid #558778', backgroundColor: '#52c8aa28' },
    '.cm-selectionMatch': { background: '#436b6740' },
    '.cm-panels,.cm-tooltip': {
      background: 'var(--surface)',
      color: 'var(--text)',
      border: '1px solid var(--line)',
    },
    '.cm-search': { font: '12px var(--sans)', padding: '8px' },
    '.cm-search input,.cm-search button': {
      font: '12px var(--sans)',
      background: 'var(--bg)',
      color: 'var(--text)',
      border: '1px solid var(--line)',
      borderRadius: '4px',
    },
    '.cm-search input': { width: 'auto' },
    '.cm-tooltip-autocomplete ul li[aria-selected]': { background: '#294a47' },
    '.cm-foldGutter': { color: 'var(--faint)' },
  },
  { dark: true },
)
const external = Annotation.define<boolean>()
const langComp = new Compartment(),
  wrapComp = new Compartment()
const serverComp = new Compartment()
const cache = new Map<string, { state: EditorState; scroll: number }>()
function makeState(tab: Tab) {
  return EditorState.create({
    doc: tab.content,
    extensions: [
      lineNumbers(),
      highlightActiveLineGutter(),
      highlightSpecialChars(),
      history(),
      foldGutter(),
      drawSelection(),
      dropCursor(),
      EditorState.allowMultipleSelections.of(true),
      EditorState.tabSize.of(2),
      indentOnInput(),
      bracketMatching(),
      closeBrackets(),
      autocompletion(),
      rectangularSelection(),
      highlightActiveLine(),
      highlightSelectionMatches(),
      syntaxHighlighting(highlight),
      theme,
      langComp.of([]),
      wrapComp.of([]),
      serverComp.of([]),
      ...(tab.content.includes('\r\n') ? [EditorState.lineSeparator.of('\r\n')] : []),
      keymap.of([
        {
          key: 'Mod-i',
          run: () => {
            sendSelection()
            return true
          },
        },
        {
          key: 'Mod-g',
          run: () => {
            void goToLine().catch(fail)
            return true
          },
        },
        ...closeBracketsKeymap,
        ...defaultKeymap,
        ...searchKeymap,
        ...historyKeymap,
        ...foldKeymap,
        ...completionKeymap,
        ...lintKeymap,
        indentWithTab,
      ]),
    ],
  })
}
function updateCursor(view: EditorView) {
  const pos = view.state.selection.main.head
  const line = view.state.doc.lineAt(pos)
  const column = pos - line.from + 1
  const previous = get().cursor
  if (previous.line !== line.number || previous.column !== column)
    set({ cursor: { line: line.number, column } })
}
function Buffer({ tab, pane }: { tab: Tab; pane: 'active' | 'second' }) {
  const host = useRef<HTMLDivElement>(null)
  const ref = useRef<EditorView | null>(null)
  const wrap = useApp((s) => s.layout.wrap)
  const jump = useApp((s) => s.jump)
  const fontSize = useApp((s) => s.layout.fontSize)
  const focused = useApp((s) => s.focused === pane)
  const workspace = useApp((s) => s.workspace!.id)
  const trusted = useApp((s) => s.workspace!.trusted)
  const config = useApp((s) => s.config)
  const environment = useApp((s) => s.layout.environment)
  useEffect(() => {
    const key = workspace + pane + tab.id
    const cached = cache.get(key)
    const state = cached?.state.sliceDoc() === tab.content ? cached.state : makeState(tab)
    const view = new EditorView({
      state,
      parent: host.current!,
      dispatchTransactions(transactions, view) {
        view.update(transactions)
        if (transactions.some((tr) => tr.docChanged && !tr.annotation(external)))
          editTab(tab.id, { content: view.state.sliceDoc() })
        if (view.hasFocus) updateCursor(view)
      },
    })
    ref.current = view
    async function attach(e: Event) {
      if ((e as CustomEvent).detail !== pane) return
      if (tab.remote) throw Error('Abra um arquivo local para editar um trecho com o agente.')
      const { from, to } = view.state.selection.main
      if (view.state.selection.ranges.length !== 1) throw Error('Selecione um único trecho por vez.')
      const content = view.state.sliceDoc()
      const excerpt = await excerptFrom(
        tab.path,
        content,
        view.state.sliceDoc(0, from).length,
        view.state.sliceDoc(0, to).length,
      )
      if (view !== ref.current || view.state.sliceDoc() !== content || workspace !== get().workspace?.id)
        return
      const draft = get().task
      navigate('editor')
      newTask({ ...draft, root: tab.root, environment: 'local', mode: 'read', excerpt })
    }
    const listener = (e: Event) => void attach(e).catch(fail)
    window.addEventListener('ade:selection', listener)
    if (cached) view.scrollDOM.scrollTop = cached.scroll
    if (get().focused === pane && get().page === 'editor' && !get().modal) {
      view.focus()
      updateCursor(view)
    }
    void language(tab.path)
      .then((ext) => {
        if (view === ref.current) view.dispatch({ effects: langComp.reconfigure(ext) })
      })
      .catch(fail)
    return () => {
      if (get().workspace?.id === workspace && get().tabs.some((t) => t.id === tab.id)) {
        cache.set(key, { state: view.state, scroll: view.scrollDOM.scrollTop })
        if (cache.size > 24) cache.delete(cache.keys().next().value!)
      } else cache.delete(key)
      ref.current = null
      window.removeEventListener('ade:selection', listener)
      view.destroy()
    }
  }, [tab.id, pane, workspace])
  useEffect(() => {
    ref.current?.dispatch({ effects: wrapComp.reconfigure(wrap ? EditorView.lineWrapping : []) })
  }, [wrap, tab.id])
  useEffect(() => {
    const server = trusted && languageServer(tab)
    ref.current?.dispatch({
      effects: serverComp.reconfigure(
        server
          ? EditorState.languageData.of(() => [
              {
                autocomplete: async (context: import('@codemirror/autocomplete').CompletionContext) => {
                  if (!context.explicit) return null
                  const word = context.matchBefore(/\w*/)
                  const active = get().tabs.find((t) => t.id === tab.id)
                  const items = await lsp<{ label: string; detail?: string }[] | null>('completion', active)
                  return {
                    from: word?.from ?? context.pos,
                    options: (items || []).slice(0, 250).map((i) => ({ label: i.label, detail: i.detail })),
                  }
                },
              },
            ])
          : [],
      ),
    })
  }, [tab.id, config, environment, trusted])
  useEffect(() => {
    if (!trusted || !languageServer(tab) || !focused) return
    const timer = setTimeout(() => void lsp('sync', tab).catch(fail), 550)
    return () => clearTimeout(timer)
  }, [tab.content, tab.id, config, trusted, environment, focused])
  useEffect(() => {
    const view = ref.current
    if (!view || view.state.sliceDoc() === tab.content) return
    const head = Math.min(view.state.selection.main.head, tab.content.replaceAll('\r\n', '\n').length)
    view.dispatch({
      changes: { from: 0, to: view.state.doc.length, insert: tab.content },
      selection: { anchor: head },
      annotations: external.of(true),
    })
  }, [tab.content, tab.id])
  useEffect(() => {
    const v = ref.current
    if (!jump || jump.id !== tab.id || !v || !focused) return
    const line = v.state.doc.line(Math.min(Math.max(1, jump.line), v.state.doc.lines))
    const pos = Math.min(line.to, line.from + Math.max(0, jump.column - 1))
    v.dispatch({ selection: { anchor: pos }, effects: EditorView.scrollIntoView(pos, { y: 'center' }) })
    v.focus()
    set({ jump: undefined })
  }, [jump, tab.id, focused])
  return (
    <div
      className="buffer"
      ref={host}
      style={{ '--size': fontSize + 'px' } as CSSProperties}
      onFocus={() => {
        if (get().focused !== pane) set({ focused: pane })
        if (ref.current) updateCursor(ref.current)
      }}
    />
  )
}
function Pane({ pane }: { pane: 'active' | 'second' }) {
  const tabs = useApp((s) => s.tabs)
  const options = useApp((s) => s.layout)
  const workspace = useApp((s) => s.workspace!)
  const file = tabs.find((t) => t.id === options[pane])
  const active = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    active.current?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }, [file?.id])
  return (
    <section className="editor-pane">
      <div className="tab-line">
        <div
          className="tabs"
          onWheel={(e) => {
            e.currentTarget.scrollLeft += e.deltaY
          }}
        >
          {tabs.map((t) => (
            <button
              className={'file-tab ' + (t === file ? 'selected' : '')}
              key={t.id}
              ref={t === file ? active : null}
              title={t.path}
              onClick={() => void openFile(t, 0, 1, pane)}
              onAuxClick={(e) => {
                if (e.button === 1) void closeTab(t.id)
              }}
            >
              <FileIcon path={t.path} />
              <span>
                {t.remote ? t.remote + ' · ' : ''}
                {basename(t.path)}
              </span>
              <span
                title="Fechar aba"
                className={'tab-x ' + (t.dirty ? 'dirty' : '')}
                onClick={(e) => {
                  e.stopPropagation()
                  void closeTab(t.id)
                }}
              >
                <X size={13} />
              </span>
            </button>
          ))}
        </div>
        <div className="tab-tools">
          {file && !file.remote && (
            <IconButton
              icon={Sparkles}
              title="Enviar seleção ao agente (Ctrl I)"
              onClick={() => {
                set({ focused: pane })
                sendSelection()
              }}
            />
          )}
          {file?.dirty && (
            <IconButton
              icon={Save}
              title="Salvar (Ctrl S)"
              onClick={() => void saveTab(file).catch(fail)}
            />
          )}
          <IconButton
            icon={FilePlus2}
            title="Novo arquivo (Ctrl N)"
            onClick={() => void newFile().catch(fail)}
          />
          {file && (
            <IconButton
              icon={options.split ? PanelRightClose : pane === 'active' ? Columns2 : SplitSquareHorizontal}
              title={options.split ? 'Fechar divisão' : 'Dividir editor'}
              onClick={toggleSplit}
            />
          )}
          <IconButton
            icon={Ellipsis}
            title="Comandos (Ctrl K)"
            onClick={() => set({ palette: 'commands' })}
          />
        </div>
      </div>
      {file ? (
        <>
          <div className="breadcrumbs">
            <button onClick={() => layout({ showSide: true, side: 'files' })}>
              {file.remote ? 'Ambiente · ' + file.remote : basename(workspace.roots[file.root])}
            </button>
            {file.path.split('/').map((part, i, parts) => (
              <span key={i}>
                <ChevronRight size={12} />
                {i === parts.length - 1 && <FileIcon path={file.path} size={13} />} {part}
              </span>
            ))}
            {file.external && <span className="warning">Alterado no disco</span>}
          </div>
          {file.remoteRoot && <RemoteDestination tab={file} />}
          {file.remoteError && <RemoteNotice tab={file} key={file.id} />}
          {!file.remoteUnloaded && <Buffer tab={file} pane={pane} />}
        </>
      ) : (
        <EditorHome />
      )}
    </section>
  )
}
function RemoteDestination({ tab }: { tab: Tab }) {
  const name = useApp((s) => s.config?.environments.find((env) => env.id === tab.remote)?.name)
  const root = tab.remoteRoot ?? ''
  const separator = root.includes('\\') ? '\\' : '/'
  const path = root.replace(/[\\/]+$/, '') + separator + tab.path.split('/').join(separator)
  const label =
    (tab.remoteError ? 'Último destino confirmado' : 'Destino confirmado') + ' · ' + (name || tab.remote)
  return (
    <div className="row remote-notice remote-destination">
      <span>{label}</span>
      <code title={path} dir="ltr">
        {path}
      </code>
    </div>
  )
}

function RemoteNotice({ tab }: { tab: Tab }) {
  const [busy, setBusy] = useState(false)
  async function reconnect() {
    setBusy(true)
    try {
      await reconnectFile(tab)
    } catch (error) {
      fail(error)
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="row remote-notice" role="status">
      <span className="warning" title={tab.remoteError}>
        Ambiente indisponível{tab.dirty ? ' · edição preservada' : ''}
      </span>
      <Button disabled={busy} onClick={() => void reconnect()}>
        {busy ? 'Reconectando…' : 'Reconectar ambiente'}
      </Button>
    </div>
  )
}
export default function Editor() {
  const split = useApp((s) => s.layout.split)
  return (
    <div className="editor">
      <Pane pane="active" />
      {split && <Pane pane="second" />}
    </div>
  )
}
