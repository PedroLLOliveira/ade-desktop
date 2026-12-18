import { get, layout, message, navigate, saveConfig, settings } from './store'
import type { SettingOption } from './settingsCatalog'

export function openSetting(option: SettingOption) {
  if ('page' in option.open) navigate(option.open.page)
  else settings(option.open.tab, option.open.target)
}

/** Restores one option in the current project only. The layout and config are stored per project. */
export async function restoreSetting(option: SettingOption) {
  const { layout: patch, policy } = option.restore || {}
  if (patch) layout(patch)
  if (policy) {
    const config = get().config!
    await saveConfig({ ...config, policy: { ...config.policy, ...policy } }, false)
  }
  message('Padrão restaurado: ' + option.label + ' · ' + option.defaultValue)
}
