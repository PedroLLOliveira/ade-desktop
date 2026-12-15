import { useState } from 'react'
import { KeyRound, LoaderCircle, Plus, ScanSearch, Trash2 } from 'lucide-react'
import { call, confirmAction } from '../lib/bridge'
import { basename, fail, get, keyOf, message, runtimeOptions, useApp } from '../lib/store'
import type { Adapter, Agent, Config, Environment, Profile, Provider, Source } from '../lib/types'
import { Button, CheckList, Field, IconButton, Select } from './common'
import { capabilities } from './Composer'

export type Kind = 'agents' | 'profiles' | 'providers' | 'environments' | 'adapters'
export type Item = Agent | Profile | Provider | Environment | Adapter
export const labels: Record<Kind, string> = {
  agents: 'Agentes',
  profiles: 'Perfis',
  providers: 'Provedores',
  environments: 'Ambientes',
  adapters: 'Adaptadores',
}
export const singular: Record<Kind, string> = {
  agents: 'agente',
  profiles: 'perfil',
  providers: 'provedor',
  environments: 'ambiente',
  adapters: 'adaptador',
}

export function make(kind: Kind): Item {
  const id = kind.slice(0, -1) + '-' + crypto.randomUUID().slice(0, 6)
  const name = 'Novo ' + singular[kind]
  switch (kind) {
    case 'agents':
      return {
        id,
        name,
        role: 'Engenharia de software',
        prompt: '',
        runtime: 'claude',
        model: '',
        provider: '',
        output: '',
        tools: ['read', 'search', 'write'],
        sources: [],
        delegates: [],
        timeout: 600,
        interactionTimeout: 300,
        turns: 12,
        maxTokens: 4096,
        maxCost: null,
      }
    case 'profiles':
      return { id, name, instructions: '', sources: [], checks: [], required: [] }
    case 'providers':
      return {
        id,
        name,
        url: 'http://127.0.0.1:11434/v1',
        credential: '',
        models: [],
        inputPrice: null,
        outputPrice: null,
      }
    case 'environments':
      return {
        id,
        name,
        kind: 'docker',
        image: 'node:22-bookworm-slim',
        network: false,
        target: '',
        path: '',
        command: [],
      }
    case 'adapters':
      return { id, name, kind: 'acp', command: [], extensions: [], options: null }
  }
}
export function Lines({
  values,
  change,
  placeholder,
  rows = 3,
}: {
  values: string[]
  change: (s: string[]) => void
  placeholder?: string
  rows?: number
}) {
  return (
    <textarea
      className="code-input"
      rows={rows}
      value={values.join('\n')}
      placeholder={placeholder}
      onChange={(e) => change(e.target.value ? e.target.value.split('\n') : [])}
    />
  )
}

function Sources({ values, change }: { values: Source[]; change: (s: Source[]) => void }) {
  const ws = useApp((s) => s.workspace!)
  const [root, choose] = useState(String(get().layout.root))
  const [path, type] = useState('')
  const [skills, list] = useState<Source[]>([])
  const [busy, search] = useState(false)
  async function find() {
    search(true)
    try {
      const items = await call<Source[]>('skills', { workspace: ws.id })
      list(items)
      if (!items.length) message('Nenhum SKILL.md nas raízes do workspace.')
    } catch (e) {
      fail(e)
    } finally {
      search(false)
    }
  }
  const add = ({ root, path }: Source) => {
    if (!values.some((v) => keyOf(v) === keyOf({ root, path }))) change([...values, { root, path }])
    type('')
  }
  return (
    <section className="sources">
      <div className="row">
        <h3>Documentos e skills</h3>
        <div className="grow" />
        <Button
          className="flat small"
          icon={busy ? LoaderCircle : ScanSearch}
          disabled={busy}
          onClick={() => void find()}
        >
          Localizar skills
        </Button>
      </div>
      {values.map((v, i) => (
        <div className="source-line" key={keyOf(v)}>
          <code>
            {basename(ws.roots[v.root] || '?')} / {v.path}
          </code>
          <IconButton
            title="Remover documento"
            icon={Trash2}
            onClick={() => change(values.filter((_, idx) => idx !== i))}
          />
        </div>
      ))}
      <div className="row">
        <Select
          label="Raiz do documento"
          options={ws.roots.map((p, i) => ({ id: String(i), name: basename(p) }))}
          value={root}
          onChange={choose}
        />
        <input value={path} placeholder="docs/contrato.md" onChange={(e) => type(e.target.value)} />
        <IconButton
          title="Adicionar documento"
          icon={Plus}
          disabled={!path.trim()}
          onClick={() => add({ root: Number(root), path: path.trim() })}
        />
      </div>
      {!!skills.length && (
        <div className="found-skills">
          {skills.map((s) => (
            <button key={keyOf(s)} onClick={() => add(s)}>
              <Plus size={13} />
              {basename(ws.roots[s.root])} / {s.path}
            </button>
          ))}
        </div>
      )}
      <small>
        Apenas os arquivos escolhidos entram no contexto. Cada tentativa registra o hash e a revisão Git
        disponível.
      </small>
    </section>
  )
}
const availableTools = [
  { id: 'read', name: 'Ler arquivos' },
  { id: 'search', name: 'Buscar' },
  { id: 'write', name: 'Editar arquivos' },
  { id: 'command', name: 'Executar comandos' },
  { id: 'delegate', name: 'Delegar' },
]
type Props<T> = { item: T; change: (next: T) => void; config: Config }
export function AgentFields({ item: a, change, config }: Props<Agent>) {
  const update = (patch: Partial<Agent>) => change({ ...a, ...patch })
  const builtin = a.runtime === 'builtin'
  const provider = config.providers.find((p) => p.id === a.provider)
  return (
    <>
      <Field label="Papel">
        <input value={a.role} onChange={(e) => update({ role: e.target.value })} />
      </Field>
      <div className="form-grid">
        <Field label="Runtime">
          <Select
            label="Runtime do agente"
            value={a.runtime}
            options={runtimeOptions(config)}
            onChange={(runtime) =>
              update({
                runtime,
                provider: runtime === 'builtin' ? config.providers[0]?.id || '' : '',
                model: '',
              })
            }
          />
        </Field>
        {builtin && (
          <Field label="Provedor">
            <Select
              label="Provedor do agente"
              value={a.provider}
              empty="Selecionar"
              options={config.providers}
              onChange={(provider) => update({ provider })}
            />
          </Field>
        )}
        <Field
          label="Modelo"
          hint={
            builtin
              ? 'Use o identificador aceito pelo endpoint.'
              : 'Disponibilidade negociada com o runtime.'
          }
        >
          <input
            list="cfg-models"
            value={a.model}
            placeholder={builtin ? 'Nome do modelo' : 'Padrão do runtime'}
            onChange={(e) => update({ model: e.target.value })}
          />
          <datalist id="cfg-models">
            {provider?.models.map((m) => (
              <option key={m}>{m}</option>
            ))}
          </datalist>
        </Field>
      </div>
      <Field label="Instruções do agente">
        <textarea
          rows={5}
          value={a.prompt}
          onChange={(e) => update({ prompt: e.target.value })}
          placeholder="Objetivo, limites e decisões que devem ser documentadas…"
        />
      </Field>
      <Field label="Formato de saída">
        <input
          value={a.output}
          onChange={(e) => update({ output: e.target.value })}
          placeholder="Relatório em Markdown com evidências por arquivo"
        />
      </Field>
      <section>
        <h3>Ferramentas permitidas</h3>
        <CheckList
          values={a.tools}
          options={[
            ...availableTools.filter((t) => builtin || t.id !== 'delegate'),
            ...(builtin
              ? config.adapters
                  .filter((t) => t.kind === 'mcp')
                  .map((t) => ({ id: 'mcp:' + t.id, name: 'MCP · ' + t.name }))
              : []),
          ]}
          onChange={(tools) => update({ tools })}
        />
        <small>
          A política e o modo de acesso também limitam as ferramentas. CLIs externos mantêm os próprios
          controles.
        </small>
      </section>
      {builtin && a.tools.includes('delegate') && (
        <section>
          <h3>Destinos de delegação</h3>
          <CheckList
            options={config.agents.filter((b) => b.id !== a.id)}
            values={a.delegates}
            onChange={(delegates) => update({ delegates })}
          />
        </section>
      )}
      <Sources values={a.sources} change={(sources) => update({ sources })} />
      <h3>Limites</h3>
      <div className="form-grid">
        <Field label="Tempo (segundos)">
          <input
            type="number"
            min="1"
            max="86400"
            value={a.timeout}
            onChange={(e) => update({ timeout: Number(e.target.value) })}
          />
        </Field>
        <Field
          label="Espera por resposta (segundos)"
          hint="Um pedido sem resposta expira e conta como recusa. Fica abaixo do tempo da execução."
        >
          <input
            type="number"
            min="1"
            max="86400"
            value={a.interactionTimeout}
            onChange={(e) => update({ interactionTimeout: Number(e.target.value) })}
          />
        </Field>
        <Field label="Turnos (ADE e Claude)">
          <input
            type="number"
            min="1"
            max="200"
            value={a.turns}
            onChange={(e) => update({ turns: Number(e.target.value) })}
          />
        </Field>
        <Field label="Tokens de saída por turno (ADE)">
          <input
            type="number"
            min="1"
            value={a.maxTokens}
            onChange={(e) => update({ maxTokens: Number(e.target.value) })}
          />
        </Field>
        <Field label="Orçamento (US$)">
          <input
            type="number"
            min="0"
            step="any"
            placeholder="Sem limite"
            value={a.maxCost ?? ''}
            onChange={(e) => update({ maxCost: e.target.value ? Number(e.target.value) : null })}
          />
        </Field>
      </div>
    </>
  )
}
export function ProfileFields({ item: p, change }: Props<Profile>) {
  return (
    <>
      <Field label="Instruções de engenharia">
        <textarea
          rows={6}
          value={p.instructions}
          onChange={(e) => change({ ...p, instructions: e.target.value })}
          placeholder="Convenções e critérios da equipe"
        />
      </Field>
      <Sources values={p.sources} change={(sources) => change({ ...p, sources })} />
      <Field
        label="Verificações"
        hint="Um comando por linha, sem shell implícito. Cada execução pede autorização."
      >
        <Lines values={p.checks} change={(checks) => change({ ...p, checks })} placeholder="npm test" />
      </Field>
      <section>
        <h3>Capacidades obrigatórias</h3>
        <CheckList
          options={capabilities}
          values={p.required}
          onChange={(required) => change({ ...p, required })}
        />
      </section>
    </>
  )
}
export function ProviderFields({ item: p, change, config }: Props<Provider>) {
  const [secret, type] = useState('')
  const saved = config.providers.find((v) => v.id === p.id)
  const stored = !!p.credential && saved?.credential === p.credential && saved?.url === p.url
  const save = async (remove = false) => {
    if (
      remove &&
      !(await confirmAction('Remover a credencial deste endpoint do cofre do sistema?', 'Remover'))
    )
      return
    await call('credential', { id: p.id, workspace: get().workspace!.id, value: secret, delete: remove })
    type('')
    message(remove ? 'Credencial removida.' : 'Credencial salva no cofre do sistema.')
  }
  return (
    <>
      <Field
        label="URL base compatível com OpenAI"
        hint="O runtime ADE usa /chat/completions com streaming. Use HTTPS para endpoints remotos."
      >
        <input value={p.url} onChange={(e) => change({ ...p, url: e.target.value })} />
      </Field>
      <Field label="Modelos" hint="Um identificador por linha.">
        <Lines values={p.models} change={(models) => change({ ...p, models })} />
      </Field>
      <div className="form-grid">
        <Field label="US$ por milhão de tokens de entrada">
          <input
            type="number"
            min="0"
            step="any"
            placeholder="Desconhecido"
            value={p.inputPrice ?? ''}
            onChange={(e) => change({ ...p, inputPrice: e.target.value ? Number(e.target.value) : null })}
          />
        </Field>
        <Field label="US$ por milhão de tokens de saída">
          <input
            type="number"
            min="0"
            step="any"
            placeholder="Desconhecido"
            value={p.outputPrice ?? ''}
            onChange={(e) => change({ ...p, outputPrice: e.target.value ? Number(e.target.value) : null })}
          />
        </Field>
      </div>
      <Field
        label="Referência de credencial"
        hint="Salve a configuração antes de gravar o segredo. A chave fica vinculada a esta URL."
      >
        <input
          value={p.credential}
          placeholder="ID opcional, por exemplo equipe-dev"
          onChange={(e) => change({ ...p, credential: e.target.value })}
        />
      </Field>
      {stored && (
        <div className="row">
          <input
            type="password"
            autoComplete="off"
            placeholder="Chave de API"
            value={secret}
            onChange={(e) => type(e.target.value)}
          />
          <Button icon={KeyRound} disabled={!secret} onClick={() => void save().catch(fail)}>
            Salvar no cofre
          </Button>
          <IconButton
            title="Remover credencial"
            icon={Trash2}
            onClick={() => void save(true).catch(fail)}
          />
        </div>
      )}
    </>
  )
}
const envTypes = [
  { id: 'local', name: 'Host local' },
  { id: 'docker', name: 'Docker' },
  { id: 'devcontainer', name: 'Dev Container' },
  { id: 'ssh', name: 'SSH' },
  { id: 'wsl', name: 'WSL' },
  { id: 'extension', name: 'Extensão' },
]
export function EnvironmentFields({ item: e, change }: Props<Environment>) {
  return (
    <>
      <Field label="Tipo">
        <Select
          label="Tipo do ambiente"
          options={envTypes}
          value={e.kind}
          disabled={e.id === 'local'}
          onChange={(kind) => change({ ...e, kind: kind as Environment['kind'] })}
        />
      </Field>
      {e.kind === 'docker' && (
        <>
          <Field
            label="Imagem Docker local"
            hint="A imagem deve conter o CLI e as ferramentas do projeto. A ADE monta a pasta em /workspace."
          >
            <input value={e.image} onChange={(v) => change({ ...e, image: v.target.value })} />
          </Field>
          <label className="check">
            <input
              type="checkbox"
              checked={e.network}
              onChange={(v) => change({ ...e, network: v.target.checked })}
            />
            Permitir rede no container
          </label>
        </>
      )}
      {['ssh', 'wsl'].includes(e.kind) && (
        <Field label={e.kind === 'ssh' ? 'Destino SSH' : 'Distribuição WSL'}>
          <input
            value={e.target}
            placeholder={e.kind === 'ssh' ? 'usuario@host' : 'Ubuntu'}
            onChange={(v) => change({ ...e, target: v.target.value })}
          />
        </Field>
      )}
      {['ssh', 'wsl', 'devcontainer', 'extension'].includes(e.kind) && (
        <>
          <Field
            label="Caminho absoluto no ambiente"
            hint="Os arquivos e processos do ambiente usam esse checkout. A pasta local permanece independente."
          >
            <input
              value={e.path}
              placeholder="/workspace"
              onChange={(v) => change({ ...e, path: v.target.value })}
            />
          </Field>
          <Field
            label="CLI auxiliar no ambiente"
            hint="Instale a CLI ade no destino para acessar arquivos e registrar mudanças. Informe o executável e argumentos adicionais, um por linha."
          >
            <Lines
              values={e.helper || []}
              rows={2}
              placeholder="ade"
              change={(helper) => change({ ...e, helper })}
            />
          </Field>
        </>
      )}
      {e.kind === 'extension' && (
        <Field label="Executável e argumentos, um por linha">
          <Lines values={e.command} change={(command) => change({ ...e, command })} />
        </Field>
      )}
      {e.kind === 'local' && (
        <div className="notice">
          O processo local herda o acesso da sua conta. Uma cópia de trabalho separa alterações, mas não
          restringe o acesso ao sistema.
        </div>
      )}
    </>
  )
}
const protocols = [
  { id: 'acp', name: 'Agente ACP' },
  { id: 'cli', name: 'CLI por stdin' },
  { id: 'provider', name: 'Provedor por processo v1' },
  { id: 'mcp', name: 'Servidor MCP' },
  { id: 'lsp', name: 'Servidor LSP' },
  { id: 'dap', name: 'Depurador DAP' },
]
export function AdapterFields({ item: a, change }: Props<Adapter>) {
  return (
    <>
      <Field label="Protocolo">
        <Select
          label="Protocolo do adaptador"
          value={a.kind}
          options={protocols}
          onChange={(kind) => change({ ...a, kind: kind as Adapter['kind'] })}
        />
      </Field>
      <Field
        label="Executável e argumentos"
        hint="Um por linha. Use apenas programas confiáveis. Não inclua chaves ou senhas."
      >
        <Lines
          rows={5}
          values={a.command}
          placeholder={'typescript-language-server\n--stdio'}
          change={(command) => change({ ...a, command })}
        />
      </Field>
      {a.kind === 'lsp' && (
        <Field label="Extensões, uma por linha">
          <Lines
            placeholder={'ts\ntsx\njs'}
            values={a.extensions}
            change={(extensions) => change({ ...a, extensions })}
          />
        </Field>
      )}
      {['lsp', 'dap'].includes(a.kind) && (
        <small>Configure opções adicionais no campo options do JSON.</small>
      )}
    </>
  )
}
