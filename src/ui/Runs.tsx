import { canteiroRequest } from '../lib/flows'
import { lazy, Suspense, useEffect, useRef, useState } from 'react'
import {
  ArrowUpRight,
  Bot,
  ChevronRight,
  ClipboardList,
  Clock3,
  CornerDownRight,
  FileDiff,
  FlaskConical,
  History,
  Info,
  ListTree,
  MessageSquare,
  PanelRightClose,
  Plus,
  RefreshCw,
  RotateCcw,
  Send,
  Square,
  TerminalSquare,
} from 'lucide-react'
import { call, confirmAction, pickFolders } from '../lib/bridge'
import { FileOutput, History as ReplayIcon } from 'lucide-react'
import { exportDraft, scrub } from '../lib/privacy'
import { liveOutput, pendingPermission, resolutions } from '../lib/runs'
import {
  activeRun,
  continueTask,
  elapsed,
  fail,
  get,
  layout,
  message,
  navigate,
  newTask,
  requestText,
  saveLab,
  selectRun,
  setReply,
  short,
  startTask,
  startCanteiro,
  timestamp,
  updateRun,
  useApp,
} from '../lib/store'
import type { Details, Run, RunEvent } from '../lib/types'
import { Composer, ContextPreview } from './Composer'
import { SessionList, ApprovalQueue } from './Sessions'
import { ExcerptReview } from './ExcerptReview'
import { InteractionCard } from './Interaction'
import { RunLineage } from './RunLineage'
import { FlowChat } from './FlowChat'
import { FilesReview } from './Review'
import { Button, Dialog, Empty, IconButton, PageTitle, Spinner, StatusBadge } from './common'
const Markdown = lazy(() => import('react-markdown'))

export function useDetails(id: string) {
  const tick = useApp((s) => s.events)
  const run = useApp((s) => s.runs.find((r) => r.id === id))
  const [details, show] = useState<Details>()
  const last = useRef(0)
  const ready = details?.run.id === id && details.run.status === run?.status
  useEffect(() => {
    let live = true
    // Keep the same conversation mounted while the new snapshot loads.
    // The run update may arrive one frame before its final artifacts.
    if (!id) return
    void call<Details>('details', { id, limit: 180 })
      .then((info) => {
        if (!live) return
        last.current = info.events.at(-1)?.seq || 0
        show(info)
        updateRun(info.run)
      })
      .catch(fail)
    return () => {
      live = false
    }
  }, [id, run?.status])
  useEffect(() => {
    if (!id || !ready || !activeRun(run)) return
    let live = true
    const load = async () => {
      const events = await call<RunEvent[]>('events', { id, after: last.current, limit: 250 })
      if (!live || !events.length) return
      last.current = events.at(-1)!.seq
      show((d) =>
        d && d.run.id === id
          ? { ...d, events: [...d.events.filter((e) => e.seq < events[0].seq), ...events].slice(-400) }
          : d,
      )
    }
    void load().catch(fail)
    return () => {
      live = false
    }
  }, [tick, id, run?.status, ready])
  return details?.run.id === id ? details : undefined
}
function EventItem({ event }: { event: RunEvent }) {
  const { kind, data } = event
  const labels: Record<string, string> = {
    process: 'Processo iniciado',
    tool: 'Ferramenta',
    snapshot: 'Base de código',
    initialize: 'Inicialização ACP',
    toolResult: 'Resultado da ferramenta',
    subagent: 'Subagente anunciado pelo runtime',
    child: 'Sessão filha gerenciada pela ADE',
    changes: 'Arquivos alterados',
    check: 'Verificação',
    plan: 'Plano',
    usage: 'Uso informado',
    applied: 'Aplicação aprovada',
    checkStarted: 'Verificação iniciada',
    toolUpdate: 'Atividade',
    capabilities: 'Capacidades',
    permission: 'Autorização',
    decision: 'Decisão',
    interactionError: 'Pedido do agente não atendido',
    turn: 'Turno',
    context: 'Contexto',
    log: 'Registro',
    acpCancel: 'Cancelamento ACP',
    reconciled: 'Conferência da tentativa anterior',
    remoteError: 'Falha de leitura remota',
    exported: 'Relatório exportado',
    evaluated: 'Avaliação',
  }
  if (kind === 'child')
    return (
      <button className="event-link" onClick={() => selectRun(String(data.id))}>
        <CornerDownRight size={14} />
        {String(data.agent)} · {short(String(data.id))}
      </button>
    )
  if (kind === 'redirect') return <div className="bubble user">{String(data.text)}</div>
  const detail =
    data.name ||
    data.title ||
    data.command ||
    (kind === 'decision' ? resolutions[String(data.state)] || String(data.state || '') : '') ||
    (kind === 'interactionError' ? String(data.error || '') : '') ||
    (kind === 'changes' ? String(data.count) : '')
  return (
    <details className="event-item">
      <summary>
        <ChevronRight size={13} />
        <span>
          {labels[kind] || kind}
          {!!detail && ' · ' + String(detail)}
        </span>
        <time>{new Date(event.ts).toLocaleTimeString('pt-BR')}</time>
      </summary>
      <pre>{JSON.stringify(data, null, 2)}</pre>
    </details>
  )
}
function Conversation({
  details,
  run,
  flowStep = false,
}: {
  details: Details
  run: Run
  flowStep?: boolean
}) {
  const events = details.events
  const active = activeRun(run)
  const preview = details.result ? undefined : liveOutput(events)
  const full = details.result || preview?.text || ''
  const [page, shift] = useState(0)
  const pages = Math.ceil(full.length / 32000)
  const result =
    pages < 2 ? full : active ? full.slice(-32000) : full.slice(page * 32000, (page + 1) * 32000)
  const permission =
    run.status === 'waiting' && details.run.status === 'waiting' && pendingPermission(events)
  const recent = events
    .filter(
      (e) =>
        [
          'tool',
          'toolResult',
          'check',
          'applied',
          'subagent',
          'child',
          'redirect',
          'plan',
          'changes',
          'log',
          'decision',
          'interactionError',
        ].includes(e.kind) || e.data.child,
    )
    .slice(-40)
  const activity = (
    <div className="timeline">
      {recent.map((event) => (
        <EventItem key={event.seq} event={event} />
      ))}
    </div>
  )
  const checks = flowStep ? events.filter(({ kind }) => kind === 'check').slice(-3) : []
  return (
    <div className="conversation">
      {!flowStep && (
        <>
          <div className="conversation-title">
            Você <time>{timestamp(run.created)}</time>
          </div>
          <div className="bubble user">{details.input?.request.prompt || run.prompt}</div>
          <div className="conversation-title">
            <Bot size={16} />
            {run.agent}
            <StatusBadge run={run} />
          </div>
        </>
      )}
      {!flowStep && activity}
      {!active && pages > 1 && (
        <div className="row wrap">
          <Button disabled={!page} onClick={() => shift(page - 1)}>
            Anterior
          </Button>
          <small>
            Página {page + 1} de {pages}
          </small>
          <Button disabled={page + 1 === pages} onClick={() => shift(page + 1)}>
            Próxima
          </Button>
        </div>
      )}
      {!!result && (
        <div className="answer">
          {preview?.truncated && <small>Trecho recente · veja o histórico em Eventos da execução</small>}
          {active || pages > 1 ? (
            <pre>{result}</pre>
          ) : (
            <Suspense fallback={<pre>{result}</pre>}>
              <Markdown
                skipHtml
                components={{
                  a: ({ children }) => <span>{children}</span>,
                  img: ({ alt }) => <span>{alt}</span>,
                }}
              >
                {result}
              </Markdown>
            </Suspense>
          )}
        </div>
      )}
      {!flowStep && run.error && <div className="error-block">{run.error}</div>}
      {checks.map(({ seq, data }) => (
        <small className="flow-check" key={seq}>
          {data.code === 0 && !data.uncertain ? 'Teste passou' : 'Verificação com problema'} ·{' '}
          {String(data.command || '')}
        </small>
      ))}
      {active &&
        run.status === 'waiting' &&
        permission &&
        (details.permissionLocal ? (
          <InteractionCard key={String(permission.data.id)} event={permission} />
        ) : (
          <div className="approval">
            <b>{String(permission.data.title)}</b>
            <p>
              Responda na instância que iniciou a tentativa
              {permission.data.ownerPid ? ' (processo ' + String(permission.data.ownerPid) + ')' : ''}.
            </p>
          </div>
        ))}
      {flowStep && recent.length > 0 && (
        <details className="flow-activity">
          <summary>Atividade técnica recente ({recent.length})</summary>
          {activity}
        </details>
      )}
      {!active && !result && !run.error && (
        <p className="muted">A execução terminou sem uma mensagem de texto.</p>
      )}
    </div>
  )
}
function Transcript({ run }: { run: Run }) {
  const [items, load] = useState<Details[]>([])
  const [older, show] = useState(false)
  useEffect(() => {
    if (!run.previous || !older) return
    let live = true
    const earlier = async () => {
      let previous = run.previous
      const past: Details[] = []
      while (previous && live && past.length < 20) {
        const details = await call<Details>('details', { id: previous, limit: 30 })
        past.unshift(details)
        previous = details.run.previous
      }
      if (live) load(past)
    }
    void earlier().catch(fail)
    return () => {
      live = false
    }
  }, [run.previous, older])
  if (!run.previous) return null
  return (
    <>
      <Button icon={History} className="flat small" onClick={() => show(!older)}>
        {older ? 'Ocultar histórico' : 'Mostrar conversa anterior'}
      </Button>
      {older && items.map((d) => <Conversation key={d.run.id} run={d.run} details={d} />)}
    </>
  )
}
function Metadata({ run, details }: { run: Run; details: Details }) {
  const ws = useApp((s) => s.workspace!)
  const [data, reconcile] = useState<unknown>()
  const entries = [
    ['ID', run.id],
    ['Objetivo', run.prompt],
    ['Raiz', ws.roots[run.root]],
    ['Ambiente', run.environment],
    ['Perfil', run.profile || 'Sem perfil'],
    ['Runtime', run.runtime],
    ['Modelo', run.model || 'Padrão do runtime'],
    ['Base', run.base || 'Snapshot por hash'],
    ['Sessão', run.session],
    ['ID nativo', run.nativeId || 'Desconhecido'],
    ['Tentativa', run.attempt],
    ['Processo', run.pid || '—'],
    ['Artefatos', details.artifacts.join(', ')],
    ['Diretório', details.directory],
  ]
  return (
    <div className="stack">
      {run.replayedFrom && <small>Base reproduzida da execução {run.replayedFrom}</small>}
      <dl className="metadata">
        {entries.map(([k, v]) => (
          <div key={k}>
            <dt>{k}</dt>
            <dd>{v}</dd>
          </div>
        ))}
      </dl>
      <Button
        icon={RefreshCw}
        onClick={() => void call('reconcile', { id: run.id }).then(reconcile).catch(fail)}
      >
        Conferir processos, commits e alterações
      </Button>
      {!!data && <pre className="text-preview">{JSON.stringify(data, null, 2)}</pre>}
      {details.input && <ContextPreview input={details.input} />}
    </div>
  )
}
function Metrics({ run }: { run: Run }) {
  const [now, tick] = useState(Date.now())
  useEffect(() => {
    if (activeRun(run)) {
      const t = setInterval(() => tick(Date.now()), 1000)
      return () => clearInterval(t)
    }
  }, [run.status])
  return (
    <div className="metrics">
      <span>
        <Clock3 size={12} />
        {run.started ? elapsed((run.finished || now) - run.started) : '—'}
      </span>
      <span title="Chamadas de ferramenta">{run.toolCalls} ferr.</span>
      <span>{run.tokens ?? '—'} tokens</span>
      <span>{run.cost != null ? 'US$ ' + run.cost.toFixed(4) : 'Custo —'}</span>
    </div>
  )
}
async function makeCase(details: Details) {
  const input = await requestText(
    'Revisar entrada do caso',
    'Remova dados pessoais, credenciais e trechos confidenciais antes de salvar.',
    scrub(details.input?.request.prompt || details.run.prompt),
    true,
  )
  if (!input) return
  const expected = await requestText(
    'Revisar resultado esperado',
    'Confira os dados e mantenha o trecho que deve aparecer na resposta.',
    scrub(details.result || ''),
    true,
  )
  if (!expected) return
  const lab = get().lab
  await saveLab({
    ...lab,
    cases: [
      ...lab.cases,
      { id: crypto.randomUUID(), name: 'Sessão ' + short(details.run.id), input, expected },
    ],
  })
  navigate('lab')
}
async function exportRun(details: Details) {
  const content = await requestText(
    'Revisar exportação',
    'Confira o objetivo, a resposta e os últimos eventos. Remova todo dado confidencial que restar antes de escolher a pasta.',
    exportDraft(details),
    true,
  )
  if (!content) return
  const parsed = JSON.parse(content)
  if (parsed?.run?.id !== details.run.id || parsed?.format !== 'ade.run/1')
    throw Error('Mantenha o ID da execução e o formato do relatório.')
  const [folder] = await pickFolders(false, 'Salvar relatório nesta pasta')
  if (!folder) return
  const path = await call<string>('export', { id: details.run.id, content, folder, reviewed: true })
  message('Relatório salvo em ' + path)
}
async function replayRun(details: Details) {
  if (
    !(await confirmAction(
      'Recriar a cópia a partir da base e das instruções registradas? O provedor pode cobrar por uma nova execução. O resultado pode variar.',
      'Reproduzir',
    ))
  )
    return
  const row = await call<Run>('replay', { id: details.run.id })
  updateRun(row)
  selectRun(row.id, true)
}
function EventHistory({ id, events }: { id: string; events: RunEvent[] }) {
  const [page, change] = useState<RunEvent[]>()
  const [loading, busy] = useState(false)
  const rows = page || events
  async function shift(older: boolean) {
    busy(true)
    try {
      const next = await call<RunEvent[]>('events', {
        id,
        limit: 180,
        ...(older ? { before: rows[0]?.seq } : { after: rows.at(-1)?.seq }),
      })
      if (!next.length) message(older ? 'Início dos eventos.' : 'Fim dos eventos.')
      else change(next)
    } finally {
      busy(false)
    }
  }
  return (
    <>
      <div className="row wrap">
        <Button disabled={loading} onClick={() => void shift(true).catch(fail)}>
          Eventos anteriores
        </Button>
        {page && (
          <>
            <Button disabled={loading} onClick={() => void shift(false).catch(fail)}>
              Próximos
            </Button>
            <Button onClick={() => change(undefined)}>Mais recentes</Button>
          </>
        )}
      </div>
      {rows.map((e) => (
        <EventItem key={e.seq} event={e} />
      ))}
    </>
  )
}
function FlowAttempt({ id, review = false }: { id: string; review?: boolean }) {
  const details = useDetails(id)
  const live = useApp((s) => s.runs.find((run) => run.id === id))
  if (!details) return <Spinner />
  if (review) return <FilesReview run={live || details.run} />
  return <Conversation details={details} run={live || details.run} flowStep />
}

function CanteiroConversation({ id }: { id: string }) {
  return (
    <FlowChat
      id={id}
      renderAttempt={(attempt) => <FlowAttempt id={attempt} key={attempt} />}
      renderReview={(attempt) => <FlowAttempt id={attempt} key={attempt} review />}
    />
  )
}

function Thread({ run, compact }: { run: Run; compact: boolean }) {
  const details = useDetails(run.id)
  const [info, inspect] = useState(false)
  const text = useApp((s) => s.replies[run.id] || '')
  const change = (value: string) => setReply(run, value)
  const [sending, busy] = useState(false)
  const [history, showHistory] = useState(false)
  const scroll = useRef<HTMLDivElement>(null)
  const follow = useRef(true)
  const live = activeRun(run)
  const previous = run.previous
  const resume = !!run.nativeId && !!details?.input?.capabilities.resume
  useEffect(() => {
    if (!live || history || !follow.current) return
    const frame = requestAnimationFrame(() => {
      const area = scroll.current
      if (area && follow.current) area.scrollTop = area.scrollHeight
    })
    return () => cancelAnimationFrame(frame)
  }, [details?.events.at(-1)?.seq, live, history])
  async function send() {
    if (!text.trim() || sending || (!live && !details?.input)) return
    busy(true)
    try {
      const objective = canteiroRequest(text)
      if (objective !== undefined) {
        const batch = await startCanteiro(text, objective, run.root, run.workspace)
        if (!batch) return
      } else if (live) await call('redirect', { id: run.id, text })
      else if (details?.input) {
        const next = await startTask({
          ...details.input.request,
          webEvidence: undefined,
          webApproval: undefined,
          excerpt: undefined,
          prompt: text,
          previous: run.id,
          inputs: [],
          sources: [],
          resume: false,
          directApproved: false,
        })
        if (!next) return
      }
      if (get().replies[run.id] === text) change('')
    } finally {
      busy(false)
    }
  }
  return (
    <div className="thread">
      <div className="thread-head">
        <div className="row">
          <b>{run.runtime}</b>
          <span className="muted">
            #{run.attempt} · {short(run.id)}
          </span>
          <div className="grow" />
          <IconButton title="Inspecionar execução" icon={Info} onClick={() => inspect(true)} />
          {compact && (
            <IconButton title="Expandir execução" icon={ArrowUpRight} onClick={() => navigate('runs')} />
          )}
        </div>
        <Metrics run={run} />
      </div>
      <div
        className="scroll thread-body"
        ref={scroll}
        onScroll={(e) => {
          const area = e.currentTarget
          follow.current = area.scrollHeight - area.clientHeight - area.scrollTop < 40
        }}
      >
        {details ? (
          <>
            <RunLineage run={run} />
            {previous && <Transcript run={run} />}
            <Conversation details={details} run={run} />
            <button className="show-more" onClick={() => showHistory(!history)}>
              <ListTree size={14} />
              Eventos da execução ({details.events.length})
            </button>
            {history && <EventHistory id={run.id} events={details.events} />}
            {!live && details.run.status === run.status && (
              <div className="row wrap run-actions">
                {run.status === 'completed' && details.input?.request.excerpt && !!details.result && (
                  <ExcerptReview details={details} />
                )}
                {run.mode === 'isolated' && details.artifacts.includes('base.json') && (
                  <Button icon={FileDiff} onClick={() => navigate('review')}>
                    Revisar
                  </Button>
                )}
                {resume && (
                  <Button icon={RotateCcw} onClick={() => void continueTask(run, true).catch(fail)}>
                    Retomar
                  </Button>
                )}
                <Button icon={CornerDownRight} onClick={() => void continueTask(run).catch(fail)}>
                  Transferir
                </Button>
                <Button
                  icon={RefreshCw}
                  onClick={() => {
                    if (details.input)
                      newTask({
                        ...details.input.request,
                        webEvidence: undefined,
                        webApproval: undefined,
                        previous: run.id,
                        resume: false,
                        directApproved: false,
                      })
                  }}
                >
                  Repetir
                </Button>
                {!compact && (
                  <Button icon={FlaskConical} onClick={() => void makeCase(details).catch(fail)}>
                    Criar caso
                  </Button>
                )}
                {!compact &&
                  run.runtime !== 'integrate' &&
                  run.mode !== 'direct' &&
                  !run.deliveryManaged &&
                  !details.input?.reviewedTransfer &&
                  !details.input?.request.webEvidence &&
                  !details.input?.nativeId &&
                  details.artifacts.includes('base.json') && (
                    <Button icon={ReplayIcon} onClick={() => void replayRun(details).catch(fail)}>
                      Reproduzir base
                    </Button>
                  )}
                {!compact && (
                  <Button icon={FileOutput} onClick={() => void exportRun(details).catch(fail)}>
                    Exportar
                  </Button>
                )}
              </div>
            )}
          </>
        ) : (
          <Spinner />
        )}
      </div>
      <div className="thread-footer">
        {(!live || run.runtime === 'builtin') && (
          <div className="task-input">
            <textarea
              aria-label="Mensagem"
              placeholder={live ? 'Redirecionar no próximo turno…' : 'Continuar com o contexto anterior…'}
              rows={2}
              value={text}
              onChange={(e) => change(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) void send().catch(fail)
              }}
            />
            <div className="row">
              <span className="muted small">Ctrl Enter</span>
              <div className="grow" />
              <IconButton
                className="send-icon"
                title="Enviar mensagem"
                disabled={sending || !text.trim() || (!live && !details?.input)}
                icon={Send}
                onClick={() => void send().catch(fail)}
              />
            </div>
          </div>
        )}
        {live && (
          <Button
            className="danger block"
            icon={Square}
            onClick={() => void call('cancel', { id: run.id }).catch(fail)}
          >
            Cancelar execução
          </Button>
        )}
      </div>
      {info && details && (
        <Dialog title="Detalhes da execução" onClose={() => inspect(false)} wide>
          <Metadata run={run} details={details} />
        </Dialog>
      )}
    </div>
  )
}
export function Assistant() {
  const runs = useApp((s) => s.runs)
  const id = useApp((s) => s.layout.selection)
  const run = runs.find((r) => r.id === id)
  const open = useApp((s) => s.taskOpen)
  const flow = useApp((s) => s.layout.flowChat)
  const page = useApp((s) => s.page)
  const [history, toggle] = useState(false)
  const focus = useApp((s) => s.taskFocus)
  useEffect(() => toggle(false), [id, focus, flow])
  return (
    <aside className="assistant" style={{ width: useApp((s) => s.layout.assistantWidth) }}>
      <div className="side-head">
        <MessageSquare size={15} />
        <b>Agente</b>
        <div className="grow" />
        <IconButton icon={History} title="Histórico de tarefas" onClick={() => toggle(!history)} />
        <IconButton
          icon={Plus}
          title="Nova tarefa"
          onClick={() => {
            newTask()
            toggle(false)
          }}
        />
        <IconButton
          icon={PanelRightClose}
          title="Ocultar agente"
          onClick={() => layout({ assistant: false })}
        />
      </div>
      {history ? (
        <div
          className="grow flex-column"
          onClick={(e) => {
            if ((e.target as Element).closest('.run-row')) toggle(false)
          }}
        >
          <SessionList />
        </div>
      ) : flow && !open ? (
        page === 'editor' && <CanteiroConversation id={flow} key={flow} />
      ) : !run || open ? (
        <div className="scroll grow flex-column">
          <Composer compact />
        </div>
      ) : (
        <Thread run={run} key={run.id} compact />
      )}
    </aside>
  )
}
export default function Runs() {
  const runs = useApp((s) => s.runs)
  const selected = useApp((s) => s.layout.selection)
  const open = useApp((s) => s.taskOpen)
  const flow = useApp((s) => s.layout.flowChat)
  const current = runs.find((r) => r.id === selected)
  return (
    <section className="page">
      <PageTitle
        icon={ClipboardList}
        title="Execuções"
        subtitle="Conversas e aprovações"
        actions={
          <>
            <ApprovalQueue />
            <Button icon={Plus} className="primary" onClick={() => newTask()}>
              Nova tarefa
            </Button>
          </>
        }
      />
      <div className="page-columns">
        <SessionList />
        <div className="run-view">
          {open ? (
            <div className="scroll grow">
              <Composer />
            </div>
          ) : flow ? (
            <CanteiroConversation id={flow} key={flow} />
          ) : current ? (
            <Thread key={current.id} run={current} compact={false} />
          ) : (
            <Empty
              icon={TerminalSquare}
              title="Acompanhe suas tarefas"
              action={
                <Button icon={Plus} onClick={() => newTask()}>
                  Criar tarefa
                </Button>
              }
            >
              Selecione uma tentativa ou inicie uma conversa.
            </Empty>
          )}
        </div>
      </div>
    </section>
  )
}
