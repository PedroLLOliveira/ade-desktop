import { composingText } from '../lib/shortcuts'
import { lazy, Suspense, useEffect, useRef, useState } from 'react'
import {
  ArrowLeft,
  ArrowRight,
  ArrowUpRight,
  Bot,
  ClipboardList,
  CornerDownRight,
  FileCode2,
  FileDiff,
  FlaskConical,
  History,
  Info,
  Layers3,
  ListTree,
  MessageSquare,
  PanelRightClose,
  Plus,
  RefreshCw,
  RotateCcw,
  Send,
  TerminalSquare,
  Workflow as WorkflowIcon,
} from 'lucide-react'
import { call, confirmAction, pickFolders } from '../lib/bridge'
import { FileOutput, History as ReplayIcon } from 'lucide-react'
import { exportDraft, scrub } from '../lib/privacy'
import { buildReviewAdjustRequest, formatCommentAnchor, formatCommentStatus } from '../lib/comments'
import { hasTaskDraft, isComposerVisible } from '../lib/drafts'
import {
  aggregateTaskMetrics,
  liveOutput,
  taskContextRevision,
  pendingPermission,
  resolutions,
  taskIdOf,
  taskRunsOf,
} from '../lib/runs'
import {
  activeRun,
  checkProposal,
  continueFromProposal,
  continueTask,
  elapsed,
  fail,
  get,
  goBack,
  goForward,
  layout,
  loadTaskContext,
  message,
  navigate,
  newTask,
  openTaskFlow,
  openTaskReview,
  persistDraft,
  requestText,
  saveLab,
  selectRun,
  setReply,
  set,
  setTaskSection,
  short,
  startReviewAdjustments,
  startTask,
  timestamp,
  updateRun,
  useApp,
} from '../lib/store'
import type {
  Details,
  ProposalCheck,
  ProposalConflictPolicy,
  Run,
  TaskContext,
  TaskSection,
} from '../lib/types'
import { Composer, ContextPreview } from './Composer'
import { SessionList, ApprovalQueue } from './Sessions'
import { ExcerptReview } from './ExcerptReview'
import { InteractionCard } from './Interaction'
import { RunLineage } from './RunLineage'
import { AdjustmentButton } from './RunAdjustment'
import { RunProgress, useDetails } from './RunProgress'
import { EventHistory, EventItem } from './RunEvents'
import { FlowLaunch } from './FlowLaunch'
import { ProposalDecisionDialog } from './ProposalDialog'
import {
  Button,
  Dialog,
  Empty,
  ErrorRecoveryCard,
  IconButton,
  PanelMaximize,
  PageTitle,
  Spinner,
  StatusBadge,
} from './common'
const Markdown = lazy(() => import('react-markdown'))

function Conversation({ details, run, paused = false }: { details: Details; run: Run; paused?: boolean }) {
  const visibleEvents = useRef(details.events)
  if (!paused) visibleEvents.current = details.events
  const events = visibleEvents.current
  const active = activeRun(run)
  const preview = !paused && details.result ? undefined : liveOutput(events)
  const full = (!paused && details.result) || preview?.text || ''
  const [page, shift] = useState(0)
  const pages = Math.ceil(full.length / 32000)
  const result =
    pages < 2 ? full : active ? full.slice(-32000) : full.slice(page * 32000, (page + 1) * 32000)
  const permission =
    run.status === 'waiting' && details.run.status === 'waiting' && pendingPermission(details.events)
  return (
    <div className="conversation">
      <div className="conversation-title">
        Você <time>{timestamp(run.created)}</time>
      </div>
      <div className="bubble user">{details.input?.request.prompt || run.prompt}</div>
      <div className="conversation-title">
        <Bot size={16} />
        {run.agent}
        <StatusBadge run={run} />
      </div>
      <div className="timeline">
        {events
          .filter(
            (e) =>
              ['applied', 'child', 'redirect', 'plan', 'decision', 'interactionError'].includes(e.kind) &&
              !e.data.child,
          )
          .slice(-40)
          .map((e) => (
            <EventItem key={e.seq} event={e} />
          ))}
      </div>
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
          {active || paused || pages > 1 ? (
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
      {run.error && (
        <ErrorRecoveryCard
          error={run.error}
          runtime={run.runtime}
          agent={run.agent}
          status={run.status}
          hasAppliedEffects={
            events.some((e) => e.kind === 'applied') || (run.mode === 'direct' && (run.toolCalls || 0) > 0)
          }
          onRetry={
            details.input
              ? () => {
                  const applied =
                    events.some((e) => e.kind === 'applied') ||
                    (run.mode === 'direct' && (run.toolCalls || 0) > 0)
                  newTask({
                    ...details.input!.request,
                    taskId: taskIdOf(run),
                    previous: run.id,
                    ...(applied ? { mode: 'isolated' as const } : {}),
                    reviewComments: undefined,
                    resume: false,
                    directApproved: false,
                  })
                }
              : undefined
          }
          onSwitchAgent={
            details.input
              ? () => {
                  const applied =
                    events.some((e) => e.kind === 'applied') ||
                    (run.mode === 'direct' && (run.toolCalls || 0) > 0)
                  newTask({
                    ...details.input!.request,
                    taskId: taskIdOf(run),
                    previous: run.id,
                    agent: '',
                    runtime: '',
                    provider: '',
                    model: '',
                    ...(applied ? { mode: 'isolated' as const } : {}),
                    reviewComments: undefined,
                    resume: false,
                    directApproved: false,
                  })
                }
              : undefined
          }
          onOpenReview={run.mode === 'isolated' && run.started ? () => openTaskReview(run.id) : undefined}
        />
      )}
      {active &&
        run.status === 'waiting' &&
        permission &&
        (details.permissionLocal ? (
          <InteractionCard key={String(permission.data.id)} event={permission} />
        ) : (
          <div className="approval" role="status">
            <b>{String(permission.data.title)}</b>
            <p>
              Responda na instância que iniciou a tentativa
              {permission.data.ownerPid ? ' (processo ' + String(permission.data.ownerPid) + ')' : ''}.
            </p>
          </div>
        ))}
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
    ['Tarefa', taskIdOf(run)],
    ['ID nativo', run.nativeId || 'Desconhecido'],
    ...(run.proposalFrom ? [['Proposta de origem', short(run.proposalFrom)]] : []),
    ['Tentativa', run.attempt],
    ['Processo', run.pid || '—'],
    ['Artefatos', details.artifacts.join(', ')],
    ['Diretório', details.directory],
  ]
  return (
    <div className="stack">
      {run.replayedFrom && <small>Base reproduzida da execução {run.replayedFrom}</small>}
      {run.proposalFrom && (
        <div className="row">
          <small>Continuação da proposta {short(run.proposalFrom)}</small>
          <Button
            className="small flat"
            onClick={() =>
              selectRun(run.proposalFrom!, false, { taskId: taskIdOf(run), pushHistory: true })
            }
          >
            Ver proposta de origem
          </Button>
        </div>
      )}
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
    exportDraft(details, get().boot),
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
const taskSections: { id: TaskSection; label: string }[] = [
  { id: 'conversation', label: 'Conversa' },
  { id: 'plan', label: 'Plano' },
  { id: 'execution', label: 'Execução' },
  { id: 'changes', label: 'Alterações' },
  { id: 'checks', label: 'Testes' },
  { id: 'history', label: 'Histórico' },
]

function TaskSectionContent({
  section,
  run,
  context,
  taskRuns,
  taskId,
}: {
  section: TaskSection
  run: Run
  context?: TaskContext
  taskRuns: Run[]
  taskId: string
}) {
  const metrics = context?.metrics || aggregateTaskMetrics(taskRuns)
  if (section === 'plan') {
    const planSteps = Array.isArray(context?.plan?.steps) ? context!.plan!.steps : []
    return (
      <div className="task-panel stack">
        <div className="task-card">
          <h3>Objetivo da tarefa</h3>
          <p>{context?.objective || run.prompt}</p>
        </div>
        {planSteps.length > 0 && (
          <div className="task-card">
            <h3>Plano registrado</h3>
            <ul className="task-list">
              {planSteps.map((step, i) => {
                const entry = (step && typeof step === 'object' ? step : {}) as Record<string, unknown>
                const label = String(entry.content || entry.title || entry.name || JSON.stringify(step))
                const state = entry.status ? String(entry.status) : ''
                return (
                  <li key={i} className="row">
                    <span>{label}</span>
                    {state && <small className="muted">{state}</small>}
                  </li>
                )
              })}
            </ul>
          </div>
        )}
        {!!context?.flows.length && (
          <div className="task-card">
            <h3>Etapas dos fluxos</h3>
            {context.flows.map((flow) => (
              <div key={flow.id} className="stack">
                <div className="row">
                  <b>{flow.name}</b>
                  <small className="muted">{flow.status}</small>
                  <div className="grow" />
                  <Button className="small flat" icon={WorkflowIcon} onClick={() => openTaskFlow(flow.id)}>
                    Ver fluxo
                  </Button>
                </div>
                <ul className="task-list">
                  {flow.steps.map((s) => (
                    <li key={s.id} className="row">
                      <span>{s.name}</span>
                      <small className="muted">{s.state}</small>
                      {s.run && (
                        <Button
                          className="small flat"
                          onClick={() => selectRun(s.run!, false, { taskId, pushHistory: true })}
                        >
                          #{short(s.run)}
                        </Button>
                      )}
                    </li>
                  ))}
                </ul>
              </div>
            ))}
          </div>
        )}
        {!planSteps.length && !context?.flows.length && (
          <p className="muted">Nenhum plano estruturado emitido nesta tarefa até o momento.</p>
        )}
      </div>
    )
  }
  if (section === 'execution') {
    return (
      <div className="task-panel stack">
        <div className="task-summary-grid">
          <div className="task-card">
            <small className="muted">Tentativas</small>
            <b>{metrics.attempts}</b>
          </div>
          <div className="task-card">
            <small className="muted">Duração conhecida</small>
            <b>{metrics.durationMs != null ? elapsed(metrics.durationMs) : '—'}</b>
          </div>
          <div className="task-card">
            <small className="muted">Custo conhecido</small>
            <b>{metrics.cost != null ? 'US$ ' + metrics.cost.toFixed(4) : '—'}</b>
          </div>
          <div className="task-card">
            <small className="muted">Tokens / Ferramentas</small>
            <b>
              {metrics.tokens != null ? metrics.tokens + ' tok' : '—'} · {metrics.toolCalls} ferr.
            </b>
          </div>
        </div>
        {!!context?.agents.length && (
          <div className="task-card">
            <h3>Agentes e runtimes</h3>
            <ul className="task-list">
              {context.agents.map((a, i) => (
                <li key={i} className="row">
                  <span>
                    {a.agent || a.runtime} · {a.runtime}
                    {a.model ? ' · ' + a.model : ''}
                  </span>
                  <div className="grow" />
                  <small className="muted">{a.runs} tentativa(s)</small>
                </li>
              ))}
            </ul>
          </div>
        )}
        {!!context?.flows.length && (
          <div className="task-card">
            <h3>Fluxos vinculados</h3>
            <ul className="task-list">
              {context.flows.map((f) => (
                <li key={f.id} className="stack">
                  <div className="row">
                    <span>
                      {f.name} · {f.status}
                    </span>
                    <div className="grow" />
                    <Button className="small flat" icon={WorkflowIcon} onClick={() => openTaskFlow(f.id)}>
                      Abrir fluxo
                    </Button>
                  </div>
                  {f.steps
                    .filter((step) => step.run && step.state !== 'reused')
                    .map((step) => (
                      <div className="row wrap" key={step.id}>
                        <span>{step.name}</span>
                        <AdjustmentButton
                          name={step.name}
                          target={{
                            id: step.run!,
                            workspace: run.workspace,
                            taskId,
                            flowId: f.id,
                            stepId: step.id,
                          }}
                        />
                      </div>
                    ))}
                </li>
              ))}
            </ul>
          </div>
        )}
        {!!context?.approvals.length && (
          <div className="task-card">
            <h3>Aprovações ({context.approvals.length})</h3>
            <ul className="task-list">
              {context.approvals.map((a) => (
                <li key={a.id} className="row">
                  <span>
                    {a.title} · {a.agent}
                  </span>
                  <small className="muted">{resolutions[a.state] || a.state}</small>
                  <div className="grow" />
                  {a.runId && (
                    <Button
                      className="small flat"
                      onClick={() =>
                        selectRun(a.runId!, false, {
                          taskId,
                          section: 'conversation',
                          pushHistory: true,
                        })
                      }
                    >
                      Ver tentativa
                    </Button>
                  )}
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>
    )
  }
  if (section === 'changes') {
    const targetRunId = context?.latestIsolatedRunId || (run.mode === 'isolated' ? run.id : '')
    return (
      <div className="task-panel stack">
        <div className="row">
          <h3>Arquivos alterados ({context?.files.length ?? 0})</h3>
          <div className="grow" />
          {targetRunId && (
            <Button className="primary small" icon={FileDiff} onClick={() => openTaskReview(targetRunId)}>
              Abrir revisão
            </Button>
          )}
        </div>
        {context?.files.length ? (
          <ul className="task-list">
            {context.files.map((f) => (
              <li key={f.runId + ':' + f.path} className="row">
                <FileCode2 size={14} />
                <span>{f.path}</span>
                <div className="grow" />
                <small className="muted">{f.kind}</small>
              </li>
            ))}
          </ul>
        ) : (
          <p className="muted">Nenhuma alteração em cópia isolada registrada nesta tarefa.</p>
        )}
        {!!context?.comments.length && (
          <div className="task-card">
            <h3>Comentários de revisão ({context.comments.length})</h3>
            <ul className="task-list">
              {context.comments.map((c) => {
                const { deliveryLabel, resolutionLabel } = formatCommentStatus(c)
                return (
                  <li key={c.id} className="stack">
                    <div className="row wrap">
                      <small className="muted">
                        {c.path} · {formatCommentAnchor(c)} · {c.author} · #{short(c.runId)} ·{' '}
                        {timestamp(c.ts)}
                      </small>
                      <span
                        className={'comment-badge ' + (c.resolution === 'resolved' ? 'resolved' : 'open')}
                      >
                        {resolutionLabel}
                      </span>
                      <span className={'comment-badge ' + (c.delivery === 'sent' ? 'sent' : 'pending')}>
                        {deliveryLabel}
                      </span>
                      {c.sentRunId && (
                        <Button
                          className="small flat"
                          onClick={() =>
                            selectRun(c.sentRunId!, false, {
                              taskId,
                              section: 'conversation',
                              pushHistory: true,
                            })
                          }
                        >
                          Tentativa #{short(c.sentRunId)}
                        </Button>
                      )}
                      {!!c.replies.length && (
                        <small className="muted">{c.replies.length} resposta(s)</small>
                      )}
                    </div>
                    <span>{c.text}</span>
                  </li>
                )
              })}
            </ul>
          </div>
        )}
      </div>
    )
  }
  if (section === 'checks') {
    const sum = context?.checksSummary
    return (
      <div className="task-panel stack">
        {sum && (
          <div className="row wrap">
            <small className="muted">Total: {sum.total}</small>
            <small className="positive">Aprovados: {sum.passed}</small>
            <small className="negative">Falhas: {sum.failed}</small>
            {sum.uncertain > 0 && <small className="warning">Incertos: {sum.uncertain}</small>}
          </div>
        )}
        {context?.checks.length ? (
          context.checks.map((c) => (
            <details key={c.operation} className="task-card">
              <summary className={c.code === 0 && !c.uncertain ? 'positive' : 'negative'}>
                {c.uncertain ? 'Incerto' : 'Saída ' + c.code} · {c.command} · {elapsed(c.duration)} · #
                {short(c.runId)}
              </summary>
              <pre className="text-preview">{c.stdout + c.stderr}</pre>
            </details>
          ))
        ) : (
          <p className="muted">Nenhuma verificação executada nesta tarefa.</p>
        )}
      </div>
    )
  }
  return (
    <div className="task-panel stack">
      <h3>Tentativas da tarefa ({taskRuns.length})</h3>
      <ul className="task-list">
        {taskRuns.map((item) => (
          <li key={item.id}>
            <button
              className={'run-row ' + (item.id === run.id ? 'selected' : '')}
              onClick={() =>
                selectRun(item.id, false, { taskId, section: 'conversation', pushHistory: true })
              }
            >
              <div className="row">
                <StatusBadge run={item} compact />
                <b>
                  #{item.attempt} · {item.agent || item.runtime} ({item.runtime})
                </b>
                <div className="grow" />
                <small className="muted">
                  {item.started
                    ? elapsed((item.finished ?? Date.now()) - item.started)
                    : timestamp(item.created)}
                  {item.cost != null ? ' · US$ ' + item.cost.toFixed(4) : ''}
                </small>
              </div>
              <small>{item.prompt}</small>
              <small className="muted">
                Sessão {short(item.session)}
                {item.previous ? ' · Continuação de ' + short(item.previous) : ''}
                {item.proposalFrom ? ' · Proposta ' + short(item.proposalFrom) : ''}
                {item.replayedFrom ? ' · Reproduzida de ' + short(item.replayedFrom) : ''}
                {item.flow ? ' · Fluxo ' + short(item.flow) : ''}
                {item.step ? ' (' + item.step + ')' : ''}
              </small>
            </button>
          </li>
        ))}
      </ul>
    </div>
  )
}

function Thread({ run, compact }: { run: Run; compact: boolean }) {
  const details = useDetails(run.id)
  const taskId = taskIdOf(run)
  const taskContext = useApp((s) => (s.taskContext?.taskId === taskId ? s.taskContext : undefined))
  const allRuns = useApp((s) => s.runs)
  const taskRuns = taskContext?.runs?.length ? taskContext.runs : taskRunsOf(allRuns, taskId)
  const navBack = useApp((s) => s.navBack)
  const navForward = useApp((s) => s.navForward)
  const activeSection = useApp((s) => s.layout.taskSections?.[taskId] || 'conversation')
  const section: TaskSection = compact ? 'conversation' : activeSection
  const contextRevision = taskContextRevision(details?.events)
  const [info, inspect] = useState(false)
  const text = useApp((s) => s.replies[run.id] || '')
  const change = (value: string) => setReply(run, value)
  const [sending, busy] = useState(false)
  const [history, showHistory] = useState(false)
  const [proposalPrompt, setProposalPrompt] = useState<{
    check: ProposalCheck
    mode: 'send' | 'compose'
  }>()
  const scroll = useRef<HTMLDivElement>(null)
  const follow = useRef(true)
  const [paused, pause] = useState(false)
  const live = activeRun(run)
  const previous = run.previous
  const resume = !!run.nativeId && !!details?.input?.capabilities.resume
  const isLocalIsolated =
    run.mode === 'isolated' &&
    !live &&
    !!details?.artifacts.includes('base.json') &&
    !details?.artifacts.includes('remote-base.json')
  useEffect(() => {
    if (taskId) void loadTaskContext(taskId)
  }, [taskId, run.id, run.status, run.revision, contextRevision])
  useEffect(() => {
    if (!live || section !== 'conversation' || history || paused || !follow.current) return
    const frame = requestAnimationFrame(() => {
      const area = scroll.current
      if (area && follow.current) area.scrollTop = area.scrollHeight
    })
    return () => cancelAnimationFrame(frame)
  }, [details?.events.at(-1)?.seq, live, history, paused, section])
  async function launchFromThread(options: {
    proposalFrom?: string
    proposalVersion?: string
    proposalConflict?: ProposalConflictPolicy
  }) {
    if (!details?.input) return
    const next = await startTask(
      {
        ...details.input.request,
        webEvidence: undefined,
        webApproval: undefined,
        taskId,
        root: run.root,
        mode: options.proposalFrom ? 'isolated' : details.input.request.mode,
        excerpt: undefined,
        prompt: text,
        previous: run.id,
        proposalFrom: options.proposalFrom,
        proposalVersion: options.proposalVersion,
        proposalConflict: options.proposalConflict,
        inputs: [],
        sources: [],
        resume: false,
        directApproved: false,
      },
      { fromComposer: false },
    )
    if (!next || ['blocked', 'failed'].includes(next.status)) return
    if (get().replies[run.id] === text) change('')
  }
  async function send() {
    if (!text.trim() || sending || live || !details?.input) return
    busy(true)
    try {
      if (isLocalIsolated) {
        const check = await checkProposal(run, {
          root: details.input.request.root,
          mode: 'isolated',
        })
        if (check.requiresDecision) {
          setProposalPrompt({ check, mode: 'send' })
          return
        }
        await launchFromThread({
          proposalFrom: run.id,
          proposalVersion: check.version,
          proposalConflict: 'fail',
        })
      } else {
        await launchFromThread({})
      }
    } finally {
      busy(false)
    }
  }
  async function startFromProposalAction() {
    if (sending) return
    busy(true)
    try {
      const check = await checkProposal(run, { root: run.root, mode: 'isolated' })
      if (check.requiresDecision) {
        setProposalPrompt({ check, mode: 'compose' })
        return
      }
      await continueFromProposal(run, {
        version: check.version,
        conflictPolicy: 'fail',
      })
    } finally {
      busy(false)
    }
  }
  async function confirmProposalDecision(
    policy: ProposalConflictPolicy,
    version: string,
    withoutCopy = false,
  ) {
    const mode = proposalPrompt?.mode
    if (!mode || sending) return
    busy(true)
    try {
      if (mode === 'send') {
        await launchFromThread(
          withoutCopy
            ? {}
            : {
                proposalFrom: run.id,
                proposalVersion: version,
                proposalConflict: policy,
              },
        )
      } else {
        await continueFromProposal(run, {
          version,
          conflictPolicy: policy,
          withoutCopy,
        })
      }
      setProposalPrompt(undefined)
    } finally {
      busy(false)
    }
  }
  async function retryReviewComments() {
    if (sending || !details?.input?.reviewComments?.length || !run.proposalFrom) return
    busy(true)
    try {
      const sourceRun =
        get().runs.find((r) => r.id === run.proposalFrom) ||
        (await call<Run>('run', { id: run.proposalFrom }))
      const check = await checkProposal(sourceRun, { root: sourceRun.root, mode: 'isolated' })
      if (check.requiresDecision) {
        openTaskReview(sourceRun.id)
        message('Confira a proposta na revisão antes de reenviar os comentários.')
        return
      }
      const nextRequest = buildReviewAdjustRequest({
        run: sourceRun,
        detailsRequest: details.input.request,
        config: get().config,
        commentIds: details.input.reviewComments.map((c) => c.id),
        proposalVersion: check.version,
        conflictPolicy: 'fail',
        prompt: details.input.request.prompt,
      })
      await startReviewAdjustments(nextRequest)
    } finally {
      busy(false)
    }
  }
  const githubUrl = run.githubUrl ?? taskRuns.find((attempt) => attempt.githubUrl)?.githubUrl
  const linkedFlowId = run.flow || taskContext?.latestFlowId || ''
  const linkedReviewId =
    (run.mode === 'isolated' && !live && run.started ? run.id : '') || taskContext?.latestIsolatedRunId
  return (
    <div className="thread">
      <div className="thread-head">
        <div className="row">
          {navBack.length > 0 && <IconButton title="Voltar" icon={ArrowLeft} onClick={() => goBack()} />}
          {!compact && navForward.length > 0 && (
            <IconButton title="Avançar" icon={ArrowRight} onClick={() => goForward()} />
          )}
          <b>{compact ? run.runtime : taskContext?.title || run.runtime}</b>
          <span className="muted">
            #{run.attempt} · {short(run.id)}
          </span>
          <div className="grow" />
          {taskRuns.length > 1 && (
            <select
              className="attempt-select"
              aria-label="Tentativa da tarefa"
              value={run.id}
              onChange={(e) => selectRun(e.target.value, !compact, { taskId, pushHistory: true })}
            >
              {taskRuns.map((item) => (
                <option key={item.id} value={item.id}>
                  #{item.attempt} · {item.runtime}
                </option>
              ))}
            </select>
          )}
          {!compact && linkedFlowId && (
            <IconButton
              title="Ver fluxo da tarefa"
              icon={WorkflowIcon}
              onClick={() => openTaskFlow(linkedFlowId)}
            />
          )}
          {!compact && linkedReviewId && (
            <IconButton
              title="Abrir revisão da tarefa"
              icon={FileDiff}
              onClick={() => openTaskReview(linkedReviewId)}
            />
          )}
          <IconButton title="Inspecionar execução" icon={Info} onClick={() => inspect(true)} />
          {compact && (
            <IconButton title="Expandir execução" icon={ArrowUpRight} onClick={() => navigate('runs')} />
          )}
        </div>
        <div className="row wrap">
          {githubUrl && (
            <a className="button small" href={githubUrl} target="_blank" rel="noreferrer noopener">
              GitHub · {githubUrl.slice('https://github.com/'.length)}
            </a>
          )}
          <AdjustmentButton target={{ id: run.id, workspace: run.workspace, taskId }} />
          <FlowLaunch
            key={run.id}
            instruction={text}
            runs={[run, ...taskRuns.filter((r) => r.id !== run.id)]}
            sources={details?.input?.request.sources}
            taskId={taskId}
            sourceRun={run.id}
            result={run.status === 'completed' ? details?.result : undefined}
          />
        </div>
        <RunProgress
          run={run}
          details={details}
          showDecision={
            section === 'conversation'
              ? () => {
                  const decision = scroll.current?.querySelector<HTMLElement>('.thread-decision')
                  decision?.focus()
                  decision?.scrollIntoView({ block: 'nearest' })
                }
              : () => setTaskSection(taskId, 'conversation')
          }
        />
        {!compact && (
          <div className="task-tabs" role="tablist" aria-label="Seções da tarefa">
            {taskSections.map((tab, idx) => (
              <button
                key={tab.id}
                role="tab"
                aria-selected={section === tab.id}
                tabIndex={section === tab.id ? 0 : -1}
                className={section === tab.id ? 'selected' : ''}
                onClick={() => setTaskSection(taskId, tab.id)}
                onKeyDown={(e) => {
                  if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return
                  e.preventDefault()
                  const nextIdx =
                    (idx + (e.key === 'ArrowRight' ? 1 : -1) + taskSections.length) % taskSections.length
                  setTaskSection(taskId, taskSections[nextIdx].id)
                  const container = e.currentTarget.parentElement
                  const buttons = container?.querySelectorAll<HTMLButtonElement>('[role="tab"]')
                  buttons?.[nextIdx]?.focus()
                }}
              >
                {tab.label}
                {tab.id === 'changes' && taskContext?.files.length ? ` (${taskContext.files.length})` : ''}
                {tab.id === 'checks' && taskContext?.checksSummary.total
                  ? ` (${taskContext.checksSummary.total})`
                  : ''}
                {tab.id === 'history' && taskRuns.length > 1 ? ` (${taskRuns.length})` : ''}
              </button>
            ))}
          </div>
        )}
      </div>
      <div
        className="scroll thread-body"
        ref={scroll}
        onScroll={(e) => {
          const area = e.currentTarget
          if (section !== 'conversation') return
          follow.current = area.scrollHeight - area.clientHeight - area.scrollTop < 40
          if (live || paused) pause(!follow.current)
        }}
      >
        {section !== 'conversation' ? (
          <TaskSectionContent
            section={section}
            run={run}
            context={taskContext}
            taskRuns={taskRuns}
            taskId={taskId}
          />
        ) : details ? (
          <>
            <RunLineage run={run} />
            {run.parent && (
              <button
                className="event-link"
                onClick={() => selectRun(run.parent!, false, { taskId, pushHistory: true })}
              >
                Ver execução de origem
              </button>
            )}
            {run.proposalFrom && (
              <button
                className="event-link"
                onClick={() => selectRun(run.proposalFrom!, !compact, { taskId, pushHistory: true })}
              >
                <Layers3 size={14} />
                Ver proposta de origem ({short(run.proposalFrom)})
              </button>
            )}
            {previous && <Transcript run={run} />}
            {!!details.input?.reviewComments?.length && (
              <div className="task-card review-comments-sent-card">
                <div className="row wrap">
                  <b>Comentários de revisão incluídos ({details.input.reviewComments.length})</b>
                  <span
                    className={
                      'comment-badge ' +
                      (run.status === 'completed' ? 'sent' : live ? 'inflight' : 'pending')
                    }
                  >
                    {run.status === 'completed'
                      ? 'Enviados na conclusão'
                      : live
                        ? 'Em processamento'
                        : 'Mantidos pendentes'}
                  </span>
                </div>
                <ul className="task-list">
                  {details.input.reviewComments.map((c) => (
                    <li key={c.id} className="stack">
                      <small className="muted">
                        {c.path} · {formatCommentAnchor(c)} · v.{short(c.version)}
                      </small>
                      <span>{c.text}</span>
                    </li>
                  ))}
                </ul>
                {!live && run.status !== 'completed' && run.proposalFrom && (
                  <div className="row wrap">
                    <Button
                      className="small primary"
                      icon={RefreshCw}
                      disabled={sending}
                      onClick={() => void retryReviewComments().catch(fail)}
                    >
                      Repetir envio dos comentários
                    </Button>
                    <Button
                      className="small"
                      icon={FileDiff}
                      onClick={() => openTaskReview(run.proposalFrom!)}
                    >
                      Abrir revisão da proposta
                    </Button>
                  </div>
                )}
              </div>
            )}
            <Conversation details={details} run={run} paused={paused} />
            <button className="show-more" aria-expanded={history} onClick={() => showHistory(!history)}>
              <ListTree size={14} />
              Eventos da execução ({details.events.length})
            </button>
            {history && <EventHistory id={run.id} events={details.events} />}
            {!live && details.run.status === run.status && (
              <div className="row wrap run-actions">
                {run.status === 'completed' && details.input?.request.excerpt && !!details.result && (
                  <ExcerptReview details={details} />
                )}
                {isLocalIsolated && (
                  <>
                    <Button icon={FileDiff} onClick={() => openTaskReview(run.id)}>
                      Revisar
                    </Button>
                    <Button
                      icon={Layers3}
                      disabled={sending}
                      onClick={() => void startFromProposalAction().catch(fail)}
                    >
                      Continuar da proposta
                    </Button>
                  </>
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
                        taskId,
                        previous: run.id,
                        reviewComments: undefined,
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
      {section === 'conversation' && (
        <div className="thread-footer">
          {paused && (
            <Button
              className="small"
              onClick={() => {
                follow.current = true
                showHistory(false)
                pause(false)
                requestAnimationFrame(() => {
                  if (scroll.current && follow.current)
                    scroll.current.scrollTop = scroll.current.scrollHeight
                })
              }}
            >
              Voltar à atividade recente
            </Button>
          )}
          {!live && (
            <div className="task-input">
              <textarea
                aria-label="Mensagem"
                placeholder="Continuar com o contexto anterior…"
                rows={2}
                value={text}
                onChange={(e) => change(e.target.value)}
                onBlur={() => void persistDraft().catch(fail)}
                onKeyDown={(e) => {
                  if (!composingText(e.nativeEvent) && e.key === 'Enter' && (e.ctrlKey || e.metaKey))
                    void send().catch(fail)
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
        </div>
      )}
      {info && details && (
        <Dialog title="Detalhes da execução" onClose={() => inspect(false)} wide>
          <Metadata run={run} details={details} />
        </Dialog>
      )}
      {proposalPrompt && (
        <ProposalDecisionDialog
          check={proposalPrompt.check}
          busy={sending}
          onCancel={() => setProposalPrompt(undefined)}
          onConfirm={(policy, version) => void confirmProposalDecision(policy, version, false).catch(fail)}
          onFallbackWithoutCopy={() => void confirmProposalDecision('fail', '', true).catch(fail)}
        />
      )}
    </div>
  )
}
export function Assistant({ hidden, width }: { hidden: boolean; width: number }) {
  const runs = useApp((s) => s.runs)
  const page = useApp((s) => s.page)
  const currentLayout = useApp((s) => s.layout)
  const task = useApp((s) => s.task)
  const id = currentLayout.selection
  const run = runs.find((r) => r.id === id)
  const open = useApp((s) => s.taskOpen)
  const history = useApp((s) => s.assistantHistory)
  const hasDraft = hasTaskDraft(task, currentLayout)
  const composerVisible = isComposerVisible({
    page,
    layout: currentLayout,
    runs,
    taskOpen: open,
    assistantHistory: history,
  })
  return (
    <aside className="assistant" aria-label="Agente" hidden={hidden} style={{ width }}>
      <div className="side-head">
        <MessageSquare size={15} />
        <b>Agente</b>
        <div className="grow" />
        <IconButton
          icon={History}
          title="Histórico de tarefas"
          onClick={() => set({ assistantHistory: !history })}
        />
        <IconButton
          icon={Plus}
          title={!composerVisible && hasDraft ? 'Voltar ao rascunho da tarefa' : 'Nova tarefa'}
          className={!composerVisible && hasDraft ? 'has-draft' : ''}
          onClick={() => newTask()}
        />
        <PanelMaximize panel="assistant" name="agente" />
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
            if ((e.target as Element).closest('.run-row')) set({ assistantHistory: false })
          }}
        >
          <SessionList />
        </div>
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
