import { useEffect, useRef, useState } from 'react'
import { Globe } from 'lucide-react'
import { call } from '../lib/bridge'
import { basename, fail, short, useApp } from '../lib/store'
import type { Run, WebCapture } from '../lib/types'
import { Button, Dialog, Field, Select } from './common'
import { EvidenceContents, evidenceItems } from './WebEvidence'

type Preview = {
  previewId: string
  id: string
  workspace: string
  root: number
  folder: string
  url: string
}

export function WebPreview({ run, onVerified }: { run: Run; onVerified: () => void }) {
  const root = useApp((s) => s.workspace?.roots[run.root])
  const [open, show] = useState(false)
  const [preview, setPreview] = useState<Preview>()
  const active = useRef<Preview | undefined>(undefined)
  const mounted = useRef(false)
  const [folder, changeFolder] = useState('dist')
  const [port, changePort] = useState('')
  const [outcome, changeOutcome] = useState('')
  const [observation, changeObservation] = useState('')
  const [busy, working] = useState(false)
  const [captured, setCaptured] = useState<{ id: string; capture: WebCapture }>()
  const [selector, setSelector] = useState('')
  const [path, setPath] = useState('/')
  const [screenshot, setScreenshot] = useState(true)
  const [consoleErrors, setConsoleErrors] = useState(false)

  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
      if (active.current) void call('webPreviewStop', active.current).catch(fail)
    }
  }, [])
  async function perform(action: () => Promise<void>) {
    working(true)
    try {
      await action()
    } catch (error) {
      fail(error)
    } finally {
      working(false)
    }
  }
  async function start() {
    const target = await call<Preview>('webPreviewStart', {
      workspace: run.workspace,
      id: run.id,
      folder,
      port: port ? Number(port) : null,
    })
    if (!mounted.current) {
      await call('webPreviewStop', target)
      return
    }
    active.current = target
    setPreview(target)
  }
  async function close() {
    if (active.current) {
      await call('webPreviewStop', active.current)
      active.current = undefined
      setPreview(undefined)
    }
    setCaptured(undefined)
    show(false)
  }
  async function capture() {
    if (!preview) return
    setCaptured(
      await call('webPreviewCapture', {
        ...preview,
        options: { path, selector, screenshot, consoleErrors },
      }),
    )
  }
  async function verify() {
    if (!preview) return
    await call('webPreviewVerify', { ...preview, observation, outcome, capture: captured?.id })
    changeObservation('')
    changeOutcome('')
    onVerified()
    await close()
  }
  return (
    <>
      <Button icon={Globe} onClick={() => show(true)}>
        Preview web
      </Button>
      {open && (
        <Dialog
          title="Preview web da tentativa"
          onClose={() => !busy && void perform(close)}
          actions={
            preview ? (
              <Button className="primary" disabled={busy || !outcome} onClick={() => void perform(verify)}>
                Registrar verificação web
              </Button>
            ) : (
              <Button
                className="primary"
                disabled={busy || !folder.trim()}
                onClick={() => void perform(start)}
              >
                Iniciar preview
              </Button>
            )
          }
        >
          <p>
            {root && basename(root)} · tentativa {short(run.id)}
          </p>
          {preview ? (
            <>
              <p>
                <code>{preview.url}</code> · {preview.folder}
              </p>
              <Button
                icon={Globe}
                disabled={busy}
                onClick={() => void perform(() => call('webPreviewOpen', preview))}
              >
                Abrir no navegador
              </Button>
              <small>
                Recarregue no navegador. Para trocar a pasta ou a porta, feche e reabra o preview.
              </small>
              <fieldset>
                <legend>Capturar uma página</legend>
                <Field label="Caminho da página">
                  <input
                    aria-label="Caminho da página"
                    value={path}
                    onChange={(event) => setPath(event.target.value)}
                  />
                </Field>
                <Field label="Selecionar elemento pelo CSS">
                  <input
                    aria-label="Seletor CSS"
                    placeholder="main h1"
                    maxLength={256}
                    value={selector}
                    onChange={(event) => setSelector(event.target.value)}
                  />
                </Field>
                <label className="check">
                  <input
                    type="checkbox"
                    checked={screenshot}
                    onChange={(event) => setScreenshot(event.target.checked)}
                  />
                  Captura de tela
                </label>
                <label className="check">
                  <input
                    type="checkbox"
                    checked={consoleErrors}
                    onChange={(event) => setConsoleErrors(event.target.checked)}
                  />
                  Erros e avisos do console
                </label>
                <Button
                  disabled={busy || (!screenshot && !consoleErrors && !selector.trim())}
                  onClick={() => void perform(capture)}
                >
                  Capturar evidência
                </Button>
              </fieldset>
              {captured && (
                <EvidenceContents capture={captured.capture} items={evidenceItems(captured.capture)} />
              )}
              <Field label="Resultado da navegação">
                <Select
                  label="Resultado da navegação"
                  empty="Escolha o resultado"
                  value={outcome}
                  options={[
                    { id: 'passed', name: 'Aprovada' },
                    { id: 'failed', name: 'Falhou' },
                  ]}
                  onChange={changeOutcome}
                />
              </Field>
              <Field label="Observação para o histórico">
                <textarea
                  value={observation}
                  rows={3}
                  maxLength={1024}
                  onChange={(event) => changeObservation(event.target.value)}
                />
              </Field>
            </>
          ) : (
            <>
              <Field
                label="Pasta pública na cópia"
                hint="Use a pasta que contém index.html ou . para a raiz."
              >
                <input value={folder} onChange={(event) => changeFolder(event.target.value)} />
              </Field>
              <Field label="Porta local" hint="Deixe em branco para escolher uma porta livre.">
                <input
                  type="number"
                  min={1}
                  max={65535}
                  value={port}
                  onChange={(event) => changePort(event.target.value)}
                />
              </Field>
            </>
          )}
        </Dialog>
      )}
    </>
  )
}
