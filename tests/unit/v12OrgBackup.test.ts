import {
  existsSync, readdirSync, linkSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { getPinnedTagIds, setPinnedTagIds } from '../../src/main/db/repositories/documentRepo'
import { cleanOrphanedAssets, getStorageBreakdown, HealthService } from '../../src/main/features/desktop/healthService'
import { AssetService } from '../../src/main/features/editor/assetService'
import {
  deleteBackup, getAutoBackupConfig, importFolder, listBackups, maybeRunAutoBackup, openBackupFolder,
  restoreBackup, runBackupNow, setAutoBackupConfig
} from '../../src/main/features/portability'
import { captureSnapshot } from '../../src/main/features/portability/snapshotService'
import { saveRichContent } from '../../src/main/features/editor/richDocumentService'
import { VaultManager } from '../../src/main/vault/vaultManager'
import { richBlockDocSchema } from '../../src/shared/contracts/editor'
import {
  autoBackupConfigSchema, backupFilenameSchema, defaultAutoBackupConfig, duplicateDocumentSchema,
  MAX_DUPLICATE_DOCUMENTS, mergeTagsSchema, organizationArgValidators, renameTagSchema,
  tagColorTokens, updateTagColorSchema
} from '../../src/shared/contracts/organization'
import { rankBetween, uuidv7 } from '../../src/shared/ids'

describe('organization contracts', () => {
  it('validates v7 IDs, tuple arity, distinct tags, trimmed names and semantic colors', () => {
    const tagId = uuidv7()
    expect(duplicateDocumentSchema.parse({ docId: tagId })).toEqual({ docId: tagId })
    expect(duplicateDocumentSchema.safeParse({ docId: crypto.randomUUID() }).success).toBe(false)
    expect(duplicateDocumentSchema.safeParse({ docId: tagId, recursive: 1 }).success).toBe(false)
    expect(renameTagSchema.parse({ tagId, name: '  杂志  ' }).name).toBe('杂志')
    for (const name of [' ', 'x'.repeat(101), 'x\0y']) expect(renameTagSchema.safeParse({ tagId, name }).success).toBe(false)
    expect(mergeTagsSchema.safeParse({ sourceTagId: tagId, targetTagId: tagId }).success).toBe(false)
    for (const color of [...tagColorTokens, null]) expect(updateTagColorSchema.parse({ tagId, color }).color).toBe(color)
    expect(updateTagColorSchema.safeParse({ tagId, color: 'red' }).success).toBe(false)
    expect(organizationArgValidators['organization:deleteTag'].safeParse([{ tagId, docId: tagId }]).success).toBe(false)
    expect(organizationArgValidators['organization:cleanOrphanedAssets'].safeParse([['../']]).success).toBe(false)
  })

  it('applies defaults, enforces rotation bounds and allows only owned snapshot names', () => {
    expect(autoBackupConfigSchema.parse({ enabled: true })).toEqual({ enabled: true, intervalHours: 24, keepCount: 14 })
    for (const patch of [{ intervalHours: 0 }, { intervalHours: 169 }, { keepCount: 61 }, { keepCount: 0 },
      { keepCount: 1.5 }, { enabled: 1 }, { directory: '..' }]) {
      expect(autoBackupConfigSchema.safeParse({ ...defaultAutoBackupConfig, ...patch }).success).toBe(false)
    }
    const file = 'hjmnote-auto-20261228-122030.zip'
    expect(backupFilenameSchema.parse(file)).toBe(file)
    for (const name of ['..', '../' + file, 'dir\\' + file, '/' + file, file + '\0', 'other.zip', file + '.tmp']) {
      expect(backupFilenameSchema.safeParse(name).success).toBe(false)
    }
  })
})

let root: string
let manager: VaultManager
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'hjm-organization-'))
  manager = new VaultManager(join(root, 'profile'), join(root, 'vault'))
  manager.initialize()
})
afterEach(() => {
  vi.restoreAllMocks()
  manager.close()
  rmSync(root, { recursive: true, force: true })
})

describe('transactional document duplication', () => {
  it('rekeys rich blocks in both mirrors, preserves layout and links, and indexes the copy in both FTS tables', () => {
    const { documents, db } = manager
    const target = documents.create({ title: '外部链接' })
    const source = documents.create({
      title: '花园', icon: 'book', cover: 'mountains', fontFamily: 'serif', fullWidth: true, tagNames: ['园艺']
    })
    const next = documents.create({ title: '下一页' })
    const ids = [uuidv7(), uuidv7(), uuidv7()]
    const plainText = '茉莉花茶 Jasmine\n外部链接'
    const original = saveRichContent(manager, { docId: source.id, plainText, content: { type: 'doc', content: [
      { type: 'blockquote', attrs: { blockId: ids[0] }, content: [
        { type: 'heading', attrs: { blockId: ids[1], level: 2 }, content: [
          { type: 'text', text: '茉莉花茶 Jasmine', marks: [{ type: 'bold' }] }
        ] }
      ] },
      { type: 'paragraph', attrs: { blockId: ids[2] }, content: [
        { type: 'wikiLink', attrs: { targetDocId: target.id, targetTitle: target.title } }
      ] }
    ] } })
    const copy = documents.duplicate(source.id)
    expect(copy).toMatchObject({ title: '花园 副本', kind: 'page', plainText, icon: 'book', cover: 'mountains',
      fontFamily: 'serif', fullWidth: true, tags: original.tags, wordCount: original.wordCount, revision: 1 })
    expect(copy.id).not.toBe(source.id)
    expect(source.rank < copy.rank && copy.rank < next.rank).toBe(true)
    expect(richBlockDocSchema.safeParse(copy.content).success).toBe(true)
    const [quote, link] = copy.content.content
    const heading = quote!.content![0]!
    const copiedIds = [quote, heading, link].map(node => z.uuidv7().parse(node?.attrs?.blockId))
    expect(new Set([...ids, ...copiedIds]).size).toBe(6)
    expect(copy.blocks.map(b => b.id)).toEqual([copiedIds[0], copiedIds[2]])
    expect(copy.blocks.map(b => b.content)).toEqual(copy.content.content)
    expect(heading.attrs?.level).toBe(2)
    expect(heading.content).toEqual(original.content.content[0]?.content?.[0]?.content)
    expect(documents.get(source.id)).toEqual(original)
    expect(documents.get(target.id)?.backlinks.map(b => b.id)).toContain(copy.id)
    expect(manager.search.query('茉莉花茶', { tagId: copy.tags[0]!.id }).map(d => d.id)).toContain(copy.id)
    for (const table of ['documents_fts_unicode', 'documents_fts_trigram']) {
      expect(db.get(`SELECT doc_id FROM ${table} WHERE ${table} MATCH 'Jasmine' AND doc_id=?`, copy.id))
        .toEqual({ doc_id: copy.id })
    }
    const again = documents.duplicate(source.id)
    expect(again.title).toBe('花园 副本 2')
    expect(source.rank < again.rank && again.rank < copy.rank).toBe(true)
  })

  it('inserts after the source even when restored siblings share its rank', () => {
    const { db, documents } = manager
    const parentId = documents.create({ kind: 'folder' }).id
    const source = documents.create({ parentId, title: '原稿' })
    const left = documents.create({ parentId })
    const right = documents.create({ parentId })
    const last = documents.create({ parentId })
    db.run('UPDATE documents SET rank=? WHERE id IN (?,?)', source.rank, left.id, right.id)
    const copy = documents.duplicate(source.id)
    const rows = documents.listTree().filter(d => d.parentId === parentId)
    expect(rows.map(d => d.id)).toEqual([source.id, copy.id, left.id, right.id, last.id])
    expect(new Set(rows.map(d => d.rank)).size).toBe(5)
    expect(documents.get(source.id)).toEqual(source)
    expect(documents.get(last.id)).toEqual(last)
  })

  it('preserves destinations on legacy transclusions while replacing block identities', () => {
    const { documents } = manager
    const target = documents.create({ plainText: '被引用的段落' }).blocks[0]!.id
    const doc = documents.create({ title: '旧版引用' })
    const top = uuidv7()
    saveRichContent(manager, { docId: doc.id, plainText: '引用', content: { type: 'doc', content: [
      { type: 'blockquote', attrs: { blockId: top }, content: [
        { type: 'transclusionCard', attrs: { blockId: target } },
        { type: 'blockRef', attrs: { blockId: target } }
      ] }
    ] } })
    const copy = documents.duplicate(doc.id)
    for (const node of copy.content.content[0]!.content!) {
      expect(node.attrs?.targetBlockId).toBe(target)
      expect(z.uuidv7().parse(node.attrs?.blockId)).not.toBe(target)
    }
  })

  it('preserves explicit nested row ownership, without copying tombstones', () => {
    const { db, documents } = manager
    const doc = documents.create({ plainText: 'before' })
    const outer = uuidv7()
    const inner = uuidv7()
    const child = { type: 'paragraph', attrs: { blockId: inner }, content: [{ type: 'text', text: 'inside' }] }
    saveRichContent(manager, { docId: doc.id, plainText: 'inside', content: { type: 'doc', content: [
      { type: 'callout', attrs: { blockId: outer }, content: [child] }
    ] } })
    db.run(`INSERT INTO blocks(id,doc_id,parent_block_id,type,rank,content_json,plain_text,created_at,updated_at)
      VALUES(?,?,?,'paragraph',?,?,'inside',1,1)`, inner, doc.id, outer, rankBetween(), JSON.stringify(child))
    const copy = documents.duplicate(doc.id)
    expect(copy.blocks).toHaveLength(2)
    const nested = copy.blocks.find(b => b.parentBlockId)!
    expect(nested.parentBlockId).toBe(copy.content.content[0]?.attrs?.blockId)
    expect(nested.content).toEqual(copy.content.content[0]?.content?.[0])
    expect(nested.content.attrs?.blockId).toBe(nested.id)
    expect(nested.id).not.toBe(inner)
  })

  it('keeps legacy Markdown intact and releases the daily key on the copy', () => {
    const { documents } = manager
    const input = { kind: 'daily', dailyKey: '2026-07-15', title: '七月', plainText: '## 一行\n\n- [ ] 另一行' } as const
    const daily = documents.create(input)
    const doc = documents.duplicate(daily.id)
    expect(doc).toMatchObject({ kind: 'page', dailyKey: null, plainText: input.plainText, content: daily.content })
    expect(doc.blocks.every(b => z.uuidv7().safeParse(b.id).success && !daily.blocks.some(d => d.id === b.id))).toBe(true)
    expect(documents.create(input).id).toBe(daily.id)
    documents.softDelete(doc.id)
    expect(() => documents.duplicate(doc.id)).toThrow(/回收站/)
  })

  it('rebuilds the hierarchy through pages, ignores deleted branches and supports a shallow copy', () => {
    const { documents } = manager
    const folder = documents.create({ kind: 'folder', title: '项目' })
    const sub = documents.create({ kind: 'folder', title: '子目录', parentId: folder.id })
    const page = documents.create({ title: '第一页', parentId: sub.id })
    documents.create({ kind: 'daily', title: '日记', parentId: page.id, dailyKey: '2026-02-14' })
    const gone = documents.create({ title: '已删除', parentId: sub.id })
    documents.softDelete(gone.id)
    const copy = documents.duplicate(folder.id)
    const empty = documents.duplicate(folder.id, { recursive: false })
    expect(empty).toMatchObject({ kind: 'folder', title: '项目 副本 2', blocks: [] })
    const tree = documents.listTree()
    const children = (id: string) => tree.filter(d => d.parentId === id)
    expect(children(empty.id)).toEqual([])
    expect(children(copy.id)).toMatchObject([{ kind: 'folder', title: '子目录' }])
    const cloned = children(children(copy.id)[0]!.id)
    expect(cloned).toMatchObject([{ title: '第一页' }])
    expect(children(cloned[0]!.id)).toMatchObject([{ title: '日记', kind: 'page', dailyKey: null }])
    expect(manager.db.all('PRAGMA foreign_key_check')).toEqual([])
  })

  it('detects a malformed cycle and bounds large trees before writing anything', () => {
    const { db, documents } = manager
    const folder = documents.create({ kind: 'folder' })
    const child = documents.create({ parentId: folder.id })
    db.run('UPDATE documents SET parent_id=? WHERE id=?', child.id, folder.id)
    expect(() => documents.duplicate(folder.id)).toThrow(/循环/)
    db.run('UPDATE documents SET parent_id=NULL WHERE id=?', folder.id)
    const insert = db.prepare(`INSERT INTO documents (id, search_rowid, parent_id, rank, kind, content_json, created_at, updated_at)
      VALUES (?, (SELECT max(search_rowid)+1 FROM documents), ?, ?, 'folder', '{"type":"doc","content":[]}', 1, 1)`)
    db.transaction(() => {
      let rank = child.rank
      for (let i = 1; i < MAX_DUPLICATE_DOCUMENTS; i++) insert.run(uuidv7(), folder.id, rank = rankBetween(rank))
    })
    const before = manager.getStatus().stats
    expect(() => documents.duplicate(folder.id)).toThrow(/500/)
    expect(manager.getStatus().stats).toEqual(before)
    documents.softDelete(child.id)
    const allowed = documents.duplicate(folder.id)
    expect(documents.listTree().filter(row => row.parentId === allowed.id)).toHaveLength(MAX_DUPLICATE_DOCUMENTS - 1)
  })

  it('rolls back documents, blocks, tags and indexes if a descendant fails', () => {
    const { db, documents } = manager
    const folder = documents.create({ title: '回滚目录', kind: 'folder', tagNames: ['主目录'] })
    documents.create({ title: '错误注入', parentId: folder.id })
    const before = manager.getStatus().stats
    db.exec(`CREATE TEMP TRIGGER fail_copy BEFORE INSERT ON documents WHEN new.title='错误注入'
      BEGIN SELECT RAISE(ABORT,'write failed'); END`)
    expect(() => documents.duplicate(folder.id)).toThrow(/write failed/)
    expect(manager.getStatus().stats).toEqual(before)
    expect(manager.search.query('回滚目录 副本')).toEqual([])
    expect(documents.listTags().find(t => t.name === '主目录')?.count).toBe(1)
  })
})

describe('tag governance', () => {
  it('trims, rejects collisions and invalid colors, and updates metadata without changing document bodies', () => {
    const { documents } = manager
    const doc = documents.create({ tagNames: ['茶', '咖啡'], plainText: '饮品' })
    const tea = doc.tags.find(t => t.name === '茶')!
    expect(() => documents.renameTag(tea.id, '   ')).toThrow(/不能为空/)
    expect(() => documents.renameTag(tea.id, ' 咖啡 ')).toThrow('标签“咖啡”已存在，请改用合并功能')
    vi.spyOn(Date, 'now').mockReturnValue(tea.updatedAt + 20)
    documents.renameTag(tea.id, '  午后茶 ')
    documents.setTagColor(tea.id, 'sage')
    expect(documents.get(doc.id)?.tags.find(t => t.id === tea.id)).toMatchObject({
      name: '午后茶', color: 'sage', updatedAt: tea.updatedAt + 20, revision: tea.revision + 2
    })
    expect(() => Reflect.apply(documents.setTagColor, documents, [tea.id, 'green'])).toThrow(/色标/)
    documents.setTagColor(tea.id, null)
    expect(documents.deleteTag(tea.id)).toEqual({ ok: true })
    expect(documents.get(doc.id)).toMatchObject({ plainText: '饮品', tags: [{ name: '咖啡' }] })
    expect(() => documents.renameTag(tea.id, '重试')).toThrow(/不存在/)
  })

  it('treats imported tags with ideographic spaces like names entered in the UI', () => {
    const { db, documents } = manager
    const [source, other] = documents.create({ tagNames: ['原名', '旧名'] }).tags
    db.run('UPDATE tags SET name=? WHERE id=?', '　导入标签　', other!.id)
    expect(() => documents.renameTag(source!.id, ' 导入标签　')).toThrow('标签“导入标签”已存在，请改用合并功能')
    expect(documents.listTags().find(t => t.id === source!.id)?.name).toBe(source!.name)
  })

  it('deduplicates overlapping associations, includes trash, and keeps sidebar counts separate from unused names', () => {
    const { db, documents } = manager
    const doc = documents.create({ tagNames: ['逻辑学', '逻辑'] })
    const extra = documents.create({ tagNames: ['逻辑学'] })
    const trash = documents.create({ tagNames: ['逻辑学', '仅回收站'] })
    documents.softDelete(trash.id)
    const source = doc.tags.find(t => t.name === '逻辑学')!.id
    const target = doc.tags.find(t => t.name === '逻辑')!.id
    expect(() => documents.mergeTags(source, source)).toThrow(/自身/)
    expect(() => documents.mergeTags(source, uuidv7())).toThrow(/不存在/)
    const tags = documents.mergeTags(source, target)
    expect(tags.find(t => t.id === target)?.count).toBe(2)
    expect(tags.find(t => t.name === '仅回收站')?.count).toBe(0)
    expect(documents.listTags().some(t => t.name === '仅回收站')).toBe(false)
    expect(db.get('SELECT 1 FROM tags WHERE id=?', source)).toBeUndefined()
    expect(db.get('SELECT 1 FROM document_tags WHERE tag_id=?', source)).toBeUndefined()
    expect(documents.get(extra.id)?.tags.map(t => t.id)).toEqual([target])
    expect(documents.restore(trash.id).tags.map(t => t.id)).toContain(target)
  })

  it('keeps pins per vault and filters retired IDs', () => {
    const first = manager.vaultRoot
    const [a, b] = manager.documents.create({ tagNames: ['收藏一', '收藏二'] }).tags
    setPinnedTagIds(manager, [b!.id, a!.id])
    expect(() => setPinnedTagIds(manager, [b!.id, b!.id])).toThrow()
    manager.createVault(join(root, 'other'))
    expect(getPinnedTagIds(manager)).toEqual([])
    manager.switchVault(first)
    expect(getPinnedTagIds(manager)).toEqual([b!.id, a!.id])
    manager.documents.deleteTag(b!.id)
    expect(getPinnedTagIds(manager)).toEqual([a!.id])
  })

  it('reverts tag reassignment on a late database failure', () => {
    const { db, documents } = manager
    const doc = documents.create({ tagNames: ['保留甲'] })
    const second = documents.create({ tagNames: ['保留乙'] })
    db.exec("CREATE TEMP TRIGGER fail_merge BEFORE DELETE ON tags BEGIN SELECT RAISE(ABORT,'failed'); END")
    expect(() => documents.mergeTags(doc.tags[0]!.id, second.tags[0]!.id)).toThrow(/failed/)
    expect(documents.get(doc.id)?.tags).toEqual(doc.tags)
    expect(documents.get(second.id)?.tags).toEqual(second.tags)
  })
})

function saveAsset(value: string) {
  return new AssetService(manager).save({
    filename: '笔记.txt', mimeType: 'text/plain', base64Data: Buffer.from(value).toString('base64')
  })
}

describe('storage breakdown and orphan cleanup', () => {
  it('accounts for regular files, removes only eligible orphans and leaves protected paths intact', () => {
    const { vaultRoot } = manager
    const asset = saveAsset('registered')
    const missing = saveAsset('missing')
    rmSync(join(vaultRoot, missing.relPath))
    const assets = join(vaultRoot, 'assets')
    const sub = join(assets, 'sub')
    const backups = join(vaultRoot, 'backups')
    mkdirSync(sub)
    mkdirSync(join(assets, '.hidden'))
    mkdirSync(backups)
    writeFileSync(join(backups, 'archive.zip'), 'backup')
    writeFileSync(join(sub, 'stray.bin'), 'extra')
    writeFileSync(join(assets, 'orphan.txt'), '落单')
    writeFileSync(join(assets, '.hidden', 'keep.txt'), 'keep')
    writeFileSync(join(assets, '.metadata'), 'keep')
    writeFileSync(join(assets, 'write.tmp'), 'keep')
    writeFileSync(join(root, 'outside.txt'), 'outside')
    symlinkSync(join(root, 'outside.txt'), join(assets, 'link'))
    symlinkSync(root, join(assets, 'loop'))
    symlinkSync(root, join(backups, 'loop'))
    const health = new HealthService(manager)
    const dbBytes = statSync(join(vaultRoot, '.hjmnote', 'vault.db')).size
    const orphanedBytes = 5 + Buffer.byteLength('落单')
    const assetsBytes = asset.sizeBytes + 12 + orphanedBytes
    expect(health.getStorageBreakdown()).toEqual({
      dbBytes, assetsBytes, backupsBytes: 6, totalBytes: dbBytes + assetsBytes + 6,
      orphanedFiles: ['assets/orphan.txt', 'assets/sub/stray.bin'], orphanedBytes, danglingRecords: 1
    })
    expect(health.cleanOrphanedAssets()).toEqual({ removedFiles: 2, removedRecords: 1, reclaimedBytes: orphanedBytes })
    expect(health.checkVaultHealth()).toMatchObject({ assetCount: 1, orphanedAssets: 0 })
    expect(health.cleanOrphanedAssets()).toEqual({ removedFiles: 0, removedRecords: 0, reclaimedBytes: 0 })
    expect(readFileSync(join(vaultRoot, asset.relPath), 'utf8')).toBe('registered')
    for (const path of ['.hidden/keep.txt', '.metadata', 'write.tmp']) {
      expect(readFileSync(join(assets, path), 'utf8')).toBe('keep')
    }
    expect(lstatSync(join(assets, 'loop')).isSymbolicLink()).toBe(true)
    expect(readFileSync(join(root, 'outside.txt'), 'utf8')).toBe('outside')
  })

  it('rescans after preview and keeps files referenced by path and missing IDs referenced by notes, versions or canvas', () => {
    const { vaultRoot, documents, db } = manager
    const cover = saveAsset('cover')
    const historic = saveAsset('version')
    const picture = saveAsset('canvas')
    const held = join(vaultRoot, 'assets', '图 片.png')
    writeFileSync(held, 'protected')
    expect(getStorageBreakdown(manager).orphanedFiles).toContain('assets/图 片.png')
    documents.create({ cover: cover.url, plainText: '![图](assets/图%20片.png)' })
    const doc = documents.create({ plainText: historic.url })
    captureSnapshot(manager, { docId: doc.id })
    documents.update(doc.id, { plainText: '已改写' })
    db.run('UPDATE canvas_nodes SET data_json=?', JSON.stringify({ assetId: picture.id }))
    for (const asset of [cover, historic, picture]) rmSync(join(vaultRoot, asset.relPath))
    expect(getStorageBreakdown(manager)).toMatchObject({ orphanedFiles: [], danglingRecords: 3 })
    expect(cleanOrphanedAssets(manager)).toEqual({ removedFiles: 0, removedRecords: 0, reclaimedBytes: 0 })
    expect(readFileSync(held, 'utf8')).toBe('protected')
    expect(new AssetService(manager).list()).toHaveLength(3)
  })

  it('retains legacy path spellings, Markdown escapes and database property references', () => {
    const { db, vaultRoot, documents } = manager
    const asset = saveAsset('registered with backslashes')
    db.run('UPDATE assets SET rel_path=? WHERE id=?', asset.relPath.replaceAll('/', '\\'), asset.id)
    const missing = saveAsset('database property')
    db.run('UPDATE database_properties SET config_json=?', JSON.stringify({ src: missing.url }))
    rmSync(join(vaultRoot, missing.relPath))
    const held = join(vaultRoot, 'assets', '相册 (2).png')
    writeFileSync(held, 'keep')
    const doc = documents.create({ plainText: '![图](assets/./相册\\ \\(2\\).png)' })
    documents.softDelete(doc.id)
    expect(getStorageBreakdown(manager)).toMatchObject({ orphanedFiles: [], danglingRecords: 1 })
    expect(cleanOrphanedAssets(manager)).toEqual({ removedFiles: 0, removedRecords: 0, reclaimedBytes: 0 })
    expect(existsSync(held)).toBe(true)
    expect(existsSync(join(vaultRoot, asset.relPath))).toBe(true)
  })

  it('does not interpret redirects, missing unsafe paths, hard links or a replaced asset directory as orphans', () => {
    const { vaultRoot, db } = manager
    const one = saveAsset('one')
    const two = saveAsset('two')
    const assets = join(vaultRoot, 'assets')
    db.run('UPDATE assets SET rel_path=? WHERE id=?', '../outside', one.id)
    db.run('UPDATE assets SET rel_path=? WHERE id=?', 'assets/redirect/missing', two.id)
    rmSync(join(vaultRoot, one.relPath))
    rmSync(join(vaultRoot, two.relPath))
    symlinkSync(root, join(assets, 'redirect'))
    writeFileSync(join(root, 'outside'), 'keep')
    linkSync(join(root, 'outside'), join(assets, 'hard'))
    expect(cleanOrphanedAssets(manager).removedFiles).toBe(0)
    expect(lstatSync(join(assets, 'hard')).nlink).toBe(2)
    renameSync(assets, join(root, 'assets-old'))
    symlinkSync(root, assets)
    expect(cleanOrphanedAssets(manager)).toEqual({ removedFiles: 0, removedRecords: 0, reclaimedBytes: 0 })
    expect(db.all('SELECT id FROM assets')).toHaveLength(2)
    expect(readFileSync(join(root, 'outside'), 'utf8')).toBe('keep')
  })
})

describe('local rotating backups', () => {
  const hour = 3600_000

  it('runs once on first startup, respects the interval and waits for real edits across restarts', async () => {
    let time = Date.now() + 20
    vi.spyOn(Date, 'now').mockImplementation(() => time)
    expect(getAutoBackupConfig(manager)).toEqual(defaultAutoBackupConfig)
    const [first, concurrent] = await Promise.all([maybeRunAutoBackup(manager), maybeRunAutoBackup(manager)])
    expect(first).toMatchObject({ reason: 'auto', filename: expect.stringMatching(/^hjmnote-auto-\d{8}-\d{6}\.zip$/) })
    expect(concurrent).toBeNull()
    expect(first!.sizeBytes).toBe(statSync(first!.path).size)
    expect(readFileSync(first!.path).readUInt32LE(0)).toBe(0x04034b50)
    expect(listBackups(manager)).toEqual([first])
    time += 23 * hour
    expect(await maybeRunAutoBackup(manager)).toBeNull()
    manager.close()
    manager.initialize()
    time += hour
    expect(await maybeRunAutoBackup(manager)).toBeNull()
    const page = manager.documents.create({ title: '新内容' })
    const second = await maybeRunAutoBackup(manager)
    expect(second?.reason).toBe('auto')
    manager.documents.update(page.id, { plainText: '同一毫秒的修改' })
    time += 24 * hour - 1
    expect(await maybeRunAutoBackup(manager)).toBeNull()
    time++
    expect(await maybeRunAutoBackup(manager)).not.toBeNull()
    expect(listBackups(manager)).toHaveLength(3)
  })

  it('watches database/canvas updates, rotates only auto snapshots, and handles a disabled schedule', async () => {
    let time = Date.now()
    vi.spyOn(Date, 'now').mockImplementation(() => time)
    const config = { enabled: false, intervalHours: 1, keepCount: 2 }
    setAutoBackupConfig(manager, config)
    expect(await maybeRunAutoBackup(manager)).toBeNull()
    const manual = await runBackupNow(manager)
    expect(manual.reason).toBe('manual')
    setAutoBackupConfig(manager, { ...config, enabled: true })
    const saved = join(manager.vaultRoot, '.hjmnote', 'auto-backup.json')
    expect(JSON.parse(readFileSync(saved, 'utf8'))).toMatchObject({ ...config, enabled: true, lastBackupAt: time })
    const autos = []
    for (const table of ['databases', 'canvases', 'database_rows', 'canvas_nodes']) {
      time += hour
      manager.db.run(`UPDATE ${table} SET updated_at=?`, time)
      const snapshot = await maybeRunAutoBackup(manager)
      expect(snapshot?.reason).toBe('auto')
      autos.push(snapshot)
    }
    expect(listBackups(manager)).toEqual([autos[3], autos[2], manual])
    expect(existsSync(autos[0]!.path)).toBe(false)
    setAutoBackupConfig(manager, { ...config, keepCount: 1 })
    time++
    const latest = await runBackupNow(manager)
    expect(listBackups(manager)).toEqual([latest, autos[3], manual])
    expect(deleteBackup(manager, manual.filename)).toEqual({ ok: true })
    expect(existsSync(manual.path)).toBe(false)
  })

  it('restores the WAL-backed vault to a separate directory, including attachments, pins, indexes and Markdown', async () => {
    const { vaultRoot, documents, db } = manager
    const asset = saveAsset('active on the canvas')
    const folder = documents.create({ kind: 'folder', title: '归档' })
    const doc = documents.create({ title: '明信片', parentId: folder.id, tagNames: ['留念'], cover: 'mountains' })
    setPinnedTagIds(manager, [doc.tags[0]!.id])
    const saved = saveRichContent(manager, { docId: doc.id, plainText: '快照里的正文 SnapshotContent',
      content: { type: 'doc', content: [{ type: 'paragraph', attrs: { blockId: uuidv7() },
        content: [{ type: 'text', text: '快照里的正文 SnapshotContent', marks: [{ type: 'bold' }] }] }] } })
    db.run('UPDATE canvas_nodes SET data_json=?', JSON.stringify({ assetId: asset.id }))
    const tables = db.all('SELECT id, title FROM databases ORDER BY id')
    const canvas = db.all('SELECT id, data_json FROM canvas_nodes ORDER BY id')
    const entry = await runBackupNow(manager)
    documents.update(doc.id, { plainText: '仍在撰写的版本' })
    const { path } = await restoreBackup(manager, entry.filename)
    expect(path).not.toBe(vaultRoot)
    expect(manager.vaultRoot).toBe(vaultRoot)
    expect(manager.documents.get(doc.id)?.plainText).toBe('仍在撰写的版本')
    expect(readFileSync(join(path, 'Markdown', '归档', '明信片.md'), 'utf8')).toContain('**快照里的正文 SnapshotContent**')
    expect(readFileSync(join(path, asset.relPath), 'utf8')).toBe('active on the canvas')
    expect(existsSync(join(path, 'backups'))).toBe(false)
    const restored = new VaultManager(join(root, 'restore-profile'), path)
    try {
      restored.initialize()
      expect(restored.documents.get(doc.id)).toEqual(saved)
      expect(restored.search.query('SnapshotContent')[0]?.id).toBe(doc.id)
      expect(restored.db.all('SELECT id, title FROM databases ORDER BY id')).toEqual(tables)
      expect(restored.db.all('SELECT id, data_json FROM canvas_nodes ORDER BY id')).toEqual(canvas)
      expect(getPinnedTagIds(restored)).toEqual([doc.tags[0]!.id])
      expect(getStorageBreakdown(restored).danglingRecords).toBe(0)
    } finally { restored.close() }
  })

  it('archives the original committed database even if the Markdown exporter would seed examples', async () => {
    let time = Date.now()
    vi.spyOn(Date, 'now').mockImplementation(() => time)
    manager.db.run('DELETE FROM canvases')
    const entry = await maybeRunAutoBackup(manager)
    const { path } = await restoreBackup(manager, entry!.filename)
    const archive = new DatabaseSync(join(path, '.hjmnote', 'vault.db'), { readOnly: true })
    try {
      expect(archive.prepare('SELECT * FROM canvases').all()).toEqual([])
    } finally { archive.close() }
    expect(manager.db.all('SELECT * FROM canvases')).toEqual([])
    time += 24 * hour
    expect(await maybeRunAutoBackup(manager)).toBeNull()
  })

  it('round-trips a linked binary through the same Markdown importer as manual exports', async () => {
    const bytes = Buffer.from(Array.from({ length: 256 * 1024 }, (_, i) => i % 256))
    const image = new AssetService(manager).save({
      filename: '风景图.png', mimeType: 'image/png', base64Data: bytes.toString('base64')
    })
    manager.documents.create({ title: '图片日记', plainText: '![风景](' + image.url + ')\nPhotoRoundtrip' })
    const entry = await runBackupNow(manager)
    const { path } = await restoreBackup(manager, entry.filename)
    expect(readFileSync(join(path, image.relPath)).equals(bytes)).toBe(true)
    const imported = new VaultManager(join(root, 'import-profile'), join(root, 'imported'))
    try {
      imported.initialize()
      const report = importFolder(imported, { sourceDir: join(path, 'Markdown'), mode: 'obsidian' })
      expect(report.importedAssets).toBe(1)
      expect(imported.search.query('PhotoRoundtrip').length).toBeGreaterThan(0)
      expect(readFileSync(join(imported.vaultRoot, image.relPath)).equals(bytes)).toBe(true)
    } finally { imported.close() }
  })

  it('cancels an in-flight job on vault switch and never restores a different vault by filename', async () => {
    const first = manager.vaultRoot
    const pending = runBackupNow(manager)
    manager.createVault(join(root, 'second'))
    await expect(pending).rejects.toThrow(/切换/)
    expect(listBackups(manager)).toEqual([])
    expect(readdirSync(join(first, 'backups'))).toEqual([])
    const entry = await runBackupNow(manager)
    manager.switchVault(first)
    renameSync(entry.path, join(first, 'backups', entry.filename))
    const before = readdirSync(root)
    await expect(restoreBackup(manager, entry.filename)).rejects.toThrow(/备份/)
    expect(readdirSync(root)).toEqual(before)
    expect((await runBackupNow(manager)).reason).toBe('manual')
  })

  it('fails closed on redirected preferences and preserves changes made during compression', async () => {
    const config = { enabled: false, keepCount: 3, intervalHours: 48 }
    const pending = maybeRunAutoBackup(manager)
    setAutoBackupConfig(manager, config)
    expect((await pending)?.reason).toBe('auto')
    expect(getAutoBackupConfig(manager)).toEqual(config)
    const file = join(manager.vaultRoot, '.hjmnote', 'auto-backup.json')
    const outside = join(root, 'unrelated.json')
    renameSync(file, outside)
    const before = readFileSync(outside, 'utf8')
    symlinkSync(outside, file)
    expect(() => setAutoBackupConfig(manager, defaultAutoBackupConfig)).toThrow(/配置无效/)
    await expect(maybeRunAutoBackup(manager)).rejects.toThrow(/配置无效/)
    expect(readFileSync(outside, 'utf8')).toBe(before)
  })

  it('keeps same-second manual archives distinct and fails closed for invalid names, links and redirected directories', async () => {
    const now = Date.now()
    vi.spyOn(Date, 'now').mockReturnValue(now)
    const dir = join(manager.vaultRoot, 'backups')
    const open = vi.fn(async () => '')
    await openBackupFolder(manager, open)
    expect(open).toHaveBeenCalledWith(dir)
    const one = await runBackupNow(manager)
    const two = await runBackupNow(manager)
    expect(one.filename).not.toBe(two.filename)
    for (const name of ['../' + one.filename, 'other.zip', 'dir\\' + one.filename, one.path, '..', one.filename + '\0']) {
      expect(() => deleteBackup(manager, name)).toThrow(/文件名/)
      await expect(restoreBackup(manager, name)).rejects.toThrow(/文件名/)
    }
    const linked = 'hjmnote-auto-20010101-101010.zip'
    symlinkSync(one.path, join(dir, linked))
    writeFileSync(join(dir, 'other.zip'), 'user data')
    expect(listBackups(manager)).toHaveLength(2)
    expect(() => deleteBackup(manager, linked)).toThrow()
    await expect(restoreBackup(manager, linked)).rejects.toThrow()
    renameSync(dir, join(root, 'saved'))
    symlinkSync(join(root, 'saved'), dir)
    expect(() => listBackups(manager)).toThrow(/目录/)
    expect(() => deleteBackup(manager, one.filename)).toThrow()
    await expect(runBackupNow(manager)).rejects.toThrow(/目录/)
    expect(readFileSync(join(root, 'saved', 'other.zip'), 'utf8')).toBe('user data')
    expect(existsSync(join(root, 'saved', one.filename))).toBe(true)
  })

  it('rejects corrupt entries and directory traversal without leaving a partial restore', async () => {
    const item = await runBackupNow(manager)
    const original = readFileSync(item.path)
    const before = readdirSync(root)
    const traversal = Buffer.from(original)
    traversal.write('../', 30)
    const corrupted = Buffer.from(original)
    corrupted.writeUInt32LE(1, 14)
    for (const bytes of [traversal, corrupted, original.subarray(0, -5)]) {
      writeFileSync(item.path, bytes)
      await expect(restoreBackup(manager, item.filename)).rejects.toThrow()
      expect(readdirSync(root)).toEqual(before)
      expect(manager.documents.listTree().length).toBeGreaterThan(0)
    }
  })

  it('preserves the last good snapshot and retry eligibility if an attachment is missing or corrupt', async () => {
    let time = Date.now()
    vi.spyOn(Date, 'now').mockImplementation(() => time)
    setAutoBackupConfig(manager, { enabled: true, intervalHours: 1, keepCount: 1 })
    const first = await maybeRunAutoBackup(manager)
    time += hour
    const asset = saveAsset('cannot lose this')
    rmSync(join(manager.vaultRoot, asset.relPath))
    await expect(maybeRunAutoBackup(manager)).rejects.toThrow(/附件/)
    expect(listBackups(manager)).toEqual([first])
    expect(readdirSync(join(manager.vaultRoot, 'backups'))).toEqual([first!.filename])
    const original = Buffer.from('cannot lose this')
    writeFileSync(join(manager.vaultRoot, asset.relPath), Buffer.alloc(original.length))
    await expect(maybeRunAutoBackup(manager)).rejects.toThrow(/校验/)
    expect(listBackups(manager)).toEqual([first])
    writeFileSync(join(manager.vaultRoot, asset.relPath), original)
    const next = await maybeRunAutoBackup(manager)
    expect(next).not.toBeNull()
    expect(listBackups(manager)).toEqual([next])
  })
})
