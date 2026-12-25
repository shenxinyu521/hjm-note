import { readdirSync, unlinkSync } from 'node:fs'
import { join } from 'node:path'
import { z } from 'zod'
import {
  desktopPreferencesPatchSchema, desktopPreferencesSchema, pluginManifestSchema, sanitizeCustomCss,
  saveSnippetSchema, snippetNameSchema, togglePluginSchema, toggleSnippetSchema,
  type CssSnippet, type DesktopPreferences, type ExtensionToggle, type InstalledPlugin, type SaveSnippetInput
} from '../../../shared/contracts/desktop'
import { uuidv7 } from '../../../shared/ids'
import type { VaultManager } from '../../vault/vaultManager'
import { directory, publish, readLocal, readState, stat, writeState, type DesktopState } from './extensionFiles'

export { starterSnippet } from '../../../shared/contracts/desktop'

function toggle(ids: string[], { id, enabled }: ExtensionToggle) {
  const next = new Set(ids)
  if (enabled) next.add(id)
  else next.delete(id)
  return [...next]
}

function discoverSnippets(metadata: string, state: DesktopState) {
  const folder = directory(metadata, 'snippets', true)
  const records = new Map(state.snippetRecords.filter(row => row.deletedAt === null)
    .map(row => [row.filename.normalize('NFC'), row]))
  const result: CssSnippet[] = []
  let changed = false
  // macOS can enumerate decomposed Unicode for a composed name we wrote.
  // Never let two canonically equivalent names point at the same registry ID.
  const names = new Map<string, string | null>()
  for (const filename of readdirSync(folder).sort()) {
    const key = filename.normalize('NFC')
    names.set(key, names.has(key) ? null : filename)
  }
  for (const record of records.values()) {
    if (names.has(record.filename.normalize('NFC'))) continue
    // Do not let a newly dropped file inherit the deleted one's trust.
    record.deletedAt = record.updatedAt = Date.now()
    record.revision++
    state.enabledSnippets = state.enabledSnippets.filter(id => id !== record.id)
    changed = true
  }
  for (const [key, filename] of names) {
    if (!filename || !key.endsWith('.css')) continue
    const name = snippetNameSchema.safeParse(key.slice(0, -4))
    if (!name.success || name.data + '.css' !== key) continue
    let file: ReturnType<typeof readLocal>
    try {
      file = readLocal(join(folder, filename))
    } catch {
      // A broken, linked or oversized external file must not hide other styles.
      continue
    }
    let row = records.get(key)
    if (!row) {
      row = {
        id: uuidv7(), filename, createdAt: file.updatedAt, updatedAt: file.updatedAt, deletedAt: null, revision: 1
      }
      state.snippetRecords.push(row)
      changed = true
    } else if (row.updatedAt !== file.updatedAt) {
      row.updatedAt = file.updatedAt
      row.revision++
      changed = true
    }
    result.push({
      id: row.id, name: name.data, filename, updatedAt: file.updatedAt,
      enabled: state.enabledSnippets.includes(row.id), css: sanitizeCustomCss(file.text)
    })
  }
  if (changed) writeState(metadata, state)
  return result
}

function loadPlugin(root: string, name: string, enabled: string[]): InstalledPlugin {
  const dirPath = join(root, name)
  const id = pluginManifestSchema.shape.id.safeParse(name)
  const failed = (error: string): InstalledPlugin => ({
    dirPath, enabled: false, error, manifest: {
      id: id.success ? id.data : uuidv7(),
      name: name.replace(/\p{Cc}/gu, '').trim().slice(0, 100) || '未命名插件', version: '—'
    }
  })
  if (!id.success) return failed('目录名仅可使用英文字母、数字、点、连字符和下划线。')
  try {
    const folder = directory(root, name)
    const entry = readLocal(join(folder, 'manifest.json'), 256 * 1024)
    const parsed = pluginManifestSchema.safeParse(JSON.parse(entry.text))
    if (!parsed.success) return failed('清单格式不正确，请检查版本、命令或不支持的字段。')
    const manifest = parsed.data
    if (manifest.id !== name) return failed('清单中的 id 必须与插件目录名一致。')
    let css: string | undefined
    if (manifest.styles) {
      const styles = manifest.styles
      if (styles.includes('{')) {
        manifest.styles = css = sanitizeCustomCss(styles)
      } else {
        const stem = snippetNameSchema.safeParse(styles.slice(0, -4))
        if (!stem.success || stem.data + '.css' !== styles) return failed('样式必须是同目录的 CSS 文件。')
        try {
          css = sanitizeCustomCss(readLocal(join(folder, styles)).text)
        } catch {
          return failed('无法读取样式，请确认文件存在、未链接且不超过 100 KB。')
        }
      }
    }
    return { dirPath, manifest, css, enabled: enabled.includes(manifest.id) }
  } catch {
    return failed('无法加载 manifest.json，请检查本地目录和 JSON 格式。')
  }
}

export class ExtensionsService {
  constructor(private readonly manager: VaultManager) {}

  // Resolve per call. VaultManager can switch sessions while handlers stay registered.
  private get metadata() { return directory(this.manager.vaultRoot, '.hjmnote') }

  getPreferences(): DesktopPreferences {
    const { snippetRecords: _, ...prefs } = readState(this.metadata)
    return prefs
  }

  updatePreferences(patch: Partial<DesktopPreferences>): DesktopPreferences {
    const data = desktopPreferencesPatchSchema.parse(patch)
    if (data.enabledSnippets) {
      const known = new Set(this.listSnippets().map(item => item.id))
      if (data.enabledSnippets.some(id => !known.has(id))) throw new Error('样式不存在或不可用')
    }
    if (data.enabledPlugins) {
      const known = new Set(this.listPlugins().filter(item => !item.error).map(item => item.manifest.id))
      if (data.enabledPlugins.some(id => !known.has(id))) throw new Error('插件不存在或已隔离')
    }
    const metadata = this.metadata
    const { snippetRecords, ...before } = readState(metadata)
    const prefs = desktopPreferencesSchema.parse({ ...before, ...data })
    writeState(metadata, { ...prefs, snippetRecords })
    return prefs
  }

  listSnippets(): CssSnippet[] {
    const metadata = this.metadata
    return discoverSnippets(metadata, readState(metadata))
  }

  saveSnippet(input: SaveSnippetInput): CssSnippet {
    const data = saveSnippetSchema.parse(input)
    const { name } = data
    const css = sanitizeCustomCss(data.css)
    if (data.css.trim() && !css.trim()) throw new Error('样式包含受限内容，未覆盖本地文件')
    const metadata = this.metadata
    const state = readState(metadata)
    const existing = discoverSnippets(metadata, state).find(item => item.name === name)
    const filename = existing?.filename ?? name + '.css'
    const path = join(metadata, 'snippets', filename)
    if (!existing && stat(path)) throw new Error('同名样式不可覆盖，请更换名称')
    const old = existing && readLocal(path).text
    const id = existing?.id ?? uuidv7()
    const enabled = data.enabled ?? existing?.enabled ?? false
    publish(path, css)
    try {
      const updatedAt = Math.trunc(stat(path)!.mtimeMs)
      const record = state.snippetRecords.find(row => row.id === id)
      if (record) {
        record.updatedAt = updatedAt
        record.revision++
      } else {
        state.snippetRecords.push({ id, filename, createdAt: updatedAt, updatedAt, deletedAt: null, revision: 1 })
      }
      state.enabledSnippets = toggle(state.enabledSnippets, { id, enabled })
      writeState(metadata, state)
      return { id, name, filename, css, enabled, updatedAt }
    } catch (error) {
      if (old === undefined) unlinkSync(path)
      else publish(path, old)
      throw error
    }
  }

  toggleSnippet(input: ExtensionToggle): CssSnippet[] {
    const change = toggleSnippetSchema.parse(input)
    const metadata = this.metadata
    const state = readState(metadata)
    const items = discoverSnippets(metadata, state)
    const item = items.find(value => value.id === change.id)
    if (!item) throw new Error('样式已移除，请刷新')
    item.enabled = change.enabled
    state.enabledSnippets = toggle(state.enabledSnippets, change)
    writeState(metadata, state)
    return items
  }

  deleteSnippet(id: string): CssSnippet[] {
    z.uuidv7().parse(id)
    const metadata = this.metadata
    const state = readState(metadata)
    const items = discoverSnippets(metadata, state)
    // Only a filename actually enumerated in the safe directory may be removed.
    const item = items.find(candidate => candidate.id === id)
    if (!item) throw new Error('样式已移除，请刷新')
    const path = join(metadata, 'snippets', item.filename)
    const old = readLocal(path).text
    const row = state.snippetRecords.find(candidate => candidate.id === id)!
    row.deletedAt = row.updatedAt = Date.now()
    row.revision++
    state.enabledSnippets = toggle(state.enabledSnippets, { id, enabled: false })
    unlinkSync(path)
    try {
      writeState(metadata, state)
    } catch (error) {
      publish(path, old)
      throw error
    }
    return items.filter(candidate => candidate !== item)
  }

  listPlugins(): InstalledPlugin[] {
    const metadata = this.metadata
    const root = directory(metadata, 'plugins', true)
    const state = readState(metadata)
    const plugins = readdirSync(root, { withFileTypes: true })
      .filter(entry => !entry.name.startsWith('.') && (entry.isDirectory() || entry.isSymbolicLink()))
      .map(entry => loadPlugin(root, entry.name, state.enabledPlugins))
      .sort((a, b) => a.dirPath.localeCompare(b.dirPath))
    // Installation is an explicit trust choice. A missing or quarantined
    // plugin must not silently re-enable when its folder becomes valid again.
    const active = new Set(plugins.filter(item => item.enabled).map(item => item.manifest.id))
    if (state.enabledPlugins.some(id => !active.has(id))) {
      state.enabledPlugins = state.enabledPlugins.filter(id => active.has(id))
      writeState(metadata, state)
    }
    return plugins
  }

  togglePlugin(input: ExtensionToggle): InstalledPlugin[] {
    const change = togglePluginSchema.parse(input)
    const plugins = this.listPlugins()
    const plugin = plugins.find(item => item.manifest.id === change.id)
    if (!plugin) throw new Error('插件已移除，请刷新')
    if (change.enabled && plugin.error) throw new Error('此插件已隔离，请先修复清单或样式')
    const metadata = this.metadata
    const state = readState(metadata)
    state.enabledPlugins = toggle(state.enabledPlugins, change)
    writeState(metadata, state)
    plugin.enabled = change.enabled
    return plugins
  }
}
