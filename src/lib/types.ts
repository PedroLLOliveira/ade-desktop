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
export interface TaskRequest {
  webEvidence?: WebSelection
  webApproval?: string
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
  revision: number
  replayedFrom?: string | null
  id: string
  session: string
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
export interface Comment {
  version: string
  line: number
  text: string
  ts: number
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
export type Side = 'files' | 'search' | 'git' | 'debug'
export type Bottom = 'terminal' | 'events' | 'problems' | 'output'
export interface Layout {
  side: Side
  showSide: boolean
  sideWidth: number
  assistant: boolean
  assistantWidth: number
  bottom: Bottom
  showBottom: boolean
  bottomHeight: number
  tabs: Source[]
  active: string
  second: string
  split: boolean
  root: number
  environment: string
  fontSize: number
  wrap: boolean
  explorer: string[]
  selection: string
  flowChat?: string
  flowSelection?: { spec: string; batch?: string }
  defaults: Partial<TaskRequest>
}
export interface TestCase extends Named {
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
export interface Step {
  id: string
  name: string
  after: string[]
  condition: 'success' | 'failure' | 'always'
  approval: boolean
  attempts: number
  timeout?: number
  turns?: number
  requiredTools?: string[]
  acceptance?: string[]
  transfer?: Partial<Record<string, TransferKind[]>>
  verification?: { source: string; command: string }
  task: Partial<TaskRequest>
}
export interface Workflow extends Named {
  chatPrompt?: string
  version: 1 | 2 | 3
  steps: Step[]
  timeout: number
  maxCost: number | null
  maxConcurrentSteps?: number
  maxDelegationDepth?: number
}
export interface Restored {
  workspace: Workspace
  config: Config
  layout: Partial<Layout> | null
  lab: Lab | null
  flows: Workflow[] | null
}
export interface Diagnostic extends Source {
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
