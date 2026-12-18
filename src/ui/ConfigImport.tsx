import { useEffect, useMemo, useState } from 'react'
import { Check, LoaderCircle, TriangleAlert } from 'lucide-react'
import { call, describe } from '../lib/bridge'
import { collectionNames, summarizeImport, type ImportSummary } from '../lib/configImport'
import { fail, saveConfig, useApp } from '../lib/store'
import type { Config } from '../lib/types'
import { Button, Dialog } from './common'

type Checked = { text: string; config?: Config; error?: string }

/** Review step before importing: validates the exact text, shows what changes and waits for an explicit confirmation. */
export function ConfigImport({
  initial,
  onClose,
  onDone,
}: {
  initial: string
  onClose: () => void
  onDone: (summary: ImportSummary, config: Config) => void
}) {
  const current = useApp((s) => s.config!)
  const workspace = useApp((s) => s.workspace!.id)
  const [text, edit] = useState(initial)
  const [reviewed, review] = useState(false)
  const [checked, setChecked] = useState<Checked>()
  useEffect(() => {
    let live = true
    const timer = window.setTimeout(async () => {
      try {
        const config = await call<Config>('validateConfig', { workspace, config: JSON.parse(text) })
        if (live) setChecked({ text, config })
      } catch (e) {
        if (live) setChecked({ text, error: describe(e) })
      }
    }, 200)
    return () => {
      live = false
      window.clearTimeout(timer)
    }
  }, [text, workspace])
  const ready = checked?.text === text ? checked : undefined
  const summary = useMemo(
    () => (ready?.config ? summarizeImport(current, ready.config) : undefined),
    [ready, current],
  )
  const apply = async () => {
    if (!ready?.config || !summary) return
    await saveConfig(ready.config, false)
    onDone(summary, ready.config)
  }
  return (
    <Dialog
      title="Revisar configuração antes de importar"
      wide
      onClose={onClose}
      actions={
        <>
          <Button onClick={onClose}>Cancelar</Button>
          <Button
            className="primary"
            icon={Check}
            disabled={!summary || summary.unchanged || !reviewed}
            onClick={() => void apply().catch(fail)}
          >
            Importar configuração
          </Button>
        </>
      }
    >
      <div className="stack config-review">
        <div className="notice">
          <span>
            <b>Importar não ativa agentes.</b> A importação grava as definições neste projeto, não inicia
            nenhum agente e não roda comandos agora. Um agente só é ativado quando você o escolhe em uma
            tarefa. Adaptadores importados ficam ativos, e um servidor de linguagem inicia ao abrir arquivos
            das extensões dele.
          </span>
        </div>
        {!ready && (
          <p className="muted" role="status">
            <LoaderCircle size={14} className="spin" aria-hidden="true" /> Validando…
          </p>
        )}
        {ready?.error && (
          <p className="error-block" role="alert">
            {ready.error}
          </p>
        )}
        {summary?.unchanged && (
          <p role="status">O arquivo é igual à configuração atual. Nada será alterado.</p>
        )}
        {summary && !summary.unchanged && (
          <>
            <section aria-labelledby="import-changes">
              <h3 id="import-changes">O que muda</h3>
              <ul>
                {summary.changes.map((c) => (
                  <li key={c.kind}>
                    <b>{collectionNames[c.kind]}</b>
                    {c.added.length > 0 && <> · novos: {c.added.join(', ')}</>}
                    {c.changed.length > 0 && <> · alterados: {c.changed.join(', ')}</>}
                    {c.removed.length > 0 && (
                      <> · removidos: {c.removed.join(', ')} (o histórico é preservado)</>
                    )}
                  </li>
                ))}
                {summary.policy.map((p) => (
                  <li key={p.label}>
                    <b>Política</b> · {p.label}: {p.from} → {p.to}
                  </li>
                ))}
              </ul>
            </section>
            <section aria-labelledby="import-commands">
              <h3 id="import-commands">Comandos</h3>
              {summary.commands.length ? (
                <ul>
                  {summary.commands.map((c, i) => (
                    <li key={i}>
                      {c.origin} ({c.status}): <code>{c.command}</code>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="muted">Nenhum comando novo ou alterado.</p>
              )}
            </section>
            <section aria-labelledby="import-reach">
              <h3 id="import-reach">Arquivos e destinos dos dados</h3>
              {summary.reach.length ? (
                <ul>
                  {summary.reach.map((r, i) => (
                    <li key={i}>
                      {r.origin} ({r.status}): {r.text}
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="muted">Nenhum arquivo ou endereço novo.</p>
              )}
            </section>
            <section aria-labelledby="import-permissions">
              <h3 id="import-permissions">Permissões</h3>
              {summary.permissions.length ? (
                <ul>
                  {summary.permissions.map((p, i) => (
                    <li key={i}>
                      {p.origin}: {p.text}
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="muted">Nenhuma permissão nova.</p>
              )}
            </section>
          </>
        )}
        <details>
          <summary>Ver e editar o JSON</summary>
          <textarea
            className="code-input"
            rows={14}
            spellCheck={false}
            aria-label="JSON da configuração"
            value={text}
            onChange={(e) => {
              edit(e.target.value)
              review(false)
            }}
          />
        </details>
        {summary && summary.commands.length + summary.permissions.length + summary.reach.length > 0 && (
          <small className="warning">
            <TriangleAlert size={13} aria-hidden="true" /> Servidores de linguagem e comandos importados
            podem executar código neste projeto quando forem usados.
          </small>
        )}
        <label className="check">
          <input
            type="checkbox"
            checked={reviewed}
            disabled={!summary || summary.unchanged}
            onChange={(e) => review(e.target.checked)}
          />
          Revisei as mudanças, os comandos e as permissões acima
        </label>
      </div>
    </Dialog>
  )
}

export const importedAgents = (summary: ImportSummary, config: Config) => {
  const touched = summary.changes.find((c) => c.kind === 'agents')?.touched || []
  return config.agents.filter((a) => touched.includes(a.id))
}
