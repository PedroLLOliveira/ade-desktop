import { useState } from 'react'
import { call, describe } from '../lib/bridge'
import { Button, Dialog, Field } from './common'
import { GitHubCredential } from './GitHubCredential'

interface Preview {
  repository: string
  base: string
  head: string
  commit: string
  diff: string
  approval: string
  needsPush: boolean
}

interface Result {
  url: string
  draft: boolean
  existing?: boolean
}

export function GitHubDraft({
  workspace,
  root,
  onClose,
}: {
  workspace: string
  root: number
  onClose: () => void
}) {
  const [connected, setConnected] = useState(false)
  const [base, setBase] = useState('')
  const [title, setTitle] = useState('')
  const [body, setBody] = useState('')
  const [preview, setPreview] = useState<Preview>()
  const [result, setResult] = useState<Result>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  function reset() {
    setPreview(undefined)
    setError('')
  }

  async function submit() {
    if (busy || (preview && !connected) || !title.trim()) return
    setBusy(true)
    setError('')
    const action = preview ? 'githubDraftCreate' : 'githubDraftPreview'
    try {
      const next = await call<Preview | Result>(action, {
        workspace,
        root,
        authenticated: connected,
        base,
        title,
        body,
        ...(preview ? { approval: preview.approval, push: preview.needsPush } : {}),
      })
      if ('url' in next) setResult(next)
      else setPreview(next)
    } catch (error) {
      setPreview(undefined)
      setError(describe(error))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Dialog
      title="Pull request no GitHub"
      wide
      onClose={() => {
        if (!busy) onClose()
      }}
      actions={
        <>
          <Button disabled={busy} onClick={onClose}>
            {result ? 'Fechar' : 'Cancelar'}
          </Button>
          {!result && (
            <Button
              className="primary"
              busy={busy}
              disabled={(!!preview && !connected) || !title.trim()}
              onClick={() => void submit()}
            >
              {preview?.needsPush
                ? 'Enviar branch e criar rascunho'
                : preview
                  ? 'Criar PR em rascunho'
                  : 'Revisar rascunho'}
            </Button>
          )}
        </>
      }
    >
      {result ? (
        <p role="status">
          {result.existing
            ? result.draft
              ? 'Rascunho encontrado.'
              : 'Pull request aberto encontrado.'
            : 'Rascunho disponível no GitHub.'}{' '}
          <a href={result.url} target="_blank" rel="noreferrer noopener">
            Abrir no GitHub
          </a>
        </p>
      ) : (
        <>
          <p>
            A origem é a branch atual de <code>origin</code>. A prévia inclui as mudanças já commitadas.
          </p>
          <GitHubCredential workspace={workspace} onChange={setConnected} write={!!preview} />
          <Field label="Branch-base" hint="Em branco usa a branch padrão do GitHub.">
            <input
              value={base}
              disabled={busy}
              onChange={(event) => {
                setBase(event.target.value)
                reset()
              }}
            />
          </Field>
          <Field label="Título">
            <input
              data-dialog-focus
              value={title}
              disabled={busy}
              onChange={(event) => {
                setTitle(event.target.value)
                reset()
              }}
            />
          </Field>
          <Field label="Descrição">
            <textarea
              rows={4}
              value={body}
              disabled={busy}
              onChange={(event) => {
                setBody(event.target.value)
                reset()
              }}
            />
          </Field>
          {error && <p role="alert">{error}</p>}
          {preview && (
            <section className="stack" aria-label="Prévia do rascunho">
              <b>{preview.repository}</b>
              <p>
                <code>{preview.head}</code> → <code>{preview.base}</code> · <code>{preview.commit}</code>
              </p>
              {preview.needsPush && (
                <p>
                  A confirmação envia este commit para <code>origin/{preview.head}</code> com as credenciais
                  Git locais e cria o PR em rascunho.
                </p>
              )}
              <pre className="text-preview">{preview.diff}</pre>
            </section>
          )}
        </>
      )}
    </Dialog>
  )
}
