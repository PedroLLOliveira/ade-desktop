import { useEffect, useState } from 'react'
import { call, describe } from '../lib/bridge'
import { Button, Field } from './common'

export function GitHubCredential({
  workspace,
  onChange,
  write = false,
}: {
  workspace: string
  onChange: (connected: boolean) => void
  write?: boolean
}) {
  const [connected, setConnected] = useState(false)
  const [token, setToken] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    let active = true
    call<boolean>('githubCredential', { workspace, op: 'status' })
      .then((value) => {
        if (active) {
          setConnected(value)
          onChange(value)
        }
      })
      .catch((error) => {
        if (active) setError(describe(error))
      })
    return () => {
      active = false
    }
  }, [workspace, onChange])

  async function update(op: 'save' | 'revoke') {
    setBusy(true)
    setError('')
    try {
      const next = await call<boolean>('githubCredential', {
        workspace,
        op,
        ...(op === 'save' ? { token } : {}),
      })
      setToken('')
      setConnected(next)
      onChange(next)
    } catch (error) {
      setError(describe(error))
    } finally {
      setBusy(false)
    }
  }

  return (
    <details className="stack" open={write && !connected ? true : undefined}>
      <summary>
        {connected ? 'GitHub conectado neste workspace' : 'Conectar GitHub neste workspace'}
      </summary>
      <p>
        Use um token limitado ao repositório. Para consultar, conceda leitura de Issues, Pull requests e
        Checks. Para criar rascunhos, conceda escrita em Pull requests e leitura de Contents.
      </p>
      <Field label="Token do GitHub" hint="Guardado no cofre de credenciais do sistema.">
        <input
          type="password"
          autoComplete="off"
          spellCheck={false}
          value={token}
          onChange={(event) => setToken(event.target.value)}
        />
      </Field>
      <div className="row wrap">
        <Button onClick={() => void update('save')} disabled={!token.trim() || busy}>
          Salvar token
        </Button>
        {connected && (
          <Button onClick={() => void update('revoke')} disabled={busy}>
            Remover token deste workspace
          </Button>
        )}
      </div>
      {error && <p role="alert">{error}</p>}
    </details>
  )
}
