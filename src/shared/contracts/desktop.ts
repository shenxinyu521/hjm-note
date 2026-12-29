import { z } from 'zod'
import { updateSourceModeSchema } from './community'
import { saveAssetInputSchema } from './editor'

const text = z.string().refine(value => !value.includes('\0'), '文本不能包含空字符')
const line = text.trim().regex(/^[^\p{Cc}]*$/u, '请使用单行文本')
const timestamp = z.int().nonnegative()
export const captureTargetSchema = z.enum(['daily', 'inbox', 'new_page'])
export type CaptureTarget = z.infer<typeof captureTargetSchema>
export const tagNameSchema = line.transform(name => name.replace(/^[#＃]+/u, '').trim().normalize('NFC'))
  .pipe(z.string().min(1).max(100))
export const MAX_CAPTURE_IMAGES = 4
export const quickCaptureInputSchema = z.strictObject({
  content: text.trim().max(100_000).transform(value => value.replace(/\r\n?/g, '\n')),
  title: line.max(1024).optional(),
  target: captureTargetSchema,
  attachments: z.array(saveAssetInputSchema.refine(file => file.mimeType.startsWith('image/'), '速记仅支持图片'))
    .max(MAX_CAPTURE_IMAGES, '最多可以添加 4 张图片').optional(),
  tagNames: z.array(tagNameSchema).max(100).transform(names => [...new Set(names)]).optional()
}).refine(input => !!input.content || !!input.attachments?.length, '请先写下内容或粘贴图片')
export type QuickCaptureInput = z.infer<typeof quickCaptureInputSchema>

export const quickCaptureResultSchema = z.strictObject({
  docId: z.uuidv7(), title: text, target: captureTargetSchema, appendedAt: timestamp
})
export type QuickCaptureResult = z.infer<typeof quickCaptureResultSchema>

export const MAX_CSS_BYTES = 100 * 1024

/** Exact UTF-8 length, including replacement characters for isolated surrogates. */
export function cssByteLength(value: string): number {
  let size = 0
  for (const char of value) {
    const code = char.codePointAt(0)!
    size += code < 128 ? 1 : code < 2048 ? 2 : code < 65536 ? 3 : 4
  }
  return size
}

const css = text.max(MAX_CSS_BYTES).refine(value => cssByteLength(value) <= MAX_CSS_BYTES, '样式不能超过 100 KB')
const reserved = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i
export const snippetNameSchema = line.max(80)
  .regex(/^[\p{L}\p{N}_-][\p{L}\p{M}\p{N} _.-]*$/u, '请使用不含路径的样式名称')
  .refine(value => !value.endsWith('.') && !value.includes('..') && !reserved.test(value), '样式名称无效')
  .transform(value => value.normalize('NFC'))
  .refine(name => !/\.css$/i.test(name), '请勿重复添加 .css 后缀')
export const snippetInputNameSchema = line.transform(name => name.replace(/\.css$/i, '')).pipe(snippetNameSchema)
const pluginId = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,79}$/)
  .refine(value => !value.endsWith('.') && !value.includes('..') && !reserved.test(value))
export const saveSnippetSchema = z.strictObject({ name: snippetInputNameSchema, css, enabled: z.boolean().optional() })
export type SaveSnippetInput = z.infer<typeof saveSnippetSchema>
export const cssSnippetSchema = z.strictObject({
  id: z.uuidv7(), name: snippetNameSchema, filename: line.min(1).max(255), enabled: z.boolean(), css, updatedAt: timestamp
})
export type CssSnippet = z.infer<typeof cssSnippetSchema>
export const toggleSnippetSchema = z.strictObject({ id: z.uuidv7(), enabled: z.boolean() })
export const togglePluginSchema = z.strictObject({ id: pluginId, enabled: z.boolean() })
export type ExtensionToggle = z.infer<typeof togglePluginSchema>

export const pluginCommandContributionSchema = z.strictObject({
  id: z.string().regex(/^[a-zA-Z0-9][\w.:-]{0,99}$/),
  label: line.min(1).max(100),
  description: text.max(500).optional(),
  action: z.strictObject({
    type: z.enum(['insert_text', 'create_note', 'open_daily', 'toggle_theme']),
    payload: text.max(16_384).optional()
  })
})
export type PluginCommandContribution = z.infer<typeof pluginCommandContributionSchema>
export const pluginManifestSchema = z.strictObject({
  id: pluginId,
  name: line.min(1).max(100),
  version: line.min(1).max(64),
  author: line.max(100).optional(),
  description: text.max(1000).optional(),
  styles: css.optional(),
  commands: z.array(pluginCommandContributionSchema).max(100)
    .refine(commands => new Set(commands.map(item => item.id)).size === commands.length, '命令 ID 不能重复')
    .optional()
})
export type PluginManifest = z.infer<typeof pluginManifestSchema>
export const installedPluginSchema = z.strictObject({
  manifest: pluginManifestSchema, enabled: z.boolean(), css: css.optional(), error: text.optional(), dirPath: text
})
export type InstalledPlugin = z.infer<typeof installedPluginSchema>

export interface DesktopWindowApi {
  openQuickCapture: () => Promise<void>
  hideQuickCapture: () => Promise<void>
}

export const DEFAULT_CAPTURE_SHORTCUT = 'CmdOrCtrl+Shift+N'
const modifiers = new Set(['CmdOrCtrl', 'CommandOrControl', 'Command', 'Cmd', 'Ctrl', 'Control', 'Alt', 'Option', 'Shift', 'Super'])
export const captureShortcutSchema = z.string().max(80).refine(value => {
  const parts = value.split('+')
  const key = parts.pop()!
  return /^[A-Z0-9]$|^F(?:[1-9]|1\d|2[0-4])$|^Space$/.test(key) &&
    parts.some(part => part !== 'Shift') && parts.every(part => modifiers.has(part)) &&
    new Set(parts).size === parts.length
}, '请使用带修饰键的快捷键')

const unique = (items: string[]) => new Set(items).size === items.length
export const desktopPreferencesSchema = z.strictObject({
  quickCaptureShortcut: captureShortcutSchema,
  defaultCaptureTarget: captureTargetSchema,
  showTrayIcon: z.boolean(),
  enabledSnippets: z.array(z.uuidv7()).max(2048).refine(unique),
  enabledPlugins: z.array(pluginId).max(2048).refine(unique),
  autoCheckUpdates: z.boolean(),
  updateSource: updateSourceModeSchema.optional()
})
export type DesktopPreferences = z.infer<typeof desktopPreferencesSchema>
export const desktopPreferencesPatchSchema = desktopPreferencesSchema.partial()
  .refine(patch => Object.values(patch).every(value => value !== undefined))
export const defaultDesktopPreferences: DesktopPreferences = {
  quickCaptureShortcut: DEFAULT_CAPTURE_SHORTCUT,
  defaultCaptureTarget: 'daily',
  showTrayIcon: true,
  enabledSnippets: [],
  enabledPlugins: [],
  autoCheckUpdates: true
}

const count = z.int().nonnegative()
export const vaultHealthReportSchema = z.strictObject({
  integrityOk: z.boolean(), sqliteEngine: line.min(1), documentCount: count, blockCount: count, linkCount: count,
  assetCount: count, orphanedAssets: count, dbSizeBytes: count, checkedAt: timestamp
})
export type VaultHealthReport = z.infer<typeof vaultHealthReportSchema>
export const vaultMaintenanceResultSchema = z.strictObject({
  rebuiltFtsDocs: count, resyncedLinkDocs: count, reclaimedBytes: count, health: vaultHealthReportSchema
})
export type VaultMaintenanceResult = z.infer<typeof vaultMaintenanceResultSchema>

export const updateStatusSchema = z.enum([
  'idle', 'unavailable', 'checking', 'up_to_date', 'available', 'downloading', 'downloaded', 'error'
])
export type UpdateStatus = z.infer<typeof updateStatusSchema>

export const updateStateSchema = z.strictObject({
  status: updateStatusSchema,
  currentVersion: line.min(1).max(64),
  availableVersion: line.min(1).max(64).optional(),
  releaseName: line.max(200).optional(),
  releaseNotes: text.max(32_000).optional(),
  releaseDate: line.max(64).optional(),
  downloadPercent: z.number().min(0).max(100).optional(),
  transferredBytes: count.optional(),
  totalBytes: count.optional(),
  bytesPerSecond: count.optional(),
  checkedAt: timestamp.optional(),
  errorMessage: text.max(1000).optional(),
  autoCheckEnabled: z.boolean(),
  feedConfigured: z.boolean(),
  releaseUrl: line.max(500).optional(),
  updateSource: updateSourceModeSchema.optional(),
  minRequiredVersion: line.max(64).optional(),
  mandatory: z.boolean().optional(),
  customNotes: text.max(16_000).optional()
})
export type UpdateState = z.infer<typeof updateStateSchema>

export const installUpdateResultSchema = z.strictObject({ ok: z.literal(true) })

export interface DesktopIpcContract {
  'desktop:quickCapture': (input: QuickCaptureInput) => QuickCaptureResult
  'desktop:getPreferences': () => DesktopPreferences
  'desktop:updatePreferences': (patch: Partial<DesktopPreferences>) => DesktopPreferences
  'desktop:listSnippets': () => CssSnippet[]
  'desktop:saveSnippet': (input: SaveSnippetInput) => CssSnippet
  'desktop:toggleSnippet': (input: ExtensionToggle) => CssSnippet[]
  'desktop:deleteSnippet': (id: string) => CssSnippet[]
  'desktop:listPlugins': () => InstalledPlugin[]
  'desktop:togglePlugin': (input: ExtensionToggle) => InstalledPlugin[]
  'desktop:checkVaultHealth': () => VaultHealthReport
  'desktop:runVaultMaintenance': () => VaultMaintenanceResult
  'desktop:getUpdateState': () => UpdateState
  'desktop:checkForUpdates': () => UpdateState
  'desktop:downloadUpdate': () => UpdateState
  'desktop:installUpdate': () => { ok: true }
}

export type DesktopChannel = keyof DesktopIpcContract
export type DesktopApi = {
  [K in DesktopChannel as K extends `desktop:${infer Method}` ? Method : never]:
    (...args: Parameters<DesktopIpcContract[K]>) => Promise<ReturnType<DesktopIpcContract[K]>>
}
const empty = z.tuple([])
export const desktopArgValidators = {
  'desktop:quickCapture': z.tuple([quickCaptureInputSchema]),
  'desktop:getPreferences': empty,
  'desktop:updatePreferences': z.tuple([desktopPreferencesPatchSchema]),
  'desktop:listSnippets': empty,
  'desktop:saveSnippet': z.tuple([saveSnippetSchema]),
  'desktop:toggleSnippet': z.tuple([toggleSnippetSchema]),
  'desktop:deleteSnippet': z.tuple([z.uuidv7()]),
  'desktop:listPlugins': empty,
  'desktop:togglePlugin': z.tuple([togglePluginSchema]),
  'desktop:checkVaultHealth': empty,
  'desktop:runVaultMaintenance': empty,
  'desktop:getUpdateState': empty,
  'desktop:checkForUpdates': empty,
  'desktop:downloadUpdate': empty,
  'desktop:installUpdate': empty
} satisfies { [K in DesktopChannel]: z.ZodType<Parameters<DesktopIpcContract[K]>> }

export const starterSnippet: SaveSnippetInput = {
  name: '暖金引用强调',
  enabled: true,
  css: `.hjm-editor .ed-content blockquote {
  border-inline-start: 2px solid var(--accent);
  background: color-mix(in oklch, var(--accent-soft) 60%, transparent);
  padding: 12px 16px;
  border-radius: var(--radius-card);
  font-family: var(--font-serif);
}`
}

// Scan quoted delimiters and balanced arguments rather than ending an import at
// the first ";" in a data URI, or a URL at the first ")" in a quoted filename.
function cssEnd(source: string, start: number, atRule: boolean): number {
  let depth = atRule ? 0 : 1
  let quote = ''
  for (let i = start; i < source.length; i++) {
    const char = source[i]!
    if (quote) {
      if (char === quote || /[\r\n\f]/.test(char)) quote = ''
    } else if (char === '"' || char === "'") quote = char
    else if (char === '(') depth++
    else if (char === ')' && depth > 0) {
      depth--
      if (!atRule && depth === 0) return i + 1
    } else if (atRule && char === ';' && depth === 0) return i + 1
  }
  return source.length
}

/**
 * v1 accepts local presentation rules, never loads a resource. Keep fragment
 * references (e.g. SVG filters), but block string image candidates as well as
 * URL tokens. Escaped identifiers and native window drag regions fail closed.
 * Use textContent, not an HTML parser, at the point of injection.
 */
export function sanitizeCustomCss(css: string): string {
  if (css.length > MAX_CSS_BYTES || cssByteLength(css) > MAX_CSS_BYTES) return ''
  const source = css.replace(/\/\*[\s\S]*?(?:\*\/|$)/g, '')
  const restricted = /[\\\0]|<\/?style\b|(?:-webkit-)?app-region\s*:/i
  if (restricted.test(css) || restricted.test(source)) return ''
  const external = /@\s*(?:import|namespace)\b|(?:url|src|(?:-webkit-)?image(?:-set)?|expression|paint)\s*\(/gi
  // Preserve author comments verbatim unless the stylesheet needs filtering.
  // Check both representations since comment-shaped text is legal in strings.
  if (!external.test(css) && !external.test(source)) return css
  external.lastIndex = 0
  let result = ''
  let offset = 0
  for (let match = external.exec(source); match; match = external.exec(source)) {
    const atRule = match[0].startsWith('@')
    const end = cssEnd(source, external.lastIndex, atRule)
    const token = source.slice(match.index, end)
    result += source.slice(offset, match.index)
    if (atRule) result += ' '
    else if (/^url\(\s*(["']?)#[\w.-]+\1\s*\)$/i.test(token)) result += token
    else result += 'none'
    offset = external.lastIndex = end
  }
  return result + source.slice(offset)
}

/** Preload adapter. The unscoped invoker stays in the isolated world. */
export function createDesktopApi(invoke: (channel: DesktopChannel, ...args: unknown[]) => Promise<unknown>): DesktopApi {
  function method<T>(channel: DesktopChannel, response: z.ZodType<T>) {
    return async (...args: unknown[]) => {
      const reply = await invoke(channel, ...args)
      if (!reply || typeof reply !== 'object' || !('ok' in reply) || reply.ok !== true || !('value' in reply)) {
        throw new Error(reply && typeof reply === 'object' && 'message' in reply && typeof reply.message === 'string'
          ? reply.message : '桌面功能暂不可用')
      }
      return response.parse(reply.value)
    }
  }
  return {
    quickCapture: method('desktop:quickCapture', quickCaptureResultSchema),
    getPreferences: method('desktop:getPreferences', desktopPreferencesSchema),
    updatePreferences: method('desktop:updatePreferences', desktopPreferencesSchema),
    listSnippets: method('desktop:listSnippets', cssSnippetSchema.array()),
    saveSnippet: method('desktop:saveSnippet', cssSnippetSchema),
    toggleSnippet: method('desktop:toggleSnippet', cssSnippetSchema.array()),
    deleteSnippet: method('desktop:deleteSnippet', cssSnippetSchema.array()),
    listPlugins: method('desktop:listPlugins', installedPluginSchema.array()),
    togglePlugin: method('desktop:togglePlugin', installedPluginSchema.array()),
    checkVaultHealth: method('desktop:checkVaultHealth', vaultHealthReportSchema),
    runVaultMaintenance: method('desktop:runVaultMaintenance', vaultMaintenanceResultSchema),
    getUpdateState: method('desktop:getUpdateState', updateStateSchema),
    checkForUpdates: method('desktop:checkForUpdates', updateStateSchema),
    downloadUpdate: method('desktop:downloadUpdate', updateStateSchema),
    installUpdate: method('desktop:installUpdate', installUpdateResultSchema)
  }
}
