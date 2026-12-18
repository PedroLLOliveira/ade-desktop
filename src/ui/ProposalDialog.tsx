import { TriangleAlert } from 'lucide-react'
import type { ProposalCheck, ProposalConflictPolicy } from '../lib/types'
import { short } from '../lib/store'
import { Button, Dialog } from './common'

export function ProposalDecisionDialog({
  check,
  busy = false,
  onCancel,
  onConfirm,
  onFallbackWithoutCopy,
}: {
  check: ProposalCheck
  busy?: boolean
  onCancel: () => void
  onConfirm: (policy: ProposalConflictPolicy, version: string) => void
  onFallbackWithoutCopy?: () => void
}) {
  const unavailable = !check.available || check.expired
  const hasConflicts = check.conflicts.length > 0
  const hasDirty = check.dirtyConflicts.length > 0 || check.dirtyOther.length > 0
  const title = unavailable
    ? 'Cópia da proposta indisponível'
    : hasConflicts
      ? 'Conflito com o projeto original'
      : hasDirty
        ? 'Alterações não salvas no editor'
        : 'Proposta atualizada'

  return (
    <Dialog
      title={title}
      onClose={onCancel}
      actions={
        <>
          <Button onClick={onCancel} disabled={busy}>
            Cancelar
          </Button>
          {unavailable ? (
            onFallbackWithoutCopy && (
              <Button className="primary" disabled={busy} onClick={onFallbackWithoutCopy}>
                Continuar sem a cópia anterior
              </Button>
            )
          ) : hasConflicts ? (
            <>
              <Button disabled={busy} onClick={() => onConfirm('preferOriginal', check.version)}>
                Manter original nos conflitos
              </Button>
              <Button
                className="primary"
                disabled={busy}
                onClick={() => onConfirm('keepProposal', check.version)}
              >
                Manter estado da proposta anterior
              </Button>
            </>
          ) : (
            <Button className="primary" disabled={busy} onClick={() => onConfirm('fail', check.version)}>
              {hasDirty ? 'Continuar preservando buffers' : 'Continuar com a versão atual'}
            </Button>
          )}
        </>
      }
    >
      <div className="stack">
        {unavailable && (
          <div className="notice">
            <TriangleAlert size={16} />
            <div>
              <b>Não é possível reutilizar a cópia isolada anterior.</b>
              <p>{check.reason || 'A cópia isolada da tentativa anterior expirou ou foi removida.'}</p>
            </div>
          </div>
        )}
        {!unavailable && check.versionMismatch && (
          <div className="notice">
            <TriangleAlert size={16} />
            <span>
              A proposta anterior mudou para a versão {short(check.version)}. Confira antes de criar a nova
              tentativa.
            </span>
          </div>
        )}
        {!unavailable && hasConflicts && (
          <div className="stack">
            <div className="notice">
              <TriangleAlert size={16} />
              <span>
                O projeto original foi alterado após a proposta anterior. Escolha como montar a nova cópia
                isolada (o projeto original continua protegido até a aprovação):
              </span>
            </div>
            <ul className="task-list">
              {check.conflicts.map((c) => (
                <li key={c.path} className="stack">
                  <b>{c.path}</b>
                  <small className="muted">{c.reason}</small>
                </li>
              ))}
            </ul>
          </div>
        )}
        {!unavailable && hasDirty && (
          <div className="stack">
            <div className="notice">
              <TriangleAlert size={16} />
              <span>
                Há alterações não salvas no editor. Seus buffers não serão sobrescritos nem salvos
                automaticamente. A nova tentativa usará apenas os arquivos da proposta e do disco.
              </span>
            </div>
            <ul className="task-list">
              {check.dirtyConflicts.map((p) => (
                <li key={'dirty-c-' + p}>
                  <b>{p}</b> <small className="muted">· alterado na proposta e aberto no editor</small>
                </li>
              ))}
              {check.dirtyOther.map((p) => (
                <li key={'dirty-o-' + p}>
                  <span>{p}</span> <small className="muted">· alteração não salva no editor</small>
                </li>
              ))}
            </ul>
          </div>
        )}
        {!unavailable && !!check.autoMerged.length && (
          <small className="muted">
            Mesclagem automática sem conflito em: {check.autoMerged.join(', ')}.
          </small>
        )}
      </div>
    </Dialog>
  )
}
