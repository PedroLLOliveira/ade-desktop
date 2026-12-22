import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from 'react'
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
  syntaxHighlighting,
} from '@codemirror/language'
import { highlightSelectionMatches, searchKeymap } from '@codemirror/search'
import { lintKeymap } from '@codemirror/lint'
import { codeHighlight } from '../lib/codeHighlight'
import { noteEditorInput } from '../lib/liveOutput'
import {
  ChevronRight,
  Columns2,
  Ellipsis,
  FilePlus2,
  FileDiff,
  WrapText,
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
  attachExcerpt,
  basename,
  closeTab,
  closeReviewTab,
  editTab,
  fail,
  get,
  layout,
  newFile,
  sendSelection,
  navigate,
  recordEditorPosition,
  openFile,
  saveTab,
  set,
  tabHeaderSelector,
  type TabHeader,
  toggleSplit,
  useApp,
} from '../lib/store'
import { Button, Dialog, FileIcon, IconButton, PanelMaximize } from './common'
import { reconnectFile } from './Remote'
import { EditorHome } from './Welcome'
import type { Tab } from '../lib/types'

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
const cache = new Map<string, EditorState>()
function makeState(tab: Tab, key: string) {
  const position = get().editorPositions?.[key]
  const length = tab.content.replaceAll('\r\n', '\n').length
  const offset = (value: number | undefined) =>
    Number.isSafeInteger(value) ? Math.min(length, Math.max(0, value!)) : 0
  return EditorState.create({
    doc: tab.content,
    selection: { anchor: offset(position?.anchor), head: offset(position?.head) },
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
      EditorView.contentAttributes.of({
        'aria-label': `Editor de código · ${tab.path}`,
        'aria-describedby': 'editor-tab-help',
      }),
      indentOnInput(),
      bracketMatching(),
      closeBrackets(),
      autocompletion(),
      rectangularSelection(),
      highlightActiveLine(),
      highlightSelectionMatches(),
      syntaxHighlighting(codeHighlight),
      theme,
      langComp.of([]),
      wrapComp.of([]),
      serverComp.of([]),
      ...(tab.content.includes('\r\n') ? [EditorState.lineSeparator.of('\r\n')] : []),
      keymap.of([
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
function cursorFor(view: EditorView) {
  const pos = view.state.selection.main.head
  const line = view.state.doc.lineAt(pos)
  const column = pos - line.from + 1
  if (get().cursor.line !== line.number || get().cursor.column !== column)
    return { line: line.number, column }
}
function updateCursor(view: EditorView) {
  const cursor = cursorFor(view)
  if (cursor) set({ cursor })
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
  const visible = useApp((s) => s.page === 'editor' && (!s.maximized || s.maximized === 'editor'))
  const restoreScroll = useRef(true)
  const positionKey = `${pane}:${tab.id}`
  useLayoutEffect(() => {
    const key = `${workspace}:${positionKey}`
    const cached = cache.get(key)
    const state = cached?.sliceDoc() === tab.content ? cached : makeState(tab, positionKey)
    let pending = 0
    restoreScroll.current = true
    const positionFor = (view: EditorView, measureScroll: boolean) => {
      if (restoreScroll.current || get().workspace?.id !== workspace) return
      // Reading scroll offsets right after a document change forces synchronous layout.
      // Scroll events update the offsets on the next animation frame instead.
      if (measureScroll && !view.scrollDOM.clientHeight) return
      const saved = get().editorPositions?.[positionKey]
      const { anchor, head } = view.state.selection.main
      return {
        anchor,
        head,
        top: measureScroll ? Math.round(view.scrollDOM.scrollTop) : (saved?.top ?? 0),
        left: measureScroll ? Math.round(view.scrollDOM.scrollLeft) : (saved?.left ?? 0),
      }
    }
    const savePosition = (view: EditorView, measureScroll = true) => {
      const position = positionFor(view, measureScroll)
      if (position) recordEditorPosition(positionKey, position)
    }
    const view = new EditorView({
      state,
      parent: host.current!,
      dispatchTransactions(transactions, view) {
        view.update(transactions)
        if (transactions.some((tr) => tr.docChanged && !tr.annotation(external))) {
          noteEditorInput()
          const position = positionFor(view, false)
          editTab(
            tab.id,
            { content: view.state.sliceDoc() },
            {
              cursor: view.hasFocus ? cursorFor(view) : undefined,
              viewport: position && { key: positionKey, position },
            },
          )
          return
        }
        if (view.hasFocus) updateCursor(view)
        if (transactions.some((tr) => tr.selection || tr.docChanged)) savePosition(view, false)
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
      attachExcerpt(tab.root, excerpt)
    }
    const listener = (e: Event) => void attach(e).catch(fail)
    window.addEventListener('ade:selection', listener)
    const scroll = () => {
      if (!pending)
        pending = window.requestAnimationFrame(() => {
          pending = 0
          savePosition(view)
        })
    }
    view.scrollDOM.addEventListener('scroll', scroll, { passive: true })
    void language(tab.path)
      .then((ext) => {
        if (view === ref.current) view.dispatch({ effects: langComp.reconfigure(ext || []) })
      })
      .catch(fail)
    return () => {
      if (get().workspace?.id === workspace && get().tabs.some((t) => t.id === tab.id)) {
        savePosition(view)
        cache.set(key, view.state)
        if (cache.size > 24) cache.delete(cache.keys().next().value!)
      } else cache.delete(key)
      ref.current = null
      window.removeEventListener('ade:selection', listener)
      view.scrollDOM.removeEventListener('scroll', scroll)
      window.cancelAnimationFrame(pending)
      view.destroy()
    }
  }, [tab.id, pane, workspace, positionKey])
  useLayoutEffect(() => {
    const view = ref.current
    if (!view || !visible) return
    view.requestMeasure({
      read: () => get().editorPositions?.[positionKey],
      write(position) {
        if (view !== ref.current) return
        if (restoreScroll.current) {
          if (position) view.scrollDOM.scrollTo(position.left, position.top)
          restoreScroll.current = false
        }
        const current = get()
        const focusWasInEditorChrome = document.activeElement?.closest('.tab-line')
        if (
          focused &&
          !focusWasInEditorChrome &&
          !current.modal &&
          !current.palette &&
          !document.querySelector('dialog[open]') &&
          !(current.layout.assistant && current.taskOpen)
        ) {
          view.focus()
          updateCursor(view)
        }
      },
    })
  }, [visible, focused, tab.id, positionKey])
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
function ActiveBuffer({ id, pane }: { id: string; pane: 'active' | 'second' }) {
  const tab = useApp((s) => s.tabs.find((tab) => tab.id === id))
  return tab ? <Buffer tab={tab} pane={pane} /> : null
}

function saveOpenTab(id: string) {
  const tab = get().tabs.find((tab) => tab.id === id)
  if (tab) void saveTab(tab).catch(fail)
}

function Pane({
  pane,
  review = false,
  reviewContent,
  hidden,
}: {
  pane: 'active' | 'second'
  review?: boolean
  reviewContent?: ReactNode
  hidden?: boolean
}) {
  const tabs = useApp(useMemo(tabHeaderSelector, []))
  const options = useApp((s) => s.layout)
  const workspace = useApp((s) => s.workspace!)
  const file = tabs.find((t) => t.id === options[pane])
  const active = useRef<HTMLButtonElement>(null)
  const [context, showContext] = useState<TabHeader>()
  useEffect(() => {
    active.current?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }, [file?.id])
  return (
    <section className="editor-pane" hidden={hidden}>
      <div className="tab-line">
        <div
          className="tabs"
          onWheel={(e) => {
            e.currentTarget.scrollLeft += e.deltaY
          }}
        >
          {tabs.map((t) => (
            <button
              className={'file-tab ' + (t === file && !review ? 'selected' : '')}
              key={t.id}
              ref={t === file ? active : null}
              title={t.path}
              aria-current={t === file && !review ? 'true' : undefined}
              onContextMenu={(event) => {
                event.preventDefault()
                event.currentTarget.focus()
                showContext(t)
              }}
              onKeyDown={(event) => {
                if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) {
                  event.preventDefault()
                  showContext(t)
                }
              }}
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
          {pane === 'active' && (options.reviewOpen || review) && (
            <button
              className={'file-tab review-tab ' + (review ? 'selected' : '')}
              aria-current={review ? 'true' : undefined}
              onClick={() => navigate('review')}
            >
              <FileDiff size={15} />
              <span>Revisão</span>
            </button>
          )}
        </div>
        <div className="tab-tools">
          {review && <IconButton icon={X} title="Fechar aba de revisão" onClick={closeReviewTab} />}
          <PanelMaximize panel="editor" name="editor" />
          {!review && file && (
            <IconButton
              icon={WrapText}
              title="Quebrar linhas longas"
              aria-pressed={options.wrap}
              onClick={() => layout({ wrap: !options.wrap })}
            />
          )}
          {!review && file && !file.remote && (
            <IconButton
              icon={Sparkles}
              title="Enviar seleção ao agente"
              onClick={() => {
                set({ focused: pane })
                sendSelection()
              }}
            />
          )}
          {!review && file?.dirty && (
            <IconButton icon={Save} title="Salvar arquivo" onClick={() => saveOpenTab(file.id)} />
          )}
          <IconButton icon={FilePlus2} title="Novo arquivo" onClick={() => void newFile().catch(fail)} />
          {!review && file && (
            <IconButton
              icon={options.split ? PanelRightClose : pane === 'active' ? Columns2 : SplitSquareHorizontal}
              title={options.split ? 'Fechar divisão' : 'Dividir editor'}
              onClick={toggleSplit}
            />
          )}
          <IconButton icon={Ellipsis} title="Comandos" onClick={() => set({ palette: 'commands' })} />
        </div>
      </div>
      <div className="editor-document" hidden={review}>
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
            {!file.remoteUnloaded && <ActiveBuffer id={file.id} pane={pane} />}
          </>
        ) : (
          <EditorHome />
        )}
      </div>
      {reviewContent && (
        <div className="editor-document" hidden={!review}>
          {reviewContent}
        </div>
      )}
      {context && (
        <Dialog title={basename(context.path)} onClose={() => showContext(undefined)}>
          <div className="stack">
            <Button
              onClick={() => {
                showContext(undefined)
                void openFile(context, 0, 1, pane)
              }}
            >
              Abrir nesta divisão
            </Button>
            <Button
              onClick={() => {
                showContext(undefined)
                void openFile(context, 0, 1, pane === 'active' ? 'second' : 'active')
              }}
            >
              Abrir na outra divisão
            </Button>
            <Button
              disabled={!context.dirty}
              onClick={() => {
                showContext(undefined)
                saveOpenTab(context.id)
              }}
            >
              Salvar arquivo
            </Button>
            <Button
              onClick={() => {
                showContext(undefined)
                void closeTab(context.id).catch(fail)
              }}
            >
              Fechar aba
            </Button>
          </div>
        </Dialog>
      )}
    </section>
  )
}
function RemoteDestination({ tab }: { tab: TabHeader }) {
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

function RemoteNotice({ tab }: { tab: TabHeader }) {
  const [busy, setBusy] = useState(false)
  async function reconnect() {
    setBusy(true)
    try {
      const current = get().tabs.find((item) => item.id === tab.id)
      if (current) await reconnectFile(current)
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
export default function Editor({ review, reviewContent }: { review: boolean; reviewContent?: ReactNode }) {
  const split = useApp((s) => s.layout.split)
  return (
    <div className="editor">
      <Pane pane="active" review={review} reviewContent={reviewContent} />
      {split && <Pane pane="second" hidden={review} />}
      <span id="editor-tab-help" className="sr-only">
        Tab insere recuo. Para sair do editor, pressione Escape e depois Tab ou Shift Tab.
      </span>
    </div>
  )
}
