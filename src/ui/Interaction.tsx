import { useEffect, useState } from 'react'
import { Check, ExternalLink, ShieldQuestion, X } from 'lucide-react'
import { call } from '../lib/bridge'
import { describeApproval, formAnswer, formFields, interactionKind, missingFields } from '../lib/runs'
import { fail } from '../lib/store'
import type { RunEvent } from '../lib/types'
import { Button, Copyable } from './common'

type Values = Record<string, string | boolean>
interface Question {
  id: string
  header?: string
  question: string
  isOther?: boolean
  isSecret?: boolean
  options?: { label: string; description?: string }[] | null
}

function Remaining({ until }: { until: number }) {
  const [now, tick] = useState(Date.now())
  useEffect(() => {
    const timer = setInterval(() => tick(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [])
  const left = Math.max(0, Math.round((until - now) / 1000))
  return (
    <small className="muted">
      Sem resposta em {Math.floor(left / 60)}:{String(left % 60).padStart(2, '0')}, o pedido expira e conta
      como recusa.
    </small>
  )
}

function ApprovalBody({ request }: { request: Record<string, unknown> }) {
  const view = describeApproval(request)
  return (
    <>
      {view.reason && <span>{view.reason}</span>}
      {view.code && <pre className="approval-code">{view.code}</pre>}
      {view.facts.length > 0 && (
        <dl className="approval-facts">
          {view.facts.map(([label, value]) => (
            <div key={label}>
              <dt>{label}</dt>
              <dd>{value}</dd>
            </div>
          ))}
        </dl>
      )}
      <details className="approval-raw">
        <summary>Detalhes técnicos</summary>
        <pre>{JSON.stringify(request, null, 2)}</pre>
      </details>
    </>
  )
}

// One pending request from an agent, rendered in the conversation. Every kind
// answers through the same `respond` action; nothing is decided on its own.
export function InteractionCard({ event }: { event: RunEvent }) {
  const { data } = event
  const kind = interactionKind(event)
  const request = (data.request ?? {}) as Record<string, unknown>
  const id = String(data.id)
  const send = (body: { allow?: boolean; answer?: unknown }) =>
    void call('respond', { id, ...body }).catch(fail)
  const questions = (kind === 'question' ? request.questions : []) as Question[]
  const fields = kind === 'elicitation' ? formFields(request.schema) : []
  const [values, setValues] = useState<Values>({})
  const set = (key: string, value: string | boolean) => setValues((v) => ({ ...v, [key]: value }))
  const answered = kind === 'question' ? questions.every((q) => String(values[q.id] ?? '').trim()) : true
  const complete = kind === 'elicitation' ? missingFields(fields, values).length === 0 : answered
  const url = String(request.url || '')
  return (
    <div className="approval" data-kind={kind}>
      <b>
        <ShieldQuestion size={16} />
        {String(data.title)}
      </b>
      {kind === 'approval' && <ApprovalBody request={request} />}
      {kind === 'question' &&
        questions.map((q) => (
          <div key={q.id} className="interaction-question">
            {q.header && <small className="muted">{q.header}</small>}
            <span>{q.question}</span>
            <div className="row wrap">
              {q.options?.map((o) => (
                <Button
                  key={o.label}
                  className={values[q.id] === o.label ? 'primary' : ''}
                  title={o.description}
                  onClick={() => set(q.id, o.label)}
                >
                  {o.label}
                </Button>
              ))}
            </div>
            {(q.isOther || !q.options?.length) && (
              <input
                type={q.isSecret ? 'password' : 'text'}
                autoComplete="off"
                aria-label={q.question}
                placeholder={q.options?.length ? 'Outra resposta' : 'Sua resposta'}
                value={typeof values[q.id] === 'string' ? String(values[q.id]) : ''}
                onChange={(e) => set(q.id, e.target.value)}
              />
            )}
          </div>
        ))}
      {kind === 'elicitation' && (
        <>
          <span>{String(request.message || '')}</span>
          <small className="muted">Conector: {String(request.server || '')}</small>
          {fields.map((f) => (
            <label key={f.key} className="interaction-question">
              <span>
                {f.label}
                {f.required && ' *'}
              </span>
              {f.type === 'boolean' ? (
                <input
                  type="checkbox"
                  checked={values[f.key] === true}
                  onChange={(e) => set(f.key, e.target.checked)}
                />
              ) : f.type === 'choice' ? (
                <select value={String(values[f.key] ?? '')} onChange={(e) => set(f.key, e.target.value)}>
                  <option value="" />
                  {f.options.map((o) => (
                    <option key={o}>{o}</option>
                  ))}
                </select>
              ) : (
                <input
                  type={f.type === 'number' ? 'number' : 'text'}
                  value={String(values[f.key] ?? '')}
                  onChange={(e) => set(f.key, e.target.value)}
                />
              )}
            </label>
          ))}
        </>
      )}
      {kind === 'authorization' && (
        <>
          <span>{String(request.message || '')}</span>
          <small className="muted">Conector: {String(request.server || '')}</small>
          <div className="row wrap">
            <a className="button" href={url} target="_blank" rel="noreferrer noopener">
              <ExternalLink size={14} />
              Abrir página de autorização
            </a>
            <Copyable text={url} />
          </div>
          <small className="muted">Aguardando você concluir a autorização. Depois, confirme aqui.</small>
        </>
      )}
      {typeof data.expires === 'number' && <Remaining until={data.expires} />}
      <div className="row">
        <Button className="danger" icon={X} onClick={() => send({ allow: false })}>
          {kind === 'authorization' ? 'Desistir' : 'Recusar'}
        </Button>
        <Button
          className="primary"
          icon={Check}
          disabled={!complete}
          onClick={() =>
            send(
              kind === 'question'
                ? { answer: Object.fromEntries(questions.map((q) => [q.id, String(values[q.id])])) }
                : kind === 'elicitation' && fields.length
                  ? { answer: formAnswer(fields, values) }
                  : { allow: true },
            )
          }
        >
          {kind === 'approval'
            ? 'Permitir uma vez'
            : kind === 'authorization'
              ? 'Já autorizei'
              : kind === 'question'
                ? 'Enviar resposta'
                : 'Confirmar'}
        </Button>
      </div>
    </div>
  )
}
