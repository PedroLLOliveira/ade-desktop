import { useState } from 'react'
import { call, describe } from '../lib/bridge'
import { Button } from './common'

interface Check {
  id: number
  name: string
  status: string
  conclusion?: string | null
}

interface Checks {
  commit: string
  total: number
  checks: Check[]
}

interface Summary {
  name: string
  conclusion: string
  summary: string
}

const failures = ['failure', 'timed_out', 'cancelled', 'action_required', 'startup_failure']

export function GitHubChecks({
  target,
  onSelect,
}: {
  target: { workspace: string; root: number; url: string; authenticated: boolean }
  onSelect: (text: string) => void
}) {
  const [data, setData] = useState<Checks>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [summary, setSummary] = useState<Summary>()
  const [selected, setSelected] = useState<number>()
  const [include, setInclude] = useState(false)

  async function read(checkId?: number) {
    setBusy(true)
    setError('')
    setSummary(undefined)
    setSelected(undefined)
    setInclude(false)
    onSelect('')
    try {
      if (checkId && data) {
        setSummary(await call<Summary>('githubChecks', { ...target, checkId, commit: data.commit }))
        setSelected(checkId)
      } else {
        setData(await call<Checks>('githubChecks', target))
      }
    } catch (error) {
      setError(describe(error))
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className="stack" aria-label="Checks do pull request">
      <Button onClick={() => void read()} busy={busy}>
        {data ? 'Atualizar checks' : 'Consultar checks'}
      </Button>
      {error && <p role="alert">{error}</p>}
      {data && (
        <>
          <small>
            Commit <code>{data.commit}</code>
            {data.total > data.checks.length && ` · exibindo ${data.checks.length} de ${data.total}`}
          </small>
          {!data.checks.length && <p>Nenhum check registrado para este commit.</p>}
          {!!data.checks.length && (
            <ul className="stack">
              {data.checks.map((check) => (
                <li key={check.id} className="row wrap">
                  <span>{check.name}</span>
                  <small>{check.conclusion || check.status}</small>
                  {check.conclusion && failures.includes(check.conclusion) && (
                    <Button className="small" onClick={() => void read(check.id)} disabled={busy}>
                      Revisar resumo
                    </Button>
                  )}
                </li>
              ))}
            </ul>
          )}
        </>
      )}
      {summary && (
        <div className="stack">
          <b>{summary.name}</b>
          <pre className="text-preview">{summary.summary || 'O GitHub não forneceu um resumo.'}</pre>
          <label className="row">
            <input
              type="checkbox"
              checked={include}
              onChange={(event) => {
                const checked = event.target.checked
                setInclude(checked)
                onSelect(
                  checked
                    ? [
                        `Check do GitHub: ${summary.name} (${summary.conclusion})`,
                        `Commit: ${data?.commit} · Check: ${selected}`,
                        summary.summary,
                      ]
                        .filter(Boolean)
                        .join('\n\n')
                    : '',
                )
              }}
            />
            Incluir este resumo no rascunho
          </label>
        </div>
      )}
    </section>
  )
}
