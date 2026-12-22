import { useEffect, useState } from 'react'
import {
  Bot,
  ArrowLeft,
  Box,
  Braces,
  Check,
  ChevronRight,
  Cloud,
  CodeXml,
  FileDown,
  FileUp,
  FolderOpen,
  Layers3,
  Play,
  Plus,
  Puzzle,
  Save,
  Settings2,
  Shield,
  Trash2,
} from 'lucide-react'
import { call, confirmAction, describe } from '../lib/bridge'
import { Resources } from './Resources'
import { McpInspector } from './McpInspector'
import { ConfigImport, importedAgents } from './ConfigImport'
import { ProviderBadge, ProviderFields, refreshKeys } from './Providers'
import { SearchBox, SearchResults, SettingMeta } from './SettingsSearch'
import type { ImportSummary } from '../lib/configImport'
import { settingsDrafts } from '../lib/store'
import {
  basename,
  fail,
  get,
  interfaceZoom,
  layout,
  message,
  newTask,
  navigate,
  saveConfig,
  set,
  settings,
  trust,
  useApp,
  zoomLevels,
} from '../lib/store'
import type {
  Adapter,
  Agent,
  Config,
  Environment,
  Policy,
  Profile,
  Provider,
  TextFile,
  Workspace,
} from '../lib/types'
import { Button, Dialog, Empty, Field, IconButton, PageTitle, Select } from './common'
import {
  AdapterFields,
  AgentFields,
  EnvironmentFields,
  ProfileFields,
  labels,
  make,
  singular,
  type Item,
  type Kind,
} from './Forms'

function VersionedConfig() {
  const ws = useApp((s) => s.workspace!)
  const config = useApp((s) => s.config!)
  const root = useApp((s) => s.layout.root)
  const [path, type] = useState('.ade/config.json')
  const [incoming, show] = useState<string>()
  const [imported, done] = useState<{ summary: ImportSummary; agents: Agent[] }>()
  const load = async () => {
    const file = await call<TextFile>('read', { workspace: ws.id, root, path })
    done(undefined)
    show(file.content)
  }
  const write = async () => {
    const address = { workspace: ws.id, root, path }
    const existing = await call<TextFile>('read', address).catch(() => null)
    const tab = get().tabs.find((t) => t.path === path && t.root === root)
    if (tab?.dirty) throw Error('O arquivo tem alterações sem salvar no editor.')
    if (
      existing &&
      !(await confirmAction(
        'Substituir a versão salva de ' + path + ' pela configuração atual?',
        'Gravar versão',
      ))
    )
      return
    await call('write', {
      ...address,
      hash: existing?.hash,
      content: JSON.stringify(config, null, 2) + '\n',
    })
    message('Configuração gravada em ' + path)
  }
  return (
    <section className="settings-section" id="setting-versioned" tabIndex={-1}>
      <h2>Arquivo versionável</h2>
      <p>
        Importar lê o arquivo, mostra o que muda e só grava depois da sua revisão. Importar não ativa
        agentes: eles ficam disponíveis e só rodam quando você os escolhe em uma tarefa. Adaptadores
        importados ficam ativos.
      </p>
      <Field label={'Arquivo em ' + basename(ws.roots[root])}>
        <input value={path} onChange={(e) => type(e.target.value)} />
      </Field>
      <div className="row">
        <Button icon={FileDown} onClick={() => void load().catch(fail)}>
          Importar e revisar
        </Button>
        <Button icon={FileUp} onClick={() => void write().catch(fail)}>
          Gravar configuração
        </Button>
      </div>
      <SettingMeta id="versioned" />
      {imported && (
        <div className="notice" role="status">
          <span>
            <b>Configuração importada.</b> Nenhum agente foi ativado.
            {imported.agents.length > 0 && ' Para usar um agente, escolha-o em uma tarefa:'}
          </span>
          <div className="row wrap">
            {imported.agents.slice(0, 4).map((a) => (
              <Button
                key={a.id}
                onClick={() =>
                  newTask(
                    { agent: a.id, runtime: a.runtime, provider: a.provider, model: a.model },
                    { navigateTo: 'editor' },
                  )
                }
              >
                Usar {a.name || a.id} na tarefa
              </Button>
            ))}
          </div>
        </div>
      )}
      {incoming !== undefined && (
        <ConfigImport
          initial={incoming}
          onClose={() => show(undefined)}
          onDone={(summary, next) => {
            show(undefined)
            done({ summary, agents: importedAgents(summary, next) })
          }}
        />
      )}
    </section>
  )
}
type PurgePreview = {
  workspace: string
  retentionDays: number
  attempts: string[]
  pinnedAttempts: number
  flowAttempts: number
  token: string
}

function General() {
  const [index, setIndex] = useState<{ enabled: boolean; count?: number }>()
  const [indexBusy, building] = useState(false)
  const target = useApp((s) => s.settingsTarget)
  useEffect(() => {
    if (!target) return
    const section = document.getElementById(`setting-${target}`)
    section?.scrollIntoView({ block: 'start' })
    section?.focus({ preventScroll: true })
  }, [target])
  const ws = useApp((s) => s.workspace!)
  async function fileIndex(enabled?: boolean) {
    building(true)
    try {
      setIndex(await call('index', { workspace: ws.id, enabled }))
    } catch (e) {
      fail(e)
    } finally {
      building(false)
    }
  }
  useEffect(() => {
    void fileIndex()
  }, [ws.id])
  const cfg = useApp((s) => s.config!)
  const options = useApp((s) => s.layout)
  const boot = useApp((s) => s.boot)
  const [policy, change] = useState<Policy>(cfg.policy)
  useEffect(() => change(cfg.policy), [cfg.policy])
  const update = (key: keyof Policy, value: boolean | number) => change({ ...policy, [key]: value })
  const blocked =
    JSON.stringify(policy) === JSON.stringify(cfg.policy)
      ? undefined
      : 'Salve ou descarte as edições da política antes de restaurar.'
  const checks = [
    ['write', 'Permitir agentes em modo de escrita'],
    ['commands', 'Disponibilizar comandos e MCP ao runtime ADE'],
    ['requireSandbox', 'Exigir isolamento em container para os agentes'],
    ['offline', 'Exigir container sem rede para os agentes'],
    ['denyFlowTransfers', 'Bloquear transferências de contexto em fluxos revisáveis'],
  ] as const
  const revoke = async () => {
    if (get().runs.some((r) => ['running', 'queued', 'waiting', 'delegating'].includes(r.status)))
      throw Error('Cancele as execuções ativas antes de revogar o acesso.')
    const workspace = await call<Workspace>('trust', {
      workspace: ws.id,
      trusted: false,
      trustEpoch: ws.trustEpoch,
    })
    if (get().workspace?.id === ws.id) set({ workspace, git: undefined, terminals: [], diagnostics: [] })
  }
  const [purgePreview, reviewPurge] = useState<(PurgePreview & { workspaceId: string }) | null>(null)
  const [purging, setPurging] = useState(false)
  const purge = async () => {
    const preview = await call<PurgePreview>('purgePreview', { workspace: ws.id })
    if (get().workspace?.id !== ws.id) return
    if (!preview.attempts.length) {
      message('Nenhuma tentativa elegível para limpeza.')
      return
    }
    reviewPurge({ ...preview, workspaceId: ws.id })
  }
  const confirmPurge = async (preview: PurgePreview & { workspaceId: string }) => {
    setPurging(true)
    try {
      const removed = await call<string[]>('purge', {
        workspace: preview.workspaceId,
        confirm: true,
        token: preview.token,
      })
      if (get().workspace?.id === preview.workspaceId)
        set({ runs: get().runs.filter((r) => !removed.includes(r.id)) })
      message(removed.length === 1 ? '1 tentativa removida.' : removed.length + ' tentativas removidas.')
    } finally {
      setPurging(false)
      reviewPurge(null)
    }
  }
  return (
    <div className="scroll config-scroll">
      <div className="form-body">
        <section className="settings-section" id="setting-workspace" tabIndex={-1}>
          <h2>{ws.name}</h2>
          {ws.roots.map((p) => (
            <div key={p} className="root-line">
              <FolderOpen size={15} />
              <code>{p}</code>
            </div>
          ))}
          <div className="row">
            <Shield size={16} />
            <b>{ws.trusted ? 'Workspace confiável' : 'Execução restrita'}</b>
            <div className="grow" />
            <Button onClick={() => void (ws.trusted ? revoke() : trust()).catch(fail)}>
              {ws.trusted ? 'Revogar confiança' : 'Confiar no workspace'}
            </Button>
          </div>
          <SettingMeta id="workspace" />
        </section>
        <section className="settings-section" id="setting-appearance" tabIndex={-1}>
          <h2>Aparência</h2>
          <div className="form-grid">
            <Field label="Densidade da interface">
              <Select
                label="Densidade da interface"
                value={options.density === 'compact' ? 'compact' : 'comfortable'}
                options={[
                  { id: 'comfortable', name: 'Confortável' },
                  { id: 'compact', name: 'Compacta' },
                ]}
                onChange={(id) => layout({ density: id === 'compact' ? 'compact' : 'comfortable' })}
              />
            </Field>
            <Field label="Zoom da interface">
              <Select
                label="Zoom da interface"
                value={String(interfaceZoom(options.zoom))}
                options={zoomLevels.map((zoom) => ({
                  id: String(zoom),
                  name: `${Math.round(zoom * 100)}%`,
                }))}
                onChange={(zoom) => layout({ zoom: Number(zoom) })}
              />
            </Field>
          </div>
          <SettingMeta id="density" />
          <SettingMeta id="zoom" />
        </section>
        <section className="settings-section" id="setting-editor" tabIndex={-1}>
          <h2>Editor</h2>
          <div className="form-grid">
            <Field label="Tamanho da fonte">
              <input
                type="number"
                value={options.fontSize}
                min={10}
                max={28}
                onChange={(e) => layout({ fontSize: Math.min(28, Math.max(10, Number(e.target.value))) })}
              />
            </Field>
            <label className="check">
              <input
                type="checkbox"
                checked={options.wrap}
                onChange={(e) => layout({ wrap: e.target.checked })}
              />
              Quebrar linhas longas
            </label>
          </div>
          <SettingMeta id="fontSize" />
          <SettingMeta id="wrap" />
          <SettingMeta id="index" />
          {index && (
            <div className="row wrap">
              <label className="check">
                <input
                  type="checkbox"
                  disabled={indexBusy}
                  checked={index.enabled}
                  onChange={(e) => void fileIndex(e.target.checked)}
                />
                Indexar nomes de arquivos para Ctrl P
              </label>
              {index.enabled && (
                <Button disabled={indexBusy} onClick={() => void fileIndex(true)}>
                  Atualizar índice
                </Button>
              )}
            </div>
          )}
          <small>
            {indexBusy
              ? 'Indexando…'
              : index?.enabled
                ? index.count == null
                  ? 'O índice será atualizado na próxima busca.'
                  : index.count + ' nomes em memória. O conteúdo permanece no disco.'
                : 'A busca percorre os arquivos sob demanda.'}
          </small>
        </section>
        <section className="settings-section" id="setting-policy" tabIndex={-1}>
          <h2>Política dos agentes</h2>
          {checks.map(([key, text]) => (
            <div key={key}>
              <label className="check">
                <input
                  type="checkbox"
                  checked={!!policy[key]}
                  onChange={(e) => update(key, e.target.checked)}
                />
                {text}
              </label>
              <SettingMeta id={key} blocked={blocked} />
            </div>
          ))}
          <div className="form-grid">
            <Field label="Tarefas em paralelo">
              <input
                type="number"
                min="1"
                max="16"
                value={policy.concurrency}
                onChange={(e) => update('concurrency', Number(e.target.value))}
              />
            </Field>
            <Field label="Retenção em dias (0 para ilimitada)">
              <input
                type="number"
                min="0"
                value={policy.retentionDays}
                onChange={(e) => update('retentionDays', Number(e.target.value))}
              />
            </Field>
          </div>
          <SettingMeta id="concurrency" blocked={blocked} />
          <SettingMeta id="retentionDays" blocked={blocked} />
          <div className="row">
            <Button
              className="primary"
              icon={Save}
              onClick={() => void saveConfig({ ...cfg, policy }).catch(fail)}
            >
              Salvar política
            </Button>
            <Button icon={Trash2} onClick={() => void purge().catch(fail)}>
              Limpar expiradas
            </Button>
          </div>
          <small>
            Dados locais em {boot?.home}. A limpeza é manual e inclui cópias de trabalho expiradas.
          </small>
        </section>
        <VersionedConfig />
        <Resources />
        <section className="settings-section" id="setting-tools" tabIndex={-1}>
          <h2>Ferramentas detectadas</h2>
          {Object.entries(boot?.tools || {}).map(([tool, path]) => (
            <div className="detect" key={tool}>
              <b>{tool}</b>
              <code>{path || 'Ausente no PATH'}</code>
            </div>
          ))}
          <SettingMeta id="tools" />
        </section>
      </div>
      {purgePreview?.workspaceId === ws.id && (
        <Dialog
          title="Revisar limpeza do workspace"
          wide
          onClose={() => {
            if (!purging) reviewPurge(null)
          }}
          actions={
            <>
              <Button disabled={purging} onClick={() => reviewPurge(null)}>
                Cancelar
              </Button>
              <Button
                className="primary"
                disabled={purging}
                onClick={() => void confirmPurge(purgePreview).catch(fail)}
              >
                Excluir dados
              </Button>
            </>
          }
        >
          <p>
            {purgePreview.workspace} · {purgePreview.attempts.length}{' '}
            {purgePreview.attempts.length === 1 ? 'tentativa' : 'tentativas'} · retenção de{' '}
            {purgePreview.retentionDays} {purgePreview.retentionDays === 1 ? 'dia' : 'dias'}
          </p>
          <p>
            A limpeza remove metadados, eventos, comentários, artefatos e cópias isoladas da ADE destas
            tentativas.
          </p>
          <pre className="text-preview">{purgePreview.attempts.join('\n')}</pre>
          <p>
            A ADE preserva as tentativas de tarefas fixadas ({purgePreview.pinnedAttempts}) e as usadas por
            fluxos ({purgePreview.flowAttempts}). Tarefas arquivadas seguem a retenção.
          </p>
          <p>
            Arquivos do usuário, worktrees externas, outros workspaces, relatórios exportados, casos do
            Laboratório e rascunhos locais serão preservados.
          </p>
        </Dialog>
      )}
    </div>
  )
}
const stringify = (o: unknown) => JSON.stringify(o, null, 2)
const icons = { agents: Bot, profiles: Layers3, adapters: Puzzle, environments: Box, providers: Cloud }
function Collection({ kind }: { kind: Kind }) {
  const config = useApp((s) => s.config!)
  const items: Item[] = config[kind]
  const ws = useApp((s) => s.workspace!.id)
  const inspectorRoot = useApp((s) => s.layout.root)
  const cacheKey = ws + '/' + kind
  const cached = settingsDrafts.get(cacheKey)
  const [selected, pick] = useState<string | undefined>(cached ? cached.selected : items[0]?.id)
  const [draft, put] = useState<Item | undefined>(cached ? (cached.item as Item) : items[0])
  const [json, setJSON] = useState(cached?.json || false)
  const [raw, type] = useState(cached ? cached.raw : stringify(items[0]) || '')
  const [busy, working] = useState(false)
  const [probeOpen, showProbe] = useState(false)
  const [mcpOpen, showMcp] = useState(false)
  const [probeEnvironment, setProbeEnvironment] = useState('local')
  const [probing, setProbing] = useState(false)
  const [probeError, setProbeError] = useState('')
  const [manifest, showManifest] = useState<{ version: number; capabilities: string[]; access: string[] }>()

  const old = items.find((i) => i.id === selected)
  const dirty = draft && raw !== stringify(old)
  const references = JSON.stringify(
    items.map((i) => [i.id, 'credential' in i && i.credential, 'url' in i && i.url]),
  )
  useEffect(() => {
    if (kind === 'providers') void refreshKeys(ws, items as Provider[])
  }, [kind, ws, references])
  useEffect(() => {
    if (dirty) settingsDrafts.set(cacheKey, { selected, item: draft, json, raw })
    else settingsDrafts.delete(cacheKey)
  }, [raw, draft, json, selected, dirty, cacheKey])
  const Icon = icons[kind]
  const change = (item: Item) => {
    put(item)
    type(stringify(item))
  }
  const probeItem =
    old && 'kind' in old && (old.kind === 'provider' || old.kind === 'extension')
      ? (old as Adapter | Environment)
      : undefined
  const activeEnvironments = config.environments.filter((env) => !env.disabled)
  function openProbe() {
    setProbeEnvironment(probeItem?.kind === 'extension' ? 'local' : get().layout.environment)
    setProbeError('')
    showManifest(undefined)
    showProbe(true)
  }
  async function inspect() {
    if (!probeItem || probing) return
    setProbing(true)
    setProbeError('')
    showManifest(undefined)
    try {
      if (!(await trust()) || get().workspace?.id !== ws) return
      if (!activeEnvironments.some((env) => env.id === probeEnvironment))
        throw Error('Selecione um ambiente disponível.')
      const result = await call<NonNullable<typeof manifest>>('adapterInfo', {
        workspace: ws,
        root: get().layout.root,
        id: probeItem.id,
        kind: probeItem.kind === 'provider' ? 'provider' : 'environment',
        environment: probeEnvironment,
      })
      showManifest(result)
    } catch (error) {
      setProbeError(describe(error))
    } finally {
      setProbing(false)
    }
  }
  async function toggleAdapter() {
    if (!probeItem || dirty) return
    const updated = { ...probeItem, disabled: !probeItem.disabled }
    const next = await saveConfig({
      ...config,
      [kind]: items.map((item) => (item.id === updated.id ? updated : item)),
    })
    change(next[kind].find((item) => item.id === updated.id)!)
  }
  const choose = async (item?: Item) => {
    if (dirty && !(await confirmAction('Descartar as edições desta configuração?', 'Descartar'))) return
    pick(item?.id)
    change(item || make(kind))
    setJSON(false)
  }
  const parse = () => {
    const o = JSON.parse(raw) as Item
    if (!o.id || typeof o.name !== 'string') throw Error('Informe id e name no JSON.')
    if (old && old.id !== o.id) throw Error('Crie outro item para usar um identificador diferente.')
    return o
  }
  async function form() {
    if (!json) return
    const item = parse()
    const configDraft = { ...config, [kind]: [...items.filter((i) => i.id !== selected), item] }
    const parsed = await call<Config>('validateConfig', { workspace: ws, config: configDraft })
    change(parsed[kind].find((i) => i.id === item.id)!)
    setJSON(false)
  }
  async function save(test = false) {
    working(true)
    try {
      const item = json ? parse() : draft!
      const next = items.filter((i) => i.id !== selected)
      next.splice(
        Math.max(
          0,
          items.findIndex((i) => i.id === selected),
        ),
        0,
        item,
      )
      const result = await saveConfig({ ...config, [kind]: next }, !test)
      const saved = result[kind].find((i) => i.id === item.id)!
      settingsDrafts.delete(cacheKey)
      pick(saved.id)
      change(saved)
      if (test) {
        const agent = saved as Agent
        newTask(
          {
            agent: agent.id,
            runtime: agent.runtime,
            provider: agent.provider,
            model: agent.model,
            mode: 'read',
            prompt:
              'Analise a estrutura do projeto e resuma os principais pontos de entrada. Não altere arquivos.',
          },
          { navigateTo: 'runs' },
        )
      }
    } catch (e) {
      fail(e)
    } finally {
      working(false)
    }
  }
  async function remove() {
    if (
      !old ||
      !(await confirmAction(
        'Remover ' + old.name + ' da configuração? O histórico será preservado.',
        'Remover',
      ))
    )
      return
    const updated = items.filter((i) => i !== old)
    await saveConfig({ ...config, [kind]: updated })
    pick(updated[0]?.id)
    put(updated[0])
    type(stringify(updated[0]) || '')
    setJSON(false)
  }
  return (
    <div className="page-columns">
      <div className="item-list scroll">
        <div className="side-head">
          <b>
            {labels[kind]} · {items.length}
          </b>
          <div className="grow" />
          <IconButton title={'Novo ' + singular[kind]} icon={Plus} onClick={() => void choose()} />
        </div>
        {items.map((i) => (
          <button className={i.id === selected ? 'selected' : ''} key={i.id} onClick={() => void choose(i)}>
            <Icon size={16} />
            <span>
              {i.name}
              {kind === 'providers' ? (
                <ProviderBadge item={i as Provider} />
              ) : (
                <small>{'runtime' in i ? i.runtime : 'kind' in i ? i.kind : i.id}</small>
              )}
            </span>
            <ChevronRight size={14} />
          </button>
        ))}
        {!selected && draft && (
          <button className="selected">
            <Plus size={15} />
            {draft.name}
          </button>
        )}
        <Button icon={Plus} className="flat" onClick={() => void choose()}>
          Novo {singular[kind]}
        </Button>
      </div>
      {draft ? (
        <div className="config-edit">
          <div className="edit-head">
            <div className="segments">
              <button className={!json ? 'selected' : ''} onClick={() => void form().catch(fail)}>
                Formulário
              </button>
              <button className={json ? 'selected' : ''} onClick={() => setJSON(true)}>
                <Braces size={14} />
                JSON
              </button>
            </div>
            {dirty && <small className="warning">Não salvo</small>}
            <div className="grow" />
            {old && 'kind' in old && old.kind === 'mcp' && (
              <Button disabled={!!dirty || !!old.disabled} onClick={() => showMcp(true)}>
                Inspecionar MCP
              </Button>
            )}
            {mcpOpen && old && 'kind' in old && old.kind === 'mcp' && (
              <McpInspector
                key={ws + '/' + inspectorRoot + '/' + JSON.stringify(old)}
                adapter={old as Adapter}
                close={() => showMcp(false)}
              />
            )}
            {probeItem && (
              <>
                <Button disabled={!!dirty || busy} onClick={() => void toggleAdapter().catch(fail)}>
                  {probeItem.disabled ? 'Ativar adaptador' : 'Desativar adaptador'}
                </Button>
                <Button disabled={!!dirty || !!probeItem.disabled} onClick={openProbe}>
                  Verificar adaptador
                </Button>
              </>
            )}
            {probeOpen && (
              <Dialog
                title="Verificar adaptador"
                onClose={() => {
                  if (!probing) showProbe(false)
                }}
              >
                <div className="stack adapter-probe">
                  <Field label="Ambiente da verificação">
                    <Select
                      label="Ambiente da verificação"
                      options={activeEnvironments}
                      value={probeEnvironment}
                      disabled={probing || probeItem?.kind === 'extension'}
                      onChange={(id) => {
                        setProbeEnvironment(id)
                        setProbeError('')
                        showManifest(undefined)
                      }}
                    />
                  </Field>
                  <p>
                    Ao consultar, você autoriza a execução do comando salvo nesse ambiente para ler o
                    manifesto. A consulta não envia um prompt.
                  </p>
                  <Button disabled={probing} onClick={() => void inspect()}>
                    {probing ? 'Consultando…' : 'Consultar manifesto'}
                  </Button>
                  {probeError && (
                    <p className="error-block" role="alert">
                      {probeError}
                    </p>
                  )}
                  {manifest && (
                    <dl>
                      <dt>Protocolo</dt>
                      <dd>SDK v{manifest.version}</dd>
                      <dt>Capacidades declaradas</dt>
                      <dd>{manifest.capabilities.join(', ') || 'Nenhuma capacidade anunciada'}</dd>
                      <dt>Acessos declarados</dt>
                      <dd>{manifest.access.join(', ') || 'Nenhum acesso anunciado'}</dd>
                    </dl>
                  )}
                </div>
              </Dialog>
            )}
            {old && !(kind === 'environments' && old.id === 'local') && (
              <IconButton icon={Trash2} title="Remover" onClick={() => void remove().catch(fail)} />
            )}
            {kind === 'agents' && (
              <Button icon={Play} disabled={busy} onClick={() => void save(true)}>
                Testar agente
              </Button>
            )}
            <Button icon={Check} className="primary" disabled={busy} onClick={() => void save()}>
              Salvar
            </Button>
          </div>
          <div className="scroll config-scroll">
            {json ? (
              <div className="raw-area">
                <small>O formulário valida o JSON. Clique em Salvar para ativar as mudanças.</small>
                <textarea
                  spellCheck={false}
                  className="code-input"
                  value={raw}
                  onChange={(e) => type(e.target.value)}
                />
              </div>
            ) : (
              <div className="form-body">
                <div className="form-grid">
                  <Field label="Nome">
                    <input
                      value={draft.name}
                      onChange={(e) => change({ ...draft, name: e.target.value })}
                    />
                  </Field>
                  <Field label="Identificador">
                    <input
                      value={draft.id}
                      disabled={!!old}
                      onChange={(e) => change({ ...draft, id: e.target.value })}
                    />
                  </Field>
                </div>
                {kind === 'agents' && (
                  <small>
                    Salvar disponibiliza o agente na lista. Ele só é ativado e executa quando você o escolhe
                    em uma tarefa.
                  </small>
                )}
                {kind === 'agents' ? (
                  <AgentFields item={draft as Agent} change={change} config={config} />
                ) : kind === 'profiles' ? (
                  <ProfileFields item={draft as Profile} change={change} config={config} />
                ) : kind === 'providers' ? (
                  <ProviderFields
                    key={JSON.stringify(
                      old && 'credential' in old ? [draft.id, old.url, old.credential] : [draft.id],
                    )}
                    item={draft as Provider}
                    change={change}
                    config={config}
                  />
                ) : kind === 'environments' ? (
                  <EnvironmentFields item={draft as Environment} change={change} config={config} />
                ) : (
                  <AdapterFields item={draft as Adapter} change={change} config={config} />
                )}
              </div>
            )}
          </div>
        </div>
      ) : (
        <Empty
          icon={Icon}
          title={'Nenhum ' + singular[kind] + ' configurado'}
          action={
            <Button className="primary" icon={Plus} onClick={() => void choose()}>
              Criar {singular[kind]}
            </Button>
          }
        >
          {kind === 'agents'
            ? 'Defina um papel, um runtime e as ferramentas que o agente poderá usar.'
            : kind === 'profiles'
              ? 'Reúna instruções, documentos e verificações reutilizáveis.'
              : 'Adicione uma integração local para este workspace.'}
        </Empty>
      )}
    </div>
  )
}
type NavItem = { label: string; tab?: string; target?: string; page?: 'agents' }
const settingsNav: { label: string; items: NavItem[] }[] = [
  { label: 'Geral', items: [{ label: 'Geral', tab: 'general', target: 'workspace' }] },
  { label: 'Aparência', items: [{ label: 'Aparência', tab: 'general', target: 'appearance' }] },
  { label: 'Editor', items: [{ label: 'Editor', tab: 'general', target: 'editor' }] },
  {
    label: 'IA',
    items: [
      { label: 'Provedores', tab: 'providers' },
      { label: 'Agentes e perfis', page: 'agents' },
      { label: 'Permissões dos agentes', tab: 'general', target: 'policy' },
    ],
  },
  { label: 'Projeto', items: [{ label: 'Arquivo do projeto', tab: 'general', target: 'versioned' }] },
  { label: 'Ambientes', items: [{ label: 'Ambientes', tab: 'environments' }] },
  {
    label: 'Avançado',
    items: [
      { label: 'Adaptadores', tab: 'adapters' },
      { label: 'Ferramentas e recursos', tab: 'general', target: 'tools' },
    ],
  },
]
function SettingsNav({ query, change }: { query: string; change: (q: string) => void }) {
  const tab = useApp((s) => s.settingsTab)
  const target = useApp((s) => s.settingsTarget)
  const current = (item: NavItem) =>
    !query && item.tab === tab && (tab !== 'general' || (target || 'workspace') === item.target)
  return (
    <nav className="settings-nav" aria-label="Categorias de configurações">
      <SearchBox query={query} change={change} />
      {settingsNav.map((group) => (
        <div key={group.label} role="group" aria-label={group.label}>
          {group.items.length > 1 && <h2>{group.label}</h2>}
          {group.items.map((item) => (
            <button
              key={item.label}
              aria-current={current(item) ? 'page' : undefined}
              onClick={() => {
                change('')
                if (item.page) navigate(item.page)
                else settings(item.tab, item.target)
              }}
            >
              {item.label}
            </button>
          ))}
        </div>
      ))}
    </nav>
  )
}
export default function Settings({ agents = false }: { agents?: boolean }) {
  const selected = useApp((s) => s.settingsTab)
  const [section, choose] = useState<Kind | 'general'>(agents ? 'agents' : (selected as Kind | 'general'))
  const [query, search] = useState('')
  useEffect(() => {
    if (!agents) choose(selected as Kind | 'general')
  }, [selected, agents])
  const tabs: (Kind | 'general')[] = ['agents', 'profiles']
  return (
    <section className="page">
      <PageTitle
        icon={agents ? Bot : Settings2}
        title={agents ? 'Agentes e perfis' : 'Configurações'}
        actions={
          <>
            {!agents && (
              <Button icon={ArrowLeft} onClick={() => navigate('editor')}>
                Voltar ao editor
              </Button>
            )}
            {agents && (
              <>
                <Button icon={CodeXml} onClick={() => settings()}>
                  Arquivo do projeto
                </Button>
                <div className="segments">
                  {tabs.map((t) => (
                    <button className={section === t ? 'selected' : ''} key={t} onClick={() => choose(t)}>
                      {labels[t as Kind]}
                    </button>
                  ))}
                </div>
              </>
            )}
          </>
        }
      />
      {agents ? (
        <Collection key={section} kind={section as Kind} />
      ) : (
        <div className="settings-layout">
          <SettingsNav query={query} change={search} />
          <div className="settings-main">
            {query.trim() ? (
              <SearchResults query={query} done={() => search('')} />
            ) : section === 'general' ? (
              <General />
            ) : (
              <Collection key={section} kind={section} />
            )}
          </div>
        </div>
      )}
    </section>
  )
}
