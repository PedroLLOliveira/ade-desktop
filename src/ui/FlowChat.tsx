import { useEffect, useRef, useState, type ReactNode } from 'react'
import { FileDiff, Square, Workflow } from 'lucide-react'
import { call, describe, on } from '../lib/bridge'
import { flowLabels, flowTurnLimit, type Batch, type TransferPreview } from '../lib/flows'
import { fail, selectFlowChat, useApp } from '../lib/store'
import type { Step } from '../lib/types'
import { Button, Dialog, Spinner } from './common'
import { TransferPreviewContent } from './Transfer'

const live = (batch: Batch) => ['running', 'waiting'].includes(batch.status)

function FlowApproval({ batch, step, approval }: { batch: Batch; step: Step; approval: string }) {
  const [preview, show] = useState<TransferPreview>()
  const [busy, working] = useState(false)
  const payload = { workspace: batch.workspace, id: batch.id, step: step.id }
  const transfer = Object.values(step.transfer || {}).some((items) => items?.length)
  const answer = async (allow: boolean) => {
    working(true)
    try {
      await call('flowApprove', { ...payload, approval, allow, token: allow ? preview?.token : undefined })
      show(undefined)
    } catch (error) {
      fail(error)
    } finally {
      working(false)
    }
  }
  return (
    <div className="approval">
      <b>{transfer ? 'Aprovar dados para ' + step.name : 'Autorizar etapa'}</b>
      <div className="row wrap">
        <Button disabled={busy} onClick={() => void answer(false)}>
          Recusar
        </Button>
        {transfer ? (
          <Button
            className="primary"
            disabled={busy}
            onClick={() => {
              working(true)
              void call<TransferPreview>('flowTransferPreview', payload)
                .then(show)
                .catch(fail)
                .finally(() => working(false))
            }}
          >
            Revisar transferência
          </Button>
        ) : (
          <Button className="primary" disabled={busy} onClick={() => void answer(true)}>
            Autorizar etapa
          </Button>
        )}
      </div>
      {preview && (
        <Dialog
          title="Revisar transferência"
          wide
          onClose={() => show(undefined)}
          actions={
            <Button className="primary" disabled={busy} onClick={() => void answer(true)}>
              Aprovar e enviar
            </Button>
          }
        >
          <TransferPreviewContent preview={preview} />
        </Dialog>
      )}
    </div>
  )
}

function RetryStage({ batch, step, limit }: { batch: Batch; step: Step; limit: number }) {
  const [turns, setTurns] = useState(Math.min(200, Math.max(48, limit * 2)))
  const [unlimited, setUnlimited] = useState(limit >= 200)
  const [busy, working] = useState(false)
  const retry = async () => {
    working(true)
    try {
      const next = await call<Batch>('flowStart', {
        workspace: batch.workspace,
        id: batch.id,
        step: step.id,
        spec: {
          ...batch.spec,
          steps: batch.spec.steps.map((item) =>
            item.id === step.id ? { ...item, turns: unlimited ? 0 : turns } : item,
          ),
        },
      })
      if (useApp.getState().workspace?.id === batch.workspace) selectFlowChat(next.id)
    } catch (error) {
      fail(error)
    } finally {
      working(false)
    }
  }
  return (
    <div className="row wrap flow-retry">
      <label>
        Turnos na nova tentativa
        <input
          type="number"
          min={limit + 1}
          max={200}
          value={turns || ''}
          disabled={unlimited}
          onChange={(event) => setTurns(Number(event.target.value))}
        />
      </label>
      <label>
        <input
          type="checkbox"
          checked={unlimited}
          onChange={(event) => setUnlimited(event.target.checked)}
        />
        Sem limite de turnos
      </label>
      <Button
        disabled={busy || (!unlimited && (!Number.isInteger(turns) || turns <= limit || turns > 200))}
        className="primary"
        onClick={() => void retry()}
      >
        Reexecutar etapa
      </Button>
    </div>
  )
}

export function FlowChat({
  id,
  renderAttempt,
  renderReview,
}: {
  id: string
  renderAttempt: (id: string) => ReactNode
  renderReview: (id: string) => ReactNode
}) {
  const workspace = useApp((s) => s.workspace!.id)
  const [batch, show] = useState<Batch>()
  const [error, setError] = useState('')
  const [review, setReview] = useState<string>()
  const [cancelled, setCancelled] = useState(false)
  const body = useRef<HTMLDivElement>(null)
  const action = batch?.spec.steps.find((step) =>
    ['approval', 'failed', 'running'].includes(batch.nodes[step.id]?.state),
  )?.id
  const showStep = (step: string) => {
    body.current?.querySelector('[data-flow-step="' + CSS.escape(step) + '"]')?.scrollIntoView({
      block: 'nearest',
    })
  }
  useEffect(() => {
    if (action) showStep(action)
  }, [action])
  useEffect(() => {
    let active = true
    let timer: number
    async function refresh() {
      try {
        const value = await call<Batch>('flowState', { workspace, id })
        if (!active) return
        show(value)
        setError('')
        if (!live(value)) return
      } catch (err) {
        if (!active) return
        setError(describe(err))
        return
      }
      timer = window.setTimeout(() => void refresh(), 750)
    }
    void refresh()
    return () => {
      active = false
      window.clearTimeout(timer)
    }
  }, [workspace, id])
  return (
    <div className="thread flow-chat">
      <div className="thread-head row">
        <Workflow size={16} />
        <b>{batch?.spec.name || 'Canteiro de Obras'}</b>
        <div className="grow" />
        <Button onClick={() => selectFlowChat(undefined)}>Voltar</Button>
      </div>
      {batch && (
        <nav aria-label="Etapas do Canteiro" className="flow-chat-progress">
          {batch.spec.steps.map((step) => {
            const state = batch.nodes[step.id]?.state || 'pending'
            return (
              <button
                type="button"
                key={step.id}
                className={state}
                onClick={() => showStep(step.id)}
                aria-current={step.id === action ? 'step' : undefined}
              >
                <b>{step.name.split(' · ')[0]}</b>
                <small>{state === 'skipped' ? 'Não executada' : flowLabels[state] || state}</small>
              </button>
            )
          })}
        </nav>
      )}
      <div className="scroll thread-body" ref={body}>
        {error && <div className="error-block">{error}</div>}
        {batch ? (
          <div className="conversation">
            <div className="conversation-title">Você</div>
            <div className="bubble user">{batch.spec.chatPrompt}</div>
            {batch.spec.steps.map((step) => {
              const node = batch.nodes[step.id]
              if (!node) return null
              const limit = flowTurnLimit(node.error)
              return (
                <section className="flow-chat-step stack" key={step.id} data-flow-step={step.id}>
                  <div className="row wrap">
                    <b>{step.name}</b>
                    <small aria-live="polite" className={'status ' + node.state}>
                      {node.state === 'skipped' ? 'Não executada' : flowLabels[node.state] || node.state}
                    </small>
                  </div>
                  {node.state === 'approval' && node.approvalId && !batch.cancelRequested && (
                    <FlowApproval
                      key={node.approvalId}
                      batch={batch}
                      step={step}
                      approval={node.approvalId}
                    />
                  )}
                  {node.run && renderAttempt(node.run)}
                  {node.error && (
                    <div className="error-block">
                      {limit ? 'A etapa atingiu o limite de ' + limit + ' turnos.' : node.error}
                    </div>
                  )}
                  {limit &&
                    node.executor?.turns !== 0 &&
                    batch.status === 'failed' &&
                    node.state === 'failed' && <RetryStage batch={batch} step={step} limit={limit} />}
                  {node.state === 'skipped' &&
                    step.after.some((id) => batch.nodes[id]?.state === 'failed') && (
                      <small className="muted">A etapa anterior falhou.</small>
                    )}
                  {!live(batch) &&
                    step.task.mode === 'isolated' &&
                    node.run &&
                    ['completed', 'reused'].includes(node.state) && (
                      <Button icon={FileDiff} onClick={() => setReview(node.run)}>
                        Revisar entrega
                      </Button>
                    )}
                </section>
              )
            })}
            {batch.error && <div className="error-block">{batch.error}</div>}
          </div>
        ) : (
          !error && <Spinner />
        )}
      </div>
      {batch && live(batch) && (
        <div className="thread-footer">
          <Button
            className="danger"
            icon={Square}
            disabled={cancelled || batch.cancelRequested}
            onClick={() => {
              setCancelled(true)
              void call('flowCancel', { workspace, id }).catch((err) => {
                setCancelled(false)
                fail(err)
              })
            }}
          >
            {cancelled || batch.cancelRequested ? 'Cancelando…' : 'Cancelar Canteiro'}
          </Button>
        </div>
      )}
      {review && (
        <Dialog title="Revisar entrega" wide onClose={() => setReview(undefined)}>
          {renderReview(review)}
        </Dialog>
      )}
    </div>
  )
}

export function FlowChatHistory({
  workspace,
  query = '',
  waiting = false,
}: {
  workspace: string
  query?: string
  waiting?: boolean
}) {
  const [rows, store] = useState<Batch[]>([])
  const selected = useApp((s) => s.layout.flowChat)
  useEffect(() => {
    let active = true
    const listen = on<Batch>('flow', (batch) => {
      if (active && batch.workspace === workspace && batch.spec.chatPrompt) {
        store((old) => [batch, ...old.filter((item) => item.id !== batch.id)])
      }
    })
    void call<Batch[]>('flowList', { workspace })
      .then((items) => {
        if (active) store(items.filter((item) => item.spec.chatPrompt))
      })
      .catch(fail)
    return () => {
      active = false
      void listen.then((unsubscribe) => unsubscribe())
    }
  }, [workspace])
  const visible = rows
    .filter(
      (batch) =>
        batch.workspace === workspace &&
        (!waiting ||
          batch.status === 'waiting' ||
          Object.values(batch.nodes).some((node) => node.state === 'approval')) &&
        (!query ||
          [batch.spec.name, batch.spec.chatPrompt].join(' ').toLowerCase().includes(query.toLowerCase())),
    )
    .sort((a, b) => b.started - a.started)
  return visible.map((batch) => (
    <button
      key={batch.id}
      type="button"
      className={'run-row event-link ' + (selected === batch.id ? 'selected' : '')}
      title={batch.spec.chatPrompt}
      onClick={() => selectFlowChat(batch.id)}
    >
      <Workflow size={15} />
      <span>{batch.spec.chatPrompt}</span>
      <small>{flowLabels[batch.status] || batch.status}</small>
    </button>
  ))
}
