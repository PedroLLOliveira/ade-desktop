import { describe, expect, it } from 'vitest'
import { defaultLayout } from './store'
import {
  defaultPolicy,
  isDefault,
  searchSettings,
  settingOptions,
  type SettingState,
} from './settingsCatalog'
import type { Config } from './types'

const config = {
  agents: [],
  profiles: [],
  environments: [],
  providers: [],
  adapters: [],
  policy: defaultPolicy,
} as unknown as Config
const state = (patch: Partial<SettingState['layout']> = {}): SettingState => ({
  layout: { ...defaultLayout, ...patch },
  config,
})
const ids = (query: string) => searchSettings(query).map((o) => o.id)

describe('catálogo de configurações', () => {
  it('acha importação e quebra de linha sem depender de acento ou da palavra exata', () => {
    expect(ids('importação')).toContain('versioned')
    expect(ids('importacao')).toContain('versioned')
    expect(ids('quebra de linha')).toEqual(['wrap'])
    expect(ids('QUEBRAR')).toContain('wrap')
    expect(ids('configuração do projeto')).toContain('versioned')
  })
  it('não devolve resultados para o que não existe', () => {
    expect(ids('zzz')).toEqual([])
  })
  it('fixa a política padrão igual à do núcleo', () => {
    expect(defaultPolicy).toEqual({
      concurrency: 3,
      write: true,
      commands: false,
      requireSandbox: false,
      offline: false,
      denyFlowTransfers: false,
      retentionDays: 30,
    })
  })
  it('reconhece valor padrão e a diferença', () => {
    const wrap = settingOptions.find((o) => o.id === 'wrap')!
    expect(isDefault(wrap, state())).toBe(true)
    expect(isDefault(wrap, state({ wrap: true }))).toBe(false)
    expect(wrap.restore).toEqual({ layout: { wrap: false } })
    const density = settingOptions.find((o) => o.id === 'density')!
    expect(isDefault(density, state({ density: 'compact' }))).toBe(false)
  })
  it('o padrão do catálogo coincide com o layout inicial', () => {
    const initial = state()
    for (const o of settingOptions.filter((o) => o.restore?.layout))
      expect(o.value!(initial), o.id).toBe(o.defaultValue)
  })
  it('cada opção informa escopo, efeito e destino; só a chave e as ferramentas são globais', () => {
    for (const o of settingOptions) expect(o.effect && o.open && o.purpose).toBeTruthy()
    expect(settingOptions.filter((o) => o.scope === 'global').map((o) => o.id)).toEqual([
      'credential',
      'tools',
    ])
  })
})
