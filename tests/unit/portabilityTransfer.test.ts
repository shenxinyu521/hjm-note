import { mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join, relative } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DatabaseRepo, createDatabaseHandlers } from '../../src/main/features/database'
import { AssetService, saveRichContent } from '../../src/main/features/editor'
import {
  createPortabilityHandlers, exportDocument, exportVaultMarkdown, getSnapshot, importFolder, ImportExportService,
  listSnapshots, withAutomaticSnapshots
} from '../../src/main/features/portability'
import { createHandlers } from '../../src/main/ipc/registerHandlers'
import { VaultManager } from '../../src/main/vault/vaultManager'
import { parseFrontmatter } from '../../src/shared/contracts/portability'
import { uuidv7 } from '../../src/shared/ids'

const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII='
const image = { filename: '试图.png', mimeType: 'image/png', base64Data: png }
const guid = '1234567890abcdef1234567890abcdef'
let manager: VaultManager
let root: string
let sourceDir: string
let targetDir: string

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'hjm-portability-transfer-')))
  sourceDir = join(root, 'input')
  targetDir = join(root, 'out')
  mkdirSync(sourceDir)
  manager = new VaultManager(join(root, 'app'), join(root, 'vault'))
  manager.initialize()
})
afterEach(() => {
  manager.close()
  rmSync(root, { recursive: true, force: true })
})

function page(title: string) {
  const doc = manager.documents.listTree().find(d => d.title === title)
  if (!doc) throw new Error('Missing page ' + title)
  return manager.documents.get(doc.id)!
}

function obsidian() {
  mkdirSync(join(sourceDir, '文章', '章节'), { recursive: true })
  mkdirSync(join(sourceDir, '素材'))
  writeFileSync(join(sourceDir, '素材', '星 空.png'), Buffer.from(png, 'base64'))
  writeFileSync(join(sourceDir, '相同.PNG'), Buffer.from(png, 'base64'))
  writeFileSync(join(sourceDir, '文章', '章节', '开篇.md'), [
    '---', 'title: "序章: 一"', 'tags:', '  - 写作', '  - 随笔', '---',
    '## Stars', '天文学札记 [[结尾|最后一章]] #天文/星空 #写作',
    '![北斗](../../素材/星%20空.png "北方")', '![[相同.PNG|320]]',
    '`#样例`', '```md', '![假图片](ghost.png) #代码', '```'
  ].join('\n'))
  writeFileSync(join(sourceDir, '结尾.md'), '---\ntags: [结束, "A,B"]\n---\n[[文章/章节/开篇]]')
  return importFolder(manager, { sourceDir, mode: 'obsidian' })
}

describe('local Markdown folder migration', () => {
  it('imports Obsidian structure, stable links, tag sets, search, local image atoms and deduplicated assets', () => {
    const report = obsidian()
    expect(report).toEqual({ importedDocs: 4, importedDatabases: 0, importedAssets: 1, skippedFiles: 0, warnings: [] })
    const chapter = page('章节')
    const intro = page('序章: 一')
    const end = page('结尾')
    expect(intro.parentId).toBe(chapter.id)
    expect(chapter.parentId).toBe(page('文章').id)
    expect(intro.tags.map(t => t.name).sort()).toEqual(['写作', '随笔', '天文/星空'].sort())
    expect(end.tags.map(t => t.name).sort()).toEqual(['A,B', '结束'])
    expect(intro.plainText).toContain('[[结尾|最后一章]]')
    expect(intro.plainText).not.toContain('title: ')
    expect(intro.plainText).toContain('![假图片](ghost.png)')
    expect(manager.search.query('天文学札记')[0]?.id).toBe(intro.id)
    expect(end.backlinks.map(item => item.id)).toEqual([intro.id])
    expect(intro.backlinks.map(item => item.id)).toEqual([end.id])
    const assets = new AssetService(manager).list()
    expect(assets).toHaveLength(1)
    const url = assets[0]!.url
    expect(intro.plainText.split(url)).toHaveLength(3)
    expect(intro.blocks.filter(b => b.type === 'imageBlock').map(b => b.content.attrs?.src)).toEqual([url, url])
    expect(intro.blocks.find(b => b.type === 'imageBlock')?.content.attrs?.caption).toBe('北方')
    expect(readFileSync(join(manager.vaultRoot, assets[0]!.relPath)).toString('base64')).toBe(png)
    const [snapshot] = listSnapshots(manager, intro.id)
    expect(snapshot?.reason).toBe('import')
    expect(getSnapshot(manager, snapshot!.id)?.content).toEqual(intro.content)
    expect(importFolder(manager, { sourceDir }).importedAssets).toBe(0)
  })

  it.each(['auto', 'notion'] as const)('pairs Notion page/folder IDs, decodes links and creates a real database in %s mode', mode => {
    const folder = '项目 ' + guid
    mkdirSync(join(sourceDir, folder))
    const child = '计划 ' + guid + '.md'
    writeFileSync(join(sourceDir, folder + '.md'), '[项目计划](' + encodeURI(folder + '/' + child) + ')')
    writeFileSync(join(sourceDir, folder, child), '[[项目]] #进行中')
    writeFileSync(join(sourceDir, folder, '跟踪 ' + guid + '.csv'),
      '\uFEFFName,编号,备注,备注,\r\n"事项,一",001,"跨行\n""引号""",重复,\r\n第二行,002,,值,额外')
    const service = new ImportExportService(manager)
    const report = service.importFolder({ sourceDir, mode })
    expect(report).toMatchObject({ importedDocs: 2, importedDatabases: 1, skippedFiles: 0, warnings: [] })
    const project = page('项目')
    const plan = page('计划')
    expect(plan.parentId).toBe(project.id)
    expect(plan.backlinks[0]?.id).toBe(project.id)
    expect(project.backlinks[0]?.id).toBe(plan.id)
    const repo = new DatabaseRepo(manager)
    const db = repo.get(repo.list().find(row => row.title === '跟踪')!.id)!
    expect(db.database.docId).toBe(project.id)
    expect(db.views[0]?.type).toBe('table')
    expect(db.properties.map(p => p.name)).toEqual(['Name', '编号', '备注', '备注 (2)', '列 5'])
    expect(db.rows).toHaveLength(2)
    expect(db.rows[0]?.title).toBe('事项,一')
    expect(db.rows[0]?.values[db.properties[1]!.id]).toBe('001')
    expect(db.rows[0]?.values[db.properties[2]!.id]).toBe('跨行\n"引号"')
    expect(page('事项,一').kind).toBe('database_row')
    expect(manager.search.query('第二行')[0]?.id).toBe(db.rows[1]?.docId)
    service.exportVaultMarkdown({ targetDir })
    expect(readFileSync(join(targetDir, '项目', '事项,一.md'), 'utf8')).toContain('| 编号 | 001 |')
  })

  it('preserves ID-like suffixes in Obsidian mode and reports invalid UTF-8 and malformed CSV without a partial table', () => {
    const name = '标题 ' + guid
    writeFileSync(join(sourceDir, name + '.md'), '# 正文')
    writeFileSync(join(sourceDir, 'invalid.md'), Buffer.from([0xff, 0xfe, 0xff]))
    writeFileSync(join(sourceDir, 'bad.csv'), 'a,b\n"open')
    const before = new DatabaseRepo(manager).list().length
    const report = importFolder(manager, { sourceDir, mode: 'obsidian' })
    expect(report).toMatchObject({ importedDocs: 1, importedDatabases: 0, skippedFiles: 2 })
    expect(report.warnings).toHaveLength(2)
    expect(page(name).plainText).toBe('# 正文')
    expect(new DatabaseRepo(manager).list()).toHaveLength(before)
  })

  it('never reads a symlink, hidden metadata, external path, ambiguous image or ignored dependency', () => {
    for (const name of ['.git', '.hjmnote', '.obsidian', 'node_modules']) {
      mkdirSync(join(sourceDir, name))
      writeFileSync(join(sourceDir, name, 'secret.md'), 'secret')
      writeFileSync(join(sourceDir, name, 'secret.png'), Buffer.from(png, 'base64'))
    }
    for (const name of ['A', 'B']) {
      mkdirSync(join(sourceDir, name))
      writeFileSync(join(sourceDir, name, 'twin.png'), Buffer.from(png, 'base64'))
    }
    const outside = join(root, 'outside.png')
    writeFileSync(outside, Buffer.from(png, 'base64'))
    symlinkSync(outside, join(sourceDir, 'link.png'))
    symlinkSync(root, join(sourceDir, 'loop'), 'dir')
    writeFileSync(join(sourceDir, '安全.md'), [
      '![[twin.png]]', '![external](../outside.png)', '![](..%2Foutside.png)', '![[link.png]]',
      '![](.obsidian/secret.png)', '![](loop/outside.png)', '![remote](https://example.invalid/image.png)'
    ].join('\n'))
    const report = importFolder(manager, { sourceDir })
    expect(report).toMatchObject({ importedDocs: 1, importedAssets: 0, skippedFiles: 2 })
    expect(report.warnings.length).toBeGreaterThanOrEqual(7)
    expect(new AssetService(manager).list()).toEqual([])
    expect(page('安全').plainText).toContain('https://example.invalid/image.png')
    for (const suffix of ['', '/']) {
      const link = join(sourceDir, 'loop') + suffix
      expect(() => importFolder(manager, { sourceDir: link })).toThrow('文件夹')
      expect(() => exportVaultMarkdown(manager, { targetDir: link })).toThrow('文件夹')
    }
  })

  it('rolls back the entire import including newly published assets, preserving older assets', () => {
    const old = new AssetService(manager).save({ ...image, base64Data: 'AAAA' })
    const initial = manager.documents.listTree()
    manager.db.exec("CREATE TRIGGER block_import BEFORE INSERT ON snapshots BEGIN SELECT RAISE(ABORT, 'no space'); END")
    expect(() => obsidian()).toThrow('no space')
    expect(manager.documents.listTree()).toEqual(initial)
    expect(new AssetService(manager).list()).toEqual([old])
    expect(readdirSync(join(manager.vaultRoot, 'assets'), { recursive: true }).filter(name =>
      String(name).endsWith('.png'))).toEqual([relative('assets', old.relPath)])
  })
})

describe('portable exports', () => {
  it('round trips a hierarchy, dates, escaped tags, attachments and bidirectional links outside the original vault', () => {
    obsidian()
    const original = page('序章: 一')
    const deleted = manager.documents.create({ title: '不应导出' })
    manager.documents.softDelete(deleted.id)
    const result = exportVaultMarkdown(manager, { targetDir })
    expect(result.exportedDocs).toBe(manager.documents.listTree().length)
    expect(result.exportedAssets).toBe(1)
    expect(readdirSync(targetDir)).not.toContain('不应导出.md')
    const file = join(targetDir, '文章', '章节', '序章 一.md')
    const { attributes, body } = parseFrontmatter(readFileSync(file, 'utf8'))
    expect(attributes).toMatchObject({
      title: original.title, id: original.id, tags: original.tags.map(tag => tag.name),
      created: new Date(original.createdAt).toISOString(), updated: new Date(original.updatedAt).toISOString()
    })
    const asset = readdirSync(join(targetDir, 'assets'))[0]!
    expect(body).toContain('![北斗](../../assets/' + asset + ' "北方")')
    expect(body).toContain('[[结尾|最后一章]]')
    expect(body).not.toContain('hjm-asset://')
    expect(readFileSync(join(targetDir, 'assets', asset)).toString('base64')).toBe(png)
    manager.createVault(join(root, 'roundtrip'))
    const report = importFolder(manager, { sourceDir: targetDir })
    expect(report.importedDocs).toBe(result.exportedDocs)
    expect(report.importedAssets).toBe(1)
    expect(report.warnings).toEqual([])
    const restored = page(original.title)
    expect(restored.parentId).toBe(page('章节').id)
    expect(restored.createdAt).toBe(original.createdAt)
    expect(restored.updatedAt).toBe(original.updatedAt)
    expect(restored.id).not.toBe(original.id)
    expect(page('章节').parentId).toBe(page('文章').id)
    expect(page('结尾').tags.map(t => t.name).sort()).toEqual(['A,B', '结束'])
    expect(page('结尾').backlinks.map(b => b.id)).toContain(restored.id)
    expect(restored.backlinks.map(b => b.id)).toContain(page('结尾').id)
    expect(restored.blocks.filter(b => b.type === 'imageBlock')).toHaveLength(2)
  })

  it('avoids path traversal, reserved names, normalization/case collisions and overwrite of an earlier backup', () => {
    mkdirSync(targetDir)
    writeFileSync(join(targetDir, 'Title.md'), 'older')
    for (const title of ['Title', 'TITLE', '..', '../unsafe', 'assets', 'CON', '😀'.repeat(140), 'A:B', 'A/B', 'é', 'e\u0301']) {
      const doc = manager.documents.create({ title, plainText: 'content' })
      manager.documents.create({ title: '../../child', parentId: doc.id })
    }
    const result = exportVaultMarkdown(manager, { targetDir })
    const files = readdirSync(targetDir, { recursive: true, encoding: 'utf8' }).filter(f => f.endsWith('.md'))
    expect(files.length).toBe(result.exportedDocs + 1)
    expect(new Set(files.map(f => f.normalize('NFC').toLowerCase())).size).toBe(files.length)
    expect(files).not.toContain('CON.md')
    expect(files).not.toContain('assets.md')
    expect(readFileSync(join(targetDir, 'Title.md'), 'utf8')).toBe('older')
    expect(readdirSync(root)).not.toContain('unsafe.md')
    expect(files.every(f => Buffer.byteLength(basename(f)) < 256)).toBe(true)
  })

  it('writes single MD with relative assets, HTML with embedded images, and exact bytes from the injected PDF printer', async () => {
    obsidian()
    const docId = page('序章: 一').id
    const pdf = Buffer.from('%PDF-1.7\nprinted')
    const renderPdf = vi.fn(async (_html: string) => pdf)
    const handlers = createPortabilityHandlers(manager, { renderPdf })
    for (const [format, ext] of [['markdown', 'md'], ['html', 'html'], ['pdf', 'pdf']] as const) {
      const targetPath = join(targetDir, 'draft.' + ext)
      const result = await handlers['portability:exportDocument']({ docId, format, targetPath })
      expect(result).toEqual({ filePath: targetPath, bytes: readFileSync(targetPath).length })
    }
    const html = readFileSync(join(targetDir, 'draft.html'), 'utf8')
    expect(html).toContain('data:image/png;base64,' + png)
    expect(html).not.toContain('hjm-asset://')
    expect(html).toContain('<h3>Stars</h3>')
    expect(html).toContain('北方')
    expect(renderPdf).toHaveBeenCalledExactlyOnceWith(html)
    expect(readFileSync(join(targetDir, 'draft.pdf'))).toEqual(pdf)
    expect(readFileSync(join(targetDir, 'draft.md'), 'utf8')).toContain('![北斗](assets/')
    expect(readdirSync(join(targetDir, 'assets'))).toHaveLength(1)
  })

  it('leaves asset IDs, wiki targets and tags in indented or long fenced code untouched', async () => {
    const missing = 'hjm-asset://' + uuidv7()
    const markdown = [
      '  ~~~md', '![示例](' + missing + ')', '[[A:B]] #代码', '  ~~~~',
      '````md', '```', '![[不存在.png]]', '```', '````',
      '`![示例](' + missing + ')`', '## 正文 #生活'
    ].join('\n')
    writeFileSync(join(sourceDir, '代码笔记.md'), markdown)
    const report = importFolder(manager, { sourceDir })
    expect(report.warnings).toEqual([])
    const doc = page('代码笔记')
    expect(doc.tags.map(tag => tag.name)).toEqual(['生活'])
    manager.documents.create({ title: 'A:B' })
    expect(exportVaultMarkdown(manager, { targetDir }).exportedAssets).toBe(0)
    expect(parseFrontmatter(readFileSync(join(targetDir, '代码笔记.md'), 'utf8')).body).toBe(markdown)
    const web = await exportDocument(manager, { docId: doc.id, format: 'html', targetPath: join(targetDir, '代码.html') })
    const html = readFileSync(web.filePath, 'utf8')
    expect(html).toContain('<pre><code>![示例](' + missing + ')\n[[A:B]] #代码</code></pre>')
    expect(html).toContain('<h3>正文 #生活</h3>')
  })

  it('preserves Markdown around inline images, then exports the live editor tree after editing', async () => {
    const markdown = [
      '#### 深层标题', '', '| 列一 | 列二 |', '| --- | --- |', '| 甲 | 乙 |', '',
      '开头 ![图示](示意(一).png "图注") 结尾'
    ].join('\n')
    writeFileSync(join(sourceDir, '图文.md'), markdown)
    writeFileSync(join(sourceDir, '示意(一).png'), Buffer.from(png, 'base64'))
    expect(importFolder(manager, { sourceDir }).warnings).toEqual([])
    const doc = page('图文')
    const docId = doc.id
    const img = doc.content.content.find(node => node.type === 'imageBlock')!
    const saved = new AssetService(manager).list()[0]!
    const first = await exportDocument(manager, { docId, targetPath: join(targetDir, '图文.md'), format: 'markdown' })
    expect(parseFrontmatter(readFileSync(first.filePath, 'utf8')).body)
      .toBe(markdown.replace('示意(一).png', 'assets/' + saved.sha256 + '.png'))
    const web = await exportDocument(manager, { docId, targetPath: join(targetDir, '图文.html'), format: 'html' })
    const html = readFileSync(web.filePath, 'utf8')
    expect(html).toContain('<h5>深层标题</h5>')
    expect(html).toContain('<th>列一</th><th>列二</th>')
    expect(html).toContain('开头 <img src="data:image/png;base64,' + png + '" alt="图示"><small>图注</small> 结尾')
    saveRichContent(manager, { docId, plainText: '编辑后的内容\n图注', content: { type: 'doc', content: [
      { type: 'paragraph', attrs: { blockId: uuidv7() }, content: [{ type: 'text', text: '编辑后的内容' }] },
      { type: 'imageBlock', attrs: img.attrs }
    ] } })
    const latest = await exportDocument(manager, { docId, targetPath: join(targetDir, '编辑.md'), format: 'markdown' })
    expect(parseFrontmatter(readFileSync(latest.filePath, 'utf8')).body)
      .toBe('编辑后的内容\n\n![图示](assets/' + saved.sha256 + '.png "图注")')
  })

  it('converts standalone rich image JSON even when the plain-text mirror only contains the caption', async () => {
    const saved = new AssetService(manager).save(image)
    const docId = manager.documents.create({ title: '封面' }).id
    saveRichContent(manager, { docId, plainText: '照片', content: { type: 'doc', content: [
      { type: 'imageBlock', attrs: { blockId: uuidv7(), src: saved.url, alt: '照片' } }
    ] } })
    const result = await exportDocument(manager, { docId, targetPath: join(targetDir, '图.md'), format: 'markdown' })
    expect(readFileSync(result.filePath, 'utf8')).toContain('![照片](assets/' + saved.sha256 + '.png)')
  })

  it('round trips image alt text containing brackets, backslashes and quoted captions through another vault', () => {
    const saved = new AssetService(manager).save(image)
    const alt = '插图 [二] \\ 右岸'
    const caption = '手记中的 "灯塔"'
    const docId = manager.documents.create({ title: '复杂图注' }).id
    saveRichContent(manager, { docId, plainText: caption, content: { type: 'doc', content: [
      { type: 'imageBlock', attrs: { blockId: uuidv7(), src: saved.url, alt, caption } }
    ] } })
    exportVaultMarkdown(manager, { targetDir })
    manager.createVault(join(root, 'another'))
    expect(importFolder(manager, { sourceDir: targetDir })).toMatchObject({ importedAssets: 1, warnings: [] })
    const imported = page('复杂图注')
    expect(imported.blocks[0]?.content.attrs).toMatchObject({ alt, caption, src: new AssetService(manager).list()[0]!.url })
    expect(imported.plainText).toContain('![插图 \\[二\\] \\\\ 右岸](hjm-asset://')
  })

  it('refuses existing files, invalid extensions, symlinked asset folders and failed PDF writes without residue', async () => {
    obsidian()
    const docId = page('序章: 一').id
    mkdirSync(targetDir)
    const existing = join(targetDir, 'written.md')
    writeFileSync(existing, 'preserve')
    await expect(exportDocument(manager, { docId, format: 'markdown', targetPath: existing })).rejects.toThrow('已存在')
    await expect(exportDocument(manager, { docId, format: 'html', targetPath: join(targetDir, 'evil.js') })).rejects.toThrow('扩展名')
    await expect(exportDocument(manager, { docId, format: 'pdf', targetPath: join(targetDir, 'x.pdf') },
      async () => { throw new Error('print failed') })).rejects.toThrow('print failed')
    symlinkSync(sourceDir, join(targetDir, 'assets'), 'dir')
    const untouched = readdirSync(sourceDir)
    expect(() => exportVaultMarkdown(manager, { targetDir })).toThrow('assets')
    expect(readdirSync(sourceDir)).toEqual(untouched)
    expect(readdirSync(targetDir).sort()).toEqual(['assets', 'written.md'])
    expect(readFileSync(existing, 'utf8')).toBe('preserve')
  })

  it('detects changed asset bytes and cleans up partial exports', () => {
    obsidian()
    const asset = new AssetService(manager).list()[0]!
    writeFileSync(join(manager.vaultRoot, asset.relPath), Buffer.alloc(asset.sizeBytes))
    expect(() => exportVaultMarkdown(manager, { targetDir })).toThrow('校验')
    expect(readdirSync(targetDir)).toEqual([])
  })
})

describe('feature entry points', () => {
  it('checks callers at runtime, follows vault switches and exposes the history lifecycle', () => {
    const handlers = createPortabilityHandlers(manager)
    const doc = manager.documents.create({ title: '旧标题', plainText: '旧版' })
    expect(() => handlers['history:restore']('bad')).toThrow('参数')
    expect(() => handlers['portability:importFolder']({ sourceDir: './input' })).toThrow('参数')
    expect(() => handlers['portability:exportVaultMarkdown']({ targetDir: '\0' })).toThrow('参数')
    const snap = handlers['history:create']({ docId: doc.id, label: '命名版本' })!
    expect(handlers['history:list'](doc.id)).toEqual([snap])
    expect(handlers['history:get'](snap.id)?.content).toEqual(doc.content)
    manager.documents.update(doc.id, { title: '本地调整' })
    expect(handlers['history:restore'](snap.id).title).toBe(doc.title)
    manager.createVault(join(root, 'second'))
    expect(handlers['history:list'](doc.id)).toEqual([])
    expect(handlers['history:get'](snap.id)).toBeNull()
  })

  it('rolls back the ordinary save, FTS and links together if automatic version storage fails', () => {
    const handlers = withAutomaticSnapshots(manager, createHandlers(manager, async () => null))
    const target = manager.documents.create({ title: '目标页面' })
    const doc = manager.documents.create({ plainText: '保留草稿' })
    manager.db.exec("CREATE TRIGGER no_auto BEFORE INSERT ON snapshots BEGIN SELECT RAISE(ABORT, 'no space'); END")
    expect(() => handlers['documents:update'](doc.id, { plainText: '被撤回的编辑 [[目标页面]]' })).toThrow('no space')
    expect(manager.documents.get(doc.id)).toEqual(doc)
    expect(manager.search.query('被撤回的编辑')).toEqual([])
    expect(manager.documents.get(target.id)?.backlinks).toEqual([])
    expect(listSnapshots(manager, doc.id)).toEqual([])
  })

  it('takes automatic snapshots after successful editor, plain-text and row saves outside the history UI', () => {
    const db = createDatabaseHandlers(manager)
    const handlers = withAutomaticSnapshots(manager, createHandlers(manager, async () => null))
    const docId = manager.documents.create().id
    handlers['documents:update'](docId, { isFavorite: true })
    expect(listSnapshots(manager, docId)).toEqual([])
    handlers['documents:update'](docId, { plainText: 'first' })
    handlers['documents:update'](docId, { plainText: 'recent' })
    const points = listSnapshots(manager, docId)
    expect(points).toHaveLength(1)
    expect(getSnapshot(manager, points[0]!.id)?.plainText).toBe('first')
    const richId = manager.documents.create().id
    handlers['editor:saveRichContent']({ docId: richId, plainText: 'rich', content: { type: 'doc', content: [
      { type: 'paragraph', attrs: { blockId: uuidv7() }, content: [{ type: 'text', text: 'rich' }] }
    ] } })
    expect(listSnapshots(manager, richId)[0]?.reason).toBe('auto')
    const row = db['databases:createRow'](db['databases:list']()[0]!.id)
    handlers['databases:updateRow'](row.id, { title: 'row saved' })
    expect(listSnapshots(manager, row.docId)[0]?.title).toBe('row saved')
    const another = db['databases:createRow'](row.databaseId)
    const title = db['databases:get'](row.databaseId)!.properties.find(p => p.type === 'title')!
    handlers['databases:updateRow'](another.id, { values: { [title.id]: '单元格标题' } })
    expect(listSnapshots(manager, another.docId)[0]?.title).toBe('单元格标题')
  })
})

describe('cross-vault integrity', () => {
  it('keeps same-title rich links bound to the intended document after export and re-import', async () => {
    const left = manager.documents.create({ title: '上海' })
    const right = manager.documents.create({ title: '重庆' })
    manager.documents.create({ title: '旧街', parentId: left.id })
    const second = manager.documents.create({ title: '旧街', parentId: right.id })
    const renamed = manager.documents.create({ title: '水岸' })
    const doc = manager.documents.create({ title: '旅行线路' })
    saveRichContent(manager, { docId: doc.id, plainText: '漫步', content: { type: 'doc', content: [
      { type: 'paragraph', attrs: { blockId: uuidv7() }, content: [
        { type: 'wikiLink', attrs: { targetDocId: second.id, targetTitle: second.title, alias: '漫步' } }
      ] },
      { type: 'transclusionCard', attrs: { blockId: uuidv7(), targetDocId: renamed.id, targetTitle: '原来的标题' } }
    ] } })
    exportVaultMarkdown(manager, { targetDir })
    const text = readFileSync(join(targetDir, '旅行线路.md'), 'utf8')
    expect(text).toContain('[[重庆/旧街|漫步]]')
    expect(text).toContain('![[水岸]]')
    const single = await exportDocument(manager, { docId: doc.id, targetPath: join(root, 'route.md'), format: 'markdown' })
    expect(readFileSync(single.filePath, 'utf8')).toContain('![[水岸]]')
    manager.createVault(join(root, 'destination'))
    importFolder(manager, { sourceDir: targetDir })
    const destination = page('重庆')
    const matches = manager.documents.listTree().filter(p => p.title === '旧街')
    expect(matches).toHaveLength(2)
    for (const record of matches) {
      const links = manager.documents.get(record.id)!.backlinks
      expect(links.map(link => link.title)).toEqual(record.parentId === destination.id ? ['旅行线路'] : [])
    }
  })

  it('preserves CRLF inside imported CSV cells and literal foreign keys', () => {
    writeFileSync(join(sourceDir, 'CSV.csv'), 'Name,备注,外部编号\r\nA,"x\r\ny",00123\r\n')
    importFolder(manager, { sourceDir })
    const repo = new DatabaseRepo(manager)
    const { rows, properties } = repo.get(repo.list().find(db => db.title === 'CSV')!.id)!
    expect(rows[0]?.values[properties[1]!.id]).toBe('x\r\ny')
    expect(rows[0]?.values[properties[2]!.id]).toBe('00123')
  })

  it('never silently converts a vault asset write failure into a successful migration', () => {
    manager.db.exec("CREATE TRIGGER no_asset BEFORE INSERT ON assets BEGIN SELECT RAISE(ABORT, 'full disk'); END")
    expect(() => obsidian()).toThrow('full disk')
    expect(manager.documents.listTree().some(doc => doc.title === '文章')).toBe(false)
    expect(new AssetService(manager).list()).toEqual([])
  })
})
