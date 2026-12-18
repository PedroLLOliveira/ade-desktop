import type { Config, Policy, Source } from './types'

export type CollectionKey = 'agents' | 'profiles' | 'environments' | 'providers' | 'adapters'
export interface ImportChange {
  kind: CollectionKey
  added: string[]
  changed: string[]
  removed: string[]
  /** Ids of the added and changed items. */
  touched: string[]
}
export interface ImportCommand {
  origin: string
  status: 'novo' | 'alterado'
  command: string
}
export interface ImportReach {
  origin: string
  status: 'novo' | 'alterado'
  /** A project file the item reads, or the address that receives prompts and context. */
  text: string
}
export interface ImportSummary {
  changes: ImportChange[]
  commands: ImportCommand[]
  /** Plain-language permissions of new or changed agents, and of adapters that start programs. */
  permissions: { origin: string; text: string }[]
  /** Files agents and profiles read, and where a provider sends the context. */
  reach: ImportReach[]
  policy: { label: string; from: string; to: string }[]
  unchanged: boolean
}

export const collectionNames: Record<CollectionKey, string> = {
  agents: 'Agentes',
  profiles: 'Perfis',
  environments: 'Ambientes',
  providers: 'Provedores',
  adapters: 'Adaptadores',
}
const singularNames: Record<CollectionKey, string> = {
  agents: 'Agente',
  profiles: 'Perfil',
  environments: 'Ambiente',
  providers: 'Provedor',
  adapters: 'Adaptador',
}
const toolText: Record<string, string> = {
  read: 'ler arquivos',
  search: 'buscar no projeto',
  write: 'editar arquivos',
  command: 'executar comandos',
  delegate: 'delegar a outros agentes',
}
const policyText: Record<keyof Policy, string> = {
  write: 'Agentes em modo de escrita',
  commands: 'Comandos e MCP para agentes',
  requireSandbox: 'Isolamento em container',
  offline: 'Container sem rede',
  denyFlowTransfers: 'Bloquear transferências entre etapas',
  concurrency: 'Tarefas em paralelo',
  retentionDays: 'Retenção em dias',
}
const adapterWhen: Record<string, string> = {
  acp: 'quando um agente externo é escolhido em uma tarefa',
  cli: 'quando um agente externo é escolhido em uma tarefa',
  provider: 'quando um agente que usa esse provedor é executado',
  mcp: 'quando um agente com essa ferramenta é executado',
  dap: 'ao iniciar uma depuração',
}
/** Imported adapters are active unless the file marks them disabled. */
function adapterPermission(a: Config['adapters'][number]) {
  const when =
    a.kind === 'lsp'
      ? 'ao abrir arquivos ' +
        (a.extensions.map((x) => '.' + x.replace(/^\./, '')).join(', ') || 'compatíveis')
      : adapterWhen[a.kind] || 'quando usado'
  return (
    (a.disabled ? 'Importado desativado. ' : 'Fica ativo após a importação. ') +
    'Inicia um programa local ' +
    when +
    '.'
  )
}
const show = (v: unknown) => (typeof v === 'boolean' ? (v ? 'Ativado' : 'Desativado') : String(v))
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)
const name = (item: { id: string; name: string }) => item.name || item.id

/** Compares the configuration being imported with the current one. Nothing here runs or saves. */
export function summarizeImport(current: Config, next: Config): ImportSummary {
  const changes: ImportChange[] = []
  const commands: ImportCommand[] = []
  const permissions: ImportSummary['permissions'] = []
  const reach: ImportReach[] = []
  for (const kind of Object.keys(collectionNames) as CollectionKey[]) {
    const before = new Map(current[kind].map((i) => [i.id, i]))
    const after = new Map(next[kind].map((i) => [i.id, i]))
    const change: ImportChange = { kind, added: [], changed: [], removed: [], touched: [] }
    for (const [id, item] of after) {
      const old = before.get(id)
      if (old && same(old, item)) continue
      const status = old ? 'alterado' : 'novo'
      ;(old ? change.changed : change.added).push(name(item))
      change.touched.push(id)
      const origin = singularNames[kind] + ' “' + name(item) + '”'
      const lines: string[] = []
      if (kind === 'adapters' || kind === 'environments')
        lines.push(
          ...((item as { command: string[] }).command.length
            ? [(item as { command: string[] }).command.join(' ')]
            : []),
        )
      if (kind === 'environments') {
        const env = item as Config['environments'][number]
        if (env.kind === 'docker')
          lines.push('docker · imagem ' + env.image + (env.network ? ' · com rede' : ''))
        if (env.kind === 'ssh' || env.kind === 'wsl') lines.push(env.kind + ' · ' + env.target)
      }
      if (kind === 'profiles') lines.push(...(item as Config['profiles'][number]).checks)
      for (const command of lines) commands.push({ origin, status, command })
      if (kind === 'agents') {
        const tools = (item as Config['agents'][number]).tools.map((t) =>
          t.startsWith('mcp:') ? 'usar o servidor MCP ' + t.slice(4) : toolText[t] || t,
        )
        permissions.push({
          origin,
          text: tools.length ? 'Pode ' + tools.join(', ') + '.' : 'Sem ferramentas.',
        })
      }
      if (kind === 'adapters')
        permissions.push({ origin, text: adapterPermission(item as Config['adapters'][number]) })
      for (const source of (item as { sources?: Source[] }).sources || [])
        reach.push({ origin, status, text: 'lê ' + source.path + ' (pasta ' + (source.root + 1) + ')' })
      if (kind === 'providers')
        reach.push({
          origin,
          status,
          text: 'envia o contexto das tarefas para ' + (item as Config['providers'][number]).url,
        })
    }
    for (const [id, item] of before) if (!after.has(id)) change.removed.push(name(item))
    if (change.added.length || change.changed.length || change.removed.length) changes.push(change)
  }
  const policy = (Object.keys(policyText) as (keyof Policy)[])
    .filter((k) => current.policy[k] !== next.policy[k])
    .map((k) => ({ label: policyText[k], from: show(current.policy[k]), to: show(next.policy[k]) }))
  return { changes, commands, permissions, reach, policy, unchanged: !changes.length && !policy.length }
}
