import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import {
  createDesktopHandlers, ExtensionsService, HealthService, QuickCaptureService, starterSnippet, submitQuickCapture,
  type DesktopHandlers
} from '../../src/main/features/desktop'
import { AssetService, saveRichContent } from '../../src/main/features/editor'
import { VaultManager } from '../../src/main/vault/vaultManager'
import { extractPlainTextFromDoc, markdownToRichDoc } from '../../src/shared/contracts/editor'
import {
  createDesktopApi, defaultDesktopPreferences, desktopArgValidators, MAX_CSS_BYTES, sanitizeCustomCss
} from '../../src/shared/contracts/desktop'
import { localDateKey } from '../../src/shared/text'
import { uuidv7 } from '../../src/shared/ids'

const indexes = ['documents_fts_trigram', 'documents_fts_unicode']
let root: string
let manager: VaultManager
let extensions: ExtensionsService
let handlers: DesktopHandlers
let metadata: string

beforeEach(() => {
  root = mkdtempSync(resolve('src/main/features/desktop/.test-'))
  manager = new VaultManager(join(root, 'profile'), join(root, 'vault'))
  manager.initialize()
  metadata = join(manager.vaultRoot, '.hjmnote')
  handlers = createDesktopHandlers(manager)
  extensions = new ExtensionsService(manager)
})

afterEach(() => {
  vi.useRealTimers()
  manager.close()
  rmSync(root, { recursive: true, force: true })
})

describe('Desktop IPC', () => {
  it('exposes exactly the fifteen validated routes and rejects extra arguments even on read-only calls', async () => {
    const api = createDesktopApi(async (channel, ...args) => ({
      ok: true, value: await Reflect.apply(handlers[channel], undefined, args)
    }))
    expect(Object.keys(api).map(name => 'desktop:' + name).sort()).toEqual(Object.keys(desktopArgValidators).sort())
    expect(Object.keys(handlers)).toHaveLength(15)
    expect(api).not.toHaveProperty('invoke')
    expect(await api.getPreferences()).toEqual(defaultDesktopPreferences)
    expect(await api.checkVaultHealth()).toMatchObject({ integrityOk: true })
    const saved = await api.saveSnippet(starterSnippet)
    expect(await api.listSnippets()).toEqual([saved])
    expect((await api.toggleSnippet({ id: saved.id, enabled: false }))[0]?.enabled).toBe(false)
    expect(await api.deleteSnippet(saved.id)).toEqual([])
    expect(() => Reflect.apply(handlers['desktop:runVaultMaintenance'], undefined, [true])).toThrow('请求参数')
    expect(() => Reflect.apply(handlers['desktop:quickCapture'], undefined,
      [{ target: 'daily', content: 'x', vault: 'elsewhere' }])).toThrow('请求参数')
    await expect(createDesktopApi(async () => ({ ok: false, message: '已关闭' })).listPlugins()).rejects.toThrow('已关闭')
  })

  it('resolves the active vault on every call, including after switching back', () => {
    const original = manager.vaultRoot
    const item = extensions.saveSnippet(starterSnippet)
    const prefs = handlers['desktop:updatePreferences']({
      quickCaptureShortcut: 'CmdOrCtrl+Alt+J', defaultCaptureTarget: 'inbox'
    })
    expect(prefs.enabledSnippets).toEqual([item.id])
    expect(manager.getSettings().theme).toBe('warm-paper')
    manager.createVault(join(root, 'other'))
    expect(handlers['desktop:getPreferences']()).toEqual(defaultDesktopPreferences)
    expect(handlers['desktop:listSnippets']()).toEqual([])
    const result = handlers['desktop:quickCapture']({ target: 'new_page', content: '仅在新库' })
    expect(manager.documents.get(result.docId)?.plainText).toBe('仅在新库')
    manager.switchVault(original)
    expect(handlers['desktop:getPreferences']()).toEqual(prefs)
    expect(handlers['desktop:listSnippets']()).toEqual([item])
    expect(manager.documents.get(result.docId)).toBeNull()
  })
})

describe('QuickCaptureService', () => {
  it('opens one daily for the local day and appends timestamped lines, deduplicated tags and links', () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date(2036, 4, 3, 8, 5))
    const capture = new QuickCaptureService(manager)
    const dest = manager.documents.create({ title: '知行计划' })
    const first = capture.submitQuickCapture({
      target: 'daily', content: '开始 [[知行计划]]', tagNames: ['#学习', ' 学习 ', '思考']
    })
    expect(first).toMatchObject({ title: localDateKey(), target: 'daily', appendedAt: Date.now() })
    const day = manager.documents.get(first.docId)!
    expect(day.plainText).toContain('## 今日记录\n- **08:05** 开始 [[知行计划]] #学习 #思考\n## 想法与灵感')
    expect(day.content.content.slice(0, 2).map(node => node.type)).toEqual(['heading', 'bulletList'])
    const list = day.content.content.find(node => node.type === 'bulletList')!
    expect(list.content).toHaveLength(1)
    expect(manager.documents.get(dest.id)!.backlinks.map(doc => doc.id)).toContain(first.docId)
    const second = handlers['desktop:quickCapture']({ target: 'daily', content: 'SecondCapture\r\n下一行', tagNames: ['学习'] })
    expect(second.docId).toBe(first.docId)
    const updated = manager.documents.get(first.docId)!
    expect(updated.plainText).toBe(day.plainText.replace('## 想法与灵感',
      '- **08:05** SecondCapture\n下一行 #学习\n## 想法与灵感'))
    const lists = updated.content.content.filter(node => node.type === 'bulletList')
    expect(lists).toHaveLength(1)
    expect(lists[0]!.attrs?.blockId).toBe(list.attrs?.blockId)
    expect(lists[0]!.content).toHaveLength(2)
    expect(lists[0]!.content![0]).toEqual(list.content![0])
    expect(updated.plainText.split('## 明日计划')[1]!.trim()).toBe('')
    expect(updated.tags.map(tag => tag.name).sort()).toEqual(['日记', '学习', '思考'].sort())
    expect(manager.search.query('SecondCapture')[0]?.id).toBe(first.docId)
    for (const table of indexes) {
      expect(manager.db.get(`SELECT doc_id FROM ${table} WHERE ${table} MATCH ?`, 'SecondCapture')).toEqual({ doc_id: first.docId })
    }
    vi.setSystemTime(new Date(2036, 4, 4, 0, 1))
    expect(capture.submitQuickCapture({ target: 'daily', content: '新的一天' }).docId).not.toBe(first.docId)
  })

  it('merges into the last list after subordinate headings, stopping at a higher heading', () => {
    const day = manager.documents.listTree().find(doc => doc.dailyKey === localDateKey())!
    const content = markdownToRichDoc('## **今日记录**\n### 晨间\n- **保留**\n# 想法与灵感\n## 明日计划\n- 明天')
    const old = saveRichContent(manager, { docId: day.id, content, plainText: extractPlainTextFromDoc(content) })
    for (const text of ['速记甲', '速记乙']) submitQuickCapture(manager, { target: 'daily', content: text })
    const saved = manager.documents.get(day.id)!
    expect(saved.plainText).toMatch(/### 晨间\n- \*\*保留\*\*\n- .*速记甲\n- .*速记乙\n# 想法与灵感\n## 明日计划\n- 明天$/)
    expect(saved.blocks.map(block => block.id)).toEqual(old.blocks.map(block => block.id))
    expect(saved.blocks.slice(3)).toEqual(old.blocks.slice(3))
    expect(saved.content.content[2]!.content).toHaveLength(3)
    expect(saved.content.content[2]!.content![0]).toEqual(content.content![2]!.content![0])
  })

  it('falls back to the document end if the daily heading is missing or only appears in a nested block', () => {
    const day = manager.documents.listTree().find(doc => doc.dailyKey === localDateKey())!
    const content = markdownToRichDoc('> 今日记录\n## 自定义\n- 原条目')
    content.content![0]!.content![0]!.type = 'heading'
    saveRichContent(manager, { docId: day.id, content, plainText: extractPlainTextFromDoc(content) })
    submitQuickCapture(manager, { target: 'daily', content: '末尾速记' })
    const result = manager.documents.get(day.id)!
    expect(result.plainText).toMatch(/## 自定义\n- 原条目\n- .*末尾速记$/)
    expect(result.content.content).toHaveLength(3)
    expect(result.content.content.at(-1)?.content).toHaveLength(2)
  })

  it('heals legacy blank spacer paragraphs between 今日记录 and a timeline list while keeping prose above it', () => {
    const day = manager.documents.listTree().find(doc => doc.dailyKey === localDateKey())!
    const legacy = markdownToRichDoc('## 今日记录\n\n\n- **10:00** 测试\n## 想法与灵感\n\n## 明日计划\n')
    saveRichContent(manager, { docId: day.id, content: legacy, plainText: extractPlainTextFromDoc(legacy) })
    submitQuickCapture(manager, { target: 'daily', content: '第二条' })
    const healed = manager.documents.get(day.id)!
    expect(healed.content.content.slice(0, 3).map(node => node.type)).toEqual(['heading', 'bulletList', 'heading'])
    expect(healed.content.content[1]?.content).toHaveLength(2)

    const withProse = markdownToRichDoc('## 今日记录\n晨间正文\n\n- **10:00** 测试\n## 想法与灵感\n')
    saveRichContent(manager, { docId: day.id, content: withProse, plainText: extractPlainTextFromDoc(withProse) })
    submitQuickCapture(manager, { target: 'daily', content: '第三条' })
    const preserved = manager.documents.get(day.id)!
    expect(preserved.content.content.slice(0, 4).map(node => node.type)).toEqual(['heading', 'paragraph', 'paragraph', 'bulletList'])
    expect(preserved.plainText).toContain('晨间正文')
  })

  it('reuses the active inbox and creates a replacement without reviving a trashed one', () => {
    const input = { target: 'inbox', content: '去海边听潮' } as const
    const old = manager.documents.listTree().find(item => item.title === '灵感收集箱')!
    expect(submitQuickCapture(manager, input).docId).toBe(old.id)
    const before = manager.documents.get(old.id)!.plainText
    manager.documents.softDelete(old.id)
    const fresh = submitQuickCapture(manager, input)
    expect(fresh.docId).not.toBe(old.id)
    expect(fresh.title).toBe('灵感收集箱')
    expect(manager.documents.get(fresh.docId)!.plainText).toMatch(/^- \*\*\d\d:\d\d\*\* 去海边听潮$/)
    expect(submitQuickCapture(manager, input).docId).toBe(fresh.docId)
    expect(manager.documents.get(old.id)!.plainText).toBe(before)
    expect(manager.search.query(input.content).map(hit => hit.id)).toEqual([fresh.docId])
  })

  it('preserves a rich inbox, its block IDs, original formatting and link sources', () => {
    const page = manager.documents.listTree().find(item => item.title === '灵感收集箱')!
    const content = markdownToRichDoc('> **不要覆盖**\n> [[写作指南]]\n- [x] 完成')
    const doc = saveRichContent(manager, { docId: page.id, content, plainText: extractPlainTextFromDoc(content) })
    submitQuickCapture(manager, { target: 'inbox', content: '[[知识库架构]] 想法', tagNames: ['研究'] })
    const next = manager.documents.get(doc.id)!
    expect(next.blocks.slice(0, doc.blocks.length)).toEqual(doc.blocks)
    expect(next.content.content.slice(0, 2)).toEqual(content.content)
    expect(next.content.content.at(-1)).toMatchObject({ type: 'bulletList' })
    expect(next.plainText).toBe(extractPlainTextFromDoc(next.content))
    expect(next.plainText).toContain('[[知识库架构]] 想法 #研究')
    expect(next.tags.map(item => item.name)).toEqual(expect.arrayContaining(['灵感', '研究']))
    expect(manager.db.all('SELECT id FROM links WHERE source_doc_id=? AND deleted_at IS NULL', doc.id)).toHaveLength(2)
  })

  it('writes a fresh page each time, with an explicit or a Unicode-safe inferred title', () => {
    const input = { target: 'new_page', title: '  灵感一则  ', content: '🌙 BlueMoon\n星星', tagNames: ['＃天文'] } as const
    const created = submitQuickCapture(manager, { ...input, tagNames: [...input.tagNames] })
    const page = manager.documents.get(created.docId)!
    expect(page).toMatchObject({ title: '灵感一则', plainText: input.content, kind: 'page', revision: 1 })
    expect(page.tags.map(tag => tag.name)).toEqual(['天文'])
    const second = submitQuickCapture(manager, { target: input.target, content: input.content })
    expect(second.title).toBe('🌙 BlueMoon')
    expect(created.docId).not.toBe(second.docId)
    expect(manager.search.query('BlueMoon')).toHaveLength(2)
    expect(() => submitQuickCapture(manager, { target: input.target, content: ' \n ' })).toThrow()
  })

  it('does not replace an existing document when its stored tree is incomplete', () => {
    const inbox = manager.documents.listTree().find(item => item.title === '灵感收集箱')!
    const original = manager.documents.get(inbox.id)!
    expect(original.blocks.length).toBeGreaterThan(0)
    manager.db.run('UPDATE documents SET content_json=? WHERE id=?', JSON.stringify({ type: 'doc', content: [] }), inbox.id)
    expect(() => submitQuickCapture(manager, { target: 'inbox', content: '不可覆写' })).toThrow('不完整')
    expect(manager.documents.get(inbox.id)).toMatchObject({
      plainText: original.plainText, revision: original.revision, blocks: original.blocks
    })
    expect(manager.search.query('不可覆写')).toEqual([])
  })

  it('rolls back blocks, tags and both FTS writes if link sync fails', () => {
    const inbox = manager.documents.listTree().find(doc => doc.title === '灵感收集箱')!
    const before = manager.documents.get(inbox.id)
    manager.documents.create({ title: '回滚目标' })
    manager.db.exec("CREATE TRIGGER stop_links BEFORE INSERT ON links BEGIN SELECT RAISE(ABORT, 'link failed'); END")
    const content = 'RollbackTest [[回滚目标]]'
    for (const target of ['inbox', 'new_page'] as const) {
      expect(() => submitQuickCapture(manager, { target, content, tagNames: ['失败标签'] })).toThrow('link failed')
    }
    expect(manager.documents.get(inbox.id)).toEqual(before)
    expect(manager.search.query('RollbackTest')).toEqual([])
    expect(manager.documents.listTags().some(tag => tag.name === '失败标签')).toBe(false)
    expect(manager.db.get('SELECT id FROM documents WHERE title=?', content)).toBeUndefined()
  })
})

describe('ExtensionsService', () => {
  const safe = '.page-canvas { color: oklch(0.555 0.145 45); background: var(--bg-canvas) }'

  it('creates, edits, disables and deletes a sanitized file, preserving its identity', () => {
    const folder = join(metadata, 'snippets')
    const item = extensions.saveSnippet({
      name: '写作 1', css: '@import "https://example.com";\n' + safe, enabled: true
    })
    const file = join(folder, item.filename)
    expect(z.uuidv7().parse(item.id)).toBe(item.id)
    expect(item.filename).toBe('写作 1.css')
    expect(readFileSync(file, 'utf8').trim()).toBe(safe)
    expect(extensions.getPreferences().enabledSnippets).toEqual([item.id])
    const edited = extensions.saveSnippet({ name: item.name, css: '.ed-content { margin: auto }' })
    expect(edited).toMatchObject({ id: item.id, enabled: true })
    expect(extensions.listSnippets()).toEqual([edited])
    expect(extensions.toggleSnippet({ id: item.id, enabled: false })).toEqual([{ ...edited, enabled: false }])
    expect(extensions.getPreferences().enabledSnippets).toEqual([])
    extensions.toggleSnippet({ id: item.id, enabled: true })
    expect(extensions.deleteSnippet(item.id)).toEqual([])
    expect(existsSync(file)).toBe(false)
    expect(extensions.getPreferences().enabledSnippets).toEqual([])
    expect(extensions.saveSnippet({ name: item.name, css: safe }).id).not.toBe(item.id)
    expect(readdirSync(metadata).filter(path => path.endsWith('.tmp'))).toEqual([])
  })

  it('discovers local files disabled, reloads edits, rejects traversal and enforces a UTF-8 byte limit', () => {
    const folder = join(metadata, 'snippets')
    mkdirSync(folder, { recursive: true })
    writeFileSync(join(folder, 'paper.css'), safe)
    writeFileSync(join(folder, 'huge.css'), '文'.repeat(40_000))
    writeFileSync(join(folder, 'other.js'), 'console.log(1)')
    const [item] = extensions.listSnippets()
    expect(extensions.listSnippets()).toEqual([expect.objectContaining({ name: 'paper', css: safe, enabled: false })])
    writeFileSync(join(folder, 'paper.css'), 'p {background: url(//example.com)}')
    expect(extensions.listSnippets()[0]).toMatchObject({ id: item!.id, css: 'p {background: none}' })
    for (const name of ['../outside', '/tmp/a', 'C:\\Users', 'a/b', 'a..b', '.foo', 'foo\0bar', 'con', 'x/../hello']) {
      expect(() => extensions.saveSnippet({ name, css: safe })).toThrow()
    }
    expect(() => extensions.deleteSnippet('../../vault.db')).toThrow()
    expect(() => extensions.toggleSnippet({ id: uuidv7(), enabled: true })).toThrow()
    expect(() => extensions.saveSnippet({ name: '过大', css: '汉'.repeat(40_000) })).toThrow()
    expect(extensions.saveSnippet({ name: '上限', css: ' '.repeat(MAX_CSS_BYTES) }).css.length).toBe(MAX_CSS_BYTES)
  })

  it('revokes trust on observed removal and never overwrites an unreadable or wholly blocked style', () => {
    const existing = extensions.saveSnippet({ name: '页面.css', css: safe, enabled: true })
    const file = join(metadata, 'snippets', existing.filename)
    expect(existing.filename).toBe('页面.css')
    expect(() => extensions.saveSnippet({ name: '页面.css.css', css: 'body{}' })).toThrow()
    expect(() => extensions.saveSnippet({ name: existing.name, css: '@import "https://example.invalid";' })).toThrow('未覆盖')
    expect(readFileSync(file, 'utf8')).toBe(safe)
    rmSync(file)
    expect(extensions.listSnippets()).toEqual([])
    expect(extensions.getPreferences().enabledSnippets).toEqual([])
    writeFileSync(file, safe)
    const [replacement] = extensions.listSnippets()
    expect(replacement?.id).not.toBe(existing.id)
    expect(replacement?.enabled).toBe(false)
    const invalid = Buffer.from([0xc3, 0x28])
    writeFileSync(file, invalid)
    expect(extensions.listSnippets()).toEqual([])
    expect(() => extensions.saveSnippet({ name: existing.name, css: safe })).toThrow('不可覆盖')
    expect(readFileSync(file)).toEqual(invalid)
  })

  it('keeps an imported decomposed filename and its enabled ID when editing a normalized name', () => {
    const folder = join(metadata, 'snippets')
    mkdirSync(folder)
    const file = join(folder, 'cafe\u0301.css')
    writeFileSync(file, safe)
    const [imported] = extensions.listSnippets()
    expect(imported!.name).toBe('café')
    extensions.toggleSnippet({ id: imported!.id, enabled: true })
    const css = '/* café 留白 */\np { padding: 4px }'
    const saved = extensions.saveSnippet({ name: 'café', css })
    expect(saved).toMatchObject({ id: imported!.id, name: 'café', enabled: true })
    expect(extensions.listSnippets()).toEqual([saved])
    expect(readdirSync(folder)).toHaveLength(1)
    expect(readFileSync(file, 'utf8')).toBe(css)
  })

  it('keeps invalid plugin directories isolated through the validated preload response', async () => {
    const folder = join(metadata, 'plugins')
    for (const name of ['文件夹 无效', 'reader', 'bad-manifest']) {
      const path = join(folder, name)
      mkdirSync(path, { recursive: true })
      writeFileSync(join(path, 'manifest.json'), JSON.stringify({
        id: name === 'bad-manifest' ? 'reader' : name, name, version: '1.0.0'
      }))
    }
    const api = createDesktopApi(async (channel, ...args) => ({
      ok: true, value: Reflect.apply(handlers[channel], undefined, args)
    }))
    const plugins = await api.listPlugins()
    expect(plugins.filter(item => !!item.error && !item.enabled)).toHaveLength(2)
    expect(plugins.filter(item => !item.error).map(item => item.manifest.id)).toEqual(['reader'])
    expect((await api.togglePlugin({ id: 'reader', enabled: true })).filter(item => item.enabled)).toHaveLength(1)
  })

  it('never reads or replaces a symlink, including linked directories and preferences', () => {
    const folder = join(metadata, 'snippets')
    const original = join(root, 'other.css')
    writeFileSync(original, safe)
    mkdirSync(folder)
    symlinkSync(original, join(folder, 'linked.css'))
    expect(extensions.listSnippets()).toEqual([])
    expect(() => extensions.saveSnippet({ name: 'linked', css: 'x' })).toThrow()
    symlinkSync(root, join(metadata, 'plugins'))
    expect(() => extensions.listPlugins()).toThrow()
    symlinkSync(original, join(metadata, 'desktop-prefs.json'))
    expect(() => extensions.updatePreferences({ defaultCaptureTarget: 'new_page' })).toThrow()
    expect(readFileSync(original, 'utf8')).toBe(safe)
  })

  it('isolates faulty manifests, unsupported actions, ID mismatches and missing or linked styles', () => {
    const folder = join(metadata, 'plugins')
    function plugin(id: string, configuration: object | string) {
      const path = join(folder, id)
      mkdirSync(path, { recursive: true })
      writeFileSync(join(path, 'manifest.json'), typeof configuration === 'string' ? configuration :
        JSON.stringify({ id, name: '本地插件', version: '1.2.0', ...configuration }))
      return path
    }
    const command = { id: 'hello', label: '写入问候', action: { type: 'insert_text', payload: '你好' } }
    const good = plugin('example', { commands: [command], styles: 'reader.css' })
    writeFileSync(join(good, 'reader.css'), safe + 'a{background:url(https://bad.example)}')
    plugin('inline', { styles: safe })
    plugin('broken', '{')
    plugin('no-js', { main: 'index.js' })
    plugin('unknown', { commands: [{ ...command, action: { type: 'run_js' } }] })
    plugin('duplicate', { commands: [command, command] })
    plugin('mismatch', { id: 'example' })
    plugin('missing', { styles: 'missing.css' })
    plugin('escaped', { styles: '../example/reader.css' })
    const linked = plugin('link', { styles: 'reader.css' })
    symlinkSync(join(good, 'reader.css'), join(linked, 'reader.css'))
    symlinkSync(good, join(folder, 'alias'))
    const plugins = extensions.listPlugins()
    expect(plugins.filter(item => !item.error).map(item => item.manifest.id)).toEqual(['example', 'inline'])
    expect(plugins.filter(item => item.error && !item.enabled)).toHaveLength(9)
    expect(plugins.find(item => item.manifest.id === 'example')).toMatchObject({
      enabled: false, manifest: { commands: [command] }, css: safe + 'a{background:none}'
    })
    expect(() => extensions.togglePlugin({ id: 'broken', enabled: true })).toThrow('隔离')
    expect(() => extensions.updatePreferences({ enabledPlugins: ['unknown'] })).toThrow()
    const enabled = extensions.togglePlugin({ id: 'example', enabled: true })
    expect(enabled.find(item => item.enabled)?.manifest.id).toBe('example')
    expect(extensions.getPreferences().enabledPlugins).toEqual(['example'])
    plugin('example', 'invalid')
    expect(extensions.listPlugins().find(item => item.manifest.id === 'example')).toMatchObject({
      enabled: false, error: expect.any(String)
    })
    expect(extensions.getPreferences().enabledPlugins).toEqual([])
    plugin('example', { commands: [command] })
    expect(extensions.listPlugins().find(item => item.manifest.id === 'example')).toMatchObject({ enabled: false })
    extensions.togglePlugin({ id: 'example', enabled: true })
    extensions.togglePlugin({ id: 'example', enabled: false })
    expect(extensions.getPreferences().enabledPlugins).toEqual([])
  })
})

describe('HealthService', () => {
  it('checks integrity, live counts, actual database bytes and unregistered or missing files without deleting data', () => {
    const service = new HealthService(manager)
    const asset = new AssetService(manager).save({ filename: 'book.txt', mimeType: 'text/plain', base64Data: 'YWJj' })
    const trash = manager.documents.create({ plainText: '不应计数\n不应计数' })
    manager.documents.softDelete(trash.id)
    const stats = manager.getStatus().stats
    const report = service.checkVaultHealth()
    expect(report).toMatchObject({
      integrityOk: true, sqliteEngine: manager.db.engine, documentCount: stats.documentCount,
      blockCount: stats.blockCount, assetCount: 1, orphanedAssets: 0, dbSizeBytes: statSync(join(metadata, 'vault.db')).size
    })
    expect(report.linkCount).toBeGreaterThan(0)
    const orphan = join(manager.vaultRoot, 'assets', 'orphan.txt')
    writeFileSync(orphan, 'keep this')
    symlinkSync(root, join(manager.vaultRoot, 'assets', 'cycle'))
    expect(service.checkVaultHealth().orphanedAssets).toBe(1)
    rmSync(join(manager.vaultRoot, asset.relPath))
    expect(service.runVaultMaintenance().health.orphanedAssets).toBe(2)
    expect(readFileSync(orphan, 'utf8')).toBe('keep this')
  })

  it('repopulates both indexes from source, resyncs links, excludes trash and reclaims free database pages', () => {
    const { db, documents } = manager
    const dest = documents.create({ title: '记录目标' })
    const note = documents.create({ title: '一页', plainText: 'RebuildMe [[记录目标]]' })
    const trash = documents.create({ plainText: 'RebuildMe' })
    documents.softDelete(trash.id)
    for (const table of indexes) {
      db.exec(`DELETE FROM ${table}; INSERT INTO ${table}(doc_id,title,plain_text) VALUES ('stale','old','ghost')`)
    }
    db.exec(`DELETE FROM links;
      CREATE TABLE scratch (payload BLOB); INSERT INTO scratch VALUES (zeroblob(1048576)); DROP TABLE scratch`)
    expect(manager.search.query('RebuildMe')).toEqual([])
    const result = handlers['desktop:runVaultMaintenance']()
    expect(result.health.integrityOk).toBe(true)
    expect(result.rebuiltFtsDocs).toBe(result.health.documentCount)
    expect(result.resyncedLinkDocs).toBe(result.health.documentCount)
    expect(result.reclaimedBytes).toBeGreaterThan(0)
    for (const table of indexes) {
      expect(db.get(`SELECT count(*) AS size FROM ${table}`)).toEqual({ size: result.health.documentCount })
      expect(db.all(`SELECT doc_id FROM ${table} WHERE ${table} MATCH ?`, 'RebuildMe')).toEqual([{ doc_id: note.id }])
      expect(db.get(`SELECT doc_id FROM ${table} WHERE doc_id='stale'`)).toBeUndefined()
    }
    expect(manager.search.query('RebuildMe')[0]?.id).toBe(note.id)
    expect(documents.get(dest.id)?.backlinks.map(link => link.id)).toEqual([note.id])
    expect(db.get('PRAGMA freelist_count')).toEqual({ freelist_count: 0 })
    expect(statSync(join(metadata, 'vault.db-wal')).size).toBe(0)
    expect(new HealthService(manager).runVaultMaintenance().health.linkCount).toBe(result.health.linkCount)
  })

  it('reports an integrity failure and refuses to start maintenance against a damaged database', () => {
    const service = new HealthService(manager)
    const db = manager.db
    const all = db.all.bind(db)
    const read = vi.spyOn(db, 'all').mockImplementation((sql, ...args) =>
      sql === 'PRAGMA integrity_check' ? [{ integrity_check: 'failed' }] : all(sql, ...args))
    const writes = vi.spyOn(db, 'exec')
    try {
      expect(service.checkVaultHealth().integrityOk).toBe(false)
      expect(() => service.runVaultMaintenance()).toThrow('完整性')
      expect(writes).not.toHaveBeenCalled()
    } finally {
      read.mockRestore()
      writes.mockRestore()
    }
  })

  it('keeps both original FTS snapshots when a link write fails midway', () => {
    const { db, documents } = manager
    documents.create({ title: '链接目标' })
    documents.create({ plainText: '[[链接目标]]' })
    for (const table of indexes) db.exec(`DELETE FROM ${table}`)
    db.exec("CREATE TRIGGER fail_maintenance BEFORE INSERT ON links BEGIN SELECT RAISE(ABORT, 'link error'); END")
    expect(() => handlers['desktop:runVaultMaintenance']()).toThrow('link error')
    for (const table of indexes) expect(db.all(`SELECT doc_id FROM ${table}`)).toEqual([])
    expect(handlers['desktop:checkVaultHealth']().integrityOk).toBe(true)
  })
})

it('preserves safe variables and OKLCH rules while filtering external CSS requests', () => {
  const safe = 'p { color: var(--accent); background-color: oklch(0.93 0.035 55) }'
  const raw = `@import url("https://example.org/font.css"); @import 'https://example.org/s.css' screen;
a { background-image: url(http://example.org/a.png) }
${safe}`
  const clean = sanitizeCustomCss(raw)
  expect(clean).toContain(safe)
  expect(clean).not.toMatch(/@import|example\.org|https?:/i)
  expect(sanitizeCustomCss(clean)).toBe(clean)
})
