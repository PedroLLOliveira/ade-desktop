import { composingText } from '../lib/shortcuts'
import { useEffect, useId, useMemo, useRef, useState } from 'react'
import {
  ArrowUp,
  BookOpen,
  Bot,
  Check,
  ChevronDown,
  FileCode2,
  FileSearch,
  FolderTree,
  Github,
  Info,
  Layers3,
  LockKeyhole,
  Paperclip,
  Plus,
  RotateCcw,
  Settings2,
  SlidersHorizontal,
  Sparkles,
  TriangleAlert,
  X,
} from 'lucide-react'
import { call, describe } from '../lib/bridge'
import { describeDraft, taskIntents } from '../lib/drafts'
import {
  activeRun,
  basename,
  checkProposal,
  clearTaskError,
  dismissRecoverableDraft,
  fail,
  get,
  keyOf,
  layout,
  navigate,
  persistDraft,
  recoverDraft,
  requestText,
  runtimeOptions,
  setEnvironment,
  setRoot,
  setTask,
  settings,
  short,
  startTask,
  trust,
  useApp,
  tabHeaderSelector,
} from '../lib/store'
import type {
  Composed,
  ProposalCheck,
  ProposalConflictPolicy,
  Source,
  TaskIntent,
  TaskRequest,
} from '../lib/types'
import { FlowLaunch } from './FlowLaunch'
import { FlowOrchestration } from './FlowOrchestration'
import { GitHubImport } from './GitHubImport'
import { ProjectTrust } from './ProjectTrust'
import { ProposalDecisionDialog } from './ProposalDialog'
import { Button, CheckList, Chip, Dialog, ErrorRecoveryCard, Field, IconButton, Select } from './common'
import { SavedEvidence } from './WebEvidence'

export const capabilities = [
  { id: 'cancel', name: 'Cancelar' },
  { id: 'redirect', name: 'Redirecionar' },
  { id: 'history', name: 'Histórico' },
  { id: 'events', name: 'Eventos do executor' },
  { id: 'attachments', name: 'Documentos de texto' },
  { id: 'structuredOutput', name: 'Saída com esquema' },
  { id: 'interaction', name: 'Interação durante a execução' },
  { id: 'model', name: 'Escolher modelo' },
  { id: 'provider', name: 'Provedor' },
  { id: 'tools', name: 'Ferramentas' },
  { id: 'files', name: 'Arquivos' },
  { id: 'usage', name: 'Uso' },
  { id: 'approval', name: 'Aprovações' },
  { id: 'subagents', name: 'Subagentes' },
  { id: 'delegation', name: 'Delegação gerenciada pela ADE' },
  { id: 'resume', name: 'Retomar' },
  { id: 'sandbox', name: 'Isolamento' },
  { id: 'offline', name: 'Sem rede' },
  { id: 'write', name: 'Escrita' },
  { id: 'command', name: 'Comandos' },
]
export const handoffOptions = [
  { id: 'full', name: 'Objetivo, resposta, patch e verificações' },
  { id: 'answer', name: 'Somente resposta' },
  { id: 'resultAndChecks', name: 'Resposta e verificações' },
]
export const modes = [
  { id: 'read', name: 'Somente leitura' },
  { id: 'isolated', name: 'Cópia isolada' },
  { id: 'direct', name: 'Checkout atual' },
]

export function ContextPreview({ input, compact = false }: { input: Composed; compact?: boolean }) {
  const environments = useApp((s) => s.config?.environments)
  const technical = (
    <>
      <h3>Ferramentas disponíveis</h3>
      <div className="row wrap">
        {input.tools.map((t) => (
          <Chip key={t}>{t}</Chip>
        ))}
        {!input.tools.length && <small>Sem ferramentas gerenciadas pela ADE</small>}
      </div>
      <h3>Capacidades</h3>
      <div className="capability-grid">
        {capabilities.map((c) => {
          const allowed = input.capabilities[c.id]
          return (
            <span
              key={c.id}
              title={allowed === true ? 'Disponível' : allowed === false ? 'Indisponível' : 'A confirmar'}
            >
              {allowed === true ? (
                <Check className="positive" size={14} />
              ) : allowed === false ? (
                <X size={14} />
              ) : (
                <Info size={14} className="warning" />
              )}
              {c.name}
            </span>
          )
        })}
      </div>
    </>
  )
  return (
    <div className="stack context-preview">
      {input.blocked.map((b) => (
        <div className="notice" key={b}>
          <TriangleAlert size={15} />
          {b}
        </div>
      ))}
      {compact ? (
        <details>
          <summary>Ferramentas e capacidades</summary>
          <div className="stack">{technical}</div>
        </details>
      ) : (
        technical
      )}
      {!!input.documents.length && (
        <>
          <h3>Documentos</h3>
          {input.documents.map((d) => (
            <div className="row" key={keyOf(d.source)}>
              <FileCode2 size={15} />
              <strong>
                {d.source.remote
                  ? 'Remoto · ' +
                    (environments?.find((env) => env.id === d.source.remote)?.name ?? d.source.remote)
                  : 'Local · raiz ' + (d.source.root + 1)}
              </strong>
              <span>{d.source.path}</span>
              <code title={d.hash}>SHA {short(d.hash)}</code>
              {d.revision && <code title={d.revision}>Git {short(d.revision)}</code>}
            </div>
          ))}
        </>
      )}
      {input.request.webEvidence && (
        <section>
          <h3>Evidência web · tentativa {short(input.request.webEvidence.run)}</h3>
          <p>
            {[
              input.agent.name,
              input.agent.runtime,
              input.agent.model,
              input.provider?.url,
              input.environment.name,
            ]
              .filter(Boolean)
              .join(' · ')}
          </p>
          <SavedEvidence workspace={input.request.workspace} selection={input.request.webEvidence} />
        </section>
      )}
      <h3>Contexto composto</h3>
      <pre className="text-preview">{input.composed}</pre>
    </div>
  )
}

export function Attachments({
  sources,
  onChange,
}: {
  sources: Source[]
  onChange: (sources: Source[]) => void
}) {
  const tabs = useApp(useMemo(tabHeaderSelector, []))
  const root = useApp((s) => s.layout.root)
  const [options, expand] = useState(false)
  const optionsId = useId()
  const attachments = useRef<HTMLDivElement>(null)
  const close = () => {
    expand(false)
    attachments.current?.querySelector<HTMLButtonElement>('button[aria-expanded]')?.focus()
  }
  const add = (file: Source) => {
    if (!sources.some((s) => keyOf(s) === keyOf(file)))
      onChange([
        ...sources,
        { root: file.root, path: file.path, remote: file.remote, remoteKey: file.remoteKey },
      ])
    close()
  }
  const byPath = async () => {
    close()
    const path = await requestText('Anexar documento', 'Caminho relativo à raiz ativa')
    if (path?.trim()) add({ root, path })
  }
  return (
    <div
      className="attachments"
      ref={attachments}
      onKeyDown={(event) => {
        if (options && event.key === 'Escape') {
          event.stopPropagation()
          close()
        }
      }}
    >
      {sources.map((file) => {
        const isDirty = tabs.some((t) => t.id === keyOf(file) && t.dirty)
        return (
          <Chip
            key={keyOf(file)}
            title={
              isDirty
                ? 'Versão salva no disco (alterações não salvas no editor permanecem privadas)'
                : file.path
            }
            removeLabel={`Remover anexo ${file.path}`}
            onRemove={() => onChange(sources.filter((f) => f !== file))}
          >
            {file.remote ? file.remote + ' · ' : ''}
            {basename(file.path)}
          </Chip>
        )
      })}
      <Button
        className="flat small"
        icon={Paperclip}
        title="Anexar"
        aria-expanded={options}
        aria-controls={options ? optionsId : undefined}
        onClick={() => expand(!options)}
      >
        <span className="sr-only">Anexar</span>
      </Button>
      {options && (
        <div className="sheet-options" id={optionsId} role="group" aria-label="Opções de anexo">
          <small>Versão salva no disco</small>
          {tabs
            .filter((t) => !t.remote || (t.remoteKey && !t.remoteUnloaded && !t.remoteError))
            .map((t) => (
              <button key={t.id} onClick={() => add(t)}>
                {t.remote ? 'Remoto · ' + t.remote + ' · ' : 'Local · '}
                {t.path}
                {t.dirty ? ' •' : ''}
              </button>
            ))}
          <button onClick={() => void byPath().catch(fail)}>
            <Plus size={13} />
            Outro arquivo…
          </button>
        </div>
      )}
    </div>
  )
}
export function Composer({ compact = false }: { compact?: boolean }) {
  const runs = useApp((s) => s.runs)
  const hasSavedFlows = useApp((s) => s.flows.length > 0)
  const config = useApp((s) => s.config!)
  const workspace = useApp((s) => s.workspace!)
  const task = useApp((s) => s.task)
  const recoverableDraft = useApp((s) => s.recoverableDraft)
  const taskError = useApp((s) => s.taskError)
  const currentLayout = useApp((s) => s.layout)
  const activePage = useApp((s) => s.page)
  const isVisibleComposer = compact ? ['editor', 'review'].includes(activePage) : activePage === 'runs'
  const focus = useApp((s) => s.taskFocus)
  const input = useRef<HTMLTextAreaElement>(null)
  useEffect(() => {
    if (
      !focus ||
      !get().taskOpen ||
      (compact ? !['editor', 'review'].includes(get().page) : get().page !== 'runs')
    )
      return
    input.current?.focus()
  }, [focus, compact])
  const [more, toggle] = useState(false)
  const advancedRef = useRef<HTMLDivElement>(null)
  const flowAction = useRef<HTMLDivElement>(null)
  const [previewOpen, openPreview] = useState(false)
  const [previewError, setPreviewError] = useState('')
  const [githubOpen, showGitHub] = useState(false)
  const [orchestrating, setOrchestrating] = useState(false)
  const draftIntent = task.intent ?? (task.excerpt || task.mode !== 'read' ? 'implement' : 'ask')
  const intent = draftIntent === 'flow' && (!hasSavedFlows || task.githubUrl) ? 'ask' : draftIntent
  const flow = intent === 'flow'
  const access = intent === 'implement' ? task.mode : 'read'
  const taskRequest = { ...task, intent, mode: access, directApproved: false }
  const protectedAccess = access === 'direct' ? { mode: 'isolated' as const } : {}
  const changeIntent = (id: string) =>
    setTask({
      intent: id as TaskIntent,
      mode: id === 'implement' ? 'isolated' : 'read',
      directApproved: false,
      resume: false,
    })
  const [busy, working] = useState(false)
  const [preview, show] = useState<Composed>()
  const [proposalPrompt, setProposalPrompt] = useState<ProposalCheck>()
  const [confirmedProposal, setConfirmedProposal] = useState<{
    id: string
    version: string
    policy: ProposalConflictPolicy
  }>()
  const proposalSource = task.proposalFrom ? runs.find((r) => r.id === task.proposalFrom) : undefined
  const wrongProposalRoot = !!proposalSource && proposalSource.root !== task.root
  const runtimes = runtimeOptions(config)
  const selected = config.agents.find((a) => a.id === task.agent)
  const runtime = task.runtime || selected?.runtime || 'claude'
  const native = runtime === 'builtin'
  const remote = config.environments.find(
    (e) => e.id === task.environment && !['local', 'docker'].includes(e.kind),
  )
  const provider = config.providers.find((p) => p.id === task.provider)
  const modelEnabled = !config.adapters.some((a) => a.id === runtime && a.kind === 'cli')
  const modelOptions = [...new Set([...(provider?.models ?? []), task.model])]
    .filter(Boolean)
    .map((id) => ({ id, name: id }))
  const changeModel = (model: string) => setTask({ ...protectedAccess, model, resume: false })
  const enterModel = async () => {
    const model = await requestText('Modelo personalizado', 'ID do modelo', task.model)
    if (model?.trim()) changeModel(model.trim())
  }
  const handleAgent = (id: string) => {
    const a = config.agents.find((i) => i.id === id)
    setTask({
      ...protectedAccess,
      agent: id,
      runtime: a?.runtime || 'claude',
      provider: a?.provider || '',
      model: a?.model || '',
      resume: false,
    })
  }
  const closePreview = () => {
    openPreview(false)
    show(undefined)
  }
  const run = async (simulate = false, fromPreview = false) => {
    if (!task.prompt.trim() || busy || flow) return
    simulate ||= !fromPreview && (!workspace.trusted || access === 'direct')
    if (simulate) {
      openPreview(true)
      show(undefined)
      setPreviewError('')
    }
    working(true)
    try {
      if (simulate || (task.webEvidence && !preview?.webReview)) {
        if (task.webEvidence && !(await trust())) return
        show(
          await call<Composed>('compose', {
            ...taskRequest,
            directApproved: !!task.webEvidence && access === 'direct',
            directTrustEpoch: get().workspace?.trustEpoch,
            webApproval: undefined,
          }),
        )
        openPreview(true)
      } else {
        let taskToRun = { ...taskRequest, webApproval: preview?.webReview }
        if (task.proposalFrom) {
          if (wrongProposalRoot) throw Error('A proposta selecionada pertence a outra raiz do projeto.')
          if (access === 'direct')
            throw Error('Continuar a partir da proposta exige cópia isolada ou somente leitura.')
          const check = await checkProposal(
            { id: task.proposalFrom, root: proposalSource?.root ?? task.root },
            { root: task.root, mode: access, version: task.proposalVersion },
          )
          const currentPolicy = task.proposalConflict || 'fail'
          const alreadyConfirmed =
            confirmedProposal?.id === task.proposalFrom &&
            confirmedProposal.version === check.version &&
            confirmedProposal.policy === currentPolicy
          if (check.requiresDecision && !alreadyConfirmed) {
            closePreview()
            setProposalPrompt(check)
            return
          }
          if (!task.proposalVersion && check.version) {
            taskToRun = { ...taskToRun, proposalVersion: check.version, proposalConflict: currentPolicy }
            setTask({ proposalVersion: check.version, proposalConflict: currentPolicy })
          }
        }
        closePreview()
        await startTask(taskToRun, { fromComposer: true })
        setConfirmedProposal(undefined)
      }
    } catch (e) {
      if (simulate) setPreviewError(describe(e))
      else fail(e)
    } finally {
      working(false)
    }
  }
  return (
    <div className={'composer ' + (compact ? 'compact' : '')}>
      {githubOpen && (
        <GitHubImport
          key={task.workspace + ':' + task.root}
          workspace={task.workspace}
          root={task.root}
          folder={workspace.roots[task.root]}
          onClose={() => showGitHub(false)}
          onImport={(githubUrl, text) => {
            const prompt = [get().task.prompt.trimEnd(), text].filter(Boolean).join('\n\n')
            if (new TextEncoder().encode(prompt).length > 256 * 1024)
              throw Error('O rascunho com a importação excede 256 KiB.')
            setTask({ githubUrl, prompt })
            showGitHub(false)
          }}
        />
      )}
      {recoverableDraft && (
        <div className="notice draft-banner" role="status">
          <RotateCcw size={15} />
          <div className="grow">
            <b>Rascunho anterior disponível</b>
            <small>
              {describeDraft(recoverableDraft, currentLayout, config).join(' · ') || 'Seleções salvas'}
            </small>
            <div className="row wrap">
              <Button className="small" icon={RotateCcw} onClick={recoverDraft}>
                Recuperar rascunho
              </Button>
            </div>
          </div>
          <IconButton
            icon={X}
            size={14}
            title="Dispensar rascunho anterior"
            onClick={dismissRecoverableDraft}
          />
        </div>
      )}
      {taskError && (
        <ErrorRecoveryCard
          className="composer-error"
          error={taskError}
          runtime={runtime}
          agent={selected?.name}
          preservedNote="Seu rascunho foi preservado."
          autoFocus={isVisibleComposer}
          onRetry={() => void run()}
          onSwitchAgent={() => {
            toggle(true)
            window.requestAnimationFrame(() => {
              advancedRef.current
                ?.querySelector<HTMLSelectElement>(
                  'select[aria-label="Agente"], select[aria-label="Runtime"]',
                )
                ?.focus()
            })
          }}
          onInspectContext={() => void run(true)}
          onDismiss={clearTaskError}
        />
      )}
      {compact && !task.previous && (
        <h2 className="agent-intro">{task.excerpt ? 'Trecho do editor' : 'Nova tarefa'}</h2>
      )}
      {!flow && task.proposalFrom && (
        <div className="handoff">
          <Layers3 size={16} />
          <div>
            <b>Continuar da proposta isolada</b>
            <small>
              Proposta {short(task.proposalFrom)}
              {task.proposalVersion ? ' · v' + short(task.proposalVersion) : ''}
              {task.proposalConflict === 'keepProposal'
                ? ' · manter proposta em conflitos'
                : task.proposalConflict === 'preferOriginal'
                  ? ' · manter original em conflitos'
                  : ''}
            </small>
          </div>
          <IconButton
            title="Remover proposta isolada"
            icon={X}
            onClick={() => {
              setConfirmedProposal(undefined)
              setTask({
                proposalFrom: undefined,
                proposalVersion: undefined,
                proposalConflict: undefined,
              })
            }}
          />
        </div>
      )}
      {!flow && task.proposalFrom && (wrongProposalRoot || task.mode === 'direct') && (
        <p className="warning">
          {wrongProposalRoot
            ? 'A proposta selecionada pertence a outra raiz do projeto.'
            : 'Continuar a partir da proposta exige cópia isolada ou somente leitura.'}
        </p>
      )}
      {task.previous && (
        <div className="handoff">
          <Layers3 size={16} />
          <div>
            <b>{task.resume ? 'Retomar sessão' : 'Transferir contexto'}</b>
            <small>
              Execução {short(task.previous)} · {task.resume ? 'histórico nativo' : 'contexto selecionado'}
            </small>
          </div>
          <IconButton
            title="Remover histórico"
            icon={X}
            onClick={() => setTask({ previous: '', resume: false })}
          />
        </div>
      )}
      {!flow && !task.resume && (task.previous || task.inputs.length > 0) && (
        <Field
          label="Compartilhar das execuções anteriores"
          hint="Confira a composição em Ver contexto. A resposta do agente pode conter trechos de código."
        >
          <Select
            label="Dados transferidos"
            value={task.handoff || 'full'}
            options={handoffOptions}
            onChange={(handoff) => setTask({ handoff: handoff as TaskRequest['handoff'] })}
          />
        </Field>
      )}
      {!!task.inputs.length && (
        <div className="row wrap">
          {task.inputs.map((id) => (
            <Chip
              key={id}
              removeLabel={`Remover resultado da execução ${short(id)}`}
              onRemove={() => setTask({ inputs: task.inputs.filter((i) => i !== id) })}
            >
              Execução {short(id)}
            </Chip>
          ))}
        </div>
      )}
      <div className="task-input">
        {task.excerpt && (
          <div className="excerpt">
            <div className="row">
              <FileCode2 size={14} />
              <b title={task.excerpt.path}>
                {basename(task.excerpt.path)} · L{task.excerpt.line}
              </b>
              <div className="grow" />
              <IconButton icon={X} title="Remover trecho" onClick={() => setTask({ excerpt: undefined })} />
            </div>
            <pre className="scroll">{task.excerpt.text}</pre>
          </div>
        )}
        <div className="composer-editor">
          <textarea
            ref={input}
            aria-label="Tarefa"
            placeholder={
              task.excerpt ? 'Como o trecho deve mudar?' : 'Descreva uma tarefa ou faça uma pergunta…'
            }
            rows={3}
            value={task.prompt}
            onChange={(e) => setTask({ prompt: e.target.value })}
            onBlur={() => void persistDraft().catch(fail)}
            onKeyDown={(e) => {
              if (!composingText(e.nativeEvent) && e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
                e.preventDefault()
                if (flow) flowAction.current?.querySelector('button')?.click()
                else void run()
              }
            }}
          />
          {task.githubUrl && (
            <Chip
              removeLabel="Remover vínculo com o GitHub"
              onRemove={() => setTask({ githubUrl: undefined })}
            >
              {task.githubUrl.slice('https://github.com/'.length)}
            </Chip>
          )}
          {task.webEvidence && (
            <Chip onRemove={() => setTask({ webEvidence: undefined, webApproval: undefined })}>
              Evidência web · {short(task.webEvidence.run)}
            </Chip>
          )}
          <div className="row wrap composer-actions">
            <Attachments sources={task.sources} onChange={(sources) => setTask({ sources })} />
            {!flow && !task.githubUrl && (
              <Button
                className="flat small"
                title="Importar do GitHub"
                icon={Github}
                onClick={() => showGitHub(true)}
              >
                <span className="sr-only">Importar do GitHub</span>
              </Button>
            )}
            <div className="row composer-selectors">
              <Select
                label="Modo da tarefa"
                title=""
                value={intent}
                options={taskIntents.filter(
                  ({ id }) => id !== 'flow' || (hasSavedFlows && !task.githubUrl),
                )}
                disabled={!!task.excerpt}
                onChange={changeIntent}
              />
              {!flow && modelEnabled && (
                <Select
                  label="Modelo"
                  title={task.model || 'Modelo padrão'}
                  value={task.model}
                  options={modelOptions}
                  empty="Padrão"
                  onChange={changeModel}
                />
              )}
            </div>
            {flow ? (
              <div ref={flowAction} className="composer-flow-action">
                <FlowLaunch
                  primary
                  instruction={task.prompt}
                  sources={task.sources}
                  taskId={task.taskId}
                  sourceRun={task.previous || undefined}
                  runs={runs.filter((run) => run.id === task.previous || task.inputs.includes(run.id))}
                />
              </div>
            ) : (
              <div className="row wrap composer-submit">
                {hasSavedFlows &&
                  !task.excerpt &&
                  !task.previous &&
                  !task.githubUrl &&
                  !task.sources.length &&
                  !task.inputs.length &&
                  !task.proposalFrom &&
                  !!task.prompt.trim() && (
                    <Button
                      className="flat small"
                      icon={Sparkles}
                      title="Orquestrar tarefa"
                      disabled={busy}
                      onClick={() => setOrchestrating(true)}
                    >
                      <span className="sr-only">Orquestrar tarefa</span>
                    </Button>
                  )}
                {!!task.prompt.trim() && (
                  <Button
                    className="flat small"
                    icon={FileSearch}
                    title="Ver contexto"
                    disabled={busy}
                    onClick={() => void run(true)}
                  >
                    <span className="sr-only">Ver contexto</span>
                  </Button>
                )}
                <Button
                  className="primary send"
                  icon={ArrowUp}
                  title="Executar tarefa (Ctrl Enter)"
                  disabled={!task.prompt.trim()}
                  busy={busy}
                  onClick={() => void run()}
                >
                  <span className="sr-only">{busy ? 'Aguarde…' : 'Executar'}</span>
                </Button>
              </div>
            )}
          </div>
        </div>
        <small className="composer-access" role="status">
          {flow
            ? 'Configuração definida nas etapas'
            : task.excerpt
              ? 'Somente leitura · sugestão no editor'
              : access === 'isolated'
                ? 'Alterações em cópia isolada'
                : access === 'direct'
                  ? 'Checkout atual · requer confirmação'
                  : 'Somente leitura'}
        </small>
      </div>
      {!flow && (
        <>
          <button className="show-more" aria-expanded={more} onClick={() => toggle(!more)}>
            <SlidersHorizontal size={14} />
            Opções avançadas
            <ChevronDown size={14} className={more ? 'rotate' : ''} />
          </button>
          {more && (
            <div className="stack advanced-fields" ref={advancedRef}>
              <div className="task-fields">
                <div className="task-row">
                  <Bot />
                  <span>Agente</span>
                  <Select
                    value={task.agent}
                    options={config.agents}
                    onChange={handleAgent}
                    empty="Personalizado"
                    label="Agente"
                  />
                  <IconButton
                    icon={Settings2}
                    size={14}
                    title="Configurar agentes"
                    onClick={() => navigate('agents')}
                  />
                </div>
                <div className="task-row">
                  <Layers3 />
                  <span>Runtime</span>
                  <Select
                    value={runtime}
                    options={runtimes}
                    onChange={(id) => {
                      setTask({
                        ...protectedAccess,
                        runtime: id,
                        model: '',
                        provider: id === 'builtin' ? config.providers[0]?.id || '' : '',
                        resume: false,
                      })
                    }}
                    label="Runtime"
                  />
                </div>
                <div className="task-row">
                  <BookOpen />
                  <span>Perfil</span>
                  <Select
                    value={task.profile}
                    options={config.profiles.filter(
                      (profile) => profile.harnessRoot === undefined || profile.harnessRoot === task.root,
                    )}
                    onChange={(profile) => setTask({ ...protectedAccess, profile })}
                    empty="Sem perfil"
                    label="Perfil de engenharia"
                  />
                </div>
                <div className="task-row">
                  <FolderTree />
                  <span>Ambiente</span>
                  <Select
                    value={task.environment}
                    options={config.environments.filter((env) => !env.disabled)}
                    onChange={(id) => {
                      setEnvironment(id)
                      setTask(protectedAccess)
                    }}
                    label="Ambiente da tarefa"
                    disabled={!!task.excerpt}
                  />
                </div>
                {workspace.roots.length > 1 && (
                  <div className="task-row">
                    <FileCode2 />
                    <span>Raiz</span>
                    <Select
                      value={String(task.root)}
                      options={workspace.roots.map((p, i) => ({ id: String(i), name: basename(p) }))}
                      onChange={(v) => {
                        setRoot(Number(v))
                        setTask(protectedAccess)
                      }}
                      label="Raiz da tarefa"
                      disabled={!!task.excerpt}
                    />
                  </div>
                )}
                <div className="task-row">
                  <LockKeyhole />
                  <span>Acesso</span>
                  <Select
                    value={access}
                    options={modes}
                    onChange={(mode) => setTask({ intent: 'implement', mode: mode as TaskRequest['mode'] })}
                    label="Acesso"
                    disabled={!!task.excerpt || intent !== 'implement'}
                  />
                </div>
              </div>
              {remote && access !== 'direct' && (
                <p className="warning">Use Local ou Docker para leitura ou cópia isolada.</p>
              )}
              {native && (
                <Field label="Provedor">
                  <div className="row">
                    <Select
                      value={task.provider}
                      options={config.providers}
                      label="Provedor"
                      onChange={(provider) => setTask({ ...protectedAccess, provider, model: '' })}
                      empty="Selecionar…"
                    />
                    <IconButton
                      icon={Settings2}
                      title="Configurar provedores"
                      onClick={() => settings('providers')}
                    />
                  </div>
                </Field>
              )}
              {modelEnabled && (
                <Button className="flat small" onClick={() => void enterModel().catch(fail)}>
                  Informar ID do modelo…
                </Button>
              )}
              <details>
                <summary>Exigir capacidades ({task.required.length})</summary>
                <CheckList
                  values={task.required}
                  options={capabilities}
                  onChange={(required) => setTask({ required })}
                />
              </details>
              {runs.some((r) => !activeRun(r)) && (
                <Field label="Resultados anteriores" hint="Escolha os dados a compartilhar após anexar.">
                  <Select
                    label="Anexar execução"
                    value=""
                    empty="Anexar execução…"
                    options={runs
                      .filter((r) => !activeRun(r) && r.id !== task.previous && !task.inputs.includes(r.id))
                      .map((r) => ({ id: r.id, name: short(r.id) + ' · ' + r.prompt.slice(0, 70) }))}
                    onChange={(id) => {
                      if (id) setTask({ inputs: [...task.inputs, id] })
                    }}
                  />
                </Field>
              )}
            </div>
          )}
        </>
      )}
      {previewOpen && (
        <Dialog
          title="Inspecionar contexto"
          wide
          onClose={closePreview}
          actions={
            <>
              <Button onClick={closePreview}>Voltar</Button>
              <Button
                className="primary"
                disabled={
                  !workspace.trusted ||
                  !preview ||
                  busy ||
                  preview.blocked.some(
                    (reason) => access !== 'direct' || reason !== 'Confirme o uso do checkout atual.',
                  )
                }
                onClick={() => void run(false, true)}
              >
                Executar tarefa
              </Button>
            </>
          }
        >
          {!busy && <ProjectTrust onAuthorized={() => void run(true)} />}
          {busy && <p role="status">Preparando prévia…</p>}
          {previewError && (
            <ErrorRecoveryCard
              error={previewError}
              runtime={runtime}
              agent={selected?.name}
              primaryActions={false}
              preservedNote="Seu rascunho foi preservado."
              onRetry={() => void run(true)}
              onSwitchAgent={() => {
                closePreview()
                toggle(true)
              }}
            />
          )}
          {preview && (
            <>
              <div className="stack preview-access">
                <h3>Destino e permissões</h3>
                <p>
                  {preview.environment.name} · {remote?.path || workspace.roots[task.root]}
                </p>
                <p>
                  {access === 'read'
                    ? 'Sem escrita na raiz do projeto'
                    : access === 'isolated'
                      ? 'Alterações em uma worktree ou cópia para revisão'
                      : 'Alterações no checkout atual após confirmação'}
                </p>
                <small>
                  {preview.capabilities.write ? 'Escrita gerenciada disponível' : 'Sem escrita gerenciada'}
                  {' · '}
                  {preview.capabilities.command
                    ? 'Comandos sujeitos a aprovação'
                    : 'Sem comandos gerenciados'}
                  {preview.capabilities.offline && ' · Sem rede'}
                </small>
                {runtime !== 'builtin' && (
                  <small>O executor externo aplica suas próprias permissões de processo.</small>
                )}
              </div>
              <ContextPreview input={preview} compact />
            </>
          )}
          <small>
            Os documentos são relidos ao iniciar. O snapshot da execução registra o conteúdo usado.
          </small>
        </Dialog>
      )}
      {orchestrating && (
        <FlowOrchestration
          key={workspace.id}
          workspace={workspace.id}
          initialObjective={task.prompt}
          root={task.root}
          close={() => setOrchestrating(false)}
          onStart={(batch) => {
            setOrchestrating(false)
            layout({ activeFlow: batch.id, flowSelection: { spec: batch.spec.id, batch: batch.id } })
            navigate('flows')
          }}
        />
      )}
      {proposalPrompt && (
        <ProposalDecisionDialog
          check={proposalPrompt}
          busy={busy}
          onCancel={() => setProposalPrompt(undefined)}
          onConfirm={(policy, version) => {
            if (!task.proposalFrom) return
            setConfirmedProposal({ id: task.proposalFrom, version, policy })
            setTask({ proposalConflict: policy, proposalVersion: version })
            setProposalPrompt(undefined)
            const nextTask = { ...taskRequest, proposalConflict: policy, proposalVersion: version }
            closePreview()
            void startTask(nextTask, { fromComposer: true })
              .then(() => setConfirmedProposal(undefined))
              .catch(fail)
          }}
          onFallbackWithoutCopy={() => {
            setConfirmedProposal(undefined)
            setTask({
              proposalFrom: undefined,
              proposalVersion: undefined,
              proposalConflict: undefined,
            })
            setProposalPrompt(undefined)
            const nextTask = {
              ...taskRequest,
              proposalFrom: undefined,
              proposalVersion: undefined,
              proposalConflict: undefined,
            }
            closePreview()
            void startTask(nextTask, { fromComposer: true }).catch(fail)
          }}
        />
      )}
    </div>
  )
}
export function openAgentPanel() {
  layout({ assistant: true })
  if (get().page !== 'editor') navigate('editor')
}
