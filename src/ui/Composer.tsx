import { canteiroRequest, hasCanteiroDemo, savedCanteiro } from '../lib/flows'
import { useEffect, useRef, useState } from 'react'
import {
  ArrowUp,
  BookOpen,
  Bot,
  Check,
  ChevronDown,
  FileCode2,
  FileSearch,
  FolderTree,
  Info,
  Layers3,
  LockKeyhole,
  Paperclip,
  Plus,
  Settings2,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  TriangleAlert,
  X,
} from 'lucide-react'
import { call } from '../lib/bridge'
import { activeRun } from '../lib/store'
import {
  basename,
  fail,
  get,
  keyOf,
  layout,
  navigate,
  requestText,
  runtimeOptions,
  setEnvironment,
  setRoot,
  setTask,
  settings,
  short,
  startTask,
  startCanteiro,
  trust,
  useApp,
} from '../lib/store'
import type { Composed, Source, TaskRequest } from '../lib/types'
import { Button, CheckList, Chip, Dialog, Field, IconButton, Select } from './common'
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

export function ContextPreview({ input }: { input: Composed }) {
  const environments = useApp((s) => s.config?.environments)
  return (
    <div className="stack context-preview">
      {input.blocked.map((b) => (
        <div className="notice" key={b}>
          <TriangleAlert size={15} />
          {b}
        </div>
      ))}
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
  const tabs = useApp((s) => s.tabs)
  const root = useApp((s) => s.layout.root)
  const [options, expand] = useState(false)
  const add = (file: Source) => {
    if (!sources.some((s) => keyOf(s) === keyOf(file)))
      onChange([
        ...sources,
        { root: file.root, path: file.path, remote: file.remote, remoteKey: file.remoteKey },
      ])
    expand(false)
  }
  const byPath = async () => {
    expand(false)
    const path = await requestText('Anexar documento', 'Caminho relativo à raiz ativa')
    if (path?.trim()) add({ root, path })
  }
  return (
    <div className="attachments">
      {sources.map((file) => (
        <Chip key={keyOf(file)} onRemove={() => onChange(sources.filter((f) => f !== file))}>
          {file.remote ? file.remote + ' · ' : ''}
          {basename(file.path)}
        </Chip>
      ))}
      <Button className="flat small" icon={Paperclip} onClick={() => expand(!options)}>
        Anexar
      </Button>
      {options && (
        <div className="sheet-options">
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
  const config = useApp((s) => s.config!)
  const workspace = useApp((s) => s.workspace!)
  const task = useApp((s) => s.task)
  const flows = useApp((s) => s.flows)
  const focus = useApp((s) => s.taskFocus)
  const input = useRef<HTMLTextAreaElement>(null)
  useEffect(() => {
    if (!focus || !get().taskOpen || (compact ? get().page !== 'editor' : get().page !== 'runs')) return
    input.current?.focus()
  }, [focus, compact])
  const objective = task.excerpt || task.webEvidence ? undefined : canteiroRequest(task.prompt)
  const inCanteiro = objective !== undefined
  const [more, toggle] = useState(!compact)
  const [busy, working] = useState(false)
  const [preview, show] = useState<Composed>()
  const runtimes = runtimeOptions(config)
  const selected = config.agents.find((a) => a.id === task.agent)
  const runtime = task.runtime || selected?.runtime || 'claude'
  const native = runtime === 'builtin'
  const remote = config.environments.find(
    (e) => e.id === task.environment && !['local', 'docker'].includes(e.kind),
  )
  const provider = config.providers.find((p) => p.id === task.provider)
  const modelEnabled = !config.adapters.some((a) => a.id === runtime && a.kind === 'cli')
  const handleAgent = (id: string) => {
    const a = config.agents.find((i) => i.id === id)
    setTask({
      agent: id,
      runtime: a?.runtime || 'claude',
      provider: a?.provider || '',
      model: a?.model || '',
      resume: false,
    })
  }
  const run = async (simulate = false) => {
    if (!task.prompt.trim() || busy) return
    working(true)
    try {
      if (objective !== undefined) {
        if (task.sources.length || task.inputs.length) {
          throw Error(
            'Remova os anexos desta mensagem. Descreva a tarefa e os caminhos no pedido do Canteiro.',
          )
        }
        const batch = await startCanteiro(task.prompt, objective, task.root, workspace.id)
        if (batch && get().task === task) setTask({ prompt: '' })
      } else if (simulate || (task.webEvidence && !preview?.webReview)) {
        if (task.webEvidence && !(await trust())) return
        show(
          await call<Composed>('compose', {
            ...task,
            directApproved: !!task.webEvidence && task.mode === 'direct',
            webApproval: undefined,
          }),
        )
      } else {
        show(undefined)
        await startTask({ ...task, webApproval: preview?.webReview })
      }
    } catch (e) {
      fail(e)
    } finally {
      working(false)
    }
  }
  return (
    <div className={'composer ' + (compact ? 'compact' : '')}>
      {compact && !task.previous && (
        <div className="agent-intro">
          <span className="agent-symbol">
            <Sparkles size={21} />
          </span>
          <h2>{task.excerpt ? 'Trecho do editor' : 'Nova tarefa'}</h2>
          <p>
            {task.excerpt
              ? 'Revise a sugestão antes de alterar o editor.'
              : 'Para trabalhar em um trecho, selecione o código e use Ctrl I.'}
          </p>
        </div>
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
      {!task.resume && (task.previous || task.inputs.length > 0) && (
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
      <div className="task-fields" hidden={inCanteiro}>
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
                runtime: id,
                model: '',
                provider: id === 'builtin' ? config.providers[0]?.id || '' : '',
                resume: false,
              })
              if (id === 'builtin') toggle(true)
            }}
            label="Runtime"
          />
        </div>
        <div className="task-row">
          <BookOpen />
          <span>Perfil</span>
          <Select
            value={task.profile}
            options={config.profiles}
            onChange={(profile) => setTask({ profile })}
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
            onChange={setEnvironment}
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
              onChange={(v) => setRoot(Number(v))}
              label="Raiz da tarefa"
              disabled={!!task.excerpt}
            />
          </div>
        )}
        <div className="task-row">
          <LockKeyhole />
          <span>Acesso</span>
          <Select
            value={task.mode}
            options={modes}
            onChange={(mode) => setTask({ mode: mode as TaskRequest['mode'] })}
            label="Acesso"
            disabled={!!task.excerpt}
          />
        </div>
      </div>
      {!inCanteiro && remote && (
        <p className="warning">
          {task.mode === 'direct'
            ? 'Com sua confirmação, o agente poderá alterar o checkout em ' +
              (remote.path || remote.name) +
              '.'
            : 'Este ambiente exige um checkout remoto dedicado. Para usar uma cópia isolada, selecione Local ou Docker.'}{' '}
          Confira a origem dos documentos em Ver contexto.
        </p>
      )}
      {!inCanteiro && !remote && task.mode === 'direct' && (
        <p className="warning">O agente poderá alterar os arquivos da pasta atual.</p>
      )}
      {!inCanteiro && task.mode === 'isolated' && (
        <small>As alterações ficarão em uma worktree ou cópia para revisão.</small>
      )}
      <button className="show-more" hidden={inCanteiro} onClick={() => toggle(!more)}>
        <SlidersHorizontal size={14} />
        Modelo e restrições
        <ChevronDown size={14} className={more ? 'rotate' : ''} />
      </button>
      {!inCanteiro && (more || native) && (
        <div className="stack advanced-fields">
          {native && (
            <Field label="Provedor">
              <div className="row">
                <Select
                  value={task.provider}
                  options={config.providers}
                  label="Provedor"
                  onChange={(provider) => setTask({ provider, model: '' })}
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
            <Field label={native ? 'Modelo' : 'Modelo opcional'}>
              <input
                placeholder={native ? 'ID do modelo' : 'Padrão do runtime'}
                list="available-models"
                value={task.model}
                onChange={(e) => setTask({ model: e.target.value })}
              />
              <datalist id="available-models">
                {provider?.models.map((m) => (
                  <option value={m} key={m} />
                ))}
              </datalist>
            </Field>
          )}
          {more && (
            <details>
              <summary>Exigir capacidades ({task.required.length})</summary>
              <CheckList
                values={task.required}
                options={capabilities}
                onChange={(required) => setTask({ required })}
              />
            </details>
          )}
          {more && runs.some((r) => !activeRun(r)) && (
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
      <div className="grow" />
      {!workspace.trusted && (
        <button className="trust-line" onClick={() => void trust().catch(fail)}>
          <ShieldCheck size={14} />
          Revisar confiança do projeto
        </button>
      )}
      {!!task.inputs.length && (
        <div className="row wrap">
          {task.inputs.map((id) => (
            <Chip key={id} onRemove={() => setTask({ inputs: task.inputs.filter((i) => i !== id) })}>
              Execução {short(id)}
            </Chip>
          ))}
        </div>
      )}
      <div className="task-input">
        {inCanteiro && hasCanteiroDemo(config) && !savedCanteiro(flows) && (
          <small>O exemplo Órbita executa o roteiro de testes de altitude.</small>
        )}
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
        <textarea
          ref={input}
          aria-label="Tarefa"
          placeholder={
            task.excerpt ? 'Como o trecho deve mudar?' : 'Descreva uma tarefa ou faça uma pergunta…'
          }
          rows={4}
          value={task.prompt}
          onChange={(e) => setTask({ prompt: e.target.value })}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) void run()
          }}
        />
        {task.webEvidence && (
          <Chip onRemove={() => setTask({ webEvidence: undefined, webApproval: undefined })}>
            Evidência web · {short(task.webEvidence.run)}
          </Chip>
        )}
        {!inCanteiro && <Attachments sources={task.sources} onChange={(sources) => setTask({ sources })} />}
        {!task.excerpt && !task.webEvidence && (
          <Button
            className="flat small"
            aria-pressed={inCanteiro}
            disabled={busy}
            onClick={() => {
              setTask({ prompt: inCanteiro ? objective : '/canteiro ' + task.prompt })
              input.current?.focus()
            }}
          >
            Canteiro de Obras
          </Button>
        )}
        <div className="row">
          {!inCanteiro && (
            <Button
              className="flat small"
              icon={FileSearch}
              disabled={!task.prompt.trim() || busy}
              onClick={() => void run(true)}
            >
              Ver contexto
            </Button>
          )}
          <div className="grow" />
          <Button
            className="primary send"
            title="Executar tarefa (Ctrl Enter)"
            disabled={!task.prompt.trim() || (inCanteiro && !objective) || busy}
            onClick={() => void run()}
          >
            {busy ? 'Aguarde' : inCanteiro ? 'Executar Canteiro' : 'Executar'}
            <ArrowUp size={15} />
          </Button>
        </div>
      </div>
      {preview && (
        <Dialog
          title="Inspecionar contexto"
          wide
          onClose={() => show(undefined)}
          actions={
            <>
              <Button onClick={() => show(undefined)}>Voltar</Button>
              <Button className="primary" disabled={!!preview.blocked.length} onClick={() => void run()}>
                Executar tarefa
              </Button>
            </>
          }
        >
          <ContextPreview input={preview} />
          <small>
            Os documentos são relidos ao iniciar. O snapshot da execução registra o conteúdo usado.
          </small>
        </Dialog>
      )}
    </div>
  )
}
export function openAgentPanel() {
  layout({ assistant: true })
  if (get().page !== 'editor') navigate('editor')
}
