import { useState } from 'react'
import { ChevronRight, CornerDownRight } from 'lucide-react'
import { call } from '../lib/bridge'
import { scrub } from '../lib/privacy'
import { resolutions } from '../lib/runs'
import { fail, message, selectRun, short } from '../lib/store'
import type { RunEvent } from '../lib/types'
import { Button } from './common'

export function EventItem({ event }: { event: RunEvent }) {
  const { kind, data } = event
  const labels: Record<string, string> = {
    process: 'Processo iniciado',
    tool: 'Ferramenta',
    snapshot: 'Base de código',
    initialize: 'Inicialização ACP',
    toolResult: 'Resultado da ferramenta',
    subagent: 'Subagente observado',
    child: 'Sessão filha',
    changes: 'Arquivos alterados',
    check: 'Verificação',
    plan: 'Plano',
    usage: 'Uso informado',
    retry: 'Reenvio por limite do provedor',
    providerFailure: 'Falha do provedor',
    applied: 'Aplicação aprovada',
    checkStarted: 'Verificação iniciada',
    browserStarted: 'Navegação da entrega iniciada',
    cancelRequested: 'Cancelamento solicitado',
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
    discarded: 'Proposta descartada',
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
    (kind === 'turn' && typeof data.estimatedMaxCost === 'number'
      ? `Estimativa máxima de US$ ${data.estimatedMaxCost.toFixed(6)}`
      : '') ||
    (kind === 'retry' ? `HTTP 429 · espera de ${data.delaySeconds} s` : '') ||
    (kind === 'providerFailure' ? (data.httpStatus ? `HTTP ${data.httpStatus}` : 'Falha de rede') : '') ||
    (kind === 'usage' && data.cost == null ? 'Custo desconhecido' : '') ||
    (kind === 'decision' ? resolutions[String(data.state)] || String(data.state || '') : '') ||
    (kind === 'interactionError' ? String(data.error || '') : '') ||
    (kind === 'changes' ? String(data.count) : '')
  return (
    <details className="event-item">
      <summary>
        <ChevronRight size={13} />
        <span>
          {labels[kind] || kind}
          {!!detail && ' · ' + scrub(String(detail))}
        </span>
        <time>{new Date(event.ts).toLocaleTimeString('pt-BR')}</time>
      </summary>
      <pre>{scrub(JSON.stringify(data, null, 2))}</pre>
    </details>
  )
}
export function EventHistory({ id, events }: { id: string; events: RunEvent[] }) {
  const [rows, change] = useState(events)
  const [olderPage, setOlderPage] = useState(false)
  const [loading, busy] = useState(false)
  async function shift(older: boolean) {
    busy(true)
    try {
      const next = await call<RunEvent[]>('events', {
        id,
        limit: 180,
        ...(older ? { before: rows[0]?.seq } : { after: rows.at(-1)?.seq }),
      })
      if (!next.length) message(older ? 'Início dos eventos.' : 'Fim dos eventos.')
      else {
        change(next)
        setOlderPage(true)
      }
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
        {olderPage && (
          <Button disabled={loading} onClick={() => void shift(false).catch(fail)}>
            Próximos
          </Button>
        )}
        <Button
          disabled={loading}
          onClick={() => {
            change(events)
            setOlderPage(false)
          }}
        >
          Mais recentes
        </Button>
      </div>
      {rows.map((e) => (
        <EventItem key={e.seq} event={e} />
      ))}
    </>
  )
}
