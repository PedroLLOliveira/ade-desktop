import type { Config, TransferItem, TransferKind, Workflow } from './types'
import canteiro from '../../examples/orbita/.ade/flows/canteiro.json'

export type Executor = {
  agent: string
  runtime: string
  model: string
  provider: string | null
  endpoint: string | null
  environment: string
  environmentKind: string
  target: string
  root: number
  mode: 'read' | 'isolated'
  timeout: number
  turns?: number
  tools: string[]
  required: string[]
  capabilities: Record<string, boolean | null>
  blocked: string[]
  sharing?: Partial<Record<string, TransferKind[]>>
}
export type TransferPreview = {
  token: string
  destination: Executor
  rootPath: string
  executable?: string
  image?: string
  path?: string
  items: { item: TransferItem }[]
  prompt: string
}
type NodeState = {
  state: string
  runs: string[]
  run?: string
  error?: string
  fingerprint?: string
  executor?: Executor
  approvalId?: string
  approvalHash?: string
  approvalInputs?: string[]
  reserved?: number
}
export type Batch = {
  id: string
  workspace: string
  spec: Workflow
  status: string
  started: number
  nodes: Record<string, NodeState>
  error?: string
  cost: number
  cancelRequested: boolean
}
export const flowLabels: Record<string, string> = {
  pending: 'Pendente',
  skipped: 'Ignorada',
  reused: 'Reaproveitada',
  running: 'Em execução',
  failed: 'Falha',
  completed: 'Concluída',
  approval: 'Aguardando aprovação',
  waiting: 'Aguardando',
  cancelled: 'Cancelada',
  interrupted: 'Interrompida',
  dispatching: 'Preparando execução',
  uncertain: 'Efeito sem confirmação',
  invalid: 'Checkpoint inválido',
}
export function hasCanteiroDemo(config: Config) {
  return (
    canteiro.steps.every((s) => config.adapters.some((a) => a.id === s.task.runtime && !a.disabled)) &&
    config.profiles.some((p) => p.id === 'canteiro-testes')
  )
}

export function canteiroTemplate(config: Config): Workflow {
  const model = structuredClone(canteiro as Workflow)
  model.id = 'canteiro-' + crypto.randomUUID().slice(0, 8)
  if (!hasCanteiroDemo(config)) {
    model.name = 'Canteiro de Obras'
    const prompts = [
      'Planeje a mudança. Registre a proposta, os critérios de aceite e os testes necessários.',
      'Implemente o plano em cópia isolada. Registre as mudanças e os resultados das verificações.',
      'Revise o patch e as verificações. Registre os pontos para a aprovação humana.',
    ]
    model.steps.forEach((step, i) => {
      step.acceptance = []
      delete step.verification
      if (step.id === 'pedreiro') step.turns = 48
      step.task = { ...step.task, runtime: 'claude', profile: '', prompt: prompts[i] }
    })
  }
  return model
}

export function canteiroRequest(message: string): string | undefined {
  const text = message.trim()
  const command = text.match(/^\/canteiro(?=\s|$)([\s\S]*)$/i)
  if (command) return command[1].trim()
  const request = text.match(
    /^(?:use|usar|execute|rode|inicie|ative)\s+(?:o\s+)?canteiro de obras(?:\s+para\b|\s*:|$)([\s\S]*)$/i,
  )
  return request?.[1].trim()
}

export function canteiroForChat(
  config: Config,
  flows: Workflow[],
  message: string,
  objective: string,
  root: number,
): Workflow {
  const saved = savedCanteiro(flows)
  const spec = structuredClone(saved || canteiroTemplate(config))
  spec.chatPrompt = message
  for (const step of spec.steps) {
    step.task.prompt =
      'Tarefa solicitada no chat:\n' + objective + '\n\nInstruções da etapa:\n' + step.task.prompt
    if (!saved) step.task.root = root
    if (
      step.id === 'pedreiro' &&
      !step.task.agent &&
      ['claude', 'builtin'].includes(step.task.runtime || 'claude')
    ) {
      step.turns ??= 48
    }
  }
  return spec
}

export function savedCanteiro(flows: Workflow[]) {
  return flows.find(
    (flow) =>
      flow.id === canteiro.id ||
      (flow.id.startsWith('canteiro-') &&
        ['engenheiro', 'pedreiro', 'servente'].every((id) => flow.steps.some((step) => step.id === id))),
  )
}

export function flowTurnLimit(error?: string): number | undefined {
  if (!error) return
  const limit = error.match(/(?:limite de (\d+) turnos|maximum number of turns \((\d+)\))/i)
  if (limit) return Number(limit[1] || limit[2])
}
