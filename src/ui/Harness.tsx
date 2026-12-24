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
interface Review {
  status: 'new' | 'changed' | 'active'
  fingerprint: string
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
type Detection = Review | { status: 'missing' } | null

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

  async function save(remove: boolean) {
    setBusy(true)
    setAlert('')
    try {
      const data = await call<Applied>(remove ? 'harnessRemove' : 'harnessApply', {
        workspace,
        root,
        ...(remove ? {} : { fingerprint: review?.fingerprint, environment, runtime }),
      })
      const state = get()
      if (state.workspace?.id !== workspace || state.layout.root !== root) return
      const previous = state.layout.harnessBindings?.[root]
      const binding = data.harnessBindings[root]
      set({ config: data.config, flows: data.flows })
      layout({
        harnessBindings: data.harnessBindings,
        ...(binding ? { environment: binding.environment } : {}),
        ...(remove &&
        state.layout.defaults.profile?.startsWith(`harness-${root}-`) &&
        !data.config.profiles.some((p) => p.id === state.layout.defaults.profile)
          ? { defaults: { ...state.layout.defaults, profile: '' } }
          : {}),
      })
      if (state.task.root === root && !hasTaskContent(state.task)) {
        setTask({
          ...(!state.task.profile ||
          state.task.profile === previous?.profile ||
          (remove && !data.config.profiles.some((p) => p.id === state.task.profile))
            ? { profile: binding?.profile || '' }
            : {}),
          ...(binding
            ? {
                environment: binding.environment,
                ...(binding.runtime && !state.task.agent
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
                <Button disabled={busy} onClick={() => void save(true)}>
                  Remover importação
                </Button>
              )}
              {review && (
                <Button className="primary" busy={busy} onClick={() => void save(false)}>
                  {status === 'new' ? 'Aplicar ao workspace' : 'Atualizar configuração'}
                </Button>
              )}
            </>
          }
        >
          {error && <p role="alert">{error}</p>}
          {status === 'missing' && <p>Os perfis importados continuam disponíveis até a remoção.</p>}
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
