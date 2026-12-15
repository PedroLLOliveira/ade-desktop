import { useEffect, useState } from 'react'
import { call } from '../lib/bridge'
import { fail, selectRun, short, useApp } from '../lib/store'
import type { Run, TransferItem } from '../lib/types'
import { TransferItems } from './Transfer'

type Lineage = {
  mode: string
  links: { role: string; id: string; run: Run | null }[]
  items: { item: TransferItem; availability: TransferItem['availability'] }[] | null
  documents: { path: string; version: string; revision: string | null; run?: string }[]
}
const roles: Record<string, string> = {
  origin: 'Tentativa de origem',
  child: 'Sessão filha gerenciada pela ADE',
  previous: 'Tentativa anterior',
  next: 'Continuação',
  continuedFrom: 'Origem em outro runtime',
  continuedIn: 'Continuação em outro runtime',
  retryOf: 'Reexecução da tentativa',
  retriedAs: 'Reexecutada em',
  input: 'Entrada da etapa',
  receivedBy: 'Etapa que recebeu esta tentativa',
  integrationInput: 'Entrada da revisão integrada',
  integratedReview: 'Revisão integrada',
}
const modes: Record<string, string> = {
  integration: 'Integração local',
  noSelection: 'Sem transferência selecionada',
  reviewed: 'Seleção revisada',
  webEvidence: 'Evidência web revisada',
  native: 'Retomada nativa',
  full: 'Contexto completo',
  answer: 'Resposta',
  resultAndChecks: 'Resposta e verificações',
  unavailable: 'Indisponível',
}

export function RunLineage({ run }: { run: Run }) {
  const revisions = useApp((s) => s.runs)
  const [lineage, show] = useState<Lineage>()
  useEffect(() => {
    let active = true
    void call<Lineage>('runLineage', { workspace: run.workspace, id: run.id })
      .then((result) => active && show(result))
      .catch((e) => active && fail(e))
    return () => {
      active = false
    }
  }, [run.workspace, run.id, revisions])
  if (
    !lineage ||
    (!lineage.links.length && !lineage.documents.length && ['none', 'noSelection'].includes(lineage.mode))
  )
    return null
  return (
    <details className="run-lineage" open>
      <summary>Origem e transferências</summary>
      {modes[lineage.mode] && <p>Modo de transferência · {modes[lineage.mode]}</p>}
      {lineage.mode === 'reviewed' && !lineage.items && <p>Nenhum envio registrado.</p>}
      {lineage.links.map(({ role, id, run: linked }) => (
        <div key={role + id}>
          {linked ? (
            <button className="event-link" onClick={() => selectRun(id, true)}>
              {roles[role]} · {linked.runtime} · {short(id)}
            </button>
          ) : (
            <span>
              {roles[role]} · {short(id)} · Indisponível pela retenção
            </span>
          )}
        </div>
      ))}
      {!!lineage.documents.length && (
        <>
          <p>Documentos incluídos</p>
          <ul>
            {lineage.documents.map(({ path, revision, version, run }, i) => (
              <li key={i}>{[path, run && short(run), revision, version].filter(Boolean).join(' · ')}</li>
            ))}
          </ul>
        </>
      )}
      {lineage.items && <TransferItems rows={lineage.items} />}
    </details>
  )
}
