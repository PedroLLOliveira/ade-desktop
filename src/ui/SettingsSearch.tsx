import { composingText } from '../lib/shortcuts'
import { RotateCcw, Search } from 'lucide-react'
import { fail, useApp } from '../lib/store'
import {
  isDefault,
  scopeLabel,
  searchSettings,
  settingOptions,
  type SettingOption,
} from '../lib/settingsCatalog'
import { openSetting, restoreSetting } from '../lib/settingsActions'
import { Button } from './common'

/** Scope, value, default, effect and restore for one option, shown under it and in search results. */
export function SettingMeta({ id, blocked }: { id: string; blocked?: string }) {
  const layout = useApp((s) => s.layout)
  const config = useApp((s) => s.config!)
  const option = settingOptions.find((o) => o.id === id)!
  const state = { layout, config }
  const changed = !isDefault(option, state)
  return (
    <div className="setting-meta" data-setting={id}>
      <span className={'scope-badge ' + option.scope}>{scopeLabel[option.scope]}</span>
      {option.value && (
        <span>
          Atual: <b>{option.value(state)}</b>
        </span>
      )}
      {option.defaultValue !== undefined && <span>Padrão: {option.defaultValue}</span>}
      <span>{option.effect}</span>
      {option.restore && (
        <Button
          className="flat small"
          icon={RotateCcw}
          disabled={!changed || !!blocked}
          title={blocked || (changed ? undefined : 'Já está no padrão')}
          aria-label={'Restaurar padrão de ' + option.label}
          onClick={() => void restoreSetting(option).catch(fail)}
        >
          Restaurar padrão
        </Button>
      )}
    </div>
  )
}

export function SearchBox({ query, change }: { query: string; change: (q: string) => void }) {
  return (
    <div className="settings-search" role="search">
      <Search size={14} aria-hidden="true" />
      <input
        type="search"
        aria-label="Buscar configurações"
        placeholder="Buscar…"
        value={query}
        onChange={(e) => change(e.target.value)}
        onKeyDown={(e) => {
          if (!composingText(e.nativeEvent) && e.key === 'Escape' && query) {
            e.preventDefault()
            change('')
          }
        }}
      />
    </div>
  )
}

export function SearchResults({ query, done }: { query: string; done: () => void }) {
  const found = searchSettings(query)
  return (
    <div className="scroll config-scroll">
      <div className="form-body">
        <p role="status" className="muted">
          {found.length
            ? found.length +
              (found.length === 1 ? ' configuração encontrada' : ' configurações encontradas')
            : 'Nenhuma configuração encontrada para “' + query.trim() + '”.'}
        </p>
        <ul className="setting-results" aria-label="Resultados da busca">
          {found.map((o: SettingOption) => (
            <li key={o.id} className="settings-section">
              <div className="row">
                <h2>{o.label}</h2>
                <small className="muted">{o.category}</small>
                <div className="grow" />
                <Button
                  onClick={() => {
                    done()
                    openSetting(o)
                  }}
                >
                  Abrir
                </Button>
              </div>
              <p>{o.purpose}</p>
              <SettingMeta id={o.id} />
            </li>
          ))}
        </ul>
      </div>
    </div>
  )
}
