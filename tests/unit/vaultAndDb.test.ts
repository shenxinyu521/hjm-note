import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { Connection } from '../../src/main/db/connection'
import { migrate } from '../../src/main/db/migrations'
import { DocumentRepo } from '../../src/main/db/repositories/documentRepo'
import { SearchRepo } from '../../src/main/db/repositories/searchRepo'
import { VaultManager } from '../../src/main/vault/vaultManager'
import { seedVault } from '../../src/main/vault/seed'
import { dailyNote, localDateKey } from '../../src/shared/text'
import { defaultSettings } from '../../src/shared/types'
import { uuidv7 } from '../../src/shared/ids'

describe('migration and DB drivers', () => {
  it.each(['node:sqlite', 'better-sqlite3'])('opens %s, enables FTS5 and migrates only once', engine => {
    const db = new Connection(':memory:', engine === 'node:sqlite' ? undefined : () => undefined)
    try {
      expect(db.engine).toBe(engine)
      migrate(db)
      migrate(db)
      expect(db.all('SELECT version FROM schema_migrations')).toEqual([{ version: 1 }, { version: 2 }])
      const names = db.all<{ name: string }>("SELECT name FROM sqlite_schema WHERE type='table'").map(t => t.name)
      expect(names).toEqual(expect.arrayContaining([
        'documents', 'blocks', 'tags', 'document_tags', 'links', 'databases',
        'database_properties', 'database_views', 'database_rows', 'canvases', 'canvas_nodes',
        'canvas_edges', 'assets', 'snapshots', 'documents_fts_trigram', 'documents_fts_unicode'
      ]))
      const vaultId = uuidv7()
      seedVault(db, vaultId)
      seedVault(db, vaultId)
      expect(new DocumentRepo(db).listTree()).toHaveLength(8)
      expect(new SearchRepo(db).query('本地优先').length).toBeGreaterThan(0)
      expect(db.all('PRAGMA foreign_key_check')).toEqual([])
    } finally { db.close() }
  })

  it('protects newer schemas and rolls back failed migrations', () => {
    const db = new Connection(':memory:')
    try {
      db.exec('CREATE TABLE blocks (id TEXT PRIMARY KEY)')
      expect(() => migrate(db)).toThrow()
      expect(db.get("SELECT name FROM sqlite_schema WHERE name='documents'")).toBeUndefined()
      db.exec('DROP TABLE blocks')
      migrate(db)
      db.run('INSERT INTO schema_migrations VALUES (3, 0)')
      expect(() => migrate(db)).toThrow(/版本/)
    } finally { db.close() }
  })

  it('uses independent savepoints inside synchronous transactions', () => {
    const db = new Connection(':memory:')
    try {
      db.exec('CREATE TABLE data (n INTEGER PRIMARY KEY)')
      db.transaction(() => {
        db.run('INSERT INTO data VALUES(1)')
        expect(() => db.transaction(() => {
          db.run('INSERT INTO data VALUES(2)')
          db.run('INSERT INTO data VALUES(1)')
        })).toThrow()
      })
      expect(() => db.transaction(() => Promise.resolve())).toThrow()
      expect(db.all('SELECT * FROM data')).toEqual([{ n: 1 }])
    } finally { db.close() }
  })
})

describe('vault lifecycle', () => {
  let root: string
  let profile: string
  let first: string
  let manager: VaultManager
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'hjm-vault-'))
    profile = join(root, 'preferences')
    first = join(root, 'personal')
    manager = new VaultManager(profile, first)
  })
  afterEach(() => {
    manager.close()
    rmSync(root, { recursive: true, force: true })
  })

  it('creates the vault, seeds the nested welcome guide and keeps short CJK searchable', () => {
    const { activeVault, stats } = manager.initialize()
    const docs = manager.documents.listTree()
    expect(docs.filter(doc => doc.kind === 'page' || doc.kind === 'daily')).toHaveLength(8)
    expect(docs.filter(doc => doc.kind === 'template')).toHaveLength(4)
    expect(docs.filter(doc => doc.kind === 'database_row')).toHaveLength(8)
    expect(stats.documentCount).toBe(20)
    expect(stats.blockCount).toBeGreaterThan(8)
    expect(stats.dbSizeBytes).toBeGreaterThan(0)
    expect(stats.tagCount).toBe(manager.documents.listTags().length)
    expect(existsSync(join(first, 'assets'))).toBe(true)
    const manifest = JSON.parse(readFileSync(join(first, 'config.json'), 'utf8'))
    expect(manifest).not.toHaveProperty('path')
    expect({ ...manifest, path: activeVault.path }).toEqual(activeVault)
    const db = new Connection(join(first, '.hjmnote', 'vault.db'))
    try {
      expect(db.get('PRAGMA journal_mode')).toEqual({ journal_mode: 'wal' })
      expect(db.get('PRAGMA foreign_keys')).toEqual({ foreign_keys: 1 })
      expect(db.get('PRAGMA synchronous')).toEqual({ synchronous: 1 })
      expect(db.get('PRAGMA busy_timeout')).toEqual({ timeout: 5000 })
    } finally { db.close() }
    const [welcome, writing] = manager.documents.listTree()
    expect(welcome?.title).toContain('HJM·NOTE')
    expect(writing?.parentId).toBe(welcome!.id)
    expect(manager.documents.get(welcome!.id)?.backlinks[0]?.id).toBe(writing!.id)
    expect(manager.search.query('块').length).toBeGreaterThan(0)
    expect(manager.initialize().stats).toEqual(stats)
  })

  it('isolates databases and settings, restores the most recent vault and honors an explicit override', () => {
    const a = manager.initialize().activeVault
    const saved = manager.documents.create({ title: '孤立页面' })
    manager.updateSettings({ theme: 'deep-obsidian', inspectorOpen: false })
    const b = manager.createVault(join(root, 'b'), '第二本').activeVault
    expect(manager.getSettings()).toEqual(defaultSettings)
    expect(manager.documents.get(saved.id)).toBeNull()
    expect(() => manager.updateSettings({ sidebarWidth: 0 })).toThrow()
    manager.close()
    manager = new VaultManager(profile, first)
    expect(manager.initialize().activeVault).toEqual(b)
    expect(manager.initialize(first).recentVaults).toEqual([a, b])
    expect(manager.getSettings()).toMatchObject({ theme: 'deep-obsidian', inspectorOpen: false })
    expect(manager.documents.get(saved.id)?.title).toBe('孤立页面')
  })

  it('defaults legacy settings gracefully and persists editorial font, size and line height choices', () => {
    manager.initialize()
    manager.db.run(`UPDATE vault_settings SET settings_json=? WHERE id=?`,
      JSON.stringify({ theme: 'crisp-light', fontFamily: 'sans', fullWidth: true }), manager.vaultId)
    expect(manager.getSettings()).toMatchObject({
      theme: 'crisp-light', fontFamily: 'sans', fontSize: 'md', lineHeight: 'normal', fullWidth: true
    })
    const updated = manager.updateSettings({ fontFamily: 'calligraphy', fontSize: 'lg', lineHeight: 'relaxed' })
    expect(updated).toMatchObject({ fontFamily: 'calligraphy', fontSize: 'lg', lineHeight: 'relaxed' })
    expect(manager.getSettings()).toEqual(updated)
  })

  it('leaves the old session intact if switching fails and refuses to overwrite an existing vault', () => {
    manager.initialize()
    expect(() => manager.switchVault(join(root, 'missing'))).toThrow()
    expect(() => manager.createVault(first)).toThrow()
    const other = manager.createVault(join(root, 'other'))
    manager.switchVault(first)
    writeFileSync(join(other.activeVault.path, 'config.json'), '{}')
    expect(() => manager.switchVault(other.activeVault.path)).toThrow()
    expect(manager.documents.listTree()).toHaveLength(20)
    expect(manager.getStatus().activeVault.name).toBe('我的知识库')
  })

  it('recovers from an unreadable recent list without replacing the default vault', () => {
    const original = manager.initialize().activeVault
    const note = manager.documents.create({ title: '恢复测试', plainText: '离线写作' })
    manager.close()
    const recentFile = join(profile, 'recent-vaults.json')
    writeFileSync(recentFile, '{"incomplete":')
    manager = new VaultManager(profile, first)
    expect(manager.initialize().activeVault).toEqual(original)
    expect(manager.documents.get(note.id)).toEqual(note)
    expect(JSON.parse(readFileSync(recentFile, 'utf8'))).toEqual([original])
  })

  it('moves a vault without embedding machine-specific paths, and protects unrelated files', () => {
    const original = manager.initialize().activeVault
    const moved = join(root, 'moved')
    const unrelated = join(root, 'unrelated')
    mkdirSync(unrelated)
    writeFileSync(join(unrelated, 'config.json'), '{"keep":true}')
    expect(() => manager.createVault(unrelated)).toThrow(/config.json/)
    expect(readFileSync(join(unrelated, 'config.json'), 'utf8')).toEqual('{"keep":true}')
    manager.close()
    renameSync(first, moved)
    const opened = manager.switchVault(moved).activeVault
    expect(opened.id).toEqual(original.id)
    expect(opened.path).toMatch(/moved$/)
  })

  it('refuses a mismatched manifest or broken preferences before replacing the active vault', () => {
    const original = manager.initialize().activeVault
    const other = manager.createVault(join(root, 'invalid')).activeVault
    manager.switchVault(first)
    const config = join(other.path, 'config.json')
    const json = readFileSync(config, 'utf8')
    writeFileSync(config, json.replace(other.id, original.id))
    expect(() => manager.switchVault(other.path)).toThrow(/不匹配/)
    writeFileSync(config, json)
    const db = new Connection(join(other.path, '.hjmnote', 'vault.db'))
    db.run("UPDATE vault_settings SET settings_json='invalid'")
    db.close()
    expect(() => manager.switchVault(other.path)).toThrow(/偏好设置/)
    expect(manager.getStatus().activeVault).toEqual(original)
  })

  it('upgrades an M0 vault atomically without rewriting existing notes or preferences', () => {
    const original = manager.initialize().activeVault
    const old = join(root, 'legacy')
    const id = uuidv7()
    mkdirSync(join(old, '.hjmnote'), { recursive: true })
    mkdirSync(join(old, 'assets'))
    writeFileSync(join(old, 'config.json'), JSON.stringify({
      id, name: '旧笔记', createdAt: 1, updatedAt: 1, revision: 1, deletedAt: null
    }))
    const path = join(old, '.hjmnote', 'vault.db')
    const legacy = new Connection(path)
    const sourceId = uuidv7()
    const targetId = uuidv7()
    try {
      migrate(legacy)
      seedVault(legacy, id)
      legacy.run('UPDATE vault_settings SET settings_json=?', JSON.stringify({ theme: 'crisp-light' }))
      const docs = new DocumentRepo(legacy)
      docs.create({ id: targetId, title: '读书目录' })
      docs.create({ id: sourceId, title: '批注', plainText: '见 [[读书目录]]' })
      legacy.exec("CREATE TRIGGER refuse_link BEFORE INSERT ON links BEGIN SELECT RAISE(ABORT, 'unavailable'); END")
    } finally { legacy.close() }

    expect(() => manager.switchVault(old)).toThrow('unavailable')
    expect(manager.vaultId).toBe(original.id)
    const rolledBack = new Connection(path)
    const source = new DocumentRepo(rolledBack).get(sourceId)!
    try {
      expect(rolledBack.get('SELECT seeded FROM vault_settings')).toEqual({ seeded: 1 })
      expect(rolledBack.all('SELECT id FROM databases')).toEqual([])
      expect(rolledBack.all("SELECT id FROM documents WHERE kind='template'")).toEqual([])
      rolledBack.exec('DROP TRIGGER refuse_link')
    } finally { rolledBack.close() }

    expect(manager.switchVault(old).activeVault.id).toBe(id)
    expect(manager.getSettings().theme).toBe('crisp-light')
    expect(manager.documents.get(sourceId)).toEqual(source)
    expect(manager.documents.get(targetId)?.backlinks).toMatchObject([{ id: sourceId }])
    expect(manager.db.get('SELECT seeded FROM vault_settings')).toEqual({ seeded: 2 })
    expect(manager.db.all('SELECT id FROM databases')).toHaveLength(1)
    expect(manager.db.all("SELECT id FROM documents WHERE kind='template'")).toHaveLength(4)
    expect(manager.db.all('PRAGMA foreign_key_check')).toEqual([])
  })

  it('does not resurrect the guide after intentionally emptying and reopening the vault', () => {
    manager.initialize()
    for (const doc of manager.documents.listTree().filter(item => !item.parentId)) {
      manager.documents.softDelete(doc.id)
      manager.documents.permanentDelete(doc.id)
    }
    manager.close()
    expect(manager.initialize().stats).toMatchObject({ documentCount: 0, blockCount: 0, tagCount: 0 })
  })
})

describe('document and block repository', () => {
  let db: Connection
  let docs: DocumentRepo
  beforeEach(() => {
    db = new Connection(':memory:')
    migrate(db)
    docs = new DocumentRepo(db)
  })
  afterEach(() => db.close())

  it('orders siblings and moves subtrees while preventing cycles and orphans', () => {
    const root = docs.create({ title: 'Root' })
    const b = docs.create({ title: 'Another' })
    const child = docs.create({ title: 'Child', parentId: root.id })
    const sibling = docs.create({ title: 'Sibling', parentId: root.id })
    const sub = docs.create({ title: 'Sub', parentId: child.id })
    const order = () => docs.listTree().map(item => item.title)
    expect(order()).toEqual(['Root', 'Child', 'Sub', 'Sibling', 'Another'])
    expect(child.rank < sibling.rank).toBe(true)
    expect(() => docs.update(root.id, { parentId: sub.id })).toThrow()
    expect(() => docs.create({ parentId: uuidv7() })).toThrow()
    docs.update(child.id, { parentId: b.id })
    expect(order()).toEqual(['Root', 'Sibling', 'Another', 'Child', 'Sub'])
  })

  it('preserves unchanged block identity, whitespace, ranks and revisions across edits', () => {
    const page = docs.create({ plainText: '# 标题\r\n尾行' })
    const [first, last] = page.blocks
    const edited = docs.update(page.id, { plainText: '# 标题\n正文\n尾行', isFavorite: true, tagNames: ['主题', ' 主题'] })
    expect(edited.blocks[0]).toEqual(first)
    expect(edited.blocks[2]).toEqual(last)
    expect(edited.content.content[0]).toEqual({ type: 'heading', level: 1, text: '标题' })
    expect(edited.revision).toBe(2)
    expect(edited.wordCount).toBe(6)
    expect(edited.isFavorite).toBe(true)
    expect(docs.listTags()).toMatchObject([{ name: '主题', count: 1 }])
    const mid = edited.blocks[1]!
    const changed = docs.editBlock(page.id, { type: 'update', id: mid.id, text: '  新版文字  ' })
    expect(changed.blocks[1]).toMatchObject({ id: mid.id, revision: 2 })
    expect(new SearchRepo(db).query('新版文')[0]?.id).toBe(page.id)
    docs.editBlock(page.id, { type: 'insert', afterId: mid.id, text: '下一行' })
    const deleted = docs.editBlock(page.id, { type: 'delete', id: mid.id })
    expect(deleted.plainText).toEqual('# 标题\n下一行\n尾行')
    expect(db.get('SELECT id FROM blocks WHERE id=? AND deleted_at IS NOT NULL', mid.id)).toBeDefined()
    expect(() => docs.editBlock(page.id, { type: 'update', id: mid.id, text: '坏引用' })).toThrow()
    expect(docs.get(page.id)).toEqual(deleted)
  })

  it('restores only the deleted batch, protects active pages and cascades a permanent delete', () => {
    const parent = docs.create({ isFavorite: true })
    const a = docs.create({ parentId: parent.id })
    const b = docs.create({ parentId: parent.id, tagNames: ['标签'] })
    docs.softDelete(a.id)
    docs.softDelete(parent.id)
    expect(docs.listTree()).toEqual([])
    expect(docs.listTree(true)).toHaveLength(3)
    expect(docs.listTags()).toHaveLength(0)
    expect(() => docs.update(b.id, { title: '隐藏' })).toThrow()
    expect(docs.restore(parent.id).isFavorite).toBe(true)
    expect(docs.listTree().map(item => item.id)).toEqual([parent.id, b.id])
    expect(() => docs.permanentDelete(parent.id)).toThrow()
    docs.softDelete(parent.id)
    expect(docs.restore(a.id).parentId).toBeNull()
    docs.permanentDelete(parent.id)
    expect(docs.get(b.id)).toBeNull()
    expect(db.get('SELECT id FROM blocks WHERE doc_id=?', b.id)).toBeUndefined()
    expect(db.all('PRAGMA foreign_key_check')).toEqual([])
  })

  it('reuses today’s daily note and keeps both copies after restoring a replacement', () => {
    const date = new Date(2026, 11, 24)
    const page = docs.create(dailyNote(date))
    expect(page.dailyKey).toBe(localDateKey(date))
    expect(docs.create(dailyNote(date)).id).toBe(page.id)
    docs.softDelete(page.id)
    const replacement = docs.create(dailyNote(date))
    expect(docs.restore(page.id).kind).toBe('page')
    expect(docs.create(dailyNote(date)).id).toBe(replacement.id)
  })
})
