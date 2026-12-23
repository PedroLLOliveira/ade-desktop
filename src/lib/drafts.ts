import type {
  Config,
  Layout,
  Mode,
  Page,
  ProposalConflictPolicy,
  Run,
  SavedTaskDraft,
  Source,
  TaskRequest,
  Workspace,
  WorkspaceDraft,
} from './types'

export const baseEmptyTask: TaskRequest = {
  workspace: '',
  root: 0,
  prompt: '',
  agent: '',
  profile: '',
  environment: 'local',
  runtime: 'claude',
  provider: '',
  model: '',
  mode: 'read',
  previous: '',
  resume: false,
  inputs: [],
  required: [],
  sources: [],
  directApproved: false,
}

const validModes: Mode[] = ['read', 'isolated', 'direct']
export const taskIntents = [
  { id: 'ask', name: 'Perguntar' },
  { id: 'plan', name: 'Planejar' },
  { id: 'implement', name: 'Implementar' },
  { id: 'review', name: 'Revisar' },
  { id: 'flow', name: 'Executar fluxo' },
] as const
const validHandoffs = ['full', 'answer', 'resultAndChecks'] as const
const validConflictPolicies: ProposalConflictPolicy[] = ['fail', 'keepProposal', 'preferOriginal']

function normalizeSource(source: Source): Source {
  return {
    root: source.root,
    path: source.path,
    ...(source.remote ? { remote: source.remote } : {}),
    ...(source.remoteKey ? { remoteKey: source.remoteKey } : {}),
  }
}

export function harnessProfile(layout: Layout, root = layout.root, profile = layout.defaults.profile) {
  if (profile && (!/^harness-\d+-/.test(profile) || profile.startsWith(`harness-${root}-`))) return profile
  return layout.harnessBindings?.[root]?.profile || ''
}

export function baselineTask(workspace: string, layout: Layout): TaskRequest {
  const binding = layout.harnessBindings?.[layout.root]
  const configuredRuntime = layout.defaults.runtime || baseEmptyTask.runtime
  const runtime = (!layout.defaults.agent && binding?.runtime) || configuredRuntime
  return {
    ...baseEmptyTask,
    ...layout.defaults,
    profile: harnessProfile(layout),
    runtime,
    ...(runtime !== configuredRuntime ? { model: '', provider: '' } : {}),
    workspace,
    root: layout.root,
    environment: layout.environment,
    inputs: [],
    required: [],
    sources: [],
    previous: '',
    resume: false,
    prompt: '',
    directApproved: false,
    proposalFrom: undefined,
    proposalVersion: undefined,
    proposalConflict: undefined,
    reviewComments: undefined,
    excerpt: undefined,
  }
}

export function cloneTask(task: TaskRequest): TaskRequest {
  return {
    ...task,
    inputs: [...task.inputs],
    required: [...task.required],
    sources: task.sources.map(normalizeSource),
    ...(task.reviewComments ? { reviewComments: [...task.reviewComments] } : {}),
    ...(task.excerpt ? { excerpt: { ...task.excerpt } } : {}),
  }
}

export function hasTaskContent(task: TaskRequest): boolean {
  return Boolean(
    task.prompt.trim() ||
    task.githubUrl ||
    task.sources.length ||
    task.inputs.length ||
    task.previous ||
    task.proposalFrom ||
    task.excerpt ||
    task.required.length,
  )
}

export function hasTaskDraft(task: TaskRequest, layout: Layout): boolean {
  if (hasTaskContent(task)) return true
  const base = baselineTask(task.workspace, layout)
  return (
    task.agent !== base.agent ||
    task.profile !== base.profile ||
    task.runtime !== base.runtime ||
    task.provider !== base.provider ||
    task.model !== base.model ||
    task.mode !== base.mode ||
    (task.intent !== undefined && task.intent !== 'ask') ||
    task.root !== base.root ||
    task.environment !== base.environment ||
    (task.handoff || 'full') !== (base.handoff || 'full')
  )
}

export function visibleAuxiliary(layout: Layout, width: number) {
  const small = width <= 1000
  return {
    sidebar: layout.showSide && (!small || !layout.assistant || layout.auxiliary !== 'assistant'),
    assistant: layout.assistant && (!small || !layout.showSide || layout.auxiliary === 'assistant'),
  }
}

export function isComposerVisible(
  state: {
    page: Page
    layout: Layout
    runs: Run[]
    maximized?: 'editor' | 'sidebar' | 'assistant' | 'bottom'
    taskOpen: boolean
    assistantHistory: boolean
  },
  viewportWidth = typeof innerWidth === 'number' ? innerWidth : 1280,
): boolean {
  if (state.page === 'runs') return state.taskOpen
  if (state.page !== 'editor' && state.page !== 'review') return false
  const assistantVisible = visibleAuxiliary(state.layout, viewportWidth).assistant
  if (!assistantVisible || state.assistantHistory || (state.maximized && state.maximized !== 'assistant'))
    return false
  const hasSelectedRun =
    !!state.layout.selection && state.runs.some((run) => run.id === state.layout.selection)
  return !hasSelectedRun || state.taskOpen
}

/** Strict whitelist: never persist unsaved editor buffer excerpts or directApproved. */
export function toSavedTaskDraft(task: TaskRequest): SavedTaskDraft {
  return {
    ...(task.intent && { intent: task.intent }),
    ...(task.taskId ? { taskId: task.taskId } : {}),
    ...(task.proposalFrom ? { proposalFrom: task.proposalFrom } : {}),
    ...(task.proposalFrom && task.proposalVersion ? { proposalVersion: task.proposalVersion } : {}),
    ...(task.proposalFrom && task.proposalConflict ? { proposalConflict: task.proposalConflict } : {}),
    prompt: task.prompt,
    ...(task.githubUrl && { githubUrl: task.githubUrl }),
    agent: task.agent,
    profile: task.profile,
    runtime: task.runtime,
    provider: task.provider,
    model: task.model,
    mode: task.mode,
    environment: task.environment,
    root: task.root,
    previous: task.previous,
    resume: task.resume,
    handoff: task.handoff,
    inputs: [...task.inputs],
    required: [...task.required],
    sources: task.sources.map(normalizeSource),
  }
}

export function serializeWorkspaceDraft(params: {
  task: TaskRequest
  recoverableDraft?: TaskRequest
  replies: Record<string, string>
  layout: Layout
  taskOpen: boolean
}): WorkspaceDraft | null {
  const cleanReplies: Record<string, string> = {}
  for (const [id, text] of Object.entries(params.replies)) {
    if (typeof text === 'string' && text.trim().length > 0) cleanReplies[id] = text
  }
  const savedTask = hasTaskDraft(params.task, params.layout) ? toSavedTaskDraft(params.task) : null
  const savedRecoverable =
    params.recoverableDraft && hasTaskDraft(params.recoverableDraft, params.layout)
      ? toSavedTaskDraft(params.recoverableDraft)
      : null
  if (!savedTask && !savedRecoverable && Object.keys(cleanReplies).length === 0) return null
  return {
    version: 1,
    task: savedTask,
    recoverable: savedRecoverable,
    replies: cleanReplies,
    open: params.taskOpen && !!savedTask,
    updated: Date.now(),
  }
}

function sanitizeSavedTask(
  saved: SavedTaskDraft | null | undefined,
  workspace: Workspace,
  config: Config,
  layout: Layout,
): TaskRequest | undefined {
  if (!saved || typeof saved !== 'object') return undefined
  const base = baselineTask(workspace.id, layout)
  const agent =
    typeof saved.agent === 'string' && config.agents.some((a) => a.id === saved.agent) ? saved.agent : ''
  const profile =
    typeof saved.profile === 'string' && config.profiles.some((p) => p.id === saved.profile)
      ? saved.profile
      : ''
  const environment =
    typeof saved.environment === 'string' &&
    config.environments.some((e) => !e.disabled && e.id === saved.environment)
      ? saved.environment
      : base.environment
  const provider =
    typeof saved.provider === 'string' &&
    (!saved.provider || config.providers.some((p) => p.id === saved.provider))
      ? saved.provider
      : ''
  const root =
    typeof saved.root === 'number' &&
    Number.isInteger(saved.root) &&
    saved.root >= 0 &&
    saved.root < workspace.roots.length
      ? saved.root
      : base.root
  const mode = validModes.includes(saved.mode) ? saved.mode : base.mode
  const intent = taskIntents.find(({ id }) => id === saved.intent)?.id
  const handoff =
    saved.handoff && (validHandoffs as readonly string[]).includes(saved.handoff)
      ? saved.handoff
      : base.handoff
  const sources = Array.isArray(saved.sources)
    ? saved.sources
        .filter(
          (s): s is Source =>
            !!s &&
            typeof s === 'object' &&
            typeof s.path === 'string' &&
            s.path.trim().length > 0 &&
            typeof s.root === 'number' &&
            Number.isInteger(s.root) &&
            s.root >= 0 &&
            s.root < workspace.roots.length,
        )
        .map(normalizeSource)
    : []
  const inputs = Array.isArray(saved.inputs)
    ? saved.inputs.filter((id): id is string => typeof id === 'string' && id.length > 0)
    : []
  const required = Array.isArray(saved.required)
    ? saved.required.filter((id): id is string => typeof id === 'string' && id.length > 0)
    : []
  const proposalFrom =
    typeof saved.proposalFrom === 'string' && saved.proposalFrom ? saved.proposalFrom : undefined
  const proposalVersion =
    proposalFrom && typeof saved.proposalVersion === 'string' && saved.proposalVersion
      ? saved.proposalVersion
      : undefined
  const proposalConflict =
    proposalFrom && saved.proposalConflict && validConflictPolicies.includes(saved.proposalConflict)
      ? saved.proposalConflict
      : undefined

  return {
    ...base,
    ...(typeof saved.taskId === 'string' && saved.taskId ? { taskId: saved.taskId } : {}),
    ...(proposalFrom ? { proposalFrom } : {}),
    ...(proposalVersion ? { proposalVersion } : {}),
    ...(proposalConflict ? { proposalConflict } : {}),
    prompt: typeof saved.prompt === 'string' ? saved.prompt : '',
    ...(typeof saved.githubUrl === 'string' &&
      /^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/(issues|pull)\/[1-9]\d*$/.test(saved.githubUrl) && {
        githubUrl: saved.githubUrl,
      }),
    agent,
    profile,
    runtime: typeof saved.runtime === 'string' && saved.runtime ? saved.runtime : base.runtime,
    provider,
    model: typeof saved.model === 'string' ? saved.model : '',
    ...(intent && { intent }),
    mode: intent && intent !== 'implement' ? 'read' : mode,
    environment,
    root,
    previous: typeof saved.previous === 'string' ? saved.previous : '',
    resume: Boolean(saved.resume && typeof saved.previous === 'string' && saved.previous),
    handoff,
    inputs,
    required,
    sources,
    workspace: workspace.id,
    directApproved: false,
    excerpt: undefined,
  }
}

export function restoreWorkspaceDraft(
  raw: WorkspaceDraft | null | undefined,
  workspace: Workspace,
  config: Config,
  layout: Layout,
): {
  task: TaskRequest
  recoverableDraft?: TaskRequest
  replies: Record<string, string>
  taskOpen: boolean
} {
  const base = baselineTask(workspace.id, layout)
  if (!raw || typeof raw !== 'object' || raw.version !== 1) {
    return { task: base, recoverableDraft: undefined, replies: {}, taskOpen: false }
  }
  const restoredTask = sanitizeSavedTask(raw.task, workspace, config, layout)
  const restoredRecoverable = sanitizeSavedTask(raw.recoverable, workspace, config, layout)
  const task = restoredTask && hasTaskDraft(restoredTask, layout) ? restoredTask : base
  const recoverableDraft =
    restoredRecoverable && hasTaskDraft(restoredRecoverable, layout) ? restoredRecoverable : undefined
  const replies: Record<string, string> = {}
  if (raw.replies && typeof raw.replies === 'object') {
    for (const [id, value] of Object.entries(raw.replies)) {
      if (typeof value === 'string' && value.trim().length > 0) replies[id] = value
    }
  }
  const taskOpen = Boolean(raw.open && restoredTask && hasTaskDraft(restoredTask, layout))
  return { task, recoverableDraft, replies, taskOpen }
}

export function describeDraft(task: TaskRequest, layout: Layout, config?: Config): string[] {
  const items: string[] = []
  const prompt = task.prompt.trim().replace(/\s+/g, ' ')
  if (prompt) items.push(`Texto: "${prompt.length > 72 ? prompt.slice(0, 72) + '…' : prompt}"`)
  if (task.sources.length === 1) items.push(`1 anexo (${task.sources[0].path})`)
  else if (task.sources.length > 1) items.push(`${task.sources.length} anexos`)
  if (task.excerpt) items.push(`Trecho selecionado de ${task.excerpt.path} · L${task.excerpt.line}`)
  if (task.proposalFrom) items.push(`Continuação da proposta ${task.proposalFrom.slice(0, 8)}`)
  if (task.previous)
    items.push(task.resume ? 'Retomada de sessão vinculada' : 'Transferência de contexto vinculada')
  if (task.inputs.length === 1) items.push('1 resultado anterior anexado')
  else if (task.inputs.length > 1) items.push(`${task.inputs.length} resultados anteriores anexados`)
  if (task.required.length) items.push(`${task.required.length} capacidade(s) exigida(s)`)

  const base = baselineTask(task.workspace, layout)
  const selections: string[] = []
  if (task.agent !== base.agent) {
    const name = config?.agents.find((a) => a.id === task.agent)?.name || task.agent || 'Personalizado'
    selections.push(`Agente: ${name}`)
  }
  if (task.profile !== base.profile) {
    const name = config?.profiles.find((p) => p.id === task.profile)?.name || task.profile || 'Sem perfil'
    selections.push(`Perfil: ${name}`)
  }
  if (task.mode !== base.mode) {
    const labels: Record<Mode, string> = {
      read: 'Somente leitura',
      isolated: 'Cópia isolada',
      direct: 'Checkout atual',
    }
    selections.push(`Acesso: ${labels[task.mode]}`)
  }
  if (task.runtime !== base.runtime) selections.push(`Runtime: ${task.runtime}`)
  if (task.model !== base.model && task.model) selections.push(`Modelo: ${task.model}`)
  if (selections.length) items.push(`Seleções: ${selections.join(' · ')}`)
  return items
}
