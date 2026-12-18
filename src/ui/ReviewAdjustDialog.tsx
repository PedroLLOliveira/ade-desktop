import { useEffect, useState } from 'react'
import { Send, TriangleAlert } from 'lucide-react'
import { formatCommentLines, formatSideLabel } from '../lib/comments'
import { short } from '../lib/store'
import type { Composed, ProposalConflictPolicy, Run } from '../lib/types'
import { Button, Dialog, Field } from './common'

export interface ExcludedCommentsBreakdown {
  unselected: number
  privateNotes: number
  resolved: number
  sent: number
  outdated: number
}

export function ReviewAdjustDialog({
  run,
  proposalVersion,
  conflictPolicy,
  initialPrompt,
  composed,
  excludedCount,
  excludedBreakdown,
  busy = false,
  error,
  onChangePrompt,
  onRemoveComment,
  onCancel,
  onConfirm,
}: {
  run: Run
  proposalVersion: string
  conflictPolicy: ProposalConflictPolicy
  initialPrompt: string
  composed: Composed
  excludedCount: number
  excludedBreakdown: ExcludedCommentsBreakdown
  busy?: boolean
  error?: string
  onChangePrompt: (prompt: string) => Promise<void>
  onRemoveComment: (id: string) => void
  onCancel: () => void
  onConfirm: () => Promise<void>
}) {
  const [prompt, setPrompt] = useState(initialPrompt)
  useEffect(() => {
    setPrompt(initialPrompt)
  }, [initialPrompt])
  const selectedComments = composed.reviewComments || []
  const promptDirty = prompt.trim() !== initialPrompt.trim()
  const blocked = composed.blocked || []
  const breakdownParts = [
    excludedBreakdown.unselected > 0 ? `${excludedBreakdown.unselected} não selecionado(s)` : '',
    excludedBreakdown.privateNotes > 0 ? `${excludedBreakdown.privateNotes} nota(s) privada(s)` : '',
    excludedBreakdown.resolved > 0 ? `${excludedBreakdown.resolved} resolvido(s)` : '',
    excludedBreakdown.sent > 0 ? `${excludedBreakdown.sent} já enviado(s)` : '',
    excludedBreakdown.outdated > 0 ? `${excludedBreakdown.outdated} de versão anterior` : '',
  ].filter(Boolean)

  return (
    <Dialog
      title="Prévia do envio de ajustes à IA"
      wide
      onClose={onCancel}
      actions={
        <>
          <Button onClick={onCancel} disabled={busy}>
            Cancelar
          </Button>
          <Button
            icon={Send}
            className="primary"
            disabled={busy || promptDirty || blocked.length > 0 || !selectedComments.length}
            onClick={() => void onConfirm()}
          >
            {busy ? 'Enviando…' : 'Confirmar e enviar ajustes'}
          </Button>
        </>
      }
    >
      <div className="stack">
        <div className="review-adjust-summary row wrap">
          <span>
            Proposta de origem: <b>#{short(run.id)}</b> · versão <code>{short(proposalVersion)}</code>
          </span>
          <span>
            Agente: <b>{composed.agent.name || composed.agent.runtime}</b> ({composed.agent.runtime}
            {composed.agent.model ? ' · ' + composed.agent.model : ''})
          </span>
          <span>
            Acesso: <b>Cópia isolada</b> (arquivo original protegido até aprovação)
          </span>
          {conflictPolicy !== 'fail' && (
            <span>
              Conflito:{' '}
              <b>
                {conflictPolicy === 'keepProposal'
                  ? 'Manter proposta anterior'
                  : 'Preferir original nos conflitos'}
              </b>
            </span>
          )}
        </div>

        <div className="notice">
          <TriangleAlert size={16} />
          <div className="stack">
            <b>
              {selectedComments.length} comentário(s) selecionado(s) serão enviados à IA.
              {excludedCount > 0 ? ` ${excludedCount} comentário(s)/nota(s) ficam fora deste envio.` : ''}
            </b>
            {!!breakdownParts.length && (
              <small className="muted">Fora do envio: {breakdownParts.join(' · ')}.</small>
            )}
          </div>
        </div>

        {!!blocked.length && (
          <div className="notice">
            <TriangleAlert size={16} />
            <div>
              <b>Não é possível iniciar com a configuração atual:</b>
              <p>{blocked.join(' ')}</p>
            </div>
          </div>
        )}

        {error && (
          <div className="notice">
            <TriangleAlert size={16} />
            <div>
              <b>Falha ao enviar ajustes (comentários mantidos pendentes):</b>
              <p>{error}</p>
            </div>
          </div>
        )}

        <ul className="review-preview-list" aria-label="Comentários incluídos no envio">
          {selectedComments.map((c) => {
            const sideLabel = c.scope === 'file' ? 'Arquivo inteiro' : formatSideLabel(c.side)
            const linesLabel = formatCommentLines(c)
            return (
              <li key={c.id} className="review-preview-item" data-comment-id={c.id}>
                <div className="review-preview-meta row wrap">
                  <b title={c.path}>{c.path}</b>
                  <span className="comment-badge" title={c.version}>
                    v.{short(c.version)}
                  </span>
                  <span
                    className={
                      'comment-badge ' +
                      (c.side === 'old' ? 'side-old' : c.side === 'new' ? 'side-new' : 'side-unknown')
                    }
                  >
                    Lado: {sideLabel}
                  </span>
                  <span className="comment-badge">Linhas: {linesLabel}</span>
                  <Button
                    className="flat small"
                    disabled={busy || promptDirty}
                    onClick={() => onRemoveComment(c.id)}
                  >
                    Remover do envio
                  </Button>
                </div>
                {c.snippet && (
                  <div className="stack">
                    <small className="muted">Trecho:</small>
                    <pre className="comment-snippet">{c.snippet}</pre>
                  </div>
                )}
                <div className="stack">
                  <small className="muted">Pedido:</small>
                  <p className="comment-body">{c.text}</p>
                </div>
                {!!c.replies.length && (
                  <ul className="comment-replies">
                    {c.replies.map((reply) => (
                      <li key={reply.id} className="comment-reply">
                        <small className="muted">
                          <b>{reply.author}</b>: {reply.text}
                        </small>
                      </li>
                    ))}
                  </ul>
                )}
              </li>
            )
          })}
        </ul>

        <Field
          label="Instrução geral para a tentativa"
          hint="Os comentários selecionados acima são anexados automaticamente ao contexto composto."
        >
          <textarea rows={2} value={prompt} disabled={busy} onChange={(e) => setPrompt(e.target.value)} />
        </Field>
        {promptDirty && (
          <div className="row">
            <Button
              className="small"
              disabled={busy || !prompt.trim()}
              onClick={() => void onChangePrompt(prompt)}
            >
              Atualizar prévia com esta instrução
            </Button>
          </div>
        )}

        <details>
          <summary>Ver contexto exato enviado à IA</summary>
          <pre className="text-preview scroll">{composed.composed}</pre>
        </details>
      </div>
    </Dialog>
  )
}
