import { describe, expect, it } from 'vitest'
import { summarizeImport } from './configImport'
import { defaultPolicy } from './settingsCatalog'
import type { Agent, Config } from './types'

const agent = (id: string, tools: string[]): Agent => ({
  id,
  name: 'Agente ' + id,
  role: '',
  runtime: 'builtin',
  model: '',
  provider: '',
  prompt: '',
  output: '',
  tools,
  sources: [],
  delegates: [],
  timeout: 600,
  interactionTimeout: 300,
  turns: 12,
  maxTokens: 4096,
  maxCost: null,
})
const base = (patch: Partial<Config> = {}): Config => ({
  version: 1,
  agents: [],
  profiles: [],
  environments: [],
  providers: [],
  adapters: [],
  policy: { ...defaultPolicy },
  ...patch,
})

describe('resumo da importação', () => {
  it('não acusa mudança quando a configuração é igual', () => {
    const cfg = base({ agents: [agent('a', ['read'])] })
    expect(summarizeImport(cfg, structuredClone(cfg)).unchanged).toBe(true)
  })
  it('separa novos, alterados e removidos', () => {
    const current = base({ agents: [agent('a', ['read']), agent('b', ['read'])] })
    const next = base({ agents: [agent('a', ['read', 'write']), agent('c', ['read'])] })
    const [change] = summarizeImport(current, next).changes
    expect(change).toMatchObject({
      kind: 'agents',
      added: ['Agente c'],
      changed: ['Agente a'],
      removed: ['Agente b'],
    })
  })
  it('lista comandos de adaptadores, ambientes e verificações dos perfis', () => {
    const next = base({
      adapters: [
        {
          id: 'm',
          name: 'Meu MCP',
          kind: 'mcp',
          command: ['node', 'server.js'],
          extensions: [],
          options: null,
        },
      ],
      environments: [
        {
          id: 'd',
          name: 'Docker',
          kind: 'docker',
          image: 'node:22',
          target: '',
          path: '',
          network: true,
          command: [],
        },
      ],
      profiles: [
        { id: 'p', name: 'Equipe', instructions: '', sources: [], checks: ['npm test'], required: [] },
      ],
    })
    const { commands, permissions } = summarizeImport(base(), next)
    expect(commands.map((c) => c.command)).toEqual([
      'npm test',
      'docker · imagem node:22 · com rede',
      'node server.js',
    ])
    expect(commands.every((c) => c.status === 'novo')).toBe(true)
    expect(permissions.some((p) => p.text.includes('Fica ativo após a importação'))).toBe(true)
  })
  it('traduz ferramentas dos agentes novos e alterados em permissões', () => {
    const { permissions } = summarizeImport(
      base(),
      base({ agents: [agent('a', ['read', 'command', 'mcp:x'])] }),
    )
    expect(permissions).toEqual([
      { origin: 'Agente “Agente a”', text: 'Pode ler arquivos, executar comandos, usar o servidor MCP x.' },
    ])
  })
  it('mostra a política que muda, com valor atual e novo', () => {
    const next = base({ policy: { ...defaultPolicy, commands: true, retentionDays: 0 } })
    expect(summarizeImport(base(), next).policy).toEqual([
      { label: 'Comandos e MCP para agentes', from: 'Desativado', to: 'Ativado' },
      { label: 'Retenção em dias', from: '30', to: '0' },
    ])
  })
  it('diz quando um adaptador LSP inicia e se veio desativado', () => {
    const lsp = {
      id: 'l',
      name: 'TS',
      kind: 'lsp' as const,
      command: ['tsls'],
      extensions: ['ts', '.tsx'],
      options: null,
    }
    const { permissions } = summarizeImport(
      base(),
      base({ adapters: [lsp, { ...lsp, id: 'm', disabled: true }] }),
    )
    expect(permissions[0].text).toBe(
      'Fica ativo após a importação. Inicia um programa local ao abrir arquivos .ts, .tsx.',
    )
    expect(permissions[1].text).toMatch(/^Importado desativado\./)
  })
  it('mostra arquivos lidos por agentes e perfis e o endereço de cada provedor novo', () => {
    const a = { ...agent('a', ['read']), sources: [{ root: 0, path: 'docs/contrato.md' }] }
    const provider = {
      id: 'p',
      name: 'Remoto',
      url: 'https://modelos.exemplo/v1',
      credential: '',
      models: [],
      inputPrice: null,
      outputPrice: null,
    }
    const { reach } = summarizeImport(base(), base({ agents: [a], providers: [provider] }))
    expect(reach.map((r) => r.text)).toEqual([
      'lê docs/contrato.md (pasta 1)',
      'envia o contexto das tarefas para https://modelos.exemplo/v1',
    ])
    const changed = summarizeImport(
      base({ providers: [provider] }),
      base({ providers: [{ ...provider, url: 'https://outro.exemplo/v1' }] }),
    )
    expect(changed.reach).toEqual([
      {
        origin: 'Provedor “Remoto”',
        status: 'alterado',
        text: 'envia o contexto das tarefas para https://outro.exemplo/v1',
      },
    ])
  })
})
