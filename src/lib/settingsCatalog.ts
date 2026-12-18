import type { Config, Layout, Policy } from './types'

export type SettingScope = 'project' | 'global'
export type SettingCategory = 'Geral' | 'Aparência' | 'Editor' | 'IA' | 'Projeto' | 'Ambientes' | 'Avançado'
export type SettingState = { layout: Layout; config: Config }
export type SettingTarget = { tab: string; target?: string } | { page: 'agents' }

export interface SettingOption {
  id: string
  category: SettingCategory
  label: string
  /** What the option is for, in one line. */
  purpose: string
  keywords: string[]
  scope: SettingScope
  effect: string
  open: SettingTarget
  value?: (s: SettingState) => string
  defaultValue?: string
  /** Applying this patch restores the default. Absent when the option has no stored value. */
  restore?: { layout?: Partial<Layout>; policy?: Partial<Policy> }
}

/** Mirrors `Policy::default()` in crates/ade-core/src/types.rs. Both sides pin the same literal in tests. */
export const defaultPolicy: Policy = {
  concurrency: 3,
  write: true,
  commands: false,
  requireSandbox: false,
  offline: false,
  denyFlowTransfers: false,
  retentionDays: 30,
}

const yes = (on: boolean) => (on ? 'Ativado' : 'Desativado')
const fromPolicy = <K extends keyof Policy>(key: K, show: (v: Policy[K]) => string) => ({
  value: (s: SettingState) => show(s.config.policy[key]),
  defaultValue: show(defaultPolicy[key]),
  restore: { policy: { [key]: defaultPolicy[key] } },
})
const projectEffect = 'Vale para as próximas execuções deste projeto.'

export const settingOptions: SettingOption[] = [
  {
    id: 'workspace',
    category: 'Geral',
    label: 'Confiança no projeto',
    purpose: 'Permite executar comandos, terminal e agentes nas pastas do projeto.',
    keywords: ['confiar', 'workspace', 'revogar', 'restrita', 'permissao', 'pastas'],
    scope: 'project',
    effect: 'Sem confiança, o projeto abre em execução restrita.',
    open: { tab: 'general', target: 'workspace' },
  },
  {
    id: 'density',
    category: 'Aparência',
    label: 'Densidade da interface',
    purpose: 'Escolhe entre espaçamento confortável ou compacto.',
    keywords: ['espacamento', 'compacta', 'confortavel', 'tamanho', 'controles', 'aparencia', 'tema'],
    scope: 'project',
    effect: 'Muda altura e espaçamento dos controles na hora.',
    open: { tab: 'general', target: 'appearance' },
    value: (s) => (s.layout.density === 'compact' ? 'Compacta' : 'Confortável'),
    defaultValue: 'Confortável',
    restore: { layout: { density: 'comfortable' } },
  },
  {
    id: 'zoom',
    category: 'Aparência',
    label: 'Zoom da interface',
    purpose: 'Amplia ou reduz toda a janela.',
    keywords: ['ampliar', 'reduzir', 'escala', 'ctrl', 'aumentar', 'diminuir'],
    scope: 'project',
    effect: 'Muda o tamanho de toda a interface na hora.',
    open: { tab: 'general', target: 'appearance' },
    value: (s) => Math.round((s.layout.zoom || 1) * 100) + '%',
    defaultValue: '100%',
    restore: { layout: { zoom: 1 } },
  },
  {
    id: 'fontSize',
    category: 'Editor',
    label: 'Tamanho da fonte do editor',
    purpose: 'Define o tamanho do texto do código.',
    keywords: ['fonte', 'letra', 'texto', 'codigo', 'tamanho'],
    scope: 'project',
    effect: 'Muda o texto de todas as abas abertas na hora.',
    open: { tab: 'general', target: 'editor' },
    value: (s) => s.layout.fontSize + ' px',
    defaultValue: '14 px',
    restore: { layout: { fontSize: 14 } },
  },
  {
    id: 'wrap',
    category: 'Editor',
    label: 'Quebrar linhas longas',
    purpose: 'Mostra linhas longas em várias linhas em vez de rolar na horizontal.',
    keywords: ['quebra de linha', 'quebrar', 'wrap', 'rolagem', 'linhas longas', 'alt z'],
    scope: 'project',
    effect: 'Muda a exibição de todas as abas na hora. O arquivo não é alterado.',
    open: { tab: 'general', target: 'editor' },
    value: (s) => yes(s.layout.wrap),
    defaultValue: 'Desativado',
    restore: { layout: { wrap: false } },
  },
  {
    id: 'index',
    category: 'Editor',
    label: 'Indexar nomes de arquivos',
    purpose: 'Mantém os nomes dos arquivos em memória para abrir arquivos mais rápido com Ctrl P.',
    keywords: ['indice', 'indexar', 'ctrl p', 'buscar arquivo', 'busca', 'nomes', 'memoria'],
    scope: 'project',
    effect: 'O conteúdo permanece no disco. O índice se atualiza na próxima busca.',
    open: { tab: 'general', target: 'editor' },
  },
  {
    id: 'providers',
    category: 'IA',
    label: 'Provedores de IA',
    purpose: 'Endereço, modelos, chave protegida e teste de conexão de cada provedor.',
    keywords: [
      'provedor',
      'modelo',
      'chave',
      'api',
      'openai',
      'anthropic',
      'ollama',
      'endpoint',
      'conexao',
    ],
    scope: 'project',
    effect: 'Vale para os agentes deste projeto que usam o provedor.',
    open: { tab: 'providers' },
    value: (s) => s.config.providers.length + ' cadastrado(s)',
  },
  {
    id: 'credential',
    category: 'IA',
    label: 'Chave de API',
    purpose: 'Guarda a chave de um provedor no cofre do sistema. Ela nunca volta para a tela.',
    keywords: ['senha', 'segredo', 'token', 'cofre', 'credencial', 'protegida'],
    scope: 'global',
    effect: 'Vale para todo projeto que use a mesma referência e a mesma URL.',
    open: { tab: 'providers' },
  },
  {
    id: 'agents',
    category: 'IA',
    label: 'Agentes e perfis',
    purpose: 'Papel, instruções, ferramentas e limites de cada agente.',
    keywords: ['agente', 'perfil', 'instrucoes', 'ferramentas', 'limites', 'orbita', 'ativar'],
    scope: 'project',
    effect: 'Salvar disponibiliza o agente. Ele só roda quando você o escolhe em uma tarefa.',
    open: { page: 'agents' },
    value: (s) => s.config.agents.length + ' agente(s)',
  },
  {
    id: 'write',
    category: 'IA',
    label: 'Agentes em modo de escrita',
    purpose: 'Permite que agentes proponham alterações em arquivos.',
    keywords: ['permissoes', 'escrita', 'escrever', 'politica', 'editar'],
    scope: 'project',
    effect: projectEffect,
    open: { tab: 'general', target: 'policy' },
    ...fromPolicy('write', yes),
  },
  {
    id: 'commands',
    category: 'IA',
    label: 'Comandos e MCP para agentes',
    purpose: 'Disponibiliza ao runtime ADE a execução de comandos e servidores MCP.',
    keywords: ['permissoes', 'executar', 'shell', 'mcp', 'politica'],
    scope: 'project',
    effect: projectEffect,
    open: { tab: 'general', target: 'policy' },
    ...fromPolicy('commands', yes),
  },
  {
    id: 'requireSandbox',
    category: 'IA',
    label: 'Isolamento em container',
    purpose: 'Exige container para executar os agentes.',
    keywords: ['sandbox', 'docker', 'isolar', 'permissoes', 'politica'],
    scope: 'project',
    effect: projectEffect,
    open: { tab: 'general', target: 'policy' },
    ...fromPolicy('requireSandbox', yes),
  },
  {
    id: 'offline',
    category: 'IA',
    label: 'Container sem rede',
    purpose: 'Exige que o container dos agentes não tenha acesso à rede.',
    keywords: ['offline', 'rede', 'internet', 'permissoes', 'politica'],
    scope: 'project',
    effect: projectEffect,
    open: { tab: 'general', target: 'policy' },
    ...fromPolicy('offline', yes),
  },
  {
    id: 'denyFlowTransfers',
    category: 'IA',
    label: 'Bloquear transferências em fluxos',
    purpose: 'Impede o compartilhamento de contexto entre etapas com transferência revisável.',
    keywords: ['politica', 'fluxo', 'transferencia', 'contexto'],
    scope: 'project',
    effect: projectEffect,
    open: { tab: 'general', target: 'policy' },
    ...fromPolicy('denyFlowTransfers', (value) => yes(!!value)),
  },
  {
    id: 'concurrency',
    category: 'IA',
    label: 'Tarefas em paralelo',
    purpose: 'Limita quantas execuções de agentes rodam ao mesmo tempo.',
    keywords: ['paralelo', 'simultaneas', 'concorrencia', 'fila', 'limite', 'politica'],
    scope: 'project',
    effect: projectEffect,
    open: { tab: 'general', target: 'policy' },
    ...fromPolicy('concurrency', String),
  },
  {
    id: 'retentionDays',
    category: 'IA',
    label: 'Retenção das tentativas',
    purpose: 'Define por quantos dias as tentativas e cópias isoladas ficam guardadas.',
    keywords: ['dias', 'limpar', 'expiradas', 'historico', 'apagar', 'retencao', 'politica'],
    scope: 'project',
    effect: 'A limpeza continua manual. Só tentativas expiradas entram nela.',
    open: { tab: 'general', target: 'policy' },
    ...fromPolicy('retentionDays', (v) => (v ? v + ' dias' : 'Ilimitada')),
  },
  {
    id: 'versioned',
    category: 'Projeto',
    label: 'Importar configuração do projeto',
    purpose: 'Lê um arquivo de configuração, mostra o que muda e só importa depois da sua revisão.',
    keywords: [
      'importacao',
      'importar',
      'json',
      'arquivo versionavel',
      'revisar',
      'gravar',
      'exportar',
      'config',
    ],
    scope: 'project',
    effect:
      'Importar grava as definições no projeto. Nenhum agente é ativado e nenhum comando roda na importação.',
    open: { tab: 'general', target: 'versioned' },
  },
  {
    id: 'environments',
    category: 'Ambientes',
    label: 'Ambientes de execução',
    purpose: 'Host local, Docker, Dev Container, SSH ou WSL usados pelas tarefas.',
    keywords: ['docker', 'container', 'ssh', 'wsl', 'devcontainer', 'local', 'ambiente'],
    scope: 'project',
    effect: 'Vale para as próximas execuções deste projeto.',
    open: { tab: 'environments' },
    value: (s) => s.config.environments.length + ' cadastrado(s)',
  },
  {
    id: 'adapters',
    category: 'Avançado',
    label: 'Adaptadores',
    purpose: 'Programas externos: agentes ACP, CLI, servidores MCP, LSP e depuradores.',
    keywords: ['acp', 'cli', 'mcp', 'lsp', 'dap', 'extensao', 'protocolo', 'manifesto', 'desativar'],
    scope: 'project',
    effect: 'Mudanças reiniciam os servidores do projeto.',
    open: { tab: 'adapters' },
    value: (s) => s.config.adapters.length + ' cadastrado(s)',
  },
  {
    id: 'tools',
    category: 'Avançado',
    label: 'Ferramentas detectadas',
    purpose: 'Programas encontrados no PATH deste computador, como git, docker e node.',
    keywords: ['path', 'git', 'docker', 'node', 'instalado', 'recursos', 'memoria', 'cpu'],
    scope: 'global',
    effect: 'Somente leitura.',
    open: { tab: 'general', target: 'tools' },
  },
]

export const settingCategories: SettingCategory[] = [
  'Geral',
  'Aparência',
  'Editor',
  'IA',
  'Projeto',
  'Ambientes',
  'Avançado',
]
export const scopeLabel: Record<SettingScope, string> = { project: 'Projeto', global: 'Todos os projetos' }

export const fold = (text: string) => text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()
const stem = (word: string) => word.slice(0, Math.max(5, word.length - 3))

/** Every word must match some part of the text, ignoring accents and word endings. */
export function matchesText(haystack: string, query: string) {
  const words = fold(query).split(/\s+/).filter(Boolean)
  const text = fold(haystack)
  return words.every((w) => text.includes(w) || (w.length > 5 && text.includes(stem(w))))
}
export const matchesSetting = (option: SettingOption, query: string) =>
  matchesText([option.label, option.purpose, option.category, ...option.keywords].join(' '), query)
export const searchSettings = (query: string, options = settingOptions) =>
  options.filter((o) => matchesSetting(o, query))

export const isDefault = (o: SettingOption, s: SettingState) =>
  !o.value || o.defaultValue === undefined || o.value(s) === o.defaultValue
