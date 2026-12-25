import { build } from 'vite'
import react from '@vitejs/plugin-react'
import { describe, expect, it, vi } from 'vitest'
import {
  captureShortcutSchema, cssByteLength, desktopArgValidators, MAX_CSS_BYTES, pluginManifestSchema,
  quickCaptureInputSchema, sanitizeCustomCss, type InstalledPlugin, type PluginCommandContribution
} from '../../src/shared/contracts/desktop'
import type { Theme } from '../../src/shared/types'

// Compile the actual parallel entry even before the main shell imports it.
it('bundles all desktop surfaces and their style sheets without privileged renderer imports', async () => {
  const buildResult = await build({
    configFile: false, logLevel: 'silent', plugins: [react()],
    build: { write: false, minify: false, lib: {
      entry: 'src/renderer/features/desktop/index.ts', formats: ['es'], fileName: 'desktop'
    } }
  })
  const outputs = (Array.isArray(buildResult) ? buildResult : [buildResult])
    .flatMap(bundle => 'output' in bundle ? bundle.output : [])
  const entry = outputs.find(item => item.type === 'chunk' && item.isEntry)
  expect(entry?.type === 'chunk' && entry.exports).toEqual(expect.arrayContaining([
    'QuickCaptureSurface', 'SettingsModal', 'AppearancePluginsModal', 'DesktopProvider',
    'DesktopCommands', 'useStyleInjector', 'isQuickCaptureRoute'
  ]))
  const styles = outputs.filter(output => output.type === 'asset' && output.fileName.endsWith('.css'))
    .map(output => output.type === 'asset' ? output.source : '').join('')
  for (const selector of ['.ds-settings', '.ds-capture', '.ds-toggle', '.ds-code', '.ds-health']) {
    expect(styles).toContain(selector)
  }
  expect(entry?.type === 'chunk' && entry.code).not.toMatch(/__vite-browser-external|node:sqlite/)
}, 15_000)

describe('desktop validators and CSS processing', () => {
  it('bounds actual byte counts, including non-BMP characters', () => {
    for (const value of ['a', '中文', 'ⓘé🌙', '\ud801', '读'.repeat(34_133) + 'a']) {
      expect(cssByteLength(value)).toBe(Buffer.byteLength(value))
    }
    const parse = desktopArgValidators['desktop:saveSnippet']
    expect(parse.safeParse([{ name: '主题', css: '🌙'.repeat(MAX_CSS_BYTES / 4) }]).success).toBe(true)
    expect(parse.safeParse([{ name: '主题', css: '🌙'.repeat(MAX_CSS_BYTES / 4) + 'x' }]).success).toBe(false)
    expect(sanitizeCustomCss('字'.repeat(40_000))).toBe('')
  })

  it.each([
    '@IMPORT "https://example.invalid/remote";',
    '@im/**/port "https://example.invalid/remote" layer(snippets);',
    '@import url("https://example.invalid/a;b") screen and (min-width: 1px);',
    'a { background: u/**/rl(//example.invalid/secret) }',
    'a { background: URL( "https://example.invalid/close)bracket" ) }',
    'a { background: -webkit-image-set("https://example.invalid" 1x, url(https://example.invalid) 2x); }',
    'a { cursor: url(file:///example.invalid), default }',
    'a { background: image-set("https://example.invalid" 2x) }',
    'a { --source: src("https://example.invalid"); background: var(--source); }',
    'a { background: url(data:image/svg+xml,example.invalid) }',
    '@font-face { font-family: custom; src: url(https://example.invalid/font) }'
  ])('removes a resource request and preserves adjacent local styles — %s', input => {
    const safe = '.ed-content { color: oklch(0.555 0.145 45); border-color: var(--accent) }'
    const clean = sanitizeCustomCss(input + '\n' + safe)
    expect(clean).not.toMatch(/example\.invalid|@import|image-set|url\(/i)
    expect(clean).toContain(safe)
    expect(sanitizeCustomCss(clean)).toBe(clean)
  })

  it('fails closed on escaped tokens and native drag regions, preserving fragment references', () => {
    for (const input of ['@\\69mport "https://example.invalid"', 'p { background: u\\72l(https://example.invalid) }',
      'body { -webkit-app-region:drag }', '</style><script>alert(1)</script>', 'a\0b']) {
      expect(sanitizeCustomCss(input)).toBe('')
    }
    const fragment = 'svg { filter: url("#tiny-shadow") }'
    expect(sanitizeCustomCss(fragment)).toBe(fragment)
    expect(sanitizeCustomCss('a{background:url(https://example.invalid')).not.toContain('example.invalid')
  })

  it('narrows shortcut, target, plugin and preference inputs before dispatch', () => {
    for (const shortcut of ['CmdOrCtrl+Shift+N', 'CommandOrControl+Alt+F10', 'Ctrl+Space', 'Alt+Z']) {
      expect(captureShortcutSchema.safeParse(shortcut).success).toBe(true)
    }
    for (const shortcut of ['Alt', 'F35', 'Shift+C', 'Ctrl+Ctrl+B', 'A', 'Cmd+N+X', 'Shift+F0']) {
      expect(captureShortcutSchema.safeParse(shortcut).success).toBe(false)
    }
    for (const input of [{ content: '  ' }, { content: 'a\0' }, { title: 'a\nb' }, { target: 'recent' },
      { tagNames: ['#'] }, { tagNames: Array(101).fill('x') }]) {
      expect(quickCaptureInputSchema.safeParse({ content: 'line', target: 'daily', ...input }).success).toBe(false)
    }
    const update = desktopArgValidators['desktop:updatePreferences']
    for (const patch of [{ enabledPlugins: ['../plugin'] }, { enabledSnippets: ['outside'] },
      { defaultCaptureTarget: 'trash' }, { theme: 'warm-paper' }, { enabledPlugins: ['x', 'x'] }]) {
      expect(update.safeParse([patch]).success).toBe(false)
    }
    const plugin = { id: 'local', name: 'local', version: '1.0.0' }
    expect(pluginManifestSchema.safeParse({ ...plugin, script: 'plugin.js' }).success).toBe(false)
    expect(pluginManifestSchema.safeParse({ ...plugin, commands: [
      { id: 'command', label: '脚本', action: { type: 'insert_text', run: 'unsupported' } }
    ] }).success).toBe(false)
  })
})

const { addTags, trailingTags, shortcutKeys, shortcutFromKey } = await vi.importActual<{
  addTags(existing: string[], raw: string): string[]
  trailingTags(value: string, tags: string[]): { value: string; tags: string[] }
  shortcutKeys(shortcut: string, mac: boolean): string[]
  shortcutFromKey(key: { code: string; metaKey?: boolean; ctrlKey?: boolean; altKey?: boolean; shiftKey?: boolean },
    mac: boolean): string | undefined
}>('../../src/renderer/features/desktop/capture')

describe('composer input', () => {
  it('extracts multiple pasted tags, preserves headings, C# and URLs, and deduplicates CJK input', () => {
    expect(trailingTags('今日灵感 #旅行  ＃读书 #旅行 ', ['前言'])).toEqual({
      value: '今日灵感', tags: ['前言', '旅行', '读书']
    })
    for (const value of ['# 标题', 'C#', 'https://example.invalid/a#fragment', '#单独一行', '代码 #段落 还有文字']) {
      expect(trailingTags(value, [])).toEqual({ value, tags: [] })
    }
    expect(addTags(['学习'], '#学习，写作  英语、#外刊')).toEqual(['学习', '写作', '英语', '外刊'])
    expect(() => addTags([], 'a'.repeat(101))).toThrow('100')
    expect(() => addTags(Array.from({ length: 100 }, (_, index) => String(index)), '超出')).toThrow('100')
  })

  it('records physical keys rather than option-modified characters', () => {
    expect(shortcutFromKey({ code: 'KeyN', metaKey: true, shiftKey: true }, true)).toBe('CmdOrCtrl+Shift+N')
    expect(shortcutFromKey({ code: 'Digit2', ctrlKey: true, altKey: true }, false)).toBe('CmdOrCtrl+Alt+2')
    expect(shortcutFromKey({ code: 'KeyJ' }, true)).toBeUndefined()
    expect(shortcutKeys('CmdOrCtrl+Shift+N', true)).toEqual(['⌘', '⇧', 'N'])
    expect(shortcutKeys('CmdOrCtrl+Shift+N', false)).toEqual(['Ctrl', 'Shift', 'N'])
  })
})

interface Actions {
  theme: Theme
  insertText?: (text: string) => void
  createNote: (title: string) => void
  openDaily: () => void
  applyTheme: (theme: Theme) => void
}
const { pluginCommands, runPluginCommand } = await vi.importActual<{
  pluginCommands(plugins: InstalledPlugin[]): { key: string; command: PluginCommandContribution }[]
  runPluginCommand(command: PluginCommandContribution, actions: Actions): void
}>('../../src/renderer/features/desktop/contributions')

describe('declarative plugin commands', () => {
  it('namespaces IDs and excludes disabled and quarantined manifests', () => {
    function make(id: string, enabled: boolean, error?: string): InstalledPlugin {
      return { dirPath: id, enabled, error, manifest: {
        name: id, version: '1.0.0', id, commands: [{ id: 'today', label: '今天', action: { type: 'open_daily' } }]
      } }
    }
    const plugins = [make('a', true), make('b', false), make('c', true, '异常'), make('d', true)]
    expect(pluginCommands(plugins).map(item => item.key)).toEqual(['a:today', 'd:today'])
  })

  it('executes only the four supported actions and treats markup as text', () => {
    const actions: Actions = { theme: 'deep-obsidian', createNote: vi.fn(), openDaily: vi.fn(), applyTheme: vi.fn() }
    function run(action: PluginCommandContribution['action']) {
      runPluginCommand({ id: 'sample', label: '示例', action }, actions)
    }
    expect(() => run({ type: 'insert_text', payload: 'x' })).toThrow('编辑')
    actions.insertText = vi.fn()
    run({ type: 'insert_text', payload: '<strong>标签</strong>' })
    expect(actions.insertText).toHaveBeenCalledWith('<strong>标签</strong>')
    run({ type: 'create_note', payload: '  读书笔记 ' })
    expect(actions.createNote).toHaveBeenCalledWith('读书笔记')
    run({ type: 'open_daily' })
    expect(actions.openDaily).toHaveBeenCalledTimes(1)
    run({ type: 'toggle_theme' })
    expect(actions.applyTheme).toHaveBeenLastCalledWith('warm-paper')
    run({ type: 'toggle_theme', payload: 'crisp-light' })
    expect(actions.applyTheme).toHaveBeenLastCalledWith('crisp-light')
  })
})
