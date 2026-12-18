import { useState } from 'react'
import { ShieldCheck } from 'lucide-react'
import { describe } from '../lib/bridge'
import { authorizeWorkspace, useApp } from '../lib/store'
import { Button } from './common'

export function ProjectTrust({ onAuthorized }: { onAuthorized: () => void }) {
  const workspace = useApp((s) => s.workspace)
  const [confirming, confirm] = useState(false)
  const [busy, working] = useState(false)
  const [error, setError] = useState('')
  if (!workspace || workspace.trusted) return null
  return (
    <div className="stack notice">
      <b>Projeto sem confiança</b>
      {confirming ? (
        <>
          <p>
            Autorizar {workspace.name} permite iniciar agentes, ferramentas, terminais e Git. Processos
            locais podem acessar seus arquivos e a rede.
          </p>
          <div className="row wrap">
            <Button disabled={busy} onClick={() => confirm(false)}>
              Cancelar autorização
            </Button>
            <Button
              icon={ShieldCheck}
              busy={busy}
              onClick={async () => {
                working(true)
                setError('')
                try {
                  if (await authorizeWorkspace(workspace.id)) onAuthorized()
                } catch (e) {
                  setError(describe(e))
                } finally {
                  working(false)
                }
              }}
            >
              Autorizar projeto
            </Button>
          </div>
          {error && <p role="alert">{error}</p>}
        </>
      ) : (
        <Button icon={ShieldCheck} onClick={() => confirm(true)}>
          Revisar confiança do projeto
        </Button>
      )}
    </div>
  )
}
