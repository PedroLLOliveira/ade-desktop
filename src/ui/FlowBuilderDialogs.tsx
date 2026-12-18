import { useState } from 'react'
import { addNextStep, appendCopiedStep, flowTemplates, instantiateTemplate } from '../lib/flows'
import { runtimeOptions } from '../lib/store'
import type { Config, Step, Workflow, Workspace } from '../lib/types'
import { Button, CheckList, Dialog, Field, Select } from './common'

const newSources = [
  { id: 'blank', name: 'Em branco' },
  { id: 'template', name: 'A partir de um modelo' },
  { id: 'saved', name: 'Copiar um fluxo salvo' },
]

const stepSources = [
  { id: 'blank', name: 'Etapa em branco' },
  { id: 'template', name: 'Etapa de um modelo' },
  { id: 'saved', name: 'Etapa de outro fluxo do projeto' },
]

const models = flowTemplates.map(({ id, name }) => ({ id, name }))

function accessLabel(step: Step) {
  if (step.task.mode === 'isolated') return 'Cópia isolada'
  if (step.task.mode === 'direct') return 'Acesso direto incompatível'
  return 'Somente leitura'
}

export function FlowOverview({ steps, config }: { steps: Step[]; config?: Config }) {
  return (
    <ol className="flow-preview-steps">
      {steps.map((step) => (
        <li key={step.id}>
          <strong>{step.name}</strong>
          <small>
            {config && (
              <>
                {config.agents.find(({ id }) => id === step.task.agent)?.name ||
                  runtimeOptions(config).find(({ id }) => id === (step.task.runtime || 'claude'))?.name ||
                  step.task.runtime}
                {' · '}
              </>
            )}
            {accessLabel(step)}
            {step.approval ? ' · Aprovação manual' : ''}
          </small>
        </li>
      ))}
    </ol>
  )
}

export function NewWorkflowDialog({
  flows,
  runtime,
  onClose,
  onCreate,
}: {
  flows: Workflow[]
  runtime: string
  onClose: () => void
  onCreate: (mode: string, workflow?: Workflow) => void
}) {
  const [mode, setMode] = useState('blank')
  const [origin, setOrigin] = useState('')
  const template = mode === 'template' ? flowTemplates.find((t) => t.id === origin) : undefined
  const workflow = template
    ? instantiateTemplate(
        template.id,
        flows.map((flow) => flow.id),
        runtime,
      )
    : mode === 'saved'
      ? flows.find((flow) => flow.id === origin)
      : undefined

  return (
    <Dialog
      title="Novo fluxo"
      onClose={onClose}
      actions={
        <>
          <Button onClick={onClose}>Cancelar</Button>
          <Button
            className="primary"
            disabled={mode !== 'blank' && !workflow}
            onClick={() => onCreate(mode, workflow)}
          >
            Criar rascunho
          </Button>
        </>
      }
    >
      <div className="stack flow-dialog-fields">
        <Field label="Como deseja começar?">
          <Select
            label="Como deseja começar?"
            value={mode}
            options={newSources.filter(({ id }) => id !== 'saved' || flows.length > 0)}
            onChange={(value) => {
              setMode(value)
              setOrigin('')
            }}
          />
        </Field>
        {mode !== 'blank' && (
          <Field label={mode === 'template' ? 'Modelo de fluxo' : 'Fluxo de origem'}>
            <Select
              label={mode === 'template' ? 'Modelo de fluxo' : 'Fluxo de origem'}
              value={origin}
              empty="Selecione…"
              options={mode === 'template' ? models : flows}
              onChange={setOrigin}
            />
          </Field>
        )}
        {template && <p>{template.description}</p>}
        {workflow && <FlowOverview steps={workflow.steps} />}
      </div>
    </Dialog>
  )
}

function copyProblem(step: Step, config: Config, workspace: Workspace, after: string[], spec: Workflow) {
  const { agent, runtime, environment, mode, root = 0, profile, provider } = step.task
  if (mode === 'direct') return 'Fluxos aceitam somente leitura ou cópia isolada.'
  if (!Number.isInteger(root) || !workspace.roots[root])
    return 'A raiz da etapa está indisponível neste projeto.'
  if (agent && !config.agents.some((item) => item.id === agent))
    return 'O agente da etapa está indisponível.'
  if (runtime && !runtimeOptions(config).some((item) => item.id === runtime))
    return 'O executor da etapa está indisponível.'
  if (
    environment &&
    environment !== 'local' &&
    !config.environments.some((item) => item.id === environment && !item.disabled)
  ) {
    return 'O ambiente da etapa está indisponível.'
  }
  if (profile && !config.profiles.some((item) => item.id === profile))
    return 'O perfil da etapa está indisponível.'
  if (provider && !config.providers.some((item) => item.id === provider))
    return 'O provedor da etapa está indisponível.'
  if (step.condition === 'failure' && !after.length)
    return 'Selecione uma dependência para a condição de falha.'
  if (step.attempts > 1 && spec.maxCost == null)
    return 'Defina um orçamento neste fluxo para copiar uma etapa com novas tentativas.'
  return ''
}

export function AddWorkflowStepDialog({
  spec,
  flows,
  config,
  workspace,
  runtime,
  onClose,
  onAdd,
}: {
  spec: Workflow
  flows: Workflow[]
  config: Config
  workspace: Workspace
  runtime: string
  onClose: () => void
  onAdd: (workflow: Workflow) => void
}) {
  const [mode, setMode] = useState('blank')
  const [origin, setOrigin] = useState('')
  const [source, setSource] = useState('')
  const [after, setAfter] = useState<string[]>([])
  const saved = flows.filter((flow) => flow.id !== spec.id)
  const template = mode === 'template' ? flowTemplates.find((t) => t.id === origin) : undefined
  const steps = template
    ? template.build(runtime).steps
    : mode === 'saved'
      ? saved.find((flow) => flow.id === origin)?.steps
      : undefined
  const step = steps?.find((item) => item.id === source)
  const problem = step ? copyProblem(step, config, workspace, after, spec) : ''

  return (
    <Dialog
      title="Adicionar etapa"
      onClose={onClose}
      actions={
        <>
          <Button onClick={onClose}>Cancelar</Button>
          <Button
            className="primary"
            disabled={Boolean(problem) || (mode !== 'blank' && !step)}
            onClick={() =>
              onAdd(step ? appendCopiedStep(spec, step, after) : addNextStep(spec, after, runtime).spec)
            }
          >
            Inserir etapa
          </Button>
        </>
      }
    >
      <div className="stack flow-dialog-fields">
        <Field label="Origem da etapa">
          <Select
            label="Origem da etapa"
            options={stepSources.filter(({ id }) => id !== 'saved' || saved.length > 0)}
            value={mode}
            onChange={(value) => {
              setMode(value)
              setOrigin('')
              setSource('')
            }}
          />
        </Field>
        {mode !== 'blank' && (
          <Field label={mode === 'template' ? 'Modelo de origem' : 'Fluxo de origem'}>
            <Select
              label={mode === 'template' ? 'Modelo de origem' : 'Fluxo de origem'}
              options={mode === 'template' ? models : saved}
              value={origin}
              empty="Selecione…"
              onChange={(value) => {
                setOrigin(value)
                setSource('')
              }}
            />
          </Field>
        )}
        {steps && (
          <Field label="Etapa de origem">
            <Select
              label="Etapa de origem"
              options={steps}
              value={source}
              empty="Selecione…"
              onChange={setSource}
            />
          </Field>
        )}
        {step && (
          <div className="flow-copy-preview">
            <strong>{step.name}</strong>
            <p>{step.task.prompt}</p>
            <small>
              {config.agents.find(({ id }) => id === step.task.agent)?.name ||
                step.task.runtime ||
                'Claude Code'}
              {' · '}
              {step.task.environment || 'Local'}
              {' · '}
              {accessLabel(step)}
              {step.approval ? ' · Aprovação manual' : ''}
            </small>
          </div>
        )}
        <fieldset className="stack">
          <legend>Começa após</legend>
          <CheckList values={after} options={spec.steps} onChange={setAfter} />
          {!after.length && <small>Sem dependências. Pode começar em paralelo.</small>}
        </fieldset>
        {problem && (
          <p className="error-block" role="alert">
            {problem}
          </p>
        )}
      </div>
    </Dialog>
  )
}
