import { composingText } from '../lib/shortcuts'
import { useEffect, useState } from 'react'
import { MessageSquarePlus } from 'lucide-react'
import { call, describe, on } from '../lib/bridge'
import { adjustmentMessages, adjustmentLabels } from '../lib/runs'
import { activeRun, continueTask, fail, get, persistDraft, set, short, useApp } from '../lib/store'
import type { Run, RunEvent } from '../lib/types'
import { Button, Dialog, Field } from './common'

type Target = { id: string; workspace: string; taskId?: string; flowId?: string; stepId?: string }
type Snapshot = { run: Run; supported: boolean; canSend: boolean; events: RunEvent[] }

export function AdjustmentButton({ target, name }: { target: Target; name?: string }) {
  const [opened, open] = useState<Target>()
  return (
    <>
      <Button
        className="small flat"
        icon={MessageSquarePlus}
        aria-label={name ? `Pedir ajuste em ${name}` : undefined}
        onClick={() => open(target)}
      >
        Pedir ajuste
      </Button>
      {opened && <AdjustmentDialog target={opened} name={name} onClose={() => open(undefined)} />}
    </>
  )
}

function AdjustmentDialog({
  target,
  name,
  onClose,
}: {
  target: Target
  name?: string
  onClose: () => void
}) {
  const [snapshot, show] = useState<Snapshot>()
  const [error, setError] = useState('')
  const [loadError, setLoadError] = useState('')
  const [busy, setBusy] = useState(false)
  const draft = useApp((s) => s.replies[target.id] || '')
  const change = (value: string) => {
    if (get().workspace?.id === target.workspace) {
      set((s) => ({ replies: { ...s.replies, [target.id]: value } }))
    }
  }
  useEffect(() => {
    let current = true
    let revision = 0
    const load = async () => {
      const seq = ++revision
      try {
        const value = await call<Snapshot>('adjustments', target)
        if (current && seq === revision) {
          show(value)
          setLoadError('')
        }
      } catch (e) {
        if (current && seq === revision) setLoadError(describe(e))
      }
    }
    const listeners = [
      on<{ id: string }>('event', (event) => {
        if (event.id === target.id && current) void load()
      }),
      on<Run>('run', (run) => {
        if (run.id === target.id && current && !activeRun(run)) void load()
      }),
    ]
    void Promise.all(listeners)
      .then(() => {
        if (current) void load()
      })
      .catch((e) => {
        if (current) setLoadError(describe(e))
      })
    return () => {
      current = false
      listeners.forEach((listen) => void listen.then((off) => off()).catch(() => {}))
    }
  }, [target])
  const messages = adjustmentMessages(snapshot?.events || [], !!snapshot && !activeRun(snapshot.run))
  const close = () => {
    if (busy) return
    void persistDraft().catch(fail)
    onClose()
  }
  async function send() {
    if (!snapshot?.canSend || !draft.trim() || busy) return
    setBusy(true)
    setError('')
    try {
      await call('redirect', { ...target, text: draft })
      if (get().replies[target.id] === draft) change('')
    } catch (e) {
      setError(describe(e))
    } finally {
      setBusy(false)
    }
  }
  async function prepare(text: string) {
    if (!snapshot || !text.trim() || busy) return
    setBusy(true)
    setError('')
    try {
      await continueTask(snapshot.run, false, text)
      onClose()
    } catch (e) {
      setError(describe(e))
    } finally {
      setBusy(false)
    }
  }
  return (
    <Dialog
      title="Pedir ajuste"
      wide
      onClose={close}
      actions={
        <>
          <Button disabled={busy} onClick={close}>
            Fechar
          </Button>
          {snapshot?.canSend ? (
            <Button className="primary" disabled={busy || !draft.trim()} onClick={() => void send()}>
              Enviar ajuste
            </Button>
          ) : (
            snapshot && (
              <Button
                className="primary"
                disabled={busy || !draft.trim()}
                onClick={() => void prepare(draft)}
              >
                Preparar nova tentativa
              </Button>
            )
          )}
        </>
      }
    >
      <div className="stack">
        {!!snapshot && (
          <p>
            <strong>{snapshot.run.agent || snapshot.run.runtime}</strong>
            {snapshot.run.step && ` · etapa ${name || snapshot.run.step}`} · tentativa #
            {short(snapshot.run.id)}
          </p>
        )}
        {(error || loadError) && (
          <div className="error-block" role="alert">
            {error || loadError}
          </div>
        )}
        {!snapshot && !loadError && <p role="status">Consultando execução…</p>}
        {!!snapshot && (
          <p role="status">
            {snapshot.canSend
              ? 'O ajuste entra no próximo turno disponível. A confirmação indica entrega ao runtime.'
              : !snapshot.supported
                ? 'Este runtime não aceita ajustes durante a execução. Você pode preparar uma nova tentativa.'
                : activeRun(snapshot.run)
                  ? 'A execução não está recebendo ajustes nesta janela. Você pode preparar uma nova tentativa.'
                  : 'A execução encerrou o envio de ajustes. Você pode preparar uma nova tentativa.'}
          </p>
        )}
        <Field label="Texto do ajuste">
          <textarea
            data-dialog-focus
            rows={4}
            value={draft}
            onChange={(e) => change(e.target.value)}
            onKeyDown={(e) => {
              if (
                !composingText(e.nativeEvent) &&
                e.key === 'Enter' &&
                (e.ctrlKey || e.metaKey) &&
                snapshot?.canSend
              ) {
                e.preventDefault()
                void send()
              }
            }}
          />
        </Field>
        {!!messages.length && (
          <ul className="task-list">
            {messages.map((item) => (
              <li key={item.id} className="stack">
                <strong role="status">
                  {adjustmentLabels[item.state]}
                  {item.turn && ` · turno ${item.turn}`}
                </strong>
                <div className="bubble user">{item.text}</div>
                {(item.state === 'failed' || item.state === 'ended') && (
                  <Button className="small flat" disabled={busy} onClick={() => void prepare(item.text)}>
                    Preparar nova tentativa com este ajuste
                  </Button>
                )}
              </li>
            ))}
          </ul>
        )}
      </div>
    </Dialog>
  )
}
