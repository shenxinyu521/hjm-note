import type { InstalledPlugin, PluginCommandContribution } from '../../../shared/contracts/desktop'
import { themes, type Theme } from '../../../shared/types'

export interface PluginActions {
  insertText?: (text: string) => void
  createNote: (title: string) => void | Promise<void>
  openDaily: () => void | Promise<void>
  theme: Theme
  applyTheme: (theme: Theme) => void
}

export function pluginCommands(plugins: readonly InstalledPlugin[]) {
  return plugins.flatMap(({ manifest, enabled, error }) =>
    !enabled || error ? [] : (manifest.commands ?? []).map(command => ({
      key: manifest.id + ':' + command.id, name: manifest.name, command
    })))
}

/** Manifest strings are data only. No HTML parsing, method lookup by
 * user-controlled name, script execution, or arbitrary IPC access. */
export function runPluginCommand(command: PluginCommandContribution, actions: PluginActions) {
  const { type, payload } = command.action
  switch (type) {
    case 'insert_text':
      if (!actions.insertText) throw new Error('请先进入文档编辑模式')
      if (!payload) throw new Error('插件未指定要插入的文本')
      return actions.insertText(payload)
    case 'create_note':
      return actions.createNote((payload ?? '').trim().slice(0, 1024))
    case 'open_daily':
      return actions.openDaily()
    case 'toggle_theme':
      return actions.applyTheme(themes.find(theme => theme === payload) ??
        themes[(themes.indexOf(actions.theme) + 1) % themes.length]!)
    default:
      throw new Error('此插件操作不受支持')
  }
}
