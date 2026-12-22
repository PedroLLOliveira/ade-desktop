import { useEffect, useState } from 'react'
import { call, describe } from '../lib/bridge'
import type { Workflow } from '../lib/types'
import { Button, Dialog } from './common'

type Trigger = {
  definition: { id: string; source: string; spec: Workflow }
  enabled: boolean
}

export function FlowTriggers({ workspace }: { workspace: string }) {
  const [open, setOpen] = useState(false)
  const [triggers, setTriggers] = useState<Trigger[]>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    if (!open) return
    let active = true
    setTriggers(undefined)
    setError('')
    void call<Trigger[]>('flowTriggerList', { workspace })
      .then((rows) => {
        if (active) setTriggers(rows)
      })
      .catch((e) => {
        if (active) setError(describe(e))
      })
    return () => {
      active = false
    }
  }, [open, workspace])

  async function revoke(id: string) {
    setBusy(true)
    setError('')
    try {
      await call('flowTriggerRevoke', { workspace, id })
      setTriggers((rows) =>
        rows?.map((row) => (row.definition.id === id ? { ...row, enabled: false } : row)),
      )
    } catch (e) {
      setError(describe(e))
    } finally {
      setBusy(false)
    }
  }

  return (
    <>
      <Button onClick={() => setOpen(true)}>Gatilhos</Button>
      {open && (
        <Dialog title="Gatilhos do projeto" onClose={() => !busy && setOpen(false)} wide>
          <div className="stack">
            <p>
              Gatilhos recebem eventos por CLI ou CI. Confiança e configuração são conferidas a cada novo
              evento. Revogar impede novos eventos; cancele execuções em andamento separadamente.
            </p>
            {error && (
              <p className="error-block" role="alert">
                {error}
              </p>
            )}
            {!triggers && !error && <p role="status">Carregando gatilhos…</p>}
            {triggers?.length === 0 && <p role="status">Nenhum gatilho configurado neste projeto.</p>}
            {triggers?.map(({ definition, enabled }) => (
              <section className="notice" key={definition.id} data-trigger={definition.id}>
                <h3>
                  {definition.id} · {enabled ? 'Habilitado' : 'Revogado'}
                </h3>
                <p>
                  Origem: {definition.source} · Fluxo: {definition.spec.name}
                </p>
                <details>
                  <summary>Especificação registrada</summary>
                  <pre className="text-preview">{JSON.stringify(definition.spec, null, 2)}</pre>
                </details>
                {enabled && (
                  <Button disabled={busy} onClick={() => void revoke(definition.id)}>
                    Revogar gatilho {definition.id}
                  </Button>
                )}
              </section>
            ))}
            <small>
              Ative ou atualize pela CLI com flowTriggerSave. Reabra esta lista para consultar alterações
              feitas por outra janela ou pela CLI.
            </small>
          </div>
        </Dialog>
      )}
    </>
  )
}
