import { useRef, useState } from 'react'
import { call, describe } from '../lib/bridge'
import { settings, useApp } from '../lib/store'
import type { ChangedFile } from '../lib/types'
import { Button, CheckList, Dialog, Field, Select } from './common'

interface DiffPreview {
  token: string
  diff: string
  instruction: string
}

export function ReviewDiffDialog({
  id,
  compareTo,
  files,
  currentPath,
  onClose,
}: {
  id: string
  compareTo: string
  files: ChangedFile[]
  currentPath: string
  onClose: () => void
}) {
  const config = useApp((s) => s.config)
  const providers = config?.providers ?? []
  const [providerId, setProviderId] = useState(providers[0]?.id || '')
  const provider = providers.find((p) => p.id === providerId)
  const [model, setModel] = useState('')
  const [paths, setPaths] = useState(currentPath ? [currentPath] : [])
  const [preview, setPreview] = useState<DiffPreview>()
  const [result, setResult] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const pending = useRef(false)
  const payload = { id, compareTo, provider: providerId, model, paths }
  async function submit() {
    if (pending.current) return
    pending.current = true
    setBusy(true)
    setError('')
    try {
      if (preview) {
        const response = await call<{ text: string }>('reviewDiff', { ...payload, token: preview.token })
        setResult(response.text)
      } else {
        setPreview(await call<DiffPreview>('reviewDiffPreview', payload))
      }
    } catch (e) {
      setError(describe(e))
    } finally {
      pending.current = false
      setBusy(false)
    }
  }
  return (
    <Dialog
      title={result ? 'Resultado da revisão do diff' : 'Revisar diff com IA'}
      wide
      onClose={() => {
        if (!busy) onClose()
      }}
      actions={
        <>
          <Button disabled={busy} onClick={() => (preview && !result ? setPreview(undefined) : onClose())}>
            {result ? 'Fechar' : preview ? 'Voltar' : 'Cancelar'}
          </Button>
          {!result && providers.length > 0 && (
            <Button
              className="primary"
              busy={busy}
              disabled={!provider || !model.trim() || !paths.length || paths.length > 32}
              onClick={() => void submit()}
            >
              {preview ? 'Enviar diff para revisão' : 'Conferir envio'}
            </Button>
          )}
        </>
      }
    >
      <div className="stack review-diff-request">
        {error && (
          <p className="error-block" role="alert">
            {error}
          </p>
        )}
        {result ? (
          <>
            <small>
              {provider?.name} · {model}
            </small>
            <pre className="review-diff-output">{result}</pre>
          </>
        ) : preview ? (
          <>
            <p>
              <strong>
                {provider?.name} · {model}
              </strong>
            </p>
            <p>{preview.instruction}</p>
            <pre className="review-diff-output">{preview.diff}</pre>
          </>
        ) : provider ? (
          <>
            <small>
              Sessão independente, somente leitura. Serão enviados apenas a instrução de revisão e o diff
              escolhido.
            </small>
            <div className="form-grid">
              <Field label="Provedor da revisão">
                <Select
                  label="Provedor da revisão"
                  options={providers}
                  value={providerId}
                  onChange={(value) => {
                    setProviderId(value)
                    setModel('')
                  }}
                />
              </Field>
              <Field label="Modelo da revisão">
                {provider.models.length ? (
                  <Select
                    label="Modelo da revisão"
                    value={model}
                    empty="Selecione…"
                    options={provider.models.map((name) => ({ id: name, name }))}
                    onChange={setModel}
                  />
                ) : (
                  <input
                    aria-label="Modelo da revisão"
                    value={model}
                    placeholder="Informe o ID do modelo"
                    onChange={(event) => setModel(event.target.value)}
                  />
                )}
              </Field>
            </div>
            <fieldset>
              <legend>Arquivos para revisar ({paths.length})</legend>
              <CheckList
                values={paths}
                options={files.map(({ path }) => ({ id: path, name: path }))}
                onChange={setPaths}
              />
              {paths.length > 32 && <small>Selecione até 32 arquivos por revisão.</small>}
            </fieldset>
          </>
        ) : (
          <>
            <p>Configure um provedor compatível com a API de chat da OpenAI para revisar o diff.</p>
            <Button
              onClick={() => {
                onClose()
                settings('providers')
              }}
            >
              Abrir provedores
            </Button>
          </>
        )}
      </div>
    </Dialog>
  )
}
