import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Connection } from '../../src/main/db/connection'
import { migrate, migrations } from '../../src/main/db/migrations'
import { DocumentRepo } from '../../src/main/db/repositories/documentRepo'
import { SearchRepo } from '../../src/main/db/repositories/searchRepo'
import { exportDocument, exportVaultMarkdown } from '../../src/main/features/portability'
import { TreeService } from '../../src/main/features/workbench'
import { seedStudio, seedVault } from '../../src/main/vault/seed'
import { VaultManager } from '../../src/main/vault/vaultManager'
import type { MoveDocumentInput } from '../../src/shared/contracts/workbench'
import { uuidv7 } from '../../src/shared/ids'
import { documentKinds, type DocumentKind, type DocumentSummary } from '../../src/shared/types'
import { parseArgs } from '../../src/shared/validation'

// Load the web composite through Vitest, keeping DOM types out of the Node project.
interface Tree { byId: Map<string, DocumentSummary> }
const { isTreeKind, indexTree, visibleRows, dropInput, keyboardMove, folderDocumentCounts } = await vi.importActual<{
  isTreeKind(kind: DocumentKind): boolean
  indexTree(docs: DocumentSummary[], move?: MoveDocumentInput): Tree
  visibleRows(tree: Tree, collapsed: Set<string>): { doc: DocumentSummary; depth: number; childCount: number }[]
  dropInput(tree: Tree, id: string, target: string, zone: 'before' | 'inside' | 'after'): MoveDocumentInput | null
  keyboardMove(tree: Tree, doc: DocumentSummary, key: string): MoveDocumentInput | null
  folderDocumentCounts(docs: DocumentSummary[]): Map<string, number>
}>('../../src/renderer/features/workbench/treeModel')

function prepareV1(db: Connection) {
  db.exec(`CREATE TABLE schema_migrations(version INTEGER PRIMARY KEY, applied_at INTEGER NOT NULL);
    INSERT INTO schema_migrations VALUES(1, 12345);
    ${migrations[0]}`)
  const vaultId = uuidv7()
  const docs = new DocumentRepo(db)
  seedVault(db, vaultId)
  seedStudio({ db, documents: docs }, vaultId)
  const parent = docs.create({ title: '旧资料', icon: 'book', cover: 'mountains', tagNames: ['旧藏'],
    fontFamily: 'serif', fullWidth: true, isFavorite: true, isPinned: true, plainText: '历史内容 Archive' })
  const child = docs.create({ title: '修订', parentId: parent.id, plainText: '旧段落\n已删除的段落' })
  docs.update(child.id, { plainText: '新版段落' })
  const archived = docs.create({ parentId: parent.id, title: '回收站的历史' })
  docs.softDelete(archived.id)
  // Exercise SET NULL as well as CASCADE. A row count alone won't notice lost references.
  db.run('UPDATE databases SET doc_id=?', parent.id)
  db.run('UPDATE canvases SET parent_id=?', parent.id)
  db.run(`INSERT INTO snapshots(id, doc_id, title, content_json, plain_text, reason, created_at, updated_at)
    VALUES(?, ?, ?, ?, ?, 'manual', ?, ?)`, uuidv7(), child.id, child.title, JSON.stringify(child.content),
    child.plainText, child.createdAt, child.updatedAt)
  db.run(`INSERT INTO assets(id, sha256, filename, mime_type, size_bytes, rel_path, created_at, updated_at)
    VALUES(?, ?, '批注.txt', 'text/plain', 12, ?, 1, 1)`, uuidv7(), 'a'.repeat(64), 'assets/aa/' + 'a'.repeat(64) + '.txt')
  // Stable search keys can differ from SQLite's internal rowids in a compacted vault.
  db.run('UPDATE documents SET rowid=9999 WHERE id=?', parent.id)
  return { parent, child, archived }
}

function history(db: Connection) {
  return Object.fromEntries([
    'documents', 'blocks', 'tags', 'document_tags', 'links', 'databases', 'database_properties',
    'database_views', 'database_rows', 'canvases', 'canvas_nodes', 'canvas_edges', 'assets',
    'snapshots', 'vault_settings', 'documents_fts_trigram', 'documents_fts_unicode'
  ].map(table => {
    const rows = db.all(`SELECT rowid, * FROM ${table} ORDER BY rowid`)
    expect(rows.length, table).toBeGreaterThan(0)
    return [table, rows]
  }))
}

describe('v1 → v2 document migration', () => {
  it.each(['node:sqlite', 'better-sqlite3'])('preserves every column and relation in a real %s vault', engine => {
    const root = mkdtempSync(join(tmpdir(), 'hjm-v11-upgrade-'))
    const connect = () => new Connection(join(root, 'vault.db'), engine === 'node:sqlite' ? undefined : () => undefined)
    let db = connect()
    try {
      expect(db.engine).toBe(engine)
      const { parent, child, archived } = prepareV1(db)
      const before = history(db)
      const parentKey = db.all('PRAGMA foreign_key_list(documents)')
      expect(parentKey).toMatchObject([{ table: 'documents', from: 'parent_id', to: 'id', on_delete: 'SET NULL' }])
      expect(() => new DocumentRepo(db).create({ kind: 'folder' })).toThrow(/CHECK/)
      db.close()
      db = connect()
      expect(db.engine).toBe(engine)
      migrate(db)
      expect(db.get('PRAGMA foreign_keys')).toEqual({ foreign_keys: 1 })
      expect(db.all('PRAGMA foreign_key_check')).toEqual([])
      expect(db.all('PRAGMA foreign_key_list(documents)')).toEqual(parentKey)
      expect(history(db)).toEqual(before)
      const ledger = db.all('SELECT * FROM schema_migrations ORDER BY version')
      expect(ledger).toMatchObject([{ version: 1, applied_at: 12345 }, { version: 2 }])
      migrate(db)
      expect(db.all('SELECT * FROM schema_migrations ORDER BY version')).toEqual(ledger)
      expect(db.all(`SELECT name FROM sqlite_schema WHERE type='index' AND tbl_name='documents'
        AND sql IS NOT NULL ORDER BY name`)).toEqual([
        { name: 'daily_document' }, { name: 'document_trash' }, { name: 'document_tree' }
      ])
      expect(() => db.exec(`UPDATE documents SET daily_key='2029-07-12' WHERE deleted_at IS NULL`)).toThrow(/UNIQUE/)
      const repo = new DocumentRepo(db)
      const search = new SearchRepo(db)
      expect(search.query('历史内容')[0]?.id).toBe(parent.id)
      expect(search.query('Arch')[0]?.id).toBe(parent.id)
      expect(repo.get(child.id)?.parentId).toBe(parent.id)
      expect(repo.restore(archived.id).parentId).toBe(parent.id)
      const folder = repo.create({ kind: 'folder', title: '新目录', parentId: parent.id })
      expect(folder.kind).toBe('folder')
      expect(() => db.run(`INSERT INTO documents(id, search_rowid, kind, rank, created_at, updated_at)
        VALUES(?, 50000, 'invalid', 'a0', 1, 1)`, uuidv7())).toThrow(/CHECK/)
      expect(() => db.run('UPDATE documents SET parent_id=? WHERE id=?', uuidv7(), folder.id)).toThrow(/FOREIGN KEY/)
      expect(db.get('PRAGMA integrity_check')).toEqual({ integrity_check: 'ok' })
    } finally {
      db.close()
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('aborts before DROP inside an outer transaction and rolls back on a foreign_key_check violation', () => {
    const db = new Connection(':memory:')
    try {
      const { parent } = prepareV1(db)
      expect(() => db.transaction(() => migrate(db))).toThrow(/事务外/)
      db.exec('PRAGMA foreign_keys = OFF')
      db.run('UPDATE snapshots SET doc_id=?', uuidv7())
      db.exec('PRAGMA foreign_keys = ON')
      const before = history(db)
      expect(() => migrate(db)).toThrow(/外键/)
      expect(db.get('PRAGMA foreign_keys')).toEqual({ foreign_keys: 1 })
      expect(db.all('SELECT * FROM schema_migrations')).toEqual([{ version: 1, applied_at: 12345 }])
      expect(db.get("SELECT 1 FROM sqlite_schema WHERE name='documents_v2'")).toBeUndefined()
      expect(() => new DocumentRepo(db).create({ kind: 'folder' })).toThrow(/CHECK/)
      expect(history(db)).toEqual(before)
      db.run('UPDATE snapshots SET doc_id=?', parent.id)
      migrate(db)
      expect(db.all('PRAGMA foreign_key_check')).toEqual([])
    } finally { db.close() }
  })

  it('restores the original schema, indexes and all data if recording v2 fails after the table swap', () => {
    const db = new Connection(':memory:')
    try {
      prepareV1(db)
      db.exec(`CREATE TRIGGER refuse_v2 BEFORE INSERT ON schema_migrations WHEN NEW.version=2
        BEGIN SELECT RAISE(ABORT, 'interrupted'); END`)
      const schema = () => db.all("SELECT name, sql FROM sqlite_schema WHERE tbl_name='documents' ORDER BY name")
      const original = schema()
      const before = history(db)
      expect(() => migrate(db)).toThrow('interrupted')
      expect(schema()).toEqual(original)
      expect(history(db)).toEqual(before)
      expect(db.get('PRAGMA foreign_keys')).toEqual({ foreign_keys: 1 })
      expect(db.all('PRAGMA foreign_key_check')).toEqual([])
      expect(db.all('SELECT version FROM schema_migrations')).toEqual([{ version: 1 }])
      db.exec('DROP TRIGGER refuse_v2')
      migrate(db)
      expect(history(db)).toEqual(before)
    } finally { db.close() }
  })
})

describe('folders and Markdown vaults', () => {
  let manager: VaultManager
  let root: string
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'hjm-v11-folders-'))
    manager = new VaultManager(join(root, 'profile'), join(root, 'vault'))
    manager.initialize()
  })
  afterEach(() => {
    manager.close()
    rmSync(root, { recursive: true, force: true })
  })

  it('creates title-only folders through the existing contract and maintains both FTS indexes across trash', () => {
    const { documents, search } = manager
    const [input] = parseArgs('documents:create', [{ kind: 'folder', title: '旅行手记', tagNames: ['行程'] }])
    const folder = documents.create(input)
    expect(folder).toMatchObject({ wordCount: 0, plainText: '', blocks: [], content: { type: 'doc', content: [] } })
    expect(search.query('旅行手')[0]?.id).toBe(folder.id)
    expect(() => documents.create({ kind: 'folder', plainText: '误写' })).toThrow(/正文/)
    expect(() => documents.update(folder.id, { plainText: '误写' })).toThrow(/正文/)
    expect(() => documents.editBlock(folder.id, { type: 'insert', text: '误写' })).toThrow(/正文/)
    documents.update(folder.id, { title: '旅行档案 Journey' })
    expect(search.query('旅行手')).toEqual([])
    expect(search.query('Journ')[0]?.id).toBe(folder.id)
    const page = documents.create({ parentId: folder.id, title: '路线' })
    documents.softDelete(folder.id)
    expect(search.query('Journ')).toEqual([])
    expect(documents.get(page.id)?.deletedAt).not.toBeNull()
    documents.restore(folder.id)
    expect(search.query('档案')[0]?.id).toBe(folder.id)
    expect(search.query('Journ')[0]?.id).toBe(folder.id)
    expect(documents.get(page.id)?.deletedAt).toBeNull()
  })

  it('orders pages, daily notes and folders together and guards cycles in optimistic and committed moves', () => {
    const docs = manager.documents
    const root = TreeService.createFolder(manager, '书架')
    const folder = TreeService.createFolder(manager, '文学', root.id)
    const page = docs.create({ title: '札记', parentId: root.id })
    const daily = docs.create({ kind: 'daily', dailyKey: '2032-04-17', parentId: page.id })
    const deleted = docs.create({ title: '已删除', parentId: folder.id })
    docs.softDelete(deleted.id)
    const all = docs.listTree(true)
    const tree = indexTree(all.slice().reverse())
    expect(documentKinds.filter(isTreeKind)).toEqual(['page', 'daily', 'folder'])
    expect(tree.byId.has(deleted.id)).toBe(false)
    expect([...tree.byId.values()].every(doc => isTreeKind(doc.kind))).toBe(true)
    expect(folderDocumentCounts(all).get(root.id)).toBe(2)
    expect(visibleRows(tree, new Set([root.id])).find(row => row.doc.id === root.id)?.childCount).toBe(2)
    const move = dropInput(tree, page.id, folder.id, 'inside')!
    expect(keyboardMove(tree, tree.byId.get(page.id)!, 'ArrowRight')).toEqual(move)
    const optimistic = visibleRows(indexTree(all, move), new Set())
    expect(optimistic.find(row => row.doc.id === daily.id)?.depth).toBe(3)
    expect(tree.byId.get(page.id)?.parentId).toBe(root.id)
    const saved = TreeService.moveDocument(manager, move)
    expect(visibleRows(indexTree(saved), new Set()).map(row => row.doc.id)).toEqual(optimistic.map(row => row.doc.id))
    expect(folderDocumentCounts(saved).get(folder.id)).toBe(2)
    expect(dropInput(indexTree(saved), root.id, daily.id, 'inside')).toBeNull()
    expect(dropInput(indexTree(saved), folder.id, folder.id, 'inside')).toBeNull()
    expect(() => TreeService.moveDocument(manager, { id: root.id, parentId: daily.id })).toThrow()
    expect(() => docs.update(root.id, { parentId: page.id })).toThrow()
    expect(docs.listTree(true)).toEqual(saved)
    const sub = TreeService.createFolder(manager, '随笔', page.id)
    TreeService.moveDocument(manager, { id: sub.id, parentId: root.id, afterId: folder.id })
    expect(docs.listTree().filter(doc => doc.parentId === root.id).map(doc => doc.title)).toEqual(['随笔', '文学'])
  })

  it('keeps hidden records out of moves and matches SQLite when given just a preceding sibling', () => {
    const { documents } = manager
    const folder = TreeService.createFolder(manager, '合集')
    const a = documents.create({ title: '甲', parentId: folder.id })
    documents.create({ title: '乙', parentId: folder.id })
    const sub = TreeService.createFolder(manager, '丙')
    const all = documents.listTree()
    const tree = indexTree(all)
    for (const kind of ['template', 'database_row']) {
      const hidden = all.find(doc => doc.kind === kind)!
      expect(dropInput(tree, hidden.id, folder.id, 'inside')).toBeNull()
      expect(dropInput(tree, folder.id, hidden.id, 'inside')).toBeNull()
      expect(() => TreeService.moveDocument(manager, { id: hidden.id, parentId: folder.id })).toThrow()
      expect(() => TreeService.moveDocument(manager, { id: folder.id, parentId: hidden.id })).toThrow()
    }
    expect(documents.listTree()).toEqual(all)
    const move = { id: sub.id, parentId: folder.id, beforeId: a.id }
    const projected = visibleRows(indexTree(all, move), new Set()).map(row => row.doc)
    const saved = TreeService.moveDocument(manager, move)
    const order = (docs: DocumentSummary[]) => docs.filter(doc => doc.parentId === folder.id).map(doc => doc.title)
    expect(order(projected)).toEqual(['甲', '丙', '乙'])
    expect(order(saved)).toEqual(order(projected))
  })

  it('exports empty and nested directories without stub files, preserving page subtrees and safe names', async () => {
    const targetDir = join(root, 'out')
    mkdirSync(targetDir)
    writeFileSync(join(targetDir, '手稿.md'), '已有内容')
    const folder = TreeService.createFolder(manager, '手稿')
    const sub = TreeService.createFolder(manager, '第一/卷', folder.id)
    const page = manager.documents.create({ title: '序言', parentId: sub.id, plainText: '正文 [[第一/卷]]' })
    manager.documents.create({ title: '注释', parentId: page.id, plainText: '译注' })
    TreeService.createFolder(manager, '空目录', sub.id)
    TreeService.createFolder(manager, '空目录', sub.id)
    TreeService.createFolder(manager, '', sub.id)
    const gone = TreeService.createFolder(manager, '已删除', sub.id)
    manager.documents.softDelete(gone.id)
    const report = exportVaultMarkdown(manager, { targetDir })
    expect(report.exportedDocs).toBe(manager.documents.listTree().filter(doc => doc.kind !== 'folder').length)
    const dir = join(targetDir, '手稿 (2)', '第一 卷')
    expect(readFileSync(join(targetDir, '手稿.md'), 'utf8')).toBe('已有内容')
    expect(existsSync(join(targetDir, '手稿 (2).md'))).toBe(false)
    expect(readdirSync(join(targetDir, '手稿 (2)'))).toEqual(['第一 卷'])
    expect(readdirSync(dir).sort()).toEqual(['序言', '序言.md', '空目录', '空目录 (2)', '未命名文件夹'].sort())
    expect(readFileSync(join(dir, '序言.md'), 'utf8')).toContain('正文 [[手稿 (2)/第一 卷/|第一/卷]]')
    expect(readFileSync(join(dir, '序言', '注释.md'), 'utf8')).toContain('译注')
    await expect(exportDocument(manager, { format: 'markdown', docId: folder.id,
      targetPath: join(targetDir, '单独文件.md') })).rejects.toThrow(/文件夹/)
  })

  it('rolls empty folders back with their parents when an attachment is missing', () => {
    const targetDir = join(root, 'failed')
    const parent = TreeService.createFolder(manager, '目录')
    TreeService.createFolder(manager, '空目录', parent.id)
    manager.documents.create({ parentId: parent.id, plainText: '![图片](hjm-asset://' + uuidv7() + ')' })
    expect(() => exportVaultMarkdown(manager, { targetDir })).toThrow(/附件/)
    expect(readdirSync(targetDir)).toEqual([])
  })
})

const { headingAtScrollTop } = await vi.importActual<{
  headingAtScrollTop(offsets: { blockId: string; top: number }[], scrollTop: number, inset?: number): string | null
}>('../../src/renderer/features/workbench/useHeadingScrollspy')

describe('reader scrollspy', () => {
  const offsets = [{ blockId: 'one', top: 105.5 }, { blockId: 'two', top: 340 }, { blockId: 'three', top: 850 }]
  it('resolves the last crossed edge, including exact boundaries and scrolling back up', () => {
    expect(headingAtScrollTop([], 10)).toBeNull()
    expect(headingAtScrollTop(offsets, 105.4)).toBeNull()
    expect(headingAtScrollTop(offsets, 105.5)).toBe('one')
    expect(headingAtScrollTop(offsets, 267.9, 72)).toBe('one')
    expect(headingAtScrollTop(offsets, 268, 72)).toBe('two')
    expect(headingAtScrollTop(offsets, 900)).toBe('three')
    expect(headingAtScrollTop(offsets, 700)).toBe('two')
    expect(headingAtScrollTop(offsets, 700, 200)).toBe('three')
    expect(headingAtScrollTop(offsets, 0, 72)).toBeNull()
  })

  it('uses the last heading at the same measured height', () => {
    expect(headingAtScrollTop([...offsets, { blockId: 'four', top: 850 }], 850)).toBe('four')
  })
})

type Preview = Pick<DocumentSummary, 'title' | 'icon' | 'cover' | 'tags' | 'wordCount' | 'updatedAt'>
type State = { status: string; docId: string; data?: Preview } | null
const { createHoverSession, previewExcerpt } = await vi.importActual<{
  createHoverSession(publish: (state: State) => void): {
    enter(id: string, load: (docId: string) => Promise<Preview | null>): void
    leave(): void
    keepAlive(): void
    dismiss(): void
  }
  previewExcerpt(data: { excerpt?: string; plainText?: string }): string
}>('../../src/renderer/features/workbench/linkPreview')

describe('link hover lifecycle', () => {
  const data: Preview = { title: '预览', icon: null, cover: null, tags: [], wordCount: 3, updatedAt: 1 }
  beforeEach(() => { vi.useFakeTimers() })
  afterEach(() => { vi.useRealTimers() })

  it('does not fetch or show anything on a quick pass, even just before the threshold', async () => {
    const publish = vi.fn()
    const load = vi.fn(async () => data)
    const hover = createHoverSession(publish)
    hover.enter('page', load)
    await vi.advanceTimersByTimeAsync(259)
    hover.leave()
    await vi.runAllTimersAsync()
    expect(load).not.toHaveBeenCalled()
    expect(publish.mock.calls).toEqual([[{ status: 'waiting', docId: 'page' }], [null]])
  })

  it('opens at 260 ms, stays alive across the gap, and closes after a full 140 ms outside', async () => {
    const publish = vi.fn()
    const load = vi.fn(async () => data)
    const hover = createHoverSession(publish)
    hover.enter('page', load)
    await vi.advanceTimersByTimeAsync(259)
    expect(load).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(load).toHaveBeenCalledExactlyOnceWith('page')
    expect(publish).toHaveBeenLastCalledWith({ status: 'ready', docId: 'page', data })
    hover.leave()
    await vi.advanceTimersByTimeAsync(139)
    hover.keepAlive()
    await vi.advanceTimersByTimeAsync(2000)
    hover.enter('page', load)
    expect(load).toHaveBeenCalledOnce()
    hover.leave()
    await vi.advanceTimersByTimeAsync(139)
    expect(publish).toHaveBeenLastCalledWith({ status: 'ready', docId: 'page', data })
    await vi.advanceTimersByTimeAsync(1)
    expect(publish).toHaveBeenLastCalledWith(null)
  })

  it('ignores out-of-order loads and cancels waiting or in-flight previews immediately on dismissal', async () => {
    const publish = vi.fn()
    const hover = createHoverSession(publish)
    const slow = Promise.withResolvers<Preview>()
    hover.enter('old', () => slow.promise)
    await vi.advanceTimersByTimeAsync(260)
    hover.leave()
    hover.enter('new', async () => data)
    await vi.advanceTimersByTimeAsync(260)
    slow.resolve({ ...data, title: '过期' })
    await vi.runAllTimersAsync()
    expect(publish).toHaveBeenLastCalledWith({ status: 'ready', docId: 'new', data })
    hover.dismiss()
    expect(publish).toHaveBeenLastCalledWith(null)
    const load = vi.fn(async () => data)
    hover.enter('waiting', load)
    hover.dismiss()
    await vi.runAllTimersAsync()
    expect(load).not.toHaveBeenCalled()
    const late = Promise.withResolvers<Preview>()
    hover.enter('inflight', () => late.promise)
    await vi.advanceTimersByTimeAsync(260)
    hover.dismiss()
    late.reject(new Error('late failure'))
    await vi.runAllTimersAsync()
    expect(publish).toHaveBeenLastCalledWith(null)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('distinguishes missing pages and read errors, truncating long excerpts at whole Unicode characters', async () => {
    const publish = vi.fn()
    const hover = createHoverSession(publish)
    hover.enter('missing', async () => null)
    await vi.advanceTimersByTimeAsync(260)
    expect(publish).toHaveBeenLastCalledWith({ status: 'missing', docId: 'missing' })
    hover.enter('failed', async () => { throw new Error('unavailable') })
    await vi.advanceTimersByTimeAsync(260)
    expect(publish).toHaveBeenLastCalledWith({ status: 'error', docId: 'failed' })
    expect(previewExcerpt({ excerpt: '摘要', plainText: '全文' })).toBe('摘要')
    expect(previewExcerpt({ plainText: '🌿'.repeat(400) })).toBe('🌿'.repeat(400))
    expect(previewExcerpt({ plainText: '春'.repeat(399) + '🌿夏' })).toBe('春'.repeat(399) + '🌿…')
  })
})
