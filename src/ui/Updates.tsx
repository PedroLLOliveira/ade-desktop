import { useState } from 'react'
import { Download, RefreshCw } from 'lucide-react'
import { call, describe, pickFolders } from '../lib/bridge'
import { Button, Dialog, Field, Select } from './common'

interface Release {
  latest?: string
  platform: string
  review?: string
  update?: {
    version: string
    prerelease: boolean
    notes: string
    name: string
    size: number
    sha256: string
    commit: string
  }
}

const channels = [
  { id: 'stable', name: 'Estável' },
  { id: 'preview', name: 'Incluir pré-lançamentos' },
  { id: 'managed', name: 'Gerenciado pela organização' },
]

export default function Updates({ version, close }: { version: string; close: () => void }) {
  const [channel, choose] = useState(() => {
    const saved = localStorage.getItem('ade:update-channel')
    return channels.some((c) => c.id === saved) ? saved! : version.includes('-') ? 'preview' : 'stable'
  })
  const [release, show] = useState<Release>()
  const [recovery, setRecovery] = useState(false)
  const [busy, working] = useState<'check' | 'download'>()
  const [error, fail] = useState('')
  const [file, saved] = useState('')
  const update = release?.update
  const managed = channel === 'managed'
  const reset = () => {
    show(undefined)
    saved('')
    fail('')
  }

  async function check() {
    working('check')
    reset()
    try {
      show(await call<Release>('updateCheck', { channel, recovery }))
    } catch (error) {
      fail(describe(error))
    } finally {
      working(undefined)
    }
  }

  async function download() {
    if (managed || !release?.review || !update) return
    working('download')
    fail('')
    try {
      const [directory] = await pickFolders(false, 'Salvar o instalador da ADE em uma pasta')
      if (!directory) return
      const result = await call<{ file: string }>('updateDownload', {
        channel,
        recovery,
        review: release.review,
        directory,
        confirm: true,
      })
      saved(result.file)
    } catch (error) {
      show(undefined)
      fail(describe(error))
    } finally {
      working(undefined)
    }
  }

  return (
    <Dialog
      title="Versão e atualizações"
      onClose={() => {
        if (busy !== 'download') close()
      }}
      actions={
        <>
          <Button onClick={close} disabled={busy === 'download'}>
            {update && !file ? 'Adiar' : 'Fechar'}
          </Button>
          {!managed &&
            !file &&
            (update ? (
              <Button
                className="primary"
                busy={busy === 'download'}
                icon={Download}
                onClick={() => void download()}
              >
                Escolher pasta e baixar
              </Button>
            ) : (
              <Button
                className="primary"
                busy={busy === 'check'}
                icon={RefreshCw}
                onClick={() => void check()}
              >
                {recovery ? 'Consultar versão anterior' : 'Consultar versões'}
              </Button>
            ))}
        </>
      }
    >
      <p>
        Versão instalada <strong>ADE {version}</strong>
      </p>
      <Field className="update-channel" label="Canal de atualização">
        <Select
          label="Canal de atualização"
          options={channels}
          value={channel}
          disabled={!!busy}
          onChange={(id) => {
            choose(id)
            localStorage.setItem('ade:update-channel', id)
            reset()
          }}
        />
      </Field>
      {managed ? (
        <p role="status">
          Consulte o gerenciador de pacotes ou a equipe responsável pela instalação. A ADE não consulta o
          GitHub neste canal.
        </p>
      ) : (
        <>
          <label>
            <input
              type="checkbox"
              checked={recovery}
              disabled={!!busy}
              onChange={(event) => {
                setRecovery(event.currentTarget.checked)
                reset()
              }}
            />{' '}
            Buscar instalador de uma versão anterior
          </label>
          {recovery && (
            <p>
              Para recuperar a instalação, prepare uma cópia do perfil de antes da atualização. Guarde o
              perfil atual em outra pasta.
            </p>
          )}
          {!update && (
            <p>
              Ao consultar, a ADE acessa as versões públicas de PedroLLOliveira/ade-desktop no GitHub. A
              consulta não envia arquivos ou credenciais do projeto.
            </p>
          )}
          {busy === 'check' && <p role="status">Consultando versões…</p>}
          {release && !update && (
            <p role="status">
              {recovery ? (
                'Nenhum instalador anterior com manifesto para esta plataforma nas últimas 30 publicações do canal.'
              ) : (
                <>
                  Nenhuma versão mais recente neste canal. Última publicação disponível{' '}
                  <strong>{release.latest}</strong>.
                </>
              )}
            </p>
          )}
          {update && (
            <div className="update-review">
              <h3 role="status">
                ADE {update.version} · {update.prerelease ? 'Pré-lançamento' : 'Estável'}
              </h3>
              <p>
                {release.platform} · {update.name} · {(update.size / 1048576).toFixed(1)} MiB
              </p>
              <pre className="text-preview" tabIndex={0} aria-label="Notas da versão">
                {update.notes || 'Sem notas publicadas.'}
              </pre>
              <details>
                <summary>Conferência de integridade</summary>
                <p>
                  Commit <code>{update.commit}</code>
                </p>
                <p>
                  SHA-256 <code>{update.sha256}</code>
                </p>
              </details>
              <p>
                A ADE confere a tag, o manifesto e o SHA-256. A assinatura do instalador não é verificada. O
                download não executa o pacote.
              </p>
              {busy === 'download' && (
                <p role="status">Aguardando a escolha da pasta ou a conferência do download…</p>
              )}
              {file && (
                <p role="status">
                  Arquivo conferido e salvo em <code>{file}</code>. Guarde um backup dos projetos e do
                  perfil, feche a ADE e use o instalador do seu sistema.
                </p>
              )}
            </div>
          )}
        </>
      )}
      {error && <p role="alert">{error}</p>}
    </Dialog>
  )
}
