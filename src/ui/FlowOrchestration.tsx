import { useEffect, useState } from 'react'
import { Play, Sparkles, Square } from 'lucide-react'
import { call, describe } from '../lib/bridge'
import { get, navigate, trust } from '../lib/store'
import type { FlowBatch, Named, Workflow } from '../lib/types'
import { Button, CheckList, Dialog, Field, Select, Spinner } from './common'

interface Settings {
  coordinator: string
  routes: string[]
  workers: string[]
  guidance: string
}

interface AgentOption extends Named {
  runtime: string
  model: string
  coordinator: boolean
}

interface Planning {
  id: string
  status: string
  objective: string
}

interface Options {
  settings: Settings | null
  agents: AgentOption[]
  routes: Named[]
  current: Planning | null
}

interface Plan {
  spec: Workflow
  token: string
  reason: string
  assignments: Record<string, { reason: string }>
  steps: {
    id: string
    agent: string
    runtime: string
    model: string
    provider?: string | null
    environment: string
    rootPath?: string | null
    mode: 'read' | 'isolated'
    tools: string[]
    checks?: string[] | null
    blocked: string[]
    composed: string
  }[]
}

type Review = Plan | { question: string } | { batch: FlowBatch }
type Inspection = Review | { status: string; error?: string }

const empty: Settings = { coordinator: '', routes: [], workers: [], guidance: '' }
const active = (status?: string) => ['queued', 'running', 'waiting', 'cancelling'].includes(status ?? '')

export function FlowOrchestration({
  workspace,
  initialObjective,
  root,
  close,
  onStart,
}: {
  workspace: string
  initialObjective?: string
  root?: number
  close: () => void
  onStart: (batch: FlowBatch) => void
}) {
  const [options, setOptions] = useState<Options>()
  const [config, configure] = useState<Settings>(empty)
  const [editing, edit] = useState(false)
  const [objective, setObjective] = useState('')
  const [run, setRun] = useState<Planning>()
  const [review, setReview] = useState<Review>()
  const [busy, setBusy] = useState(false)
  const [error, fail] = useState('')
  const [loading, setLoading] = useState(true)
  const [checking, setChecking] = useState(false)
  const runId = run?.id
  const waiting = active(run?.status)
  const plan = review && 'token' in review ? review : undefined
  const batch = review && 'batch' in review ? review.batch : undefined
  const coordinators = (options?.agents ?? []).filter((agent) => agent.coordinator)
  const labels = (agents: AgentOption[]) =>
    agents.map((agent) => ({
      id: agent.id,
      name: [agent.name, agent.runtime, agent.model].filter(Boolean).join(' · '),
    }))

  useEffect(() => {
    let live = true
    void call<Options>('orchestrationGet', { workspace })
      .then((data) => {
        if (!live) return
        setOptions(data)
        configure(data.settings ?? empty)
        edit(!data.settings)
        if (initialObjective && !active(data.current?.status)) {
          setObjective(initialObjective)
        } else {
          setObjective(data.current?.objective ?? '')
          setRun(data.current ?? undefined)
        }
      })
      .catch((cause) => {
        if (live) fail(describe(cause))
      })
      .finally(() => {
        if (live) setLoading(false)
      })
    return () => {
      live = false
    }
  }, [initialObjective, workspace])

  useEffect(() => {
    if (!runId) return
    let live = true
    let timer: number | undefined
    async function inspect() {
      try {
        const result = await call<Inspection>('orchestrationPreview', { workspace, id: runId })
        if (!live) return
        if ('status' in result) {
          setRun((current) => (current ? { ...current, status: result.status } : current))
          if (active(result.status)) {
            timer = window.setTimeout(() => void inspect(), 650)
            return
          }
          fail(
            result.error ||
              (result.status === 'cancelled' ? 'Planejamento cancelado.' : 'Planejamento encerrado.'),
          )
        } else {
          setRun((current) => (current ? { ...current, status: 'completed' } : current))
          setReview(result)
        }
      } catch (cause) {
        if (!live) return
        fail(describe(cause))
        setRun((current) => (current ? { ...current, status: 'failed' } : current))
      }
      setChecking(false)
    }
    setChecking(true)
    void inspect()
    return () => {
      live = false
      window.clearTimeout(timer)
    }
  }, [runId, workspace])

  async function perform(operation: () => Promise<void>) {
    setBusy(true)
    fail('')
    try {
      await operation()
    } catch (cause) {
      fail(describe(cause))
    } finally {
      setBusy(false)
    }
  }

  function resetReview() {
    setReview(undefined)
    setRun(undefined)
    setChecking(false)
    fail('')
  }

  async function save() {
    const saved = await call<Settings>('orchestrationSave', { workspace, settings: config })
    configure(saved)
    edit(false)
    resetReview()
  }

  async function startPlanning() {
    if (!(await trust()) || get().workspace?.id !== workspace) return
    setReview(undefined)
    const next = await call<Planning>('orchestrationPlan', {
      workspace,
      root: root ?? get().layout.root,
      objective,
    })
    setRun(next)
  }

  async function startFlow() {
    if (!plan || !runId) return
    const started = await call<FlowBatch>('orchestrationStart', { workspace, id: runId, token: plan.token })
    if (get().workspace?.id === workspace) onStart(started)
  }

  return (
    <Dialog
      title="Orquestração automática"
      wide
      onClose={() => {
        if (!busy) close()
      }}
      actions={
        <>
          <Button disabled={busy} onClick={close}>
            Fechar
          </Button>
          {options && editing ? (
            <Button
              className="primary"
              busy={busy}
              disabled={!config.coordinator || !config.routes.length || !config.workers.length}
              onClick={() => void perform(save)}
            >
              Salvar configuração
            </Button>
          ) : waiting ? (
            <Button
              icon={Square}
              busy={busy}
              onClick={() =>
                void perform(async () => {
                  await call('orchestrationCancel', { workspace, id: runId })
                })
              }
            >
              Cancelar planejamento
            </Button>
          ) : plan || batch ? (
            <>
              <Button disabled={busy} onClick={resetReview}>
                Novo planejamento
              </Button>
              <Button
                className="primary"
                icon={Play}
                busy={busy}
                disabled={!!plan?.steps.some((step) => step.blocked.length > 0)}
                onClick={() => (batch ? onStart(batch) : void perform(startFlow))}
              >
                {batch ? 'Acompanhar fluxo' : 'Aprovar e executar'}
              </Button>
            </>
          ) : options ? (
            <Button
              className="primary"
              icon={Sparkles}
              busy={busy}
              disabled={checking || !objective.trim()}
              onClick={() => void perform(startPlanning)}
            >
              Propor plano
            </Button>
          ) : null}
        </>
      }
    >
      {loading && <Spinner />}
      {error && (
        <p role="alert" className="error-block">
          {error}
        </p>
      )}
      {options && editing && (
        <div className="stack">
          <Field
            label="Agente coordenador"
            hint="Usa o modelo configurado no agente. A coordenação por Claude Code usa uma chave da API Anthropic."
          >
            <Select
              label="Agente coordenador"
              value={config.coordinator}
              options={labels(coordinators)}
              empty="Escolher coordenador"
              onChange={(coordinator) => configure({ ...config, coordinator })}
            />
          </Field>
          {!coordinators.length && (
            <div className="row wrap">
              <p>Cadastre um agente com Claude Code, Runtime ADE ou um adaptador de provedor.</p>
              <Button
                onClick={() => {
                  close()
                  navigate('agents')
                }}
              >
                Abrir agentes e perfis
              </Button>
            </div>
          )}
          <fieldset>
            <legend>Rotas permitidas</legend>
            {options.routes.length ? (
              <CheckList
                values={config.routes}
                options={options.routes}
                onChange={(routes) => configure({ ...config, routes })}
              />
            ) : (
              <p>Salve um fluxo v3 ou de uma etapa para disponibilizá-lo como rota.</p>
            )}
          </fieldset>
          <fieldset>
            <legend>Agentes executores permitidos</legend>
            <CheckList
              values={config.workers}
              options={labels(options.agents)}
              onChange={(workers) => configure({ ...config, workers })}
            />
          </fieldset>
          <Field
            label="Orientações de roteamento"
            hint="Exemplo: use a rota Revisão para pedidos sem alterações."
          >
            <textarea
              rows={3}
              maxLength={1024}
              value={config.guidance}
              onChange={(event) => configure({ ...config, guidance: event.target.value })}
            />
          </Field>
        </div>
      )}
      {options && !editing && (
        <div className="stack">
          <div className="row wrap">
            <strong>
              {labels(coordinators).find((agent) => agent.id === config.coordinator)?.name ??
                config.coordinator}
            </strong>
            <Button className="flat" disabled={busy || waiting} onClick={() => edit(true)}>
              Configurar
            </Button>
          </div>
          {plan || batch ? (
            <p>{run?.objective}</p>
          ) : (
            <Field
              label="Objetivo da tarefa"
              hint="O coordenador recebe o objetivo, as orientações e o catálogo selecionado."
            >
              <textarea
                data-dialog-focus
                rows={5}
                maxLength={2048}
                value={objective}
                disabled={waiting || busy}
                onChange={(event) => setObjective(event.target.value)}
              />
            </Field>
          )}
          {waiting && <p role="status">Coordenador preparando o plano…</p>}
          {review && 'question' in review && <p role="status">{review.question}</p>}
          {plan && (
            <div className="stack">
              <h3>{plan.spec.name}</h3>
              <p>{plan.reason}</p>
              <ol className="stack">
                {plan.steps.map((step) => {
                  const definition = plan.spec.steps.find((item) => item.id === step.id)
                  const checks = [
                    ...(step.checks ?? []),
                    ...(definition?.verification ? [definition.verification.command] : []),
                  ]
                  return (
                    <li key={step.id}>
                      <strong>{definition?.name ?? step.id}</strong>
                      <div>
                        {[step.agent, step.runtime, step.model, step.provider, step.environment]
                          .filter(Boolean)
                          .join(' · ')}
                      </div>
                      <p>{plan.assignments[step.id]?.reason}</p>
                      <small>{step.mode === 'read' ? 'Somente leitura' : 'Cópia isolada'}</small>
                      {step.blocked.map((issue) => (
                        <p className="error-block" key={issue}>
                          {issue}
                        </p>
                      ))}
                      <details>
                        <summary>Contexto e ferramentas</summary>
                        {step.rootPath && (
                          <div>
                            Pasta do projeto <code>{step.rootPath}</code>
                          </div>
                        )}
                        <p>{step.tools.join(', ') || 'Sem ferramentas'}</p>
                        {checks.map((check) => (
                          <div key={check}>
                            Verificação <code>{check}</code>
                          </div>
                        ))}
                        <pre className="text-preview" tabIndex={0}>
                          {step.composed}
                        </pre>
                      </details>
                    </li>
                  )
                })}
              </ol>
            </div>
          )}
          {batch && <p role="status">{batch.spec.name} · Plano iniciado.</p>}
        </div>
      )}
    </Dialog>
  )
}
