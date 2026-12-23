import { useState } from 'react'
import { call, describe } from '../lib/bridge'
import { get, trust } from '../lib/store'
import { composingText } from '../lib/shortcuts'
import { Button, Dialog, Field } from './common'
import { GitHubChecks } from './GitHubChecks'
import { GitHubCredential } from './GitHubCredential'

interface Preview {
  url: string
  title: string
  body: string
}

export function GitHubImport({
  workspace,
  root,
  folder,
  onClose,
  onImport,
}: {
  workspace: string
  root: number
  folder: string
  onClose: () => void
  onImport: (url: string, text: string) => void
}) {
  const [url, setUrl] = useState('')
  const [preview, setPreview] = useState<Preview>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [authenticated, setAuthenticated] = useState(false)
  const [check, setCheck] = useState('')

  const read = async () => {
    if (busy || !url.trim()) return
    setError('')
    setBusy(true)
    try {
      if (!get().workspace?.trusted && !(await trust())) return
      setPreview(await call<Preview>('githubPreview', { workspace, root, url, authenticated }))
    } catch (error) {
      setError(describe(error))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Dialog
      title="Importar do GitHub"
      wide
      onClose={onClose}
      actions={
        <>
          <Button onClick={onClose}>Cancelar</Button>
          <Button
            className="primary"
            busy={busy}
            disabled={!url.trim()}
            onClick={() => {
              if (!preview) {
                void read()
                return
              }
              const current = get().task
              if (current.workspace !== workspace || current.root !== root) {
                setError('A raiz da tarefa mudou. Abra a importação novamente.')
                return
              }
              try {
                onImport(preview.url, [preview.title, preview.body, check].filter(Boolean).join('\n\n'))
              } catch (error) {
                setError(describe(error))
              }
            }}
          >
            {preview ? 'Adicionar ao rascunho' : 'Ver prévia'}
          </Button>
        </>
      }
    >
      <Field label="URL da issue ou do pull request">
        <input
          data-dialog-focus
          type="url"
          value={url}
          placeholder="https://github.com/organização/repositório/issues/123"
          disabled={busy}
          onChange={(event) => {
            setUrl(event.target.value)
            setPreview(undefined)
            setCheck('')
            setError('')
          }}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && !composingText(event.nativeEvent) && !preview) void read()
          }}
        />
      </Field>
      <p className="muted">Raiz da tarefa · {folder}</p>
      {!preview && <GitHubCredential workspace={workspace} onChange={setAuthenticated} />}
      {error && <p role="alert">{error}</p>}
      {preview && (
        <section className="stack" aria-label="Prévia da importação" aria-live="polite">
          <h3>{preview.title}</h3>
          <pre className="text-preview">{preview.body || 'Sem descrição.'}</pre>
          {preview.url.includes('/pull/') && (
            <GitHubChecks
              key={preview.url}
              target={{ workspace, root, url: preview.url, authenticated }}
              onSelect={setCheck}
            />
          )}
          <p>Revise este conteúdo antes de adicioná-lo ao texto da tarefa.</p>
        </section>
      )}
    </Dialog>
  )
}
