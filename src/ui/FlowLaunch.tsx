import { describeFlowLimits, type FlowLimits } from '../lib/flowLimits'
import { useState } from 'react'
import { Workflow as WorkflowIcon } from 'lucide-react'
import { call, describe } from '../lib/bridge'
import { get, keyOf, openTaskFlow, short, useApp } from '../lib/store'
import type { Composed, FlowBatch, Policy, Run, Source, Workflow } from '../lib/types'
import { Button, Dialog, Field, Select } from './common'
import { proposedFlow } from '../lib/runs'
import { ProjectTrust } from './ProjectTrust'

type StepPreview = Pick<Composed, 'tools' | 'capabilities' | 'blocked' | 'composed'> & {
  id: string
  limits: FlowLimits
  policy: Policy
  agent: string
  runtime: string
  environment: string
  mode: 'read' | 'isolated'
  handoff: 'full' | 'answer' | 'resultAndChecks'
}
type Preview = { spec: Workflow; steps: StepPreview[]; token: string }

export function FlowLaunch({
  instruction,
  sources = [],
  runs = [],
  taskId,
  sourceRun,
  result,
  primary = false,
}: {
  instruction: string
  sources?: Source[]
  runs?: Run[]
  taskId?: string
  sourceRun?: string
  result?: string
  primary?: boolean
}) {
  const flows = useApp((s) => s.flows)
  const ws = useApp((s) => s.workspace!)
  const [selected, select] = useState<string>()
  const [withInstruction, includeInstruction] = useState(true)
  const [withSources, includeSources] = useState<string[]>([])
  const [withRuns, includeRuns] = useState<string[]>([])
  const [preview, showPreview] = useState<Preview>()
  const [busy, setBusy] = useState<'preview' | 'start'>()
  const [error, setError] = useState('')
  const suggestion = proposedFlow(result, flows)
  const candidates = runs.filter((r) => r.status === 'completed').slice(0, 12)
  const payload = {
    workspace: ws.id,
    specId: selected,
    taskId,
    sourceRun,
    context: {
      instruction: withInstruction ? instruction : '',
      runs: withRuns,
      sources: sources.filter((s) => withSources.includes(keyOf(s))),
    },
  }
  const open = (id = suggestion || flows[0]?.id || '') => {
    select(id)
    includeInstruction(true)
    includeSources(sourceRun ? [] : sources.map(keyOf))
    includeRuns([])
    showPreview(undefined)
    setError('')
  }
  const close = () => {
    if (!busy) select(undefined)
  }
  const toggle = (ids: string[], id: string) =>
    ids.includes(id) ? ids.filter((x) => x !== id) : [...ids, id]
  async function prepare() {
    if (busy) return
    setBusy('preview')
    setError('')
    try {
      showPreview(await call<Preview>('flowPreview', payload))
    } catch (e) {
      setError(describe(e))
    } finally {
      setBusy(undefined)
    }
  }
  async function start() {
    if (!preview || busy) return
    setBusy('start')
    setError('')
    try {
      const batch = await call<FlowBatch>('flowStart', { ...payload, token: preview.token })
      select(undefined)
      if (get().workspace?.id === ws.id) openTaskFlow(batch.id)
    } catch (e) {
      showPreview(undefined)
      setError(describe(e))
    } finally {
      setBusy(undefined)
    }
  }
  if (!flows.length) return null

  return (
    <>
      <Button className={primary ? 'primary' : 'small flat'} icon={WorkflowIcon} onClick={() => open()}>
        Executar fluxo
      </Button>
      {suggestion && (
        <Button className="small" onClick={() => open(suggestion)}>
          Revisar sugestão · {flows.find((f) => f.id === suggestion)?.name}
        </Button>
      )}
      {selected !== undefined && (
        <Dialog
          title={preview ? 'Confirmar execução do fluxo' : 'Executar fluxo'}
          onClose={close}
          wide
          actions={
            <>
              <Button disabled={!!busy} onClick={close}>
                Cancelar
              </Button>
              {preview ? (
                <>
                  <Button disabled={!!busy} onClick={() => showPreview(undefined)}>
                    Editar seleção
                  </Button>
                  <Button
                    className="primary"
                    busy={busy === 'start'}
                    disabled={preview.steps.some((s) => s.blocked.length > 0)}
                    onClick={() => void start()}
                  >
                    {busy ? 'Iniciando…' : 'Confirmar e executar'}
                  </Button>
                </>
              ) : (
                <Button
                  className="primary"
                  disabled={!selected}
                  busy={busy === 'preview'}
                  onClick={() => void prepare()}
                >
                  {busy ? 'Preparando…' : 'Revisar execução'}
                </Button>
              )}
            </>
          }
        >
          <div className="stack">
            {!busy && <ProjectTrust onAuthorized={() => selected && void prepare()} />}
            {error && (
              <div className="error-block" role="alert">
                {error}
              </div>
            )}
            {preview ? (
              <>
                <h3>{preview.spec.name}</h3>
                <p>
                  {[
                    payload.context.instruction.trim() && 'Pedido incluído',
                    !!withRuns.length && `Tentativas ${withRuns.map(short).join(', ')}`,
                    ...payload.context.sources.map((source) => source.path),
                  ]
                    .filter(Boolean)
                    .join(' · ') || 'Somente o contexto do fluxo salvo.'}
                </p>
                <p>
                  Limite de {preview.spec.timeout} s
                  {preview.spec.maxCost != null && ` · orçamento máximo de ${preview.spec.maxCost}`}.
                </p>
                <ol className="stack">
                  {preview.steps.map((step) => {
                    const spec = preview.spec.steps.find((s) => s.id === step.id)!
                    return (
                      <li key={step.id}>
                        <div className="stack flow-launch-step">
                          <b>{spec.name}</b>
                          <span>
                            {step.agent} ({step.runtime}) · {step.environment} ·{' '}
                            {step.mode === 'isolated' ? 'Cópia isolada' : 'Somente leitura'}
                          </span>
                          <span>
                            {spec.approval
                              ? 'Exige aprovação da etapa'
                              : 'Inicia quando a condição for atendida'}
                          </span>
                          <span>
                            {spec.after.length
                              ? `Depende de ${spec.after.map((id) => preview.spec.steps.find((s) => s.id === id)?.name).join(', ')} · ${{ success: 'em caso de sucesso', failure: 'em caso de falha', always: 'ao terminar' }[spec.condition]} · ${{ full: 'objetivo, resposta, patch e verificações', answer: 'somente resposta', resultAndChecks: 'resposta e verificações' }[step.handoff]}`
                              : 'Etapa inicial · recebe o contexto escolhido'}
                          </span>
                          <span>
                            {step.capabilities.write
                              ? 'Escrita disponível na cópia'
                              : 'Sem escrita gerenciada'}
                            {' · '}
                            {step.capabilities.command
                              ? 'Comandos disponíveis'
                              : 'Sem comandos gerenciados'}
                            {step.policy.offline && ' · Sem rede'}
                            {step.policy.requireSandbox && ' · Isolamento de processo obrigatório'}
                          </span>
                          <small>{describeFlowLimits(step.limits)}</small>
                          <span>Ferramentas da ADE: {step.tools.join(', ') || 'nenhuma'}</span>
                          {step.runtime !== 'builtin' && (
                            <small>O executor externo controla as próprias permissões.</small>
                          )}
                          {step.blocked.map((reason) => (
                            <div className="notice" key={reason}>
                              {reason}
                            </div>
                          ))}
                          <details>
                            <summary>Ver contexto de {spec.name}</summary>
                            <pre className="text-preview">{step.composed}</pre>
                          </details>
                        </div>
                      </li>
                    )
                  })}
                </ol>
              </>
            ) : (
              <>
                <Field label="Fluxo salvo">
                  <Select
                    label="Fluxo salvo"
                    disabled={!!busy}
                    options={flows}
                    value={selected}
                    onChange={select}
                    empty="Selecione"
                  />
                </Field>
                <fieldset className="stack" disabled={!!busy}>
                  <legend>Contexto para as etapas iniciais</legend>
                  {!!instruction.trim() && (
                    <label>
                      <input
                        type="checkbox"
                        checked={withInstruction}
                        onChange={(e) => includeInstruction(e.target.checked)}
                      />
                      Incluir {sourceRun ? 'a mensagem em rascunho' : 'o pedido da tarefa'}
                    </label>
                  )}
                  {candidates.map((run) => (
                    <label key={run.id}>
                      <input
                        type="checkbox"
                        checked={withRuns.includes(run.id)}
                        onChange={() => includeRuns(toggle(withRuns, run.id))}
                      />
                      Tentativa {short(run.id)} · {run.prompt}
                    </label>
                  ))}
                  {sources.map((source) => {
                    const id = keyOf(source)
                    return (
                      <label key={id}>
                        <input
                          type="checkbox"
                          checked={withSources.includes(id)}
                          onChange={() => includeSources(toggle(withSources, id))}
                        />
                        {source.path} · {source.remote || `raiz ${source.root + 1}`}
                      </label>
                    )
                  })}
                  {!instruction.trim() && !candidates.length && !sources.length && (
                    <small>O fluxo usará o contexto das etapas salvas.</small>
                  )}
                </fieldset>
              </>
            )}
          </div>
        </Dialog>
      )}
    </>
  )
}
