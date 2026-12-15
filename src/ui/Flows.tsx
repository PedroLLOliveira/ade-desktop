import { useEffect, useRef, useState } from 'react'
import {
  Braces,
  Download,
  FileDiff,
  Upload,
  Check,
  GitMerge,
  History,
  Play,
  Plus,
  RotateCcw,
  Save,
  Square,
  Trash2,
  Workflow as Graph,
  X,
} from 'lucide-react'
import { capabilities, handoffOptions } from './Composer'
import { call, on } from '../lib/bridge'
import {
  basename,
  fail,
  get,
  message,
  navigate,
  layout,
  requestText,
  runtimeOptions,
  saveFlows,
  selectRun,
  short,
  timestamp,
  trust,
  useApp,
} from '../lib/store'
import type { Run, Step, TransferItem, TransferKind, Workflow } from '../lib/types'
import { TransferItems, transferLabels } from './Transfer'
import { Combine } from './Review'
import canteiro from '../../examples/orbita/.ade/flows/canteiro.json'
import { Button, CheckList, Dialog, Field, IconButton, PageTitle, Select } from './common'

type Executor = {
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
type NodeState = {
  state: string
  runs: string[]
  run?: string
  error?: string
  fingerprint?: string
  executor?: Executor
  approvalId?: string
  approvalHash?: string
  approvalInputs?: string[]
  reserved?: number
}
type Reconciliation = {
  attempt: string
  reason: string
  evidence: unknown
  token: string
  canRetry: boolean
}
type Batch = {
  id: string
  workspace: string
  spec: Workflow
  status: string
  started: number
  nodes: Record<string, NodeState>
  error?: string
  cost: number
  cancelRequested: boolean
}
const labels: Record<string, string> = {
  pending: 'Pendente',
  skipped: 'Ignorada',
  reused: 'Reaproveitada',
  running: 'Em execução',
  failed: 'Falha',
  completed: 'Concluída',
  approval: 'Aguardando aprovação',
  waiting: 'Aguardando',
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
const live = (b?: Batch) => b?.status === 'running' || b?.status === 'waiting'

export default function Flows() {
  const ws = useApp((s) => s.workspace!)
  const flows = useApp((s) => s.flows)
  const config = useApp((s) => s.config!)
  const runs = useApp((s) => s.runs)
  const activeFlow = useApp((s) => s.layout.flowSelection)
  const [spec, change] = useState<Workflow>(
    () => flows.find((f) => f.id === activeFlow?.spec) || flows[0] || empty(),
  )
  const [index, pick] = useState(0)
  const [json, show] = useState<string>()
  const [preview, showPreview] = useState<{ step: Step; executor: Executor; layer: number }[]>()
  const [deliveries, setDeliveries] = useState<Run[]>()
  const fileInput = useRef<HTMLInputElement>(null)
  const [reconciliation, reviewEffects] = useState<{
    batch: string
    reviews: Record<string, Reconciliation>
  }>()
  const [batches, store] = useState<Batch[]>([])
  const [selected, setSelected] = useState(activeFlow?.spec === spec.id ? activeFlow.batch || '' : '')
  const choose = (batch: string) => {
    setSelected(batch)
    layout({ flowSelection: { spec: spec.id, batch } })
  }
  const [review, setReview] = useState<{
    batch: string
    step: string
    approval: string
    preview: TransferPreview
  }>()
  const batch =
    batches.find((b) => b.id === selected && b.spec.id === spec.id) ||
    batches.find((b) => b.spec.id === spec.id)
  const current = spec.steps[index]
  const agent = config.agents.find((row) => row.id === current.task.agent)
  const runtime = current.task.runtime || agent?.runtime || 'claude'
  const hasModel = !config.adapters.some((row) => row.id === runtime && row.kind === 'cli')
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
    pick(0)
    setSelected('')
    layout({ flowSelection: { spec: item.id } })
  }
  useEffect(() => {
    let active = true
    const listen = on<Batch>('flow', (b) => {
      if (active && b.workspace === ws.id)
        store((rows) => [b, ...rows.filter((a) => a.id !== b.id)].sort((a, b) => b.started - a.started))
    })
    const refresh = async () => {
      const v = await call<Batch[]>('flowList', { workspace: ws.id })
      if (active) store(v)
    }
    void refresh().catch(fail)
    const poll = window.setInterval(() => void refresh().catch(fail), 1500)
    return () => {
      active = false
      window.clearInterval(poll)
      void listen.then((f) => f())
    }
  }, [ws.id])
  async function save(item = spec, quiet = false) {
    await call('validateFlow', { spec: item })
    await saveFlows([item, ...get().flows.filter((f) => f.id !== item.id)])
    if (!quiet) {
      layout({ flowSelection: { spec: item.id, batch: selected } })
      message('Fluxo validado e salvo.')
    }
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
  async function start(step?: string) {
    if (!(await trust())) return
    await save(spec, true)
    const b = await call<Batch>('flowStart', {
      spec,
      workspace: ws.id,
      ...(step ? { id: batch?.id, step } : {}),
    })
    choose(b.id)
    store((rows) => [b, ...rows.filter((a) => a.id !== b.id)])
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
  function approve(step: string, approval: string, allow: boolean) {
    void call('flowApprove', { workspace: ws.id, id: batch?.id, step, approval, allow }).catch(fail)
  }
  async function resume(id: string, decisions: Record<string, string> = {}) {
    const next = await call<Batch>('flowResume', { workspace: ws.id, id, decisions })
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
  async function integrateDeliveries() {
    const attempts = await Promise.all(integrationIds.map((id) => call<Run>('run', { id })))
    setDeliveries(attempts.filter((run) => !run.deliveryManaged))
  }
  const stepOptions = spec.steps.filter((s) => s !== current)
  return (
    <section className="page">
      <PageTitle
        title="Fluxos"
        icon={Graph}
        actions={
          <>
            <Button icon={Plus} onClick={() => load(empty())}>
              Novo
            </Button>
            <Button icon={Braces} onClick={() => show(JSON.stringify(spec, null, 2))}>
              JSON
            </Button>
            <Button icon={Save} onClick={() => void save().catch(fail)}>
              Salvar
            </Button>
            <Button onClick={() => void previewFlow().catch(fail)}>Ver plano</Button>
            {live(batch) ? (
              <Button
                icon={Square}
                className="danger"
                disabled={batch?.cancelRequested}
                onClick={() => void call('flowCancel', { workspace: ws.id, id: batch?.id }).catch(fail)}
              >
                {batch?.cancelRequested ? 'Cancelando' : 'Cancelar'}
              </Button>
            ) : (
              <Button className="primary" icon={Play} onClick={() => void start().catch(fail)}>
                Executar fluxo
              </Button>
            )}
            {batch && ['interrupted', 'cancelled', 'uncertain'].includes(batch.status) && (
              <Button icon={RotateCcw} onClick={() => void resumeFlow(batch.id).catch(fail)}>
                Retomar fluxo
              </Button>
            )}
          </>
        }
      />
      <div className="page-columns">
        <aside className="flow-sidebar scroll">
          <Select
            options={flows}
            value={spec.id}
            label="Fluxos salvos"
            empty="Fluxos salvos"
            onChange={(id) => load(flows.find((f) => f.id === id) || empty())}
          />
          <Button icon={Graph} onClick={cloneCanteiro}>
            Clonar Canteiro de Obras
          </Button>
          <div className="row wrap">
            <Button icon={Upload} onClick={() => fileInput.current?.click()}>
              Importar JSON
            </Button>
            <Button icon={Download} onClick={() => void exportFile().catch(fail)}>
              Exportar JSON
            </Button>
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
          </div>
          <div className="row">
            <h3>Etapas</h3>
            <div className="grow" />
            <IconButton
              icon={Plus}
              title="Adicionar etapa"
              onClick={() => {
                let n = spec.steps.length + 1
                while (spec.steps.some((s) => s.id === 'etapa-' + n)) n++
                change({ ...spec, steps: [...spec.steps, newStep(n)] })
                pick(spec.steps.length)
              }}
            />
          </div>
          {spec.steps.map((s, i) => {
            const node = batch?.nodes[s.id]
            const waitingForPermission =
              node?.run && runs.some((run) => run.id === node.run && run.status === 'waiting')
            const transfer = batch?.spec.steps.find((step) => step.id === s.id)?.transfer
            const reviewsTransfer = Object.values(transfer || {}).some((items) => items?.length)
            return (
              <div key={s.id} className={'step-node ' + (i === index ? 'selected' : '')}>
                <button aria-pressed={i === index} onClick={() => pick(i)}>
                  <span>{i + 1}</span>
                  <div>
                    <b>{s.name}</b>
                    <small>
                      {s.task.agent || s.task.runtime} · {s.task.environment}
                    </small>
                  </div>
                </button>
                {!!s.after.length && (
                  <small>
                    <GitMerge size={13} />
                    {s.after.map((id) => spec.steps.find((t) => t.id === id)?.name).join(' + ')}
                  </small>
                )}
                {node && (
                  <div className="node-info">
                    <button
                      className={'status ' + node.state}
                      disabled={!node.run}
                      onClick={() => node.run && selectRun(node.run, true)}
                    >
                      {waitingForPermission ? 'Aguardando permissão' : labels[node.state]}
                      {node.run && ' · ' + short(node.run)}
                    </button>
                    {node.state === 'approval' &&
                      node.approvalId &&
                      !batch?.cancelRequested &&
                      (reviewsTransfer ? (
                        <div className="row">
                          <Button
                            className="primary small"
                            onClick={() =>
                              batch && void reviewTransfer(batch.id, s.id, node.approvalId!).catch(fail)
                            }
                          >
                            Revisar transferência
                          </Button>
                          <IconButton
                            icon={X}
                            title="Recusar"
                            onClick={() => approve(s.id, node.approvalId!, false)}
                          />
                        </div>
                      ) : (
                        <details>
                          <summary>Revisar etapa antes de aprovar</summary>
                          <p>{batch?.spec.steps.find((step) => step.id === s.id)?.task.prompt}</p>
                          <small title={node.approvalHash}>
                            Tentativa {short(node.approvalId)} · Contexto {short(node.approvalHash || '')}
                          </small>
                          {node.approvalInputs?.map((id) => (
                            <button key={id} onClick={() => selectRun(id, true)}>
                              Entrada {short(id)}
                            </button>
                          ))}
                          <div className="row">
                            <Button
                              icon={Check}
                              className="primary small"
                              onClick={() => approve(s.id, node.approvalId!, true)}
                            >
                              Aprovar
                            </Button>
                            <IconButton
                              icon={X}
                              title="Recusar"
                              onClick={() => approve(s.id, node.approvalId!, false)}
                            />
                          </div>
                        </details>
                      ))}
                    {node.run && writerIds.includes(node.run) && (
                      <Button
                        icon={FileDiff}
                        className="small"
                        onClick={() => {
                          selectRun(node.run!)
                          navigate('review')
                        }}
                      >
                        Revisar entrega
                      </Button>
                    )}
                    {!live(batch) && (
                      <IconButton
                        title="Reexecutar etapa"
                        icon={RotateCcw}
                        onClick={() => void start(s.id).catch(fail)}
                      />
                    )}
                    {node.error && <small className="negative">{node.error}</small>}
                    {node.executor && (
                      <small>
                        {[node.executor.runtime, node.executor.model, node.executor.environment]
                          .filter(Boolean)
                          .join(' · ')}
                      </small>
                    )}
                  </div>
                )}
              </div>
            )
          })}
          {batch && (
            <>
              <h3>
                <History size={14} /> Histórico
              </h3>
              <small>
                {batch.spec.maxCost ? 'Teto de US$ ' + batch.spec.maxCost + ' · ' : ''}Gasto informado{' '}
                {batch.cost > 0 ? 'US$ ' + batch.cost.toFixed(5) : '—'}
                {batch.spec.maxCost &&
                  ' · Reservado US$ ' +
                    Object.values(batch.nodes)
                      .reduce((sum, node) => sum + (node.reserved ?? 0), 0)
                      .toFixed(5)}
              </small>
              <Select
                options={batches
                  .filter((b) => b.spec.id === spec.id)
                  .map((b) => ({
                    id: b.id,
                    name: timestamp(b.started) + ' · ' + (labels[b.status] || b.status),
                  }))}
                value={batch.id}
                label="Tentativa do fluxo"
                onChange={(id) => {
                  choose(id)
                  change(batches.find((b) => b.id === id)!.spec)
                  pick(0)
                }}
              />
              {batch.error && <div className="error-block">{batch.error}</div>}
              {!live(batch) && integrationIds.length >= 2 && (
                <Button icon={GitMerge} onClick={() => void integrateDeliveries().catch(fail)}>
                  Integrar entregas
                </Button>
              )}
            </>
          )}
        </aside>
        <div className="config-scroll scroll">
          <div className="form-body">
            <Field label="Nome do fluxo">
              <input value={spec.name} onChange={(e) => change({ ...spec, name: e.target.value })} />
            </Field>
            <div className="form-grid">
              <Field label="Limite total em segundos">
                <input
                  type="number"
                  value={spec.timeout}
                  onChange={(e) => change({ ...spec, timeout: Number(e.target.value) })}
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
                  placeholder="Sem correções automáticas"
                  value={spec.maxCost ?? ''}
                  onChange={(e) => change({ ...spec, maxCost: Number(e.target.value) || null })}
                />
              </Field>
            </div>
            <div className="row section-rule">
              <h2>{current.name}</h2>
              <div className="grow" />
              <IconButton
                icon={Trash2}
                title="Remover etapa"
                disabled={spec.steps.length === 1}
                onClick={() => {
                  change({
                    ...spec,
                    steps: stepOptions.map((t) => ({
                      ...t,
                      after: t.after.filter((id) => id !== current.id),
                      verification: t.verification?.source === current.id ? undefined : t.verification,
                      ...(t.transfer
                        ? {
                            transfer: Object.fromEntries(
                              Object.entries(t.transfer).filter(([id]) => id !== current.id),
                            ),
                          }
                        : {}),
                    })),
                  })
                  pick(0)
                }}
              />
            </div>
            <Field label="Nome da etapa">
              <input value={current.name} onChange={(e) => update({ name: e.target.value })} />
            </Field>
            <div className="form-grid">
              <Field label="Agente">
                <Select
                  label="Agente da etapa"
                  value={current.task.agent || ''}
                  options={config.agents}
                  empty="Usar runtime"
                  onChange={(agent) =>
                    task({ agent, runtime: agent ? '' : 'claude', model: '', provider: '' })
                  }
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
                      agent?.runtime === runtime
                        ? agent.model || 'Padrão do executor'
                        : 'Padrão do executor'
                    }
                    onChange={(event) => task({ model: event.target.value })}
                  />
                </Field>
              )}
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
            <Field label="Objetivo e saída esperada">
              <textarea
                rows={4}
                value={current.task.prompt || ''}
                onChange={(e) => task({ prompt: e.target.value })}
              />
            </Field>
            {spec.version === 3 && (
              <Field label="Critérios de aceite (um por linha)">
                <textarea
                  rows={3}
                  value={current.acceptance?.join('\n') || ''}
                  onChange={(e) => update({ acceptance: e.target.value.split('\n') })}
                />
              </Field>
            )}
            <section>
              <h3>Etapas de origem</h3>
              <CheckList
                values={current.after}
                options={stepOptions}
                onChange={(after) =>
                  update({
                    after,
                    verification:
                      current.verification && after.includes(current.verification.source)
                        ? current.verification
                        : undefined,
                    ...(current.transfer
                      ? {
                          transfer: Object.fromEntries(
                            Object.entries(current.transfer).filter(([id]) => after.includes(id)),
                          ),
                        }
                      : {}),
                  })
                }
              />
              <small>Etapas sem dependências podem iniciar em paralelo.</small>
              {spec.version === 3 ? (
                <>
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
            </section>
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
              <Field label="Tentativas (máx. 8)">
                <input
                  type="number"
                  min={1}
                  max={8}
                  value={current.attempts}
                  onChange={(e) => update({ attempts: Number(e.target.value) })}
                />
              </Field>
            </div>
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
                          ? { source, command: current.verification?.command || '' }
                          : undefined,
                      })
                    }
                  />
                </Field>
                {current.verification && (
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
                )}
              </fieldset>
            )}
            <label className="check">
              <input
                type="checkbox"
                checked={current.approval}
                onChange={(e) => update({ approval: e.target.checked })}
              />
              Solicitar aprovação antes desta etapa
            </label>
          </div>
        </div>
      </div>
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
                  {' · '}
                  {executor.timeout} s por tentativa
                  {(step.approval || Object.values(step.transfer || {}).some((items) => items?.length)) &&
                    ' · Aprovação humana antes do envio'}
                </p>
                <p>{step.task.prompt}</p>
                {step.verification && (
                  <p>
                    Verificação obrigatória de {step.verification.source} ·{' '}
                    <code>{step.verification.command}</code>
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
      {json !== undefined && (
        <Dialog
          title="Fluxo versionado"
          wide
          onClose={() => show(undefined)}
          actions={
            <>
              <Button onClick={() => void exportFile().catch(fail)}>
                Exportar versão salva no formulário
              </Button>
              <Button
                className="primary"
                onClick={() => {
                  try {
                    const v = JSON.parse(json) as Workflow
                    void save(v)
                      .then(() => {
                        load(v)
                        show(undefined)
                      })
                      .catch(fail)
                  } catch (e) {
                    fail(e)
                  }
                }}
              >
                Validar e salvar
              </Button>
            </>
          }
        >
          <textarea
            className="code-input"
            rows={21}
            spellCheck={false}
            value={json}
            onChange={(e) => show(e.target.value)}
          />
        </Dialog>
      )}
    </section>
  )
}
