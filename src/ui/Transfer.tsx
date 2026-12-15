import type { TransferItem, TransferKind } from '../lib/types'

export const transferLabels: Record<TransferKind, string> = {
  objective: 'Objetivo',
  acceptance: 'Critérios de aceite',
  decisions: 'Decisões',
  base: 'Commit-base',
  documents: 'Documentos',
  answer: 'Resposta',
  patch: 'Patch',
  checks: 'Verificações',
}

export function TransferItems({
  rows,
}: {
  rows: { item: TransferItem; availability?: TransferItem['availability'] }[]
}) {
  return (
    <ul>
      {rows.map(({ item, availability = item.availability }, i) => (
        <li key={i}>
          {[
            transferLabels[item.kind],
            item.step,
            item.run,
            item.reference && `Cópia da origem: ${item.reference}`,
            item.revision && `Revisão ${item.revision}`,
            item.version && `SHA-256 ${item.version}`,
            availability === 'removed' &&
              (item.version ? 'Enviado · origem removida pela retenção' : 'Indisponível pela retenção'),
            availability === 'notProduced' && 'Sem conteúdo produzido',
            item.redacted && 'Dados redigidos',
            item.truncated && 'Conteúdo truncado',
          ]
            .filter(Boolean)
            .join(' · ')}
        </li>
      ))}
    </ul>
  )
}
