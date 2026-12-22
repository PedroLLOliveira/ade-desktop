import { startTransition, useEffect, useState } from 'react'
import { outputDelay } from '../lib/liveOutput'
import { Clock3, FileDiff, Square } from 'lucide-react'
import { call, describe, on } from '../lib/bridge'
import { scrub } from '../lib/privacy'
import { pendingPermission, runActivity } from '../lib/runs'
import { activeRun, elapsed, fail, updateRun, useApp } from '../lib/store'
import type { ChangedFile, Details, Hunk, Run, RunEvent } from '../lib/types'
import { Button, Dialog, StatusBadge } from './common'

export function useDetails(id?: string) {
  const [details, show] = useState<Details>()
  useEffect(() => {
    if (!id) return
    let open = true
    let timer: number | undefined
    let loading = false
    let reload = true
    let current: Details | undefined
    async function read() {
      timer = undefined
      loading = true
      try {
        if (reload || !current) {
          reload = false
          const next = await call<Details>('details', { id, limit: 180 })
          if (!open) return
          if (current) {
            const first = next.events[0]?.seq ?? Infinity
            next.events = [...current.events.filter((e) => e.seq < first), ...next.events].slice(-400)
          }
          current = next
          show(next)
          updateRun(next.run)
        } else {
          const page = await call<RunEvent[]>('events', {
            id,
            after: current.events.at(-1)?.seq || 0,
            limit: 250,
          })
          if (!open) return
          if (page.length) {
            const first = page[0].seq
            current = {
              ...current,
              events: [...current.events.filter((e) => e.seq < first), ...page].slice(-400),
            }
            const next = current
            startTransition(() => show(next))
          }
          if (page.length === 250) pending = true
        }
      } catch (error) {
        if (open) fail(error)
      } finally {
        loading = false
        if (open && (reload || pending)) schedule()
      }
    }
    let pending = false
    function schedule() {
      pending = true
      if (!open || loading) return
      // Opening a run, changing status or waiting for approval takes priority over stream batching.
      if (reload) {
        window.clearTimeout(timer)
        pending = false
        void read()
        return
      }
      if (timer !== undefined) return
      const queued = performance.now()
      function flush() {
        const delay = outputDelay(queued)
        if (delay > 0) {
          timer = window.setTimeout(flush, Math.ceil(delay))
          return
        }
        pending = false
        void read()
      }
      flush()
    }
    const stop = useApp.subscribe((state, prev) => {
      if (state.runs === prev.runs) return
      const next = state.runs.find((r) => r.id === id)
      if (
        next &&
        next.status !== prev.runs.find((r) => r.id === id)?.status &&
        next.status !== current?.run.status
      ) {
        reload = true
        schedule()
      }
    })
    const listener = on<{ id: string }>('event', (event) => {
      if (event.id === id) schedule()
    })
    void listener.then(schedule).catch(fail)
    return () => {
      open = false
      window.clearTimeout(timer)
      stop()
      void listener.then((unlisten) => unlisten()).catch(fail)
    }
  }, [id])
  return details?.run.id === id ? details : undefined
}

function PartialChanges({ id, close }: { id: string; close: () => void }) {
  const [list, setList] = useState<{ total: number; files: ChangedFile[] }>()
  const [path, select] = useState('')
  const [hunks, setHunks] = useState<Hunk[]>()
  const [error, setError] = useState('')
  const [revision, refresh] = useState(0)
  useEffect(() => {
    let live = true
    setError('')
    if (path) {
      setHunks(undefined)
      void call<{ hunks: Hunk[] }>('partialChanges', { id, path })
        .then((result) => live && setHunks(result.hunks))
        .catch((e) => live && setError(describe(e)))
    } else {
      setList(undefined)
      void call<{ total: number; files: ChangedFile[] }>('partialChanges', { id })
        .then((result) => live && setList(result))
        .catch((e) => live && setError(describe(e)))
    }
    return () => {
      live = false
    }
  }, [id, path, revision])
  return (
    <Dialog
      title="Alterações parciais"
      wide
      onClose={close}
      actions={
        <>
          {path && <Button onClick={() => select('')}>Voltar aos arquivos</Button>}
          <Button onClick={() => refresh((v) => v + 1)}>Atualizar</Button>
          <Button onClick={close}>Fechar</Button>
        </>
      }
    >
      <div className="stack partial-changes">
        <p>Leitura da cópia de trabalho. O agente ainda pode mudar estes arquivos.</p>
        {error ? (
          <p className="error-block" role="alert">
            {error}
          </p>
        ) : path ? (
          <>
            <h3>{path}</h3>
            {hunks ? (
              hunks.length ? (
                <pre className="text-preview">
                  {hunks.flatMap((h) => h.lines.map((line) => line.kind + line.text)).join('\n')}
                </pre>
              ) : (
                <p>Sem diferenças de texto neste momento.</p>
              )
            ) : (
              <p role="status">Lendo arquivo…</p>
            )}
          </>
        ) : list ? (
          <>
            <p>
              {list.total
                ? `${list.total} arquivo(s) com diferenças`
                : 'Nenhuma diferença encontrada neste momento.'}
            </p>
            <ul className="task-list">
              {list.files.map((file) => (
                <li key={file.path}>
                  <Button className="flat" onClick={() => select(file.path)}>
                    {file.path}
                  </Button>
                </li>
              ))}
            </ul>
            {list.total > list.files.length && (
              <small>Mostrando os primeiros {list.files.length} arquivos.</small>
            )}
          </>
        ) : (
          <p role="status">Conferindo a cópia…</p>
        )}
      </div>
    </Dialog>
  )
}

export function RunProgress({
  run,
  details,
  showDecision,
  full = false,
}: {
  run: Run
  details?: Details
  showDecision?: () => void
  full?: boolean
}) {
  const events = details?.events || []
  const activity = runActivity(events)
  const waiting =
    run.status === 'waiting' && details?.run.status === 'waiting' ? pendingPermission(events) : undefined
  const live = activeRun(run)
  const [now, tick] = useState(Date.now)
  const [cancel, requestCancel] = useState(false)
  const [partial, showPartial] = useState(false)
  const cancelling = cancel || activity.cancelRequested || run.status === 'cancelling'
  useEffect(() => {
    if (!live || run.started == null) return
    tick(Date.now())
    const interval = window.setInterval(() => tick(Date.now()), 1000)
    return () => window.clearInterval(interval)
  }, [live, run.started])
  const duration =
    run.started == null ? undefined : elapsed(Math.max(0, (run.finished ?? now) - run.started))
  const canInspect =
    live && run.mode === 'isolated' && (activity.baseReady || details?.artifacts.includes('base.json'))
  return (
    <section className="run-progress stack" aria-label="Andamento da execução">
      <div className="row wrap" role="status">
        <StatusBadge run={run} />
        {live && cancelling ? (
          <small>Cancelamento solicitado</small>
        ) : run.status === 'waiting' ? (
          <small>
            {typeof waiting?.data.title === 'string' ? waiting.data.title : 'Aguardando intervenção humana'}
          </small>
        ) : !live ? null : activity.check ? (
          <small>Executando verificação · {activity.check}</small>
        ) : typeof activity.step === 'string' ? (
          <small>{activity.step}</small>
        ) : null}
      </div>
      <div className="metrics">
        {duration && (
          <span>
            <Clock3 size={12} /> {duration}
          </span>
        )}
        {run.cost != null && <span>US$ {run.cost.toFixed(4)} informado</span>}
        {run.tokens != null && <span>{run.tokens} tokens</span>}
        {activity.files != null && <span>{activity.files} arquivo(s) com alterações registradas</span>}
        {activity.checked > 0 && (
          <span>
            {activity.checked} verificação(ões) recente(s) · {activity.checkFailures} com falha ou resultado
            incerto
          </span>
        )}
        {activity.plan && (
          <span>
            Plano · {activity.plan.done}/{activity.plan.total} concluídas
          </span>
        )}
      </div>
      {activity.last && (
        <small className="run-last">
          {activity.last.label} ·{' '}
          <time dateTime={new Date(activity.last.ts).toISOString()}>
            {new Date(activity.last.ts).toLocaleTimeString('pt-BR')}
          </time>
          {typeof activity.path === 'string' && (
            <>
              {' · '}
              <span title={activity.path}>{activity.path}</span>
            </>
          )}
        </small>
      )}
      {full && run.error && <p className="error-block">{scrub(run.error)}</p>}
      {(live || partial) && (
        <div className="row wrap run-progress-actions">
          {waiting && showDecision && (
            <Button className="small primary" onClick={showDecision}>
              Ver decisão pendente
            </Button>
          )}
          {canInspect && (
            <Button className="small" icon={FileDiff} onClick={() => showPartial(true)}>
              Ver alterações parciais
            </Button>
          )}
          {live && (
            <Button
              className="small danger"
              icon={Square}
              disabled={cancelling}
              onClick={async () => {
                requestCancel(true)
                try {
                  await call('cancel', { id: run.id })
                } catch (e) {
                  requestCancel(false)
                  fail(e)
                }
              }}
            >
              Cancelar execução
            </Button>
          )}
        </div>
      )}
      {partial && <PartialChanges id={run.id} close={() => showPartial(false)} />}
    </section>
  )
}
