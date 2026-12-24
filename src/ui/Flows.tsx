import { describeFlowLimits, type FlowLimits } from '../lib/flowLimits'
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import {
  AlertCircle,
  ArrowDown,
  ArrowLeft,
  ArrowUp,
  ArrowUpRight,
  Copy,
  Link2,
  ListTree,
  Pencil,
  Braces,
  Check,
  Download,
  GitMerge,
  Upload,
  FileDiff,
  History,
  Play,
  Plus,
  RotateCcw,
  Save,
  ShieldCheck,
  Sparkles,
  Square,
  Trash2,
  Workflow as Graph,
  X,
} from 'lucide-react'
import { AdjustmentButton } from './RunAdjustment'
import { InteractionCard } from './Interaction'
import { RunProgress, useDetails } from './RunProgress'
import { EventHistory } from './RunEvents'
import { AddWorkflowStepDialog, FlowOverview, NewWorkflowDialog } from './FlowBuilderDialogs'
import { pendingPermission, flowLevels } from '../lib/runs'
import {
  connectSteps,
  copyWorkflow,
  disconnectSteps,
  duplicateStep,
  flowEdges,
  moveStep,
  removeStep,
  validateWorkflowLocal,
  withDependencies,
  type FlowValidationIssue,
} from '../lib/flows'
import { capabilities, handoffOptions } from './Composer'
import { call, describe, on } from '../lib/bridge'
import {
  basename,
  fail,
  get,
  goBack,
  layout,
  message,
  openTaskRuns,
  openTaskReview,
  requestText,
  runtimeOptions,
  saveFlows,
  selectRun,
  short,
  timestamp,
  trust,
  useApp,
} from '../lib/store'
import type { BrowserPlan, FlowBatch, Run, Step, TransferItem, TransferKind, Workflow } from '../lib/types'
import { Button, CheckList, Dialog, Field, IconButton, PageTitle, Select, StatusIndicator } from './common'
import { TransferItems, transferLabels } from './Transfer'
import { Combine } from './Review'
import { FlowTriggers } from './FlowTriggers'
import { FlowOrchestration } from './FlowOrchestration'
import canteiro from '../../examples/orbita/.ade/flows/canteiro.json'

function BrowserEditor({ plan, onChange }: { plan: BrowserPlan; onChange: (plan: BrowserPlan) => void }) {
  const change = (value: Partial<BrowserPlan>) => onChange({ ...plan, ...value })
  return (
    <fieldset className="stack">
      <legend>Roteiro do navegador</legend>
      <Field
        label="Pasta pública"
        hint="Pasta com index.html na cópia da entrega, após o comando. O preview usa uma porta local automática."
      >
        <input
          aria-label="Pasta pública"
          value={plan.folder}
          onChange={(e) => change({ folder: e.target.value })}
        />
      </Field>
      <Field label="Página inicial">
        <input
          aria-label="Página inicial"
          value={plan.path}
          onChange={(e) => change({ path: e.target.value })}
        />
      </Field>
      {plan.steps.map((step, index) => (
        <fieldset key={index}>
          <legend>Ação {index + 1}</legend>
          <Select
            label={'Ação do navegador ' + (index + 1)}
            value={step.action}
            options={[
              { id: 'click', name: 'Clicar' },
              { id: 'fill', name: 'Preencher' },
              { id: 'assertText', name: 'Conferir texto' },
            ]}
            onChange={(action) =>
              change({
                steps: plan.steps.map((s, i) =>
                  i !== index
                    ? s
                    : action === 'click'
                      ? { action, selector: s.selector }
                      : {
                          action: action as 'fill' | 'assertText',
                          selector: s.selector,
                          value: 'value' in s ? s.value : '',
                        },
                ),
              })
            }
          />
          <Field label="Seletor CSS">
            <input
              aria-label={'Seletor da ação ' + (index + 1)}
              value={step.selector}
              onChange={(e) =>
                change({
                  steps: plan.steps.map((s, i) => (i === index ? { ...s, selector: e.target.value } : s)),
                })
              }
            />
          </Field>
          {'value' in step && (
            <Field label={step.action === 'fill' ? 'Valor' : 'Texto esperado'}>
              <input
                aria-label={'Valor da ação ' + (index + 1)}
                value={step.value}
                onChange={(e) =>
                  change({
                    steps: plan.steps.map((s, i) => (i === index ? { ...s, value: e.target.value } : s)),
                  })
                }
              />
            </Field>
          )}
          <Button onClick={() => change({ steps: plan.steps.filter((_, i) => i !== index) })}>
            Remover ação {index + 1}
          </Button>
        </fieldset>
      ))}
      <Button
        disabled={plan.steps.length >= 20}
        onClick={() =>
          change({ steps: [...plan.steps, { action: 'assertText', selector: 'body', value: '' }] })
        }
      >
        Adicionar ação do navegador
      </Button>
      <label className="check">
        <input
          type="checkbox"
          checked={plan.screenshot}
          onChange={(e) => change({ screenshot: e.target.checked })}
        />
        Guardar captura de tela
      </label>
      <small>
        Chrome/Chromium e Node.js locais. Somente a origem do preview; cada conferência aguarda até 3 s, com
        limite total de 20 s. Console e captura podem conter dados privados: revise antes de compartilhar.
      </small>
    </fieldset>
  )
}

type Executor = {
  limits?: FlowLimits
  agent: string
  runtime: string
  model: string
  provider: string | null
  endpoint: string | null
  environment: string
  environmentKind: string
  target: string
  root: number
  mode: 'read' | 'isolated'
  timeout: number
  tools: string[]
  required: string[]
  capabilities: Record<string, boolean | null>
  blocked: string[]
  sharing?: Partial<Record<string, TransferKind[]>>
}
type TransferPreview = {
  token: string
  destination: Executor
  rootPath: string
  executable?: string
  image?: string
  path?: string
  items: { item: TransferItem }[]
  prompt: string
}
type Reconciliation = {
  attempt: string
  reason: string
  evidence: unknown
  token: string
  canRetry: boolean
}
const labels: Record<string, string> = {
  pending: 'Aguardando',
  queued: 'Na fila',
  cancelling: 'Cancelando',
  skipped: 'Ignorada',
  reused: 'Reaproveitada',
  running: 'Em execução',
  failed: 'Falhou',
  completed: 'Concluída',
  approval: 'Aguardando aprovação',
  waiting: 'Aguardando decisão',
  cancelled: 'Cancelada',
  interrupted: 'Interrompida',
  dispatching: 'Preparando execução',
  uncertain: 'Efeito sem confirmação',
  invalid: 'Checkpoint inválido',
}
const newStep = (n: number): Step => ({
  id: 'etapa-' + n,
  name: 'Etapa ' + n,
  after: [],
  condition: 'success',
  approval: false,
  attempts: 1,
  task: { prompt: '', runtime: 'claude', root: 0, environment: 'local', mode: 'read' },
})
const empty = (): Workflow => ({
  id: 'fluxo-' + crypto.randomUUID().slice(0, 6),
  version: 3,
  name: 'Novo fluxo',
  timeout: 900,
  maxCost: null,
  steps: [newStep(1)],
})
const live = (b?: FlowBatch) => b?.status === 'running' || b?.status === 'waiting'

function FlowMonitor({
  batch,
  approve,
  reviewTransfer,
  retry,
}: {
  batch: FlowBatch
  approve: (step: string, allow: boolean) => void
  reviewTransfer: (step: string, approval: string) => void
  retry: (step: string) => void
}) {
  const [selected, select] = useState('')
  const runs = useApp((s) => s.runs)
  const [decision, openDecision] = useState(false)
  const [technical, showTechnical] = useState(false)
  const stages = flowLevels(batch.spec.steps)
  const step =
    batch.spec.steps.find((s) => s.id === selected) ||
    batch.spec.steps.find((s) => batch.nodes[s.id]?.state === 'approval') ||
    batch.spec.steps.find((s) => batch.nodes[s.id]?.state === 'running') ||
    batch.spec.steps[0]
  const node = batch.nodes[step.id]
  const needsTransfer = Object.values(step.transfer || {}).some((items) => items?.length)
  const details = useDetails(node?.run)
  const shown = runs.find((run) => run.id === node?.run) || details?.run
  const permission =
    shown?.status === 'waiting' && details?.run.status === 'waiting'
      ? pendingPermission(details.events)
      : undefined
  function choose(id: string) {
    select(id)
    openDecision(false)
    showTechnical(false)
  }
  return (
    <div className="flow-monitor grow">
      <section className="flow-board scroll" aria-label="Grafo da execução" tabIndex={0}>
        <div className="row wrap">
          <h2>{batch.spec.name}</h2>
          <span className={'status ' + batch.status}>
            <StatusIndicator state={batch.status} />
            {labels[batch.status] || batch.status}
          </span>
        </div>
        <div className="flow-graph">
          {stages.map((level, i) => (
            <ol key={i} className="flow-level">
              {level.map((item) => {
                const row = batch.nodes[item.id]
                const run = runs.find((r) => r.id === row?.run)
                const state = row?.state === 'running' && run ? run.status : row?.state || 'pending'
                return (
                  <li
                    key={item.id}
                    className={'step-node ' + (item.id === step.id ? 'selected' : '')}
                    data-step={item.id}
                  >
                    <button aria-pressed={item.id === step.id} onClick={() => choose(item.id)}>
                      <b>{item.name}</b>
                      <small>{item.task.agent || item.task.runtime || 'Agente'}</small>
                      <span className="node-info">
                        <span className={'status ' + state}>
                          <StatusIndicator state={state} />
                          {labels[state] || state}
                        </span>
                      </span>
                      {row?.error && state === 'failed' && (
                        <small className="negative">Ver erro da etapa</small>
                      )}
                    </button>
                    {!!item.after.length && (
                      <div className="flow-edges" aria-label="Etapas de origem">
                        {item.after.map((id) => (
                          <Button
                            key={id}
                            className="flat small"
                            icon={ArrowLeft}
                            onClick={() => choose(id)}
                          >
                            {batch.spec.steps.find((s) => s.id === id)?.name || id}
                          </Button>
                        ))}
                      </div>
                    )}
                  </li>
                )
              })}
            </ol>
          ))}
        </div>
      </section>
      <aside className="flow-detail scroll stack" aria-label="Detalhes da etapa">
        <h2>{step.name}</h2>
        <p>{step.task.prompt}</p>
        {(step.task.agent || step.task.runtime) && (
          <small className="muted">
            {step.task.agent || step.task.runtime} · {step.task.environment || 'local'}
          </small>
        )}
        {node?.state === 'approval' && (
          <div className="stack notice">
            <small>A etapa depende da sua aprovação para começar.</small>
            <div className="row wrap">
              {needsTransfer && node.approvalId ? (
                <Button className="primary small" onClick={() => reviewTransfer(step.id, node.approvalId!)}>
                  Revisar transferência
                </Button>
              ) : (
                <Button icon={Check} className="primary small" onClick={() => approve(step.id, true)}>
                  Aprovar
                </Button>
              )}
              <IconButton icon={X} title="Recusar" onClick={() => approve(step.id, false)} />
            </div>
          </div>
        )}
        {node?.run && shown && (
          <RunProgress
            key={'progress-' + node.run}
            run={shown}
            details={details}
            full
            showDecision={() => openDecision(true)}
          />
        )}
        {permission &&
          decision &&
          (details?.permissionLocal !== false ? (
            <InteractionCard key={String(permission.data.id)} event={permission} />
          ) : (
            <p className="notice">Responda na instância que iniciou a tentativa.</p>
          ))}
        {node?.error && node.error !== shown?.error && <p className="error-block">{node.error}</p>}
        <div className="row wrap">
          {node?.run && (
            <>
              <Button
                className="small"
                icon={ArrowUpRight}
                onClick={() => selectRun(node.run!, true, { pushHistory: true })}
              >
                Abrir conversa
              </Button>
              {node.state !== 'reused' && (
                <AdjustmentButton
                  name={step.name}
                  target={{
                    id: node.run,
                    workspace: batch.workspace,
                    taskId: batch.taskId || undefined,
                    flowId: batch.id,
                    stepId: step.id,
                  }}
                />
              )}
              {step.task.mode === 'isolated' && ['completed', 'reused'].includes(node.state) && (
                <IconButton
                  icon={FileDiff}
                  title="Revisar alterações da etapa"
                  onClick={() => openTaskReview(node.run!)}
                />
              )}
            </>
          )}
          {!live(batch) && !Object.values(batch.nodes).some((row) => row.state === 'uncertain') && (
            <Button
              className="small"
              title="Reexecutar etapa"
              icon={RotateCcw}
              onClick={() => retry(step.id)}
            >
              Reexecutar etapa
            </Button>
          )}
        </div>
        {details && (
          <details
            key={'events-' + details.run.id}
            className="flow-technical"
            onToggle={(e) => showTechnical(e.currentTarget.open)}
          >
            <summary>Eventos da execução</summary>
            {technical && <EventHistory id={details.run.id} events={details.events} />}
          </details>
        )}
      </aside>
    </div>
  )
}

type MeasuredEdge = {
  key: string
  from: string
  to: string
  condition: Step['condition']
  d: string
}

function FlowCanvas({
  spec,
  selectedIndex,
  issues,
  connectingFrom,
  onSelectStep,
  onConnect,
  onDisconnect,
  onToggleConnect,
  onCancelConnect,
  onMoveStep,
}: {
  spec: Workflow
  selectedIndex: number
  issues: FlowValidationIssue[]
  connectingFrom: string | null
  onSelectStep: (index: number) => void
  onConnect: (sourceId: string, targetId: string) => void
  onDisconnect: (sourceId: string, targetId: string) => void
  onToggleConnect: (stepId: string) => void
  onCancelConnect: () => void
  onMoveStep: (fromIndex: number, toIndex: number) => void
}) {
  const wrapRef = useRef<HTMLDivElement>(null)
  const [draggingId, setDraggingId] = useState<string | null>(null)
  const [dropTargetId, setDropTargetId] = useState<string | null>(null)
  const [svgSize, setSvgSize] = useState({ width: 0, height: 0 })
  const [edges, setEdges] = useState<MeasuredEdge[]>([])
  const levels = useMemo(() => flowLevels(spec.steps), [spec.steps])
  const indexById = useMemo(() => new Map(spec.steps.map((s, idx) => [s.id, idx])), [spec.steps])
  const stepById = useMemo(() => new Map(spec.steps.map((s) => [s.id, s])), [spec.steps])
  const issueStepIds = useMemo(
    () => new Set(issues.map((i) => i.stepId).filter(Boolean) as string[]),
    [issues],
  )
  const rawEdges = useMemo(() => flowEdges(spec.steps), [spec.steps])

  useLayoutEffect(() => {
    const wrap = wrapRef.current
    if (!wrap) return
    const measure = () => {
      const wrapRect = wrap.getBoundingClientRect()
      const width = Math.max(wrap.scrollWidth, Math.round(wrapRect.width))
      const height = Math.max(wrap.scrollHeight, Math.round(wrapRect.height))
      setSvgSize((prev) => (prev.width === width && prev.height === height ? prev : { width, height }))
      const next: MeasuredEdge[] = []
      for (const edge of rawEdges) {
        const fromEl = wrap.querySelector<HTMLElement>(`[data-edit-step="${CSS.escape(edge.from)}"]`)
        const toEl = wrap.querySelector<HTMLElement>(`[data-edit-step="${CSS.escape(edge.to)}"]`)
        if (!fromEl || !toEl) continue
        const a = fromEl.getBoundingClientRect()
        const b = toEl.getBoundingClientRect()
        const x1 = a.right - wrapRect.left + wrap.scrollLeft
        const y1 = a.top - wrapRect.top + wrap.scrollTop + a.height / 2
        const x2 = b.left - wrapRect.left + wrap.scrollLeft
        const y2 = b.top - wrapRect.top + wrap.scrollTop + b.height / 2
        const dx = Math.max(28, Math.abs(x2 - x1) * 0.45)
        const d = `M ${x1} ${y1} C ${x1 + dx} ${y1}, ${x2 - dx} ${y2}, ${x2} ${y2}`
        next.push({ ...edge, key: `${edge.from}->${edge.to}`, d })
      }
      setEdges(next)
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(wrap)
    wrap.querySelectorAll<HTMLElement>('[data-edit-step]').forEach((el) => observer.observe(el))
    return () => observer.disconnect()
  }, [rawEdges, levels, spec.steps])

  function focusSibling(currentId: string, key: string) {
    const wrap = wrapRef.current
    if (!wrap) return
    if (key === 'ArrowRight' || key === 'ArrowLeft') {
      const levelIdx = levels.findIndex((lvl) => lvl.some((s) => s.id === currentId))
      if (levelIdx < 0) return
      const nextLevel = levels[levelIdx + (key === 'ArrowRight' ? 1 : -1)]
      const target = nextLevel?.[0]
      if (target) {
        wrap
          .querySelector<HTMLButtonElement>(`[data-edit-step="${CSS.escape(target.id)}"] .flow-node-select`)
          ?.focus()
      }
    } else if (key === 'ArrowDown' || key === 'ArrowUp') {
      const level = levels.find((lvl) => lvl.some((s) => s.id === currentId))
      if (!level) return
      const pos = level.findIndex((s) => s.id === currentId)
      const target = level[(pos + (key === 'ArrowDown' ? 1 : -1) + level.length) % level.length]
      if (target) {
        wrap
          .querySelector<HTMLButtonElement>(`[data-edit-step="${CSS.escape(target.id)}"] .flow-node-select`)
          ?.focus()
      }
    }
  }

  return (
    <div
      className="flow-canvas-wrap scroll"
      ref={wrapRef}
      tabIndex={-1}
      aria-label="Diagrama visual do fluxo"
      onKeyDown={(e) => {
        if (e.key === 'Escape' && connectingFrom) {
          e.preventDefault()
          onCancelConnect()
        }
      }}
    >
      {connectingFrom && (
        <div className="notice flow-connect-banner" role="status">
          <Link2 size={15} aria-hidden="true" />
          <span>
            Conectando a partir de <b>{stepById.get(connectingFrom)?.name || connectingFrom}</b>. Escolha a
            etapa de destino ou pressione Esc.
          </span>
          <div className="grow" />
          <Button className="small" onClick={onCancelConnect}>
            Cancelar conexão
          </Button>
        </div>
      )}
      <div className="flow-canvas-stage">
        {svgSize.width > 0 && svgSize.height > 0 && (
          <svg className="flow-svg-edges" width={svgSize.width} height={svgSize.height} aria-hidden="true">
            <defs>
              <marker
                id="flow-arrow-success"
                markerWidth="8"
                markerHeight="8"
                refX="7"
                refY="4"
                orient="auto"
              >
                <path d="M 0 1 L 7 4 L 0 7 z" fill="#48d7b0" />
              </marker>
              <marker
                id="flow-arrow-failure"
                markerWidth="8"
                markerHeight="8"
                refX="7"
                refY="4"
                orient="auto"
              >
                <path d="M 0 1 L 7 4 L 0 7 z" fill="#f87171" />
              </marker>
              <marker
                id="flow-arrow-always"
                markerWidth="8"
                markerHeight="8"
                refX="7"
                refY="4"
                orient="auto"
              >
                <path d="M 0 1 L 7 4 L 0 7 z" fill="#60a5fa" />
              </marker>
            </defs>
            {edges.map((edge) => (
              <path
                key={edge.key}
                d={edge.d}
                className={'flow-svg-path ' + edge.condition}
                markerEnd={`url(#flow-arrow-${edge.condition})`}
              />
            ))}
          </svg>
        )}
        <div className="flow-canvas-levels">
          {levels.map((level, levelIdx) => (
            <div key={levelIdx} className="flow-canvas-column">
              <div className="row wrap flow-column-head">
                <small className="muted">Etapa {levelIdx + 1}</small>
                {level.length > 1 && <span className="comment-badge side-new">Paralelo</span>}
              </div>
              <ol className="flow-level">
                {level.map((item) => {
                  const idx = indexById.get(item.id) ?? 0
                  const isSelected = idx === selectedIndex
                  const isSource = connectingFrom === item.id
                  const isDrop = dropTargetId === item.id && draggingId !== item.id
                  const hasError = issueStepIds.has(item.id)
                  return (
                    <li
                      key={item.id}
                      data-edit-step={item.id}
                      draggable={!connectingFrom}
                      onDragStart={(e) => {
                        setDraggingId(item.id)
                        e.dataTransfer.setData('text/plain', item.id)
                        e.dataTransfer.effectAllowed = 'link'
                      }}
                      onDragOver={(e) => {
                        if (draggingId && draggingId !== item.id) {
                          e.preventDefault()
                          setDropTargetId(item.id)
                        }
                      }}
                      onDragLeave={() => {
                        if (dropTargetId === item.id) setDropTargetId(null)
                      }}
                      onDrop={(e) => {
                        e.preventDefault()
                        const sourceId = draggingId || e.dataTransfer.getData('text/plain')
                        setDraggingId(null)
                        setDropTargetId(null)
                        if (sourceId && sourceId !== item.id) onConnect(sourceId, item.id)
                      }}
                      onDragEnd={() => {
                        setDraggingId(null)
                        setDropTargetId(null)
                      }}
                      className={
                        'step-node flow-canvas-node' +
                        (isSelected ? ' selected' : '') +
                        (isSource ? ' connecting' : '') +
                        (isDrop ? ' drop-target' : '') +
                        (hasError ? ' has-error' : '')
                      }
                    >
                      <button
                        type="button"
                        className="flow-node-select"
                        aria-pressed={isSelected}
                        onClick={() => {
                          if (connectingFrom && connectingFrom !== item.id) {
                            onConnect(connectingFrom, item.id)
                          } else {
                            onSelectStep(idx)
                          }
                        }}
                        onKeyDown={(e) => {
                          if (e.altKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
                            e.preventDefault()
                            const target = idx + (e.key === 'ArrowUp' ? -1 : 1)
                            if (target >= 0 && target < spec.steps.length) {
                              onMoveStep(idx, target)
                            }
                            return
                          }
                          if (['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(e.key)) {
                            e.preventDefault()
                            focusSibling(item.id, e.key)
                          }
                        }}
                      >
                        <div className="row wrap">
                          <span className="flow-node-num">{idx + 1}</span>
                          <b>{item.name || item.id}</b>
                        </div>
                        <small className="muted">
                          {item.task.agent || item.task.runtime || 'Agente'} ·{' '}
                          {item.task.mode === 'isolated' ? 'Cópia isolada' : 'Leitura'}
                        </small>
                      </button>
                      <div className="row wrap flow-node-badges">
                        {item.approval && (
                          <span className="comment-badge pending">
                            <ShieldCheck size={11} aria-hidden="true" /> Aprovação
                          </span>
                        )}
                        {item.condition !== 'success' && (
                          <span className="comment-badge side-unknown">
                            {item.condition === 'failure' ? 'Se falhar' : 'Sempre'}
                          </span>
                        )}
                        {item.attempts > 1 && <span className="comment-badge">{item.attempts}×</span>}
                        {hasError && (
                          <span className="comment-badge outdated">
                            <AlertCircle size={11} aria-hidden="true" /> Inválida
                          </span>
                        )}
                      </div>
                      <div className="row wrap flow-node-actions">
                        <Button
                          className={'small flat' + (isSource ? ' selected' : '')}
                          icon={Link2}
                          title={
                            connectingFrom && connectingFrom !== item.id
                              ? `Conectar ${stepById.get(connectingFrom)?.name || ''} → ${item.name}`
                              : isSource
                                ? 'Cancelar conexão'
                                : 'Conectar a outra etapa'
                          }
                          onClick={() => {
                            if (connectingFrom && connectingFrom !== item.id) {
                              onConnect(connectingFrom, item.id)
                            } else {
                              onToggleConnect(item.id)
                            }
                          }}
                        >
                          {connectingFrom && connectingFrom !== item.id
                            ? 'Destino'
                            : isSource
                              ? 'Cancelar'
                              : 'Conectar'}
                        </Button>
                      </div>
                      {item.after.length > 0 && (
                        <div className="flow-edges" aria-label="Dependências da etapa">
                          {item.after.map((depId) => {
                            const depName = stepById.get(depId)?.name || depId
                            return (
                              <button
                                key={depId}
                                type="button"
                                className="flow-edge-chip"
                                title={`Desconectar dependência de ${depName}`}
                                onClick={() => onDisconnect(depId, item.id)}
                              >
                                <ArrowLeft size={11} aria-hidden="true" />
                                <span>{depName}</span>
                                <X size={11} aria-hidden="true" />
                              </button>
                            )
                          })}
                        </div>
                      )}
                    </li>
                  )
                })}
              </ol>
            </div>
          ))}
        </div>
      </div>
    </div>
  )
}

function FlowStepInspector({
  spec,
  current,
  index,
  stepOptions,
  config,
  ws,
  update,
  task,
  onSelectIndex,
  onDuplicate,
  onMove,
  onRemove,
}: {
  spec: Workflow
  current: Step
  index: number
  stepOptions: Step[]
  config: NonNullable<ReturnType<typeof useApp.getState>['config']>
  ws: NonNullable<ReturnType<typeof useApp.getState>['workspace']>
  update: (patch: Partial<Step>) => void
  task: (patch: Step['task']) => void
  onSelectIndex: (idx: number) => void
  onDuplicate: () => void
  onMove: (to: number) => void
  onRemove: () => void
}) {
  const agent = config.agents.find((row) => row.id === current.task.agent)
  const runtime = current.task.runtime || agent?.runtime || 'claude'
  const hasModel = !config.adapters.some((row) => row.id === runtime && row.kind === 'cli')
  return (
    <div className="form-body">
      <div className="row wrap">
        <h2>{current.name}</h2>
        <div className="grow" />
        <IconButton
          icon={ArrowUp}
          title="Mover etapa antes"
          disabled={index === 0}
          onClick={() => {
            onMove(index - 1)
            onSelectIndex(index - 1)
          }}
        />
        <IconButton
          icon={ArrowDown}
          title="Mover etapa depois"
          disabled={index >= spec.steps.length - 1}
          onClick={() => {
            onMove(index + 1)
            onSelectIndex(index + 1)
          }}
        />
        <IconButton icon={Copy} title="Duplicar etapa" onClick={onDuplicate} />
        <IconButton
          icon={Trash2}
          title="Remover etapa"
          disabled={spec.steps.length === 1}
          onClick={onRemove}
        />
      </div>
      <Field label="Nome da etapa">
        <input value={current.name} onChange={(e) => update({ name: e.target.value })} />
      </Field>
      <Field label="Objetivo e saída esperada">
        <textarea
          rows={4}
          value={current.task.prompt || ''}
          onChange={(e) => task({ prompt: e.target.value })}
        />
      </Field>
      <div className="form-grid">
        <Field label="Agente">
          <Select
            label="Agente da etapa"
            value={current.task.agent || ''}
            options={config.agents}
            empty="Usar runtime"
            onChange={(agent) => task({ agent, runtime: agent ? '' : 'claude' })}
          />
        </Field>
        <Field label="Runtime">
          <Select
            label="Runtime da etapa"
            value={agent ? current.task.runtime || '' : runtime}
            options={runtimeOptions(config)}
            empty={agent && 'Usar runtime do agente'}
            onChange={(runtime) => task({ runtime, model: '', provider: '' })}
          />
        </Field>
        {runtime === 'builtin' && (
          <Field label="Provedor">
            <Select
              label="Provedor da etapa"
              value={current.task.provider || ''}
              options={config.providers}
              empty="Usar provedor do agente"
              onChange={(provider) => task({ provider, model: '' })}
            />
          </Field>
        )}
        {hasModel && (
          <Field label="Modelo">
            <input
              aria-label="Modelo da etapa"
              value={current.task.model || ''}
              placeholder={
                agent?.runtime === runtime ? agent.model || 'Padrão do executor' : 'Padrão do executor'
              }
              onChange={(event) => task({ model: event.target.value })}
            />
          </Field>
        )}
        <Field label="Acesso">
          <Select
            label="Acesso"
            value={current.task.mode || 'read'}
            options={[
              { id: 'read', name: 'Leitura' },
              { id: 'isolated', name: 'Cópia isolada' },
            ]}
            onChange={(m) => task({ mode: m as 'read' | 'isolated' })}
          />
        </Field>
      </div>
      <section>
        <h3>Começa após</h3>
        <CheckList
          values={current.after}
          options={stepOptions}
          onChange={(after) => update(withDependencies(current, after))}
        />
        {!current.after.length && <small>Sem dependências. Pode começar em paralelo.</small>}
      </section>
      <label className="check">
        <input
          type="checkbox"
          checked={current.approval}
          onChange={(e) => update({ approval: e.target.checked })}
        />
        Solicitar aprovação antes desta etapa
      </label>
      <details className="flow-advanced">
        <summary>Opções avançadas da etapa</summary>
        {spec.version === 3 && (
          <Field label="Critérios de aceite (um por linha)">
            <textarea
              rows={3}
              value={current.acceptance?.join('\n') || ''}
              onChange={(e) => update({ acceptance: e.target.value.split('\n') })}
            />
          </Field>
        )}
        {spec.version >= 2 && (
          <fieldset>
            <legend>Ferramentas obrigatórias</legend>
            <CheckList
              values={current.requiredTools || []}
              options={[
                { id: 'read', name: 'Leitura' },
                { id: 'search', name: 'Pesquisa' },
                { id: 'write', name: 'Escrita' },
                { id: 'command', name: 'Comandos' },
                ...config.adapters
                  .filter((a) => !a.disabled && a.kind === 'mcp')
                  .map((a) => ({ id: 'mcp:' + a.id, name: a.name })),
              ]}
              onChange={(requiredTools) => update({ requiredTools })}
            />
          </fieldset>
        )}
        {spec.version === 3 && (
          <fieldset>
            <legend>Verificação obrigatória da entrega</legend>
            <Field label="Entrega a verificar">
              <Select
                label="Entrega a verificar"
                value={current.verification?.source || ''}
                empty="Sem verificação obrigatória"
                options={stepOptions.filter(
                  (step) =>
                    current.after.includes(step.id) &&
                    step.task.mode === 'isolated' &&
                    (step.task.root || 0) === (current.task.root || 0),
                )}
                onChange={(source) =>
                  update({
                    verification: source
                      ? { ...current.verification, source, command: current.verification?.command || '' }
                      : undefined,
                  })
                }
              />
            </Field>
            {current.verification && (
              <>
                <Field
                  label="Comando de verificação da entrega"
                  hint="O comando e o agente verificador usam a cópia isolada da entrega após sua autorização."
                >
                  <input
                    placeholder="node --test"
                    value={current.verification.command}
                    onChange={(e) =>
                      current.verification &&
                      update({
                        verification: { ...current.verification, command: e.target.value },
                      })
                    }
                  />
                </Field>
                <label className="check">
                  <input
                    type="checkbox"
                    checked={!!current.verification.browser}
                    onChange={(e) =>
                      current.verification &&
                      update({
                        verification: {
                          ...current.verification,
                          browser: e.target.checked
                            ? {
                                folder: 'dist',
                                path: '/',
                                steps: [{ action: 'assertText', selector: 'body', value: '' }],
                                screenshot: false,
                              }
                            : undefined,
                        },
                      })
                    }
                  />
                  Verificar no navegador
                </label>
                {current.verification.browser && (
                  <BrowserEditor
                    plan={current.verification.browser}
                    onChange={(browser) =>
                      current.verification && update({ verification: { ...current.verification, browser } })
                    }
                  />
                )}
              </>
            )}
          </fieldset>
        )}

        <div className="form-grid">
          <Field label="Raiz">
            <Select
              label="Raiz"
              value={String(current.task.root || 0)}
              options={ws.roots.map((p, i) => ({ id: String(i), name: basename(p) }))}
              onChange={(v) => task({ root: Number(v) })}
            />
          </Field>
          <Field label="Ambiente">
            <Select
              label="Ambiente"
              value={current.task.environment || 'local'}
              options={config.environments.filter((env) => !env.disabled)}
              onChange={(environment) => task({ environment })}
            />
          </Field>
          <Field label="Perfil">
            <Select
              label="Perfil"
              value={current.task.profile || ''}
              options={config.profiles}
              empty="Sem perfil"
              onChange={(profile) => task({ profile })}
            />
          </Field>
        </div>
        <div className="form-grid">
          <Field label="Condição">
            <Select
              label="Condição"
              value={current.condition}
              options={[
                { id: 'success', name: 'Em caso de sucesso' },
                { id: 'failure', name: 'Em caso de falha' },
                { id: 'always', name: 'Sempre' },
              ]}
              onChange={(c) => update({ condition: c as Step['condition'] })}
            />
          </Field>
          <Field label="Tempo máximo da etapa em segundos">
            <input
              type="number"
              min={1}
              max={spec.timeout}
              placeholder="Limite do fluxo e do agente"
              value={current.timeout ?? ''}
              onChange={(e) =>
                update({ timeout: e.target.value === '' ? undefined : Number(e.target.value) })
              }
            />
          </Field>
          <Field
            label="Tentativas por limite do provedor (máx. 8)"
            hint="Somente o Runtime ADE reenvia requisições recusadas por HTTP 429. A primeira chamada conta como uma tentativa."
          >
            <input
              type="number"
              min={1}
              max={8}
              value={current.attempts}
              onChange={(e) => update({ attempts: Number(e.target.value) })}
            />
          </Field>
        </div>
        {spec.version === 3 ? (
          <>
            {' '}
            <p>
              Por padrão, nenhuma saída das etapas de origem é enviada. Cada envio selecionado exige
              revisão.
            </p>
            {stepOptions
              .filter((s) => current.after.includes(s.id))
              .map((s) => (
                <fieldset key={s.id}>
                  <legend>{s.name}</legend>
                  <CheckList
                    values={current.transfer?.[s.id] || []}
                    options={Object.entries(transferLabels).map(([id, name]) => ({ id, name }))}
                    onChange={(items) =>
                      update({ transfer: { ...current.transfer, [s.id]: items as TransferKind[] } })
                    }
                  />
                </fieldset>
              ))}
          </>
        ) : (
          current.after.length > 0 && (
            <Field label="Dados recebidos das etapas anteriores">
              <Select
                label="Dados recebidos"
                options={handoffOptions}
                value={current.task.handoff || 'full'}
                onChange={(value) => task({ handoff: value as Step['task']['handoff'] })}
              />
            </Field>
          )
        )}
      </details>
    </div>
  )
}

export default function Flows() {
  const ws = useApp((s) => s.workspace!)
  const flows = useApp((s) => s.flows)
  const config = useApp((s) => s.config!)
  const activeFlow = useApp((s) => s.layout.activeFlow)
  const initialSpec = useApp((s) => s.layout.flowSelection?.spec)
  const navBack = useApp((s) => s.navBack)
  const [spec, change] = useState<Workflow>(
    () => flows.find((flow) => flow.id === initialSpec) || flows[0] || empty(),
  )
  const [baseline, setBaseline] = useState(spec)
  const [library, showLibrary] = useState(!activeFlow)
  const [query, setQuery] = useState('')
  const [dialog, setDialog] = useState<'new' | 'add' | 'run' | 'leave'>()
  const [working, setWorking] = useState(false)
  const [orchestrating, setOrchestrating] = useState(false)
  const leaveAction = useRef<() => void>(undefined)
  const [index, pick] = useState(0)
  const [json, show] = useState<string>()
  const [preview, showPreview] = useState<{ step: Step; executor: Executor; layer: number }[]>()
  const [deliveries, setDeliveries] = useState<Run[]>()
  const fileInput = useRef<HTMLInputElement>(null)
  const [reconciliation, reviewEffects] = useState<{
    batch: string
    reviews: Record<string, Reconciliation>
  }>()
  const [review, setReview] = useState<{
    batch: string
    step: string
    approval: string
    preview: TransferPreview
  }>()
  const [jsonError, setJsonError] = useState('')
  const [batches, store] = useState<FlowBatch[]>([])
  const [selected, choose] = useState(() => activeFlow || '')
  const [editing, edit] = useState(false)
  const [editorMode, setEditorMode] = useState<'diagram' | 'form'>('form')
  const [connectingFrom, setConnectingFrom] = useState<string | null>(null)
  const [showValidation, setShowValidation] = useState(false)
  const issues = useMemo(() => validateWorkflowLocal(spec), [spec])
  const dirty = JSON.stringify(spec) !== JSON.stringify(baseline)
  const saved = flows.some((flow) => flow.id === spec.id)
  const visibleFlows = flows.filter((flow) =>
    flow.name.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()),
  )
  const runtime = runtimeOptions(config)[0]?.id || 'claude'
  const batch =
    batches.find((b) => b.id === selected && b.spec.id === spec.id) ||
    batches.find((b) => b.spec.id === spec.id)
  const current = spec.steps[index] || spec.steps[0]
  const writerIds =
    batch?.spec.steps.flatMap((step) => {
      const node = batch.nodes[step.id]
      return step.task.mode === 'isolated' && node.run && ['completed', 'reused'].includes(node.state)
        ? [node.run]
        : []
    }) || []
  const integrationIds = writerIds.filter(
    (id) =>
      !batch?.spec.steps.some(
        (step) => step.verification && batch.nodes[step.verification.source]?.run === id,
      ),
  )

  const update = (patch: Partial<Step>) =>
    change({ ...spec, steps: spec.steps.map((s, i) => (i === index ? { ...s, ...patch } : s)) })
  const task = (patch: Step['task']) => update({ task: { ...current.task, ...patch } })
  const load = (item: Workflow) => {
    change(item)
    setBaseline(item)
    showLibrary(false)
    pick(0)
    choose('')
    edit(true)
    setConnectingFrom(null)
    setShowValidation(false)
    setEditorMode('form')
    layout({ activeFlow: '', flowSelection: undefined })
  }
  function openLibrary() {
    showLibrary(true)
    choose('')
    layout({ activeFlow: '', flowSelection: undefined })
  }
  function leaveEditor(action: () => void) {
    if (!dirty) {
      action()
      return
    }
    leaveAction.current = action
    setDialog('leave')
  }
  function finishLeaving() {
    setDialog(undefined)
    const action = leaveAction.current
    leaveAction.current = undefined
    action?.()
  }

  function cloneCanteiro() {
    const demo =
      canteiro.steps.every((s) => config.adapters.some((a) => a.id === s.task.runtime && !a.disabled)) &&
      config.profiles.some((p) => p.id === 'canteiro-testes')
    const model = structuredClone(canteiro as Workflow)
    model.id = 'canteiro-' + crypto.randomUUID().slice(0, 8)
    if (!demo) {
      model.name = 'Canteiro de Obras'
      const prompts = [
        'Planeje a mudança. Registre a proposta, os critérios de aceite e os testes necessários.',
        'Implemente o plano em cópia isolada. Registre as mudanças e os resultados das verificações.',
        'Revise o patch e as verificações. Registre os pontos para a aprovação humana.',
      ]
      model.steps.forEach((step, i) => {
        step.acceptance = []
        step.task = { ...step.task, runtime: 'claude', profile: '', prompt: prompts[i] }
      })
    }
    load(model)
  }
  async function importFile(file: File) {
    if (file.size > 1024 * 1024) throw Error('Selecione um fluxo JSON de até 1 MiB.')
    const item = JSON.parse(await file.text()) as Workflow
    await call('validateFlow', { spec: item })
    load(item)
    message('Fluxo importado. Confira a configuração antes de salvar.')
  }
  function createWorkflow(mode: string, source?: Workflow) {
    const next = mode === 'saved' && source ? copyWorkflow(source, empty().id) : source || empty()
    load(next)
    setDialog(undefined)
  }
  useEffect(() => {
    if (!activeFlow) return
    showLibrary(false)
    choose(activeFlow)
    edit(false)
    const found = batches.find((b) => b.id === activeFlow)
    if (found) {
      change(found.spec)
      setBaseline(found.spec)
      pick(0)
    }
  }, [activeFlow])
  useEffect(() => {
    let active = true
    store([])
    const listen = on<FlowBatch>('flow', (b) => {
      if (active && b.workspace === ws.id)
        store((rows) => [b, ...rows.filter((a) => a.id !== b.id)].sort((a, b) => b.started - a.started))
    })
    void call<FlowBatch[]>('flowList', { workspace: ws.id })
      .then((v) => {
        if (!active) return
        store((rows) =>
          [...rows, ...v.filter((b) => !rows.some((current) => current.id === b.id))].sort(
            (a, b) => b.started - a.started,
          ),
        )
        const targetId = get().layout.activeFlow
        if (targetId) {
          const found = v.find((b) => b.id === targetId)
          if (found) {
            choose(found.id)
            change(found.spec)
            setBaseline(found.spec)
            pick(0)
          }
        }
      })
      .catch(fail)
    const poll = window.setInterval(() => {
      void call<FlowBatch[]>('flowList', { workspace: ws.id })
        .then((rows) => {
          if (active) store(rows)
        })
        .catch(fail)
    }, 1500)
    return () => {
      active = false
      window.clearInterval(poll)
      void listen.then((f) => f())
    }
  }, [ws.id])
  async function save(item = spec, quiet = false) {
    const localIssues = validateWorkflowLocal(item)
    if (localIssues.length) {
      if (item === spec) setShowValidation(true)
      throw Error(localIssues[0].message)
    }
    await call('validateFlow', { spec: item })
    if (get().workspace?.id !== ws.id) throw Error('O projeto ativo mudou.')
    await saveFlows([item, ...get().flows.filter((f) => f.id !== item.id)])
    setBaseline(item)
    if (!quiet) message('Fluxo validado e salvo.')
  }
  async function start(step?: string) {
    if (!step) {
      const localIssues = validateWorkflowLocal(spec)
      if (localIssues.length) {
        setShowValidation(true)
        edit(true)
        fail(localIssues[0].message)
        return
      }
    }
    if (!(await trust())) return
    if (!step && !monitoring) await save(spec, true)
    const b = await call<FlowBatch>('flowStart', {
      spec,
      workspace: ws.id,
      ...(step && batch?.taskId ? { taskId: batch.taskId } : {}),
      ...(step ? { id: batch?.id, step } : {}),
    })
    monitor(b)
  }
  function monitor(batch: FlowBatch) {
    choose(batch.id)
    edit(false)
    layout({ activeFlow: batch.id, flowSelection: { spec: batch.spec.id, batch: batch.id } })
    store((rows) => (rows.some((row) => row.id === batch.id) ? rows : [batch, ...rows]))
  }
  async function perform(action: () => Promise<void>) {
    if (working) return
    setWorking(true)
    try {
      await action()
    } catch (error) {
      fail(error)
    } finally {
      setWorking(false)
    }
  }
  function handleConnect(sourceId: string, targetId: string) {
    const result = connectSteps(spec, sourceId, targetId)
    setConnectingFrom(null)
    if (result.error) {
      fail(result.error)
      return
    }
    if (result.spec !== spec) {
      change(result.spec)
      const targetIdx = result.spec.steps.findIndex((s) => s.id === targetId)
      if (targetIdx >= 0) pick(targetIdx)
      message('Dependência conectada no fluxo.')
    }
  }
  function handleDuplicate(stepId = current.id) {
    const res = duplicateStep(spec, stepId)
    change(res.spec)
    pick(res.newIndex)
  }
  function handleMove(fromIdx: number, toIdx: number) {
    const movedId = spec.steps[fromIdx]?.id
    const next = moveStep(spec, fromIdx, toIdx)
    change(next)
    if (movedId) {
      const nextIdx = next.steps.findIndex((s) => s.id === movedId)
      if (nextIdx >= 0) pick(nextIdx)
    }
  }
  function handleRemove(stepId = current.id) {
    change(removeStep(spec, stepId))
    pick(0)
  }
  function approve(step: string, allow: boolean) {
    const approval = batch?.nodes[step]?.approvalId
    if (batch && approval)
      void call('flowApprove', { workspace: ws.id, id: batch.id, step, allow, approval }).catch(fail)
  }
  async function previewFlow() {
    const payload = { workspace: ws.id, spec }
    const [order, executors] = await Promise.all([
      call<string[]>('validateFlow', payload),
      call<Record<string, Executor>>('flowPreview', payload),
    ])
    const layers = new Map<string, number>()
    showPreview(
      order
        .map((id) => {
          const step = spec.steps.find((item) => item.id === id)!
          const layer = 1 + Math.max(0, ...step.after.map((source) => layers.get(source) || 0))
          layers.set(id, layer)
          return { step, layer, executor: executors[id] }
        })
        .sort((a, b) => a.layer - b.layer),
    )
  }
  async function resume(id: string, decisions: Record<string, string> = {}) {
    const next = await call<FlowBatch>('flowResume', { workspace: ws.id, id, decisions })
    store((rows) => [next, ...rows.filter((a) => a.id !== next.id)])
    reviewEffects(undefined)
  }
  async function resumeFlow(id: string) {
    const reviews = await call<Record<string, Reconciliation>>('flowReconcile', { workspace: ws.id, id })
    if (Object.keys(reviews).length) reviewEffects({ batch: id, reviews })
    else await resume(id)
  }
  async function reviewTransfer(id: string, step: string, approval: string) {
    const preview = await call<TransferPreview>('flowTransferPreview', { workspace: ws.id, id, step })
    setReview({ batch: id, step, approval, preview })
  }
  async function sendTransfer() {
    if (!review) return
    try {
      await call('flowApprove', {
        workspace: ws.id,
        id: review.batch,
        step: review.step,
        approval: review.approval,
        token: review.preview.token,
        allow: true,
      })
    } finally {
      setReview(undefined)
    }
  }
  async function integrateDeliveries() {
    const attempts = await Promise.all(integrationIds.map((id) => call<Run>('run', { id })))
    setDeliveries(attempts.filter((run) => !run.deliveryManaged))
  }
  async function exportFile() {
    await call('validateFlow', { spec })
    const path = await requestText(
      'Gravar novo arquivo',
      'Caminho relativo à raiz selecionada',
      '.ade/flows/' + spec.id + '.json',
    )
    if (!path) return
    await call('write', {
      workspace: ws.id,
      root: get().layout.root,
      path,
      content: JSON.stringify(spec, null, 2) + '\n',
    })
    message('Fluxo exportado em ' + path)
  }
  const stepOptions = spec.steps.filter((s) => s !== current)
  const monitoring = !library && !!batch && !editing
  return (
    <section className="page">
      {orchestrating && (
        <FlowOrchestration
          key={ws.id}
          workspace={ws.id}
          close={() => setOrchestrating(false)}
          onStart={(batch) => {
            setOrchestrating(false)
            change(batch.spec)
            setBaseline(batch.spec)
            pick(0)
            showLibrary(false)
            monitor(batch)
          }}
        />
      )}
      <input
        ref={fileInput}
        type="file"
        accept=".json,application/json"
        hidden
        onChange={(event) => {
          const file = event.currentTarget.files?.[0]
          event.currentTarget.value = ''
          if (file) void importFile(file).catch(fail)
        }}
      />
      <PageTitle
        title="Fluxos"
        icon={Graph}
        actions={
          <>
            <FlowTriggers key={ws.id} workspace={ws.id} />
            {!library && batch && (batch.taskId || batch.sourceRun || navBack.length > 0) && (
              <Button
                icon={ArrowLeft}
                onClick={() =>
                  leaveEditor(() =>
                    batch?.taskId && navBack.at(-1)?.taskId !== batch.taskId
                      ? openTaskRuns(batch.taskId, batch.sourceRun || undefined)
                      : navBack.length > 0
                        ? goBack()
                        : openTaskRuns(batch?.taskId || undefined, batch?.sourceRun || undefined),
                  )
                }
              >
                Voltar à tarefa
              </Button>
            )}
            {library ? (
              <>
                <Button icon={Sparkles} onClick={() => setOrchestrating(true)}>
                  Orquestrar tarefa
                </Button>
                <Button icon={Graph} onClick={cloneCanteiro}>
                  Clonar Canteiro de Obras
                </Button>
                <Button icon={Upload} onClick={() => fileInput.current?.click()}>
                  Importar JSON
                </Button>
                <Button className="primary" icon={Plus} onClick={() => setDialog('new')}>
                  Novo fluxo
                </Button>
              </>
            ) : (
              <>
                <Button icon={ArrowLeft} disabled={working} onClick={() => leaveEditor(openLibrary)}>
                  Todos os fluxos
                </Button>
                {batch && (
                  <Button
                    icon={monitoring ? Pencil : ListTree}
                    disabled={working}
                    onClick={() => leaveEditor(() => edit(!editing))}
                  >
                    {monitoring ? 'Editar fluxo' : 'Acompanhar'}
                  </Button>
                )}
                {!monitoring && (
                  <>
                    <Button
                      icon={Braces}
                      disabled={working}
                      onClick={() => {
                        setJsonError('')
                        show(JSON.stringify(spec, null, 2))
                      }}
                    >
                      JSON
                    </Button>
                    <Button icon={Download} onClick={() => void perform(exportFile)}>
                      Exportar JSON
                    </Button>
                    <Button onClick={() => void perform(previewFlow)}>Ver plano</Button>
                    <Button icon={Save} busy={working} onClick={() => void perform(() => save())}>
                      Salvar
                    </Button>
                  </>
                )}
                {batch && ['interrupted', 'cancelled', 'uncertain'].includes(batch.status) && (
                  <Button icon={RotateCcw} onClick={() => void perform(() => resumeFlow(batch.id))}>
                    Retomar fluxo
                  </Button>
                )}
                {!monitoring &&
                  batch &&
                  !live(batch) &&
                  ['failed', 'cancelled', 'invalid'].includes(batch.nodes[current.id]?.state) && (
                    <Button
                      icon={RotateCcw}
                      title="Reexecutar etapa"
                      onClick={() => void perform(() => start(current.id))}
                    >
                      Reexecutar etapa
                    </Button>
                  )}
                {live(batch) ? (
                  <Button
                    icon={Square}
                    className="danger"
                    disabled={batch?.cancelRequested}
                    onClick={() => void call('flowCancel', { workspace: ws.id, id: batch?.id }).catch(fail)}
                  >
                    Cancelar fluxo
                  </Button>
                ) : (
                  <Button
                    className="primary"
                    icon={Play}
                    disabled={working}
                    onClick={() => {
                      if (issues.length) {
                        edit(true)
                        setShowValidation(true)
                      } else setDialog('run')
                    }}
                  >
                    Executar fluxo
                  </Button>
                )}
              </>
            )}
          </>
        }
      />
      {library ? (
        <section className="flow-library scroll" aria-label="Fluxos do projeto">
          {flows.length ? (
            <>
              <Field label="Buscar fluxos">
                <input type="search" value={query} onChange={(event) => setQuery(event.target.value)} />
              </Field>
              {visibleFlows.length ? (
                <ul className="flow-library-list">
                  {visibleFlows.map((flow) => (
                    <li key={flow.id}>
                      <Button className="flow-library-item" data-flow={flow.id} onClick={() => load(flow)}>
                        <span>
                          <strong>{flow.name}</strong>
                          <small>
                            {flow.steps.length} {flow.steps.length === 1 ? 'etapa' : 'etapas'}
                          </small>
                        </span>
                      </Button>
                    </li>
                  ))}
                </ul>
              ) : (
                <p role="status">Nenhum fluxo corresponde à busca.</p>
              )}
            </>
          ) : (
            <div className="flow-empty">
              <h2>Nenhum fluxo salvo</h2>
              <p>Crie um fluxo em branco ou comece por um modelo com etapas prontas.</p>
            </div>
          )}
        </section>
      ) : monitoring ? (
        <div className="flow-run grow">
          <div className="row wrap flow-run-header">
            <History size={14} aria-hidden="true" />
            <Select
              label="Tentativa do fluxo"
              value={batch.id}
              options={batches
                .filter((b) => b.spec.id === spec.id)
                .map((b) => ({
                  id: b.id,
                  name: timestamp(b.started) + ' · ' + (labels[b.status] || b.status),
                }))}
              onChange={(id) => {
                choose(id)
                layout({ activeFlow: id, flowSelection: { spec: spec.id, batch: id } })
                const chosen = batches.find((b) => b.id === id)!.spec
                change(chosen)
                setBaseline(chosen)
                pick(0)
              }}
            />
            {batch.spec.maxCost != null && <small>Teto de US$ {batch.spec.maxCost}</small>}
            {batch.spec.maxCost != null &&
              Object.values(batch.nodes).some(
                (node) => node.state === 'uncertain' && (node.reserved ?? 0) > 0,
              ) && <small>Uso pendente de confirmação</small>}
            {batch.cost > 0 && <small>Gasto informado US$ {batch.cost.toFixed(5)}</small>}
            {batch.spec.maxCost && (
              <small>
                Reservado US${' '}
                {Object.values(batch.nodes)
                  .reduce((sum, node) => sum + (node.reserved ?? 0), 0)
                  .toFixed(5)}
              </small>
            )}
            {writerIds.map((id) => (
              <Button key={id} icon={FileDiff} onClick={() => openTaskReview(id)}>
                Revisar entrega
              </Button>
            ))}
            {!live(batch) && integrationIds.length >= 2 && (
              <Button icon={GitMerge} onClick={() => void perform(integrateDeliveries)}>
                Integrar entregas
              </Button>
            )}
          </div>
          {batch.trigger && (
            <details className="notice">
              <summary>
                Gatilho {batch.trigger.id} · {batch.trigger.source}
              </summary>
              <p>
                Evento {batch.trigger.event} · {timestamp(batch.trigger.received)}
              </p>
              <p>
                Especificação: <code>{batch.trigger.specHash}</code>
              </p>
              {Object.entries(batch.trigger.commits).map(([root, commit]) => (
                <p key={root}>
                  Raiz {root}: <code>{commit || 'Sem commit Git'}</code>
                </p>
              ))}
              <Button
                onClick={() =>
                  void perform(async () => {
                    await call('flowTriggerRevoke', { workspace: ws.id, id: batch.trigger!.id })
                    message('Gatilho revogado. A execução atual pode ser cancelada separadamente.')
                  })
                }
              >
                Revogar gatilho
              </Button>
            </details>
          )}
          {batch.error && <p className="error-block">{batch.error}</p>}
          <FlowMonitor
            key={batch.id}
            batch={batch}
            approve={approve}
            reviewTransfer={(step, approval) => void reviewTransfer(batch.id, step, approval).catch(fail)}
            retry={(step) => void start(step).catch(fail)}
          />
        </div>
      ) : (
        <div className="page-columns flow-editor-page">
          {editorMode === 'form' && (
            <aside className="flow-sidebar scroll" aria-label="Etapas do fluxo">
              <h2>Etapas</h2>
              {spec.steps.map((step, stepIndex) => (
                <div key={step.id} className={'step-node ' + (stepIndex === index ? 'selected' : '')}>
                  <button
                    type="button"
                    aria-current={stepIndex === index ? 'true' : undefined}
                    onClick={() => pick(stepIndex)}
                  >
                    <span>{stepIndex + 1}</span>
                    <div>
                      <b>{step.name}</b>
                      <small>
                        {step.after.length
                          ? 'Começa após: ' +
                            step.after
                              .map((id) => spec.steps.find((item) => item.id === id)?.name || id)
                              .join(', ')
                          : 'Sem dependências'}
                      </small>
                    </div>
                  </button>
                </div>
              ))}
            </aside>
          )}
          <div className="flow-editor-workspace">
            <div className="flow-editor-heading">
              <Field label="Nome do fluxo">
                <input
                  value={spec.name}
                  onChange={(event) => change({ ...spec, name: event.target.value })}
                />
              </Field>
              <details className="flow-advanced">
                <summary>Configurações do fluxo</summary>
                <div className="form-grid">
                  <Field label="Limite total em segundos">
                    <input
                      type="number"
                      value={spec.timeout}
                      onChange={(event) => change({ ...spec, timeout: Number(event.target.value) })}
                    />
                  </Field>
                  <Field label="Máximo de etapas simultâneas">
                    <input
                      type="number"
                      min={1}
                      max={64}
                      placeholder="Limite do workspace"
                      value={spec.maxConcurrentSteps ?? ''}
                      onChange={(e) =>
                        change({
                          ...spec,
                          maxConcurrentSteps: e.target.value === '' ? undefined : Number(e.target.value),
                        })
                      }
                    />
                  </Field>
                  <Field label="Profundidade de delegação">
                    <input
                      type="number"
                      min={0}
                      max={3}
                      placeholder="3"
                      value={spec.maxDelegationDepth ?? ''}
                      onChange={(e) =>
                        change({
                          ...spec,
                          maxDelegationDepth: e.target.value === '' ? undefined : Number(e.target.value),
                        })
                      }
                    />
                  </Field>
                  <Field label="Orçamento total em US$">
                    <input
                      type="number"
                      placeholder="Sem teto financeiro"
                      value={spec.maxCost ?? ''}
                      onChange={(event) => change({ ...spec, maxCost: Number(event.target.value) || null })}
                    />
                  </Field>
                </div>
              </details>
            </div>
            <div className="row wrap flow-editor-toolbar">
              <div className="segments" role="group" aria-label="Modo de edição">
                <button
                  type="button"
                  className={editorMode === 'form' ? 'selected' : ''}
                  aria-pressed={editorMode === 'form'}
                  onClick={() => setEditorMode('form')}
                >
                  Lista de etapas
                </button>
                <button
                  type="button"
                  className={editorMode === 'diagram' ? 'selected' : ''}
                  aria-pressed={editorMode === 'diagram'}
                  onClick={() => setEditorMode('diagram')}
                >
                  Diagrama
                </button>
              </div>
              <Button
                className="small"
                icon={Plus}
                disabled={spec.steps.length >= 64 || working}
                onClick={() => setDialog('add')}
              >
                Adicionar etapa
              </Button>
              <small role="status">{saved && !dirty ? 'Salvo' : 'Rascunho'}</small>
              <div className="grow" />
              <Button
                className={'small flow-validation-pill ' + (issues.length ? 'invalid' : 'valid')}
                aria-expanded={showValidation}
                onClick={() => setShowValidation((v) => !v)}
              >
                {issues.length
                  ? `${issues.length} problema(s) de validação`
                  : `Fluxo válido · ${spec.steps.length} etapa(s)`}
              </Button>
            </div>
            {showValidation && issues.length > 0 && (
              <ul className="error-block flow-validation-list" role="alert">
                {issues.map((issue, idx) => (
                  <li key={idx}>
                    {issue.stepId ? (
                      <button
                        type="button"
                        className="flat"
                        onClick={() => {
                          const i = spec.steps.findIndex((s) => s.id === issue.stepId)
                          if (i >= 0) pick(i)
                        }}
                      >
                        {issue.message}
                      </button>
                    ) : (
                      issue.message
                    )}
                  </li>
                ))}
              </ul>
            )}
            {editorMode === 'diagram' ? (
              <div className="flow-editor-split">
                <FlowCanvas
                  spec={spec}
                  selectedIndex={index}
                  issues={issues}
                  connectingFrom={connectingFrom}
                  onSelectStep={pick}
                  onConnect={handleConnect}
                  onDisconnect={(sourceId, targetId) => change(disconnectSteps(spec, sourceId, targetId))}
                  onToggleConnect={(stepId) =>
                    setConnectingFrom((prev) => (prev === stepId ? null : stepId))
                  }
                  onCancelConnect={() => setConnectingFrom(null)}
                  onMoveStep={handleMove}
                />
                <aside className="flow-inspector scroll" aria-label="Propriedades da etapa">
                  <FlowStepInspector
                    spec={spec}
                    current={current}
                    index={index}
                    stepOptions={stepOptions}
                    config={config}
                    ws={ws}
                    update={update}
                    task={task}
                    onSelectIndex={pick}
                    onDuplicate={() => handleDuplicate(current.id)}
                    onMove={(to) => handleMove(index, to)}
                    onRemove={() => handleRemove(current.id)}
                  />
                </aside>
              </div>
            ) : (
              <div className="config-scroll scroll">
                <FlowStepInspector
                  spec={spec}
                  current={current}
                  index={index}
                  stepOptions={stepOptions}
                  config={config}
                  ws={ws}
                  update={update}
                  task={task}
                  onSelectIndex={pick}
                  onDuplicate={() => handleDuplicate(current.id)}
                  onMove={(to) => handleMove(index, to)}
                  onRemove={() => handleRemove(current.id)}
                />
              </div>
            )}
          </div>
        </div>
      )}
      {reconciliation && (
        <Dialog
          title="Reconciliar efeitos antes de retomar"
          wide
          onClose={() => reviewEffects(undefined)}
          actions={
            <Button
              className="primary"
              disabled={Object.values(reconciliation.reviews).some((review) => !review.canRetry)}
              onClick={() =>
                void resume(
                  reconciliation.batch,
                  Object.fromEntries(
                    Object.entries(reconciliation.reviews).map(([step, review]) => [step, review.token]),
                  ),
                ).catch(fail)
              }
            >
              Confirmar nova tentativa
            </Button>
          }
        >
          <p>
            A tentativa anterior pode ter produzido efeitos. Confira o destino antes de autorizar outra
            execução.
          </p>
          {Object.entries(reconciliation.reviews).map(([step, review]) => (
            <section key={step}>
              <h3>
                {step} · {short(review.attempt)}
              </h3>
              <p>{review.reason}</p>
              <pre>{JSON.stringify(review.evidence, null, 2)}</pre>
              {!review.canRetry && (
                <p>Confira o processo anterior e o uso do orçamento antes de repetir.</p>
              )}
            </section>
          ))}
        </Dialog>
      )}
      {review && (
        <Dialog
          title="Revisar transferência"
          wide
          onClose={() => setReview(undefined)}
          actions={
            <Button className="primary" onClick={() => void sendTransfer().catch(fail)}>
              Aprovar e enviar
            </Button>
          }
        >
          <p>
            {[
              review.preview.destination.agent,
              review.preview.destination.runtime,
              review.preview.destination.model || 'Modelo padrão do executor',
              review.preview.destination.provider || 'Provedor gerenciado pelo executor',
              review.preview.destination.endpoint,
              review.preview.destination.environment,
              review.preview.destination.target,
              review.preview.image,
              review.preview.path,
              review.preview.rootPath,
              review.preview.executable,
            ]
              .filter(Boolean)
              .join(' · ')}
          </p>
          <TransferItems rows={review.preview.items} />
          <details className="transfer-preview" open>
            <summary>Conteúdo a enviar</summary>
            <pre className="context-preview">{review.preview.prompt}</pre>
          </details>
        </Dialog>
      )}
      {deliveries && (
        <Combine
          runs={deliveries}
          initial={deliveries.map((r) => r.id)}
          close={() => setDeliveries(undefined)}
        />
      )}
      {preview && (
        <Dialog title="Plano do fluxo" wide onClose={() => showPreview(undefined)}>
          <div className="stack">
            <p>Etapas no mesmo grupo podem executar em paralelo quando as dependências terminarem.</p>
            {preview.some(({ executor }) => executor.mode === 'isolated') && (
              <p>
                Confira as entregas em Revisão antes de aplicar. Combine as cópias se houver várias
                entregas.
              </p>
            )}
            {preview.map(({ step, executor, layer }) => (
              <section className="stack" key={step.id}>
                <h3>
                  Grupo {layer} · {step.name}
                </h3>
                <p>
                  {step.after.length
                    ? 'Depende de ' +
                      step.after
                        .map((id) => preview.find((entry) => entry.step.id === id)?.step.name || id)
                        .join(', ')
                    : 'Sem dependências'}
                  {' · '}
                  {executor.mode === 'isolated' ? 'Entrega em cópia isolada' : 'Leitura'}
                  {!executor.limits && ` · ${executor.timeout} s por tentativa`}
                  {(step.approval || Object.values(step.transfer || {}).some((items) => items?.length)) &&
                    ' · Aprovação humana antes do envio'}
                </p>
                {executor.limits && <small>{describeFlowLimits(executor.limits)}</small>}
                <p>{step.task.prompt}</p>
                {step.verification && (
                  <p>
                    Verificação obrigatória de {step.verification.source} ·{' '}
                    <code>{step.verification.command}</code>
                    {step.verification.browser && (
                      <pre className="text-preview">
                        {JSON.stringify(step.verification.browser, null, 2)}
                      </pre>
                    )}
                  </p>
                )}
                {!!step.acceptance?.length && (
                  <ul>
                    {step.acceptance.filter(Boolean).map((text, index) => (
                      <li key={index}>{text}</li>
                    ))}
                  </ul>
                )}
                <p>
                  {[
                    executor.agent,
                    executor.runtime,
                    executor.model || 'Modelo padrão do executor',
                    executor.provider,
                    executor.endpoint,
                    executor.environment,
                    executor.target || executor.environmentKind,
                    ws.roots[executor.root],
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                </p>
                {executor.sharing && (
                  <p>
                    {Object.entries(executor.sharing)
                      .filter(([, items]) => items?.length)
                      .map(
                        ([source, items]) =>
                          source + ' · ' + items?.map((item) => transferLabels[item]).join(', '),
                      )
                      .join(' / ') || 'Nenhuma saída compartilhada'}
                  </p>
                )}
                {executor.blocked.map((reason) => (
                  <div className="error-block" key={reason}>
                    {reason}
                  </div>
                ))}
                <p>
                  {executor.tools.length
                    ? 'Ferramentas · ' + executor.tools.join(', ')
                    : 'Sem ferramentas gerenciadas pela ADE'}
                </p>
                <div className="capability-grid">
                  {capabilities.map(({ id, name }) => {
                    const value = executor.capabilities[id]
                    return (
                      <span key={id}>
                        {name} ·{' '}
                        {value === true ? 'Disponível' : value === false ? 'Indisponível' : 'Desconhecida'}
                        {executor.required.includes(id) && ' · Obrigatória'}
                      </span>
                    )
                  })}
                </div>
              </section>
            ))}
          </div>
        </Dialog>
      )}
      {dialog === 'new' && (
        <NewWorkflowDialog
          flows={flows}
          runtime={runtime}
          onClose={() => setDialog(undefined)}
          onCreate={createWorkflow}
        />
      )}
      {dialog === 'add' && (
        <AddWorkflowStepDialog
          spec={spec}
          flows={flows}
          config={config}
          workspace={ws}
          runtime={runtime}
          onClose={() => setDialog(undefined)}
          onAdd={(next) => {
            change(next)
            pick(next.steps.length - 1)
            setDialog(undefined)
          }}
        />
      )}
      {dialog === 'leave' && (
        <Dialog
          title="Alterações sem salvar"
          onClose={() => {
            if (!working) setDialog(undefined)
          }}
          actions={
            <>
              <Button disabled={working} onClick={() => setDialog(undefined)}>
                Continuar editando
              </Button>
              <Button
                disabled={working}
                onClick={() => {
                  change(baseline)
                  finishLeaving()
                }}
              >
                Descartar
              </Button>
              <Button
                className="primary"
                busy={working}
                onClick={() =>
                  void perform(async () => {
                    await save()
                    finishLeaving()
                  })
                }
              >
                Salvar e voltar
              </Button>
            </>
          }
        >
          <p>
            O rascunho de {spec.name} tem alterações. Salve antes de abrir outro fluxo ou descarte as
            alterações.
          </p>
        </Dialog>
      )}
      {dialog === 'run' && (
        <Dialog
          title="Confirmar execução do fluxo"
          onClose={() => {
            if (!working) setDialog(undefined)
          }}
          actions={
            <>
              <Button disabled={working} onClick={() => setDialog(undefined)}>
                Voltar
              </Button>
              <Button
                className="primary"
                busy={working}
                onClick={() =>
                  void perform(async () => {
                    await start()
                    setDialog(undefined)
                  })
                }
              >
                Confirmar e executar
              </Button>
            </>
          }
        >
          <p>{spec.name}</p>
          <FlowOverview steps={spec.steps} config={config} />
        </Dialog>
      )}
      {json !== undefined && (
        <Dialog
          title="Fluxo versionado"
          wide
          onClose={() => {
            setJsonError('')
            show(undefined)
          }}
          actions={
            <>
              <Button onClick={() => void exportFile().catch(fail)}>
                Exportar versão salva no formulário
              </Button>
              <Button
                className="primary"
                onClick={() => {
                  try {
                    setJsonError('')
                    const v = JSON.parse(json) as Workflow
                    void save(v)
                      .then(() => {
                        load(v)
                        show(undefined)
                      })
                      .catch((e) => setJsonError(describe(e)))
                  } catch (e) {
                    setJsonError(describe(e))
                  }
                }}
              >
                Validar e salvar
              </Button>
            </>
          }
        >
          {jsonError && (
            <p className="error-block" role="alert">
              {jsonError}
            </p>
          )}
          <textarea
            className="code-input"
            rows={21}
            spellCheck={false}
            value={json}
            onChange={(e) => {
              setJsonError('')
              show(e.target.value)
            }}
          />
        </Dialog>
      )}
    </section>
  )
}
