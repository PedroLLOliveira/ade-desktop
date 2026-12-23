export interface Workspace {
  id: string
  name: string
  roots: string[]
  trusted: boolean
  trustEpoch: number
  updated: number
}
export interface Bootstrap {
  recent: Workspace[]
  active: string
  tools: Record<string, string | null>
  home: string
  os: string
  version: string
}
export interface Source {
  root: number
  path: string
  remote?: string
  remoteKey?: string
}
export interface Entry {
  dir: boolean
  name: string
  path: string
}
export interface SearchResult extends Source {
  line: number
  column: number
  text?: string
}
export interface TextFile extends Source {
  hash: string
  content: string
}
export interface Tab extends TextFile {
  id: string
  base: string
  external?: boolean
  remoteRoot?: string
  remoteError?: string
  remoteUnloaded?: boolean
  dirty: boolean
}
export interface Named {
  id: string
  name: string
}
export interface Profile extends Named {
  harnessRoot?: number
  instructions: string
  sources: Source[]
  checks: string[]
  required: string[]
}
export interface Agent extends Named {
  role: string
  runtime: string
  model: string
  provider: string
  prompt: string
  output: string
  tools: string[]
  sources: Source[]
  delegates: string[]
  timeout: number
  interactionTimeout: number
  turns: number
  maxTokens: number
  maxCost: number | null
}
export interface Provider extends Named {
  url: string
  credential: string
  models: string[]
  inputPrice: number | null
  outputPrice: number | null
}
export interface Environment extends Named {
  disabled?: boolean
  kind: 'local' | 'docker' | 'devcontainer' | 'ssh' | 'wsl' | 'extension'
  image: string
  target: string
  path: string
  network: boolean
  command: string[]
  helper?: string[]
}
export interface Adapter extends Named {
  disabled?: boolean
  kind: 'acp' | 'cli' | 'mcp' | 'lsp' | 'dap' | 'provider'
  command: string[]
  extensions: string[]
  options: Record<string, unknown> | null
}
export interface Policy {
  concurrency: number
  write: boolean
  commands: boolean
  requireSandbox: boolean
  offline: boolean
  retentionDays: number
  denyFlowTransfers?: boolean
}
export interface Config {
  version: 1
  agents: Agent[]
  profiles: Profile[]
  environments: Environment[]
  providers: Provider[]
  adapters: Adapter[]
  policy: Policy
}
export type Mode = 'read' | 'isolated' | 'direct'
export type TaskIntent = 'ask' | 'plan' | 'implement' | 'review' | 'flow'
export type ProposalConflictPolicy = 'fail' | 'keepProposal' | 'preferOriginal'
export interface ProposalConflict {
  path: string
  kind: string
  reason: string
  base: string | null
  original: string | null
  proposal: string | null
}
export interface ProposalCheck {
  runId: string
  taskId: string
  workspace: string
  root: number
  available: boolean
  expired: boolean
  reason: string | null
  version: string
  versionMismatch: boolean
  baseHead: string | null
  currentHead: string | null
  changes: ChangedFile[]
  conflicts: ProposalConflict[]
  autoMerged: string[]
  alreadyApplied: string[]
  dirtyConflicts: string[]
  dirtyOther: string[]
  requiresDecision: boolean
}
export interface EditorExcerpt {
  path: string
  text: string
  start: number
  line: number
  hash: string
}
export type WebItem = 'screenshot' | 'element' | 'console'
export interface WebSelection {
  run: string
  capture: string
  items: WebItem[]
}
export interface WebCapture {
  url: string
  status: number
  browser: string
  captured: number
  image: string | null
  element: string | null
  logs: string[] | null
}

export interface ReviewCommentReplyInput {
  id: string
  author: string
  authorKind: CommentAuthorKind
  text: string
  ts: number
}
export interface ReviewCommentInput {
  id: string
  runId: string
  path: string
  version: string
  scope: CommentScope
  side: CommentSide | null
  line: number | null
  endLine: number | null
  author: string
  authorKind: CommentAuthorKind
  snippet?: string | null
  text: string
  replies: ReviewCommentReplyInput[]
}
export interface TaskRequest {
  githubUrl?: string
  webEvidence?: WebSelection
  webApproval?: string
  intent?: TaskIntent
  taskId?: string
  proposalFrom?: string
  proposalVersion?: string
  proposalConflict?: ProposalConflictPolicy
  reviewComments?: string[]
  excerpt?: EditorExcerpt
  handoff?: 'full' | 'answer' | 'resultAndChecks'
  workspace: string
  root: number
  agent: string
  prompt: string
  profile: string
  runtime: string
  provider: string
  model: string
  mode: Mode
  environment: string
  previous: string
  resume: boolean
  inputs: string[]
  required: string[]
  sources: Source[]
  directApproved: boolean
}
export interface Composed {
  webReview?: string
  webImageHash?: string
  reviewedTransfer?: boolean
  request: TaskRequest
  agent: Agent
  environment: Environment
  profile: Profile | null
  provider: Provider | null
  adapter: Adapter | null
  tools: string[]
  documents: { hash: string; revision: string | null; source: Source; text: string }[]
  composed: string
  capabilities: Record<string, boolean | null>
  blocked: string[]
  nativeId: string | null
  reviewComments?: ReviewCommentInput[]
}
export type Status =
  | 'queued'
  | 'running'
  | 'waiting'
  | 'delegating'
  | 'cancelling'
  | 'cancelled'
  | 'completed'
  | 'blocked'
  | 'interrupted'
  | 'failed'
export interface Run {
  githubUrl?: string
  revision: number
  replayedFrom?: string | null
  id: string
  session: string
  taskId?: string | null
  workspace: string
  root: number
  prompt: string
  agent: string
  runtime: string
  model: string
  environment: string
  profile: string
  mode: Mode
  status: Status
  created: number
  started: number | null
  finished: number | null
  attempt: number
  parent: string | null
  previous: string | null
  proposalFrom?: string | null
  nativeId: string | null
  base: string | null
  error: string | null
  exitCode: number | null
  tokens: number | null
  cost: number | null
  toolCalls: number
  pid: number | null
  flow: string | null
  step: string | null
  summary: string
  fingerprint: string | null
  deliveryManaged?: boolean
  deliveryVersion?: string
}
export interface RunEvent {
  seq: number
  ts: number
  kind: string
  data: Record<string, unknown>
}
export interface Details {
  run: Run
  input: Composed | null
  result: string
  events: RunEvent[]
  directory: string
  artifacts: string[]
  permissionLocal: boolean
}
export interface ChangedFile {
  path: string
  kind: 'added' | 'modified' | 'deleted'
  before: string | null
  after: string | null
}
export interface HunkLine {
  kind: '+' | '-' | ' '
  old: number | null
  new: number | null
  text: string
}
export interface Hunk {
  id: number
  start: number
  lines: HunkLine[]
}
export type CommentScope = 'file' | 'line' | 'range'
export type CommentSide = 'old' | 'new'
export type CommentAuthorKind = 'user' | 'agent' | 'system'
export type CommentDelivery = 'pending' | 'sent'
export type CommentResolution = 'open' | 'resolved'
export type CommentStatus = 'pending' | 'sent' | 'resolved'
export interface CommentReply {
  id: string
  author: string
  authorKind: CommentAuthorKind
  text: string
  ts: number
}
export interface Comment {
  id: string
  runId?: string
  path?: string
  version: string
  scope: CommentScope
  side: CommentSide | null
  line: number | null
  endLine: number | null
  author: string
  authorKind: CommentAuthorKind
  text: string
  snippet?: string | null
  delivery: CommentDelivery
  sentAt?: number | null
  sentRunId?: string | null
  resolution: CommentResolution
  resolvedAt?: number | null
  resolvedBy?: string | null
  status: CommentStatus
  ts: number
  updatedAt?: number | null
  legacy?: boolean
  visibility?: 'batch' | 'private' | null
  outdated?: boolean
  currentVersion?: string | null
  inFlightRunId?: string | null
  replies: CommentReply[]
}
export interface FileDiff {
  path: string
  version: string
  before: string | null
  after: string | null
  hunks: Hunk[]
  comments: Comment[]
}
export interface Review {
  token: string
  merged: string
  conflict: boolean
  delete: boolean
  current: string | null
  base: string | null
  proposed: string
  hash: string | null
  bufferOnly: boolean
}
export interface CheckResult {
  browser?: {
    capture: Omit<WebCapture, 'captured' | 'status'> & { status: number | null; error?: string }
    plan: BrowserPlan
    captured: number
  } | null
  delivery?: {
    attempt: string
    base: string | null
    version: string | null
    state: 'passed' | 'failed' | 'cancelled'
    evidence: string[]
  }
  uncertain?: boolean
  web?: {
    url: string
    status: number | null
    root: number
    attempt: string
    base: string | null
    folder: string
    outcome: 'passed' | 'failed'
    capture?: string
  }
  code: number
  command: string
  duration: number
  stdout: string
  stderr: string
  operation: string
  started: number
}
export interface Git {
  git: boolean
  branch?: string
  head?: string
  files: { index: string; working: string; path: string }[]
  history?: string[]
  tree?: string
}
export type Page = 'editor' | 'agents' | 'runs' | 'review' | 'lab' | 'flows' | 'settings'
export type WorkbenchPanel = 'editor' | 'sidebar' | 'assistant' | 'bottom'
export type Side = 'files' | 'search' | 'git' | 'debug'
export type Bottom = 'terminal' | 'events' | 'problems' | 'output'
export type TaskSection = 'conversation' | 'plan' | 'execution' | 'changes' | 'checks' | 'history'
export interface SessionItem {
  run: Run
  taskId: string
  title: string
  pinned: boolean
  archived: boolean
  total: number
  active: boolean
  hasFlow?: boolean
  hasIsolated?: boolean
  waitingApprovals?: number
  cost?: number | null
  durationMs?: number | null
}
export interface TaskAgentSummary {
  agent: string
  runtime: string
  model: string
  runs: number
}
export interface TaskFlowStep {
  id: string
  name: string
  after: string[]
  approval: boolean
  state: string
  approved: boolean
  run: string | null
  runs: string[]
  error: string | null
  cost: number
}
export interface TaskFlowSummary {
  id: string
  specId: string
  name: string
  status: string
  started: number
  finished: number | null
  cost: number
  previous: string | null
  taskId: string | null
  sourceRun: string | null
  error: string | null
  steps: TaskFlowStep[]
}
export interface TaskPlan {
  runId: string
  ts: number
  steps: unknown[]
}
export interface TaskFileChange extends ChangedFile {
  runId: string
}
export interface TaskCheckItem extends CheckResult {
  runId: string
}
export interface TaskChecksSummary {
  total: number
  passed: number
  failed: number
  uncertain: number
}
export interface TaskApprovalItem {
  id: string
  runId: string | null
  agent: string
  kind: string
  title: string
  state: string
  reason?: string | null
  ts: number
  resolvedTs?: number | null
  flowId?: string | null
  stepId?: string | null
}
export interface TaskCommentItem extends Comment {
  runId: string
  path: string
}
export interface TaskMetrics {
  durationMs: number | null
  startedRuns: number
  tokens: number | null
  cost: number | null
  costKnownRuns: number
  toolCalls: number
  attempts: number
  pendingApprovals: number
}
export interface TaskContext {
  taskId: string
  workspace: string
  title: string
  objective: string
  pinned: boolean
  archived: boolean
  status: string
  activeRunId: string | null
  latestFlowId: string | null
  latestIsolatedRunId: string | null
  sessions: string[]
  agents: TaskAgentSummary[]
  plan: TaskPlan | null
  flows: TaskFlowSummary[]
  runs: Run[]
  files: TaskFileChange[]
  fileCounts: Record<string, number>
  checks: TaskCheckItem[]
  checksSummary: TaskChecksSummary
  approvals: TaskApprovalItem[]
  comments: TaskCommentItem[]
  metrics: TaskMetrics
}
export interface FlowNodeState {
  state: string
  runs: string[]
  run?: string
  error?: string
  fingerprint?: string
  approvalId?: string
  reserved?: number
}
export interface FlowBatch {
  id: string
  workspace: string
  spec: Workflow
  status: string
  started: number
  finished?: number | null
  nodes: Record<string, FlowNodeState>
  error?: string
  cost: number
  previous?: string | null
  taskId?: string | null
  sourceRun?: string | null
  cancelRequested?: boolean
  trigger?: {
    id: string
    source: string
    event: string
    received: number
    specHash: string
    commits: Record<string, string | null>
  }
}
export interface TaskNavEntry {
  page: Page
  taskId?: string
  runId?: string
  flowId?: string
  section?: TaskSection
  label?: string
  editorTab?: string
  editorPane?: 'active' | 'second'
  settingsTab?: string
  settingsTarget?: string
  taskOpen?: boolean
}
export interface EditorPosition {
  anchor: number
  head: number
  top: number
  left: number
}
export interface HarnessBinding {
  profile: string
  runtime: string
  environment: string
}

export interface Layout {
  side: Side
  harnessBindings?: Record<number, HarnessBinding>
  showSide: boolean
  sideWidth: number
  assistant: boolean
  assistantWidth: number
  bottom: Bottom
  showBottom: boolean
  bottomHeight: number
  tabs: Source[]
  recentFiles?: Source[]
  active: string
  second: string
  split: boolean
  root: number
  environment: string
  fontSize: number
  density?: 'compact' | 'comfortable'
  auxiliary?: 'sidebar' | 'assistant'
  reviewOpen?: boolean
  page?: Page
  settingsTab?: string
  navBack?: TaskNavEntry[]
  navForward?: TaskNavEntry[]
  editorPositions?: Record<string, EditorPosition>
  focused?: 'active' | 'second'
  zoom?: number
  shortcuts?: Record<string, string>
  wrap: boolean
  explorer: string[]
  selection: string
  flowSelection?: { spec: string; batch?: string }
  activeTask?: string
  taskSelections?: Record<string, string>
  taskSections?: Record<string, TaskSection>
  activeFlow?: string
  orbitaStep?: number
  defaults: Partial<TaskRequest>
}
export interface TestCase extends Named {
  origin?: { traceId: string; spanId: string }
  input: string
  expected: string
}
export interface PromptVersion {
  id: string
  prompt: string
  ts: number
}
export interface Evaluation {
  id: string
  ts: number
  version: string
  agent: string
  caseId: string
  run: string
  passed: boolean | null
  reason: string
  judge?: string
  caseName?: string
  comparison?: string
  criterion?: string
  metrics?: Pick<
    Run,
    'agent' | 'runtime' | 'model' | 'started' | 'finished' | 'tokens' | 'cost' | 'toolCalls'
  >
}
export interface Lab {
  versions: PromptVersion[]
  cases: TestCase[]
  evaluations: Evaluation[]
}
export type TransferKind =
  'objective' | 'acceptance' | 'decisions' | 'base' | 'documents' | 'answer' | 'patch' | 'checks'
export interface TransferItem {
  step: string
  run: string | null
  kind: TransferKind
  version: string | null
  reference: string | null
  revision: string | null
  availability: 'available' | 'notProduced' | 'removed'
  redacted: boolean
  truncated: boolean
}
export interface BrowserPlan {
  folder: string
  path: string
  steps: (
    | { action: 'click'; selector: string }
    | { action: 'fill' | 'assertText'; selector: string; value: string }
  )[]
  screenshot: boolean
}
export interface Step {
  id: string
  name: string
  after: string[]
  condition: 'success' | 'failure' | 'always'
  approval: boolean
  attempts: number
  timeout?: number
  requiredTools?: string[]
  acceptance?: string[]
  transfer?: Partial<Record<string, TransferKind[]>>
  verification?: { source: string; command: string; browser?: BrowserPlan }
  task: Partial<TaskRequest>
}
export interface Workflow extends Named {
  version: 1 | 2 | 3
  steps: Step[]
  timeout: number
  maxCost: number | null
  maxConcurrentSteps?: number
  maxDelegationDepth?: number
}
export interface SavedTaskDraft {
  githubUrl?: string
  intent?: TaskIntent
  taskId?: string
  proposalFrom?: string
  proposalVersion?: string
  proposalConflict?: ProposalConflictPolicy
  prompt: string
  agent: string
  profile: string
  runtime: string
  provider: string
  model: string
  mode: Mode
  environment: string
  root: number
  previous: string
  resume: boolean
  handoff?: 'full' | 'answer' | 'resultAndChecks'
  inputs: string[]
  required: string[]
  sources: Source[]
}
export interface WorkspaceDraft {
  version: 1
  task: SavedTaskDraft | null
  recoverable: SavedTaskDraft | null
  replies: Record<string, string>
  open?: boolean
  updated: number
}
export interface Restored {
  workspace: Workspace
  config: Config
  layout: Partial<Layout> | null
  lab: Lab | null
  flows: Workflow[] | null
  draft?: WorkspaceDraft | null
  harnessBindings?: Record<number, HarnessBinding>
}
export interface Diagnostic extends Source {
  server: string
  environment: string
  line: number
  column: number
  message: string
  severity: number
}
export interface TerminalSession {
  id: string
  root: number
  environment: string
}
