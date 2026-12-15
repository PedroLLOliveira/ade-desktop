import { useEffect, useState } from 'react'
import { call } from '../lib/bridge'
import { navigate, newTask, timestamp } from '../lib/store'
import type { Run, WebCapture, WebItem, WebSelection } from '../lib/types'
import { Button, CheckList } from './common'

const labels: Record<WebItem, string> = {
  screenshot: 'Captura de tela',
  element: 'Elemento selecionado',
  console: 'Erros e avisos do console',
}

export function evidenceItems(capture: WebCapture): WebItem[] {
  const items: WebItem[] = []
  if (capture.image) items.push('screenshot')
  if (capture.element !== null) items.push('element')
  if (capture.logs !== null) items.push('console')
  return items
}

export function EvidenceContents({ capture, items }: { capture: WebCapture; items: WebItem[] }) {
  return (
    <div className="stack">
      <small>
        {capture.url} · HTTP {capture.status} · {timestamp(capture.captured)} · {capture.browser}
      </small>
      {items.includes('screenshot') && capture.image && (
        <img
          className="web-evidence-image"
          src={'data:image/png;base64,' + capture.image}
          alt="Captura do preview web"
        />
      )}
      {items.includes('element') && <pre className="text-preview">{capture.element}</pre>}
      {items.includes('console') && (
        <pre className="text-preview">{capture.logs?.join('\n') || 'Nenhum erro ou aviso capturado'}</pre>
      )}
    </div>
  )
}

export function EvidenceSelection({ capture, id, run }: { capture: WebCapture; id: string; run: Run }) {
  const options = evidenceItems(capture)
  const [items, select] = useState<WebItem[]>([])
  return (
    <section className="stack web-evidence">
      <h3>Dados para compartilhar</h3>
      <CheckList
        options={options.map((kind) => ({ id: kind, name: labels[kind] }))}
        values={items}
        onChange={(values) => select(values as WebItem[])}
      />
      <Button
        disabled={!items.length}
        onClick={() => {
          newTask({
            root: run.root,
            environment: run.environment,
            webEvidence: { run: run.id, capture: id, items },
          })
          navigate('runs')
        }}
      >
        Preparar tarefa com evidência
      </Button>
    </section>
  )
}

export function SavedEvidence({
  workspace,
  selection,
  run,
}: {
  workspace: string
  selection: WebSelection
  run?: Run
}) {
  const [capture, show] = useState<WebCapture | null>()
  useEffect(() => {
    let current = true
    void call<WebCapture>('webEvidence', { workspace, id: selection.run, capture: selection.capture })
      .then((value) => current && show(value))
      .catch(() => current && show(null))
    return () => {
      current = false
    }
  }, [workspace, selection.run, selection.capture])
  if (!capture) return <small>{capture === null ? 'Captura indisponível' : 'Carregando captura…'}</small>
  return (
    <>
      <EvidenceContents capture={capture} items={run ? evidenceItems(capture) : selection.items} />
      {run && (
        <EvidenceSelection key={selection.capture} capture={capture} id={selection.capture} run={run} />
      )}
    </>
  )
}
