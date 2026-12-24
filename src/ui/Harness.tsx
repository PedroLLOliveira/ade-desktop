import { useEffect, useState } from 'react'
import { BookOpen } from 'lucide-react'
import { call, describe } from '../lib/bridge'
import { hasTaskContent } from '../lib/drafts'
import { get, layout, runtimeOptions, set, setTask, useApp } from '../lib/store'
import type { Config, HarnessBinding, Workflow } from '../lib/types'
import { Button, Dialog, Field, Select } from './common'

interface Preset {
  id: string
  name: string
  files: string[]
  mode: 'read' | 'isolated'
}
interface Version {
  fingerprint: string
  commit?: string | null
  source?: string | null
}
interface Versions {
  activeVersion?: Version | null
  rollback?: { version: Version; token: string } | null
}
interface Review extends Versions {
  status: 'new' | 'changed' | 'active'
  fingerprint: string
  reviewToken: string
  detectedVersion: Version
  documentChanges?: Record<'added' | 'modified' | 'removed', string[]> | null
  binding?: HarnessBinding | null
  discovery: {
    name: string
    source?: string
    environmentHint?: string
    runtimeHint?: string
    stackProfiles: string[]
    documents: Record<string, string>
    presets: Preset[]
  }
}
type Detection = Review | (Versions & { status: 'missing'; problem?: string }) | null

interface Applied {
  config: Config
  flows: Workflow[]
  harnessBindings: Record<number, HarnessBinding>
}

export function HarnessNotice() {
  const workspace = useApp((s) => s.workspace?.id)
  const root = useApp((s) => s.layout.root)
  const config = useApp((s) => s.config)
  const installed = useApp((s) => s.layout.harnessBindings?.[s.layout.root])
  const [result, setResult] = useState<{ scope: string; detection: Detection; error?: string }>()
  const [refresh, setRefresh] = useState(0)
  const [opened, setOpened] = useState(false)
  const [busy, setBusy] = useState(false)
  const [alert, setAlert] = useState('')
  const [environment, setEnvironment] = useState('local')
  const [runtime, setRuntime] = useState('')
  const scope = `${workspace}:${root}`
  useEffect(() => {
    if (!workspace) return
    let cancelled = false
    setOpened(false)
    setAlert('')
    call<Detection>('harnessPreview', { workspace, root })
      .then((detection) => {
        if (!cancelled) setResult({ scope, detection })
      })
      .catch((error) => {
        if (!cancelled) setResult({ scope, detection: null, error: describe(error) })
      })
    return () => {
      cancelled = true
    }
  }, [workspace, root, scope, refresh])

  if (!workspace || !config || result?.scope !== scope) return null
  const { detection, error } = result
  if (!detection && !error) return null
  const review = detection?.status !== 'missing' ? detection : undefined

  function open() {
    const hint = review?.discovery.environmentHint
    const enabled = config?.environments.filter((option) => !option.disabled)
    const match = enabled?.find((option) => option.id === hint || option.name === hint)
    const saved = enabled?.find((option) => option.id === review?.binding?.environment)
    setEnvironment(saved?.id || match?.id || get().layout.environment)
    setRuntime(review?.binding?.runtime || review?.discovery.runtimeHint || '')
    setAlert('')
    setOpened(true)
  }

  async function save(action: 'harnessApply' | 'harnessRemove' | 'harnessRestore') {
    setBusy(true)
    setAlert('')
    try {
      const data = await call<Applied>(action, {
        workspace,
        root,
        ...(action === 'harnessApply'
          ? { fingerprint: review?.fingerprint, reviewToken: review?.reviewToken, environment, runtime }
          : action === 'harnessRestore'
            ? { restoreToken: detection?.rollback?.token }
            : {}),
      })
      const state = get()
      if (state.workspace?.id !== workspace || state.layout.root !== root) return
      const previous = state.layout.harnessBindings?.[root]
      const binding = data.harnessBindings[root]
      const removedProfile = (id?: string) =>
        id?.startsWith(`harness-${root}-`) && !data.config.profiles.some((profile) => profile.id === id)
      set({ config: data.config, flows: data.flows })
      layout({
        harnessBindings: data.harnessBindings,
        ...(binding ? { environment: binding.environment } : {}),
        ...(removedProfile(state.layout.defaults.profile)
          ? { defaults: { ...state.layout.defaults, profile: '' } }
          : {}),
      })
      if (state.task.root === root && !hasTaskContent(state.task)) {
        setTask({
          ...(!state.task.profile ||
          state.task.profile === previous?.profile ||
          removedProfile(state.task.profile)
            ? { profile: binding?.profile || '' }
            : {}),
          ...(binding
            ? {
                environment: binding.environment,
                ...(!state.task.agent && (binding.runtime || state.task.runtime === previous?.runtime)
                  ? { runtime: binding.runtime, model: '', provider: '' }
                  : {}),
              }
            : {}),
        })
      }
      setRefresh((current) => current + 1)
    } catch (error) {
      setAlert(describe(error))
    } finally {
      setBusy(false)
    }
  }

  const status = detection?.status
  const title =
    status === 'active'
      ? 'Harness ativo'
      : status === 'changed'
        ? 'Harness atualizado no projeto'
        : status === 'missing'
          ? 'Harness não encontrado na origem'
          : error
            ? 'Harness indisponível'
            : 'Harness detectado'

  return (
    <>
      <div className="harness-strip row wrap" aria-label="Harness do projeto">
        <BookOpen size={14} aria-hidden="true" />
        <span role="status">
          {title}
          {review ? ` · ${review.discovery.name}` : ''}
        </span>
        <Button className="small flat" onClick={open}>
          {status === 'new' || status === 'changed' ? 'Revisar configuração' : 'Ver harness'}
        </Button>
      </div>
      {opened && (
        <Dialog
          title="Harness do projeto"
          wide
          onClose={() => !busy && setOpened(false)}
          actions={
            <>
              <Button disabled={busy} onClick={() => setRefresh((current) => current + 1)}>
                Verificar arquivos novamente
              </Button>
              {installed && (
                <Button disabled={busy} onClick={() => void save('harnessRemove')}>
                  Remover importação
                </Button>
              )}
              {detection?.rollback && (
                <Button disabled={busy} onClick={() => void save('harnessRestore')}>
                  Restaurar revisão anterior
                </Button>
              )}
              {review && (
                <Button className="primary" busy={busy} onClick={() => void save('harnessApply')}>
                  {status === 'new' ? 'Aplicar ao workspace' : 'Atualizar configuração'}
                </Button>
              )}
            </>
          }
        >
          {error && <p role="alert">{error}</p>}
          {detection?.status === 'missing' && (
            <p>{detection.problem || 'Os perfis importados continuam disponíveis até a remoção.'}</p>
          )}
          {detection && (
            <div className="stack">
              <Revision label="Revisão aplicada" version={detection.activeVersion} />
              <Revision label="Revisão anterior" version={detection.rollback?.version} />
              <Revision label="Revisão detectada" version={review?.detectedVersion} />
            </div>
          )}
          {alert && <p role="alert">{alert}</p>}
          {review && (
            <div className="stack">
              <b>{review.discovery.name}</b>
              {review.discovery.source && (
                <p>
                  Biblioteca compartilhada <code>{review.discovery.source}</code>
                </p>
              )}
              {!!review.discovery.stackProfiles.length && (
                <p>Perfis de origem · {review.discovery.stackProfiles.join(', ')}</p>
              )}
              <Field label="Ambiente" hint={review.discovery.environmentHint}>
                <Select
                  value={environment}
                  onChange={setEnvironment}
                  options={config.environments.filter((option) => !option.disabled)}
                  label="Ambiente do harness"
                />
              </Field>
              <Field label="Runtime de IA">
                <Select
                  value={runtime}
                  onChange={setRuntime}
                  options={runtimeOptions(config)}
                  empty="Padrão da ADE"
                  label="Runtime do harness"
                />
              </Field>
              {status === 'changed' && (
                <section aria-label="Alterações do harness">
                  <h3>Alterações desde a revisão aplicada</h3>
                  {review.documentChanges ? (
                    (['added', 'modified', 'removed'] as const).map((kind) => {
                      const files = review.documentChanges?.[kind] || []
                      if (!files.length) return null
                      return (
                        <div key={kind}>
                          <b>
                            {{ added: 'Adicionados', modified: 'Alterados', removed: 'Removidos' }[kind]}
                          </b>
                          <ul>
                            {files.map((file) => (
                              <li key={file}>{file}</li>
                            ))}
                          </ul>
                        </div>
                      )
                    })
                  ) : (
                    <p>
                      A revisão aplicada foi importada antes do inventário por arquivo. Confira os perfis e
                      as instruções atuais.
                    </p>
                  )}
                  {review.documentChanges &&
                    !Object.values(review.documentChanges).some((files) => files.length) && (
                      <p>
                        O conteúdo dos arquivos listados é igual. Confira a revisão do catálogo e os perfis
                        detectados.
                      </p>
                    )}
                </section>
              )}
              <h3>Perfis e modelos de fluxo</h3>
              <ul>
                {review.discovery.presets.map((preset) => (
                  <li key={preset.id}>
                    {preset.name}
                    {preset.id === 'project' ? ' · perfil padrão' : ''}
                  </li>
                ))}
              </ul>
              <h3>Instruções incluídas</h3>
              {Object.entries(review.discovery.documents).map(([path, text]) => (
                <details key={path}>
                  <summary>{path}</summary>
                  <pre className="text-preview">{text}</pre>
                </details>
              ))}
              <p>
                Os perfis ficam disponíveis na próxima tarefa. Os modelos ficam em Fluxos e seguem as
                permissões da ADE ao serem executados.
              </p>
            </div>
          )}
        </Dialog>
      )}
    </>
  )
}

function Revision({ label, version }: { label: string; version?: Version | null }) {
  if (!version) return null
  return (
    <div>
      <b>{label}</b> · <code title={version.fingerprint}>{version.fingerprint.slice(0, 12)}</code>
      {version.commit && (
        <>
          {' '}
          · Git <code title={version.commit}>{version.commit.slice(0, 12)}</code>
        </>
      )}
      {version.source && <div className="muted">{version.source}</div>}
    </div>
  )
}
