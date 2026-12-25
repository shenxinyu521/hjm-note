import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { saveRichContent } from '../../src/main/features/editor'
import { syncDocumentLinks } from '../../src/main/features/knowledge'
import { captureSnapshot, SnapshotService } from '../../src/main/features/portability/snapshotService'
import { VaultManager } from '../../src/main/vault/vaultManager'
import { markdownToRichDoc } from '../../src/shared/contracts/editor'
import { uuidv7 } from '../../src/shared/ids'

describe('local snapshots with a real SQLite vault', () => {
  let root: string
  let manager: VaultManager
  let service: SnapshotService
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'hjm-portability-history-'))
    manager = new VaultManager(join(root, 'app'), join(root, 'vault'))
    manager.initialize()
    service = new SnapshotService(manager)
  })
  afterEach(() => {
    vi.restoreAllMocks()
    manager.close()
    rmSync(root, { recursive: true, force: true })
  })

  it('checks unchanged title + text and a separate three-minute throttle even across manual checkpoints', () => {
    let clock = Date.now()
    vi.spyOn(Date, 'now').mockImplementation(() => clock)
    const { id: docId } = manager.documents.create({ title: '草稿', plainText: '初稿 hi' })
    const auto = () => service.create({ docId, reason: 'auto' })
    const first = auto()
    expect(first).toMatchObject({ wordCount: 3, title: '草稿', reason: 'auto' })
    manager.documents.update(docId, { plainText: '新内容' })
    const manual = service.create({ docId, label: '里程碑' })!
    expect(manual.title).toBe('里程碑')
    manager.documents.update(docId, { title: '新标题' })
    clock += 179_999
    expect(auto()).toBeNull()
    clock++
    const second = auto()
    expect(second?.title).toBe('新标题')
    clock += 200_000
    expect(auto()).toBeNull()
    const third = service.create({ docId, reason: 'manual', label: '批准发布' })
    expect(auto()).toBeNull()
    expect(service.list(docId)).toEqual([third, second, manual, first])
    expect(service.get(manual.id)).toMatchObject({ documentTitle: '草稿', plainText: '新内容' })
    expect(service.list(docId)[0]).not.toHaveProperty('content')
    expect(auto()).toBeNull()
    manager.documents.update(docId, { title: '仅标题改变' })
    expect(auto()).not.toBeNull()
  })

  it('retains the newest sixty automatic versions per document, plus every named, import and restore point', () => {
    let clock = Date.now()
    vi.spyOn(Date, 'now').mockImplementation(() => clock)
    const { id: docId } = manager.documents.create()
    const { id: other } = manager.documents.create()
    const untouched = service.create({ docId: other, reason: 'auto' })
    const protectedPoints = (['manual', 'pre_restore', 'import'] as const).map(reason => service.create({ docId, reason }))
    const versions = Array.from({ length: 65 }, (_, n) => {
      clock += 180_000
      manager.documents.update(docId, { plainText: String(n) })
      return service.create({ docId, reason: 'auto' })!
    })
    expect(service.get(versions[0]!.id)).toBeNull()
    expect(service.list(docId)).toEqual([...versions.slice(5).reverse(), ...protectedPoints.reverse()])
    expect(service.list(other)).toEqual([untouched])
  })

  it('restores a named Markdown snapshot including lost block IDs, both FTS indexes, and incoming and outgoing links', () => {
    const target = manager.documents.create({ title: '被引用对象' })
    const original = manager.documents.create({ title: '原文标题', plainText: '# 原稿\n[[被引用对象]]\nrecoverable zebra' })
    const source = manager.documents.create({ title: '来源', plainText: '[[原文标题]]' })
    const docId = original.id
    const saved = service.create({ docId, label: '初稿检查' })!
    const changed = manager.documents.update(docId, { title: '覆盖后', plainText: 'discarded kiwi' })
    syncDocumentLinks(manager.db, source.id)
    const restored = service.restore(saved.id)
    expect(restored).toMatchObject({ title: original.title, plainText: original.plainText, content: original.content })
    expect(restored.blocks.map(b => b.id)).toEqual(original.blocks.map(b => b.id))
    expect(restored.backlinks.map(b => b.id)).toContain(source.id)
    expect(manager.documents.get(target.id)?.backlinks.map(b => b.id)).toContain(docId)
    expect(manager.search.query('recoverable').map(d => d.id)).toContain(docId)
    expect(manager.search.query('原文标题').map(d => d.id)).toContain(docId)
    expect(manager.search.query('discarded')).toEqual([])
    for (const table of ['documents_fts_trigram', 'documents_fts_unicode']) {
      expect(manager.db.get(`SELECT doc_id FROM ${table} WHERE ${table} MATCH 'zebra'`)).toEqual({ doc_id: docId })
      expect(manager.db.get(`SELECT doc_id FROM ${table} WHERE ${table} MATCH 'kiwi'`)).toBeUndefined()
    }
    const [backup, originalPoint] = service.list(docId)
    expect(originalPoint).toEqual(saved)
    expect(backup?.reason).toBe('pre_restore')
    expect(service.get(backup!.id)).toMatchObject({ title: changed.title, content: changed.content, plainText: changed.plainText })
    expect(service.restore(backup!.id).blocks.map(b => b.id)).toEqual(changed.blocks.map(b => b.id))
    expect(manager.documents.get(target.id)?.backlinks).toEqual([])
    expect(service.list(docId).filter(s => s.reason === 'pre_restore')).toHaveLength(2)
  })

  it('preserves TipTap structure and marks even when the text is identical, across a vault reopen', () => {
    const { id: docId } = manager.documents.create({ plainText: 'same' })
    const old = service.create({ docId })!
    const content = markdownToRichDoc('## **same**')
    const rich = saveRichContent(manager, { docId, content, plainText: 'same' })
    const point = service.create({ docId })!
    manager.close()
    manager.initialize()
    const markdown = service.restore(old.id)
    expect(markdown.content.content[0]).toEqual({ type: 'paragraph', text: 'same' })
    const restored = service.restore(point.id)
    expect(restored.content).toEqual(content)
    expect(restored.blocks[0]?.id).toBe(rich.blocks[0]!.id)
    expect(restored.blocks[0]?.content).toEqual(content.content![0])
    expect(restored.blocks[0]!.revision).toBeGreaterThan(rich.blocks[0]!.revision)
  })

  it('rolls back backup, blocks and FTS on link failure and refuses to write if the safety backup failed', () => {
    manager.documents.create({ title: 'Destination' })
    const { id: docId } = manager.documents.create({ plainText: '[[Destination]]' })
    const before = captureSnapshot(manager, { docId })!
    const current = manager.documents.update(docId, { plainText: 'unaffected' })
    manager.db.exec("CREATE TRIGGER no_link BEFORE INSERT ON links BEGIN SELECT RAISE(ABORT, 'link failed'); END")
    expect(() => service.restore(before.id)).toThrow('link failed')
    expect(manager.documents.get(docId)).toEqual(current)
    expect(service.list(docId)).toEqual([before])
    expect(manager.search.query('unaffected')[0]?.id).toBe(docId)
    manager.db.exec(`CREATE TRIGGER no_snapshot BEFORE INSERT ON snapshots WHEN new.reason='pre_restore'
      BEGIN SELECT RAISE(ABORT, 'disk full'); END`)
    expect(() => service.restore(before.id)).toThrow('disk full')
    expect(manager.documents.get(docId)).toEqual(current)
  })

  it('isolates a corrupt snapshot and still restores older bare content with no envelope', () => {
    const doc = manager.documents.create({ title: '旧档', plainText: '# 初稿\nsafe text' })
    const docId = doc.id
    const old = service.create({ docId })!
    manager.db.run('UPDATE snapshots SET content_json=? WHERE id=?', JSON.stringify(doc.content), old.id)
    const damaged = service.create({ docId })!
    manager.db.run("UPDATE snapshots SET content_json='{' WHERE id=?", damaged.id)
    const current = manager.documents.update(docId, { plainText: '现在的版本' })
    expect(service.list(docId)).toEqual([damaged, old])
    expect(() => service.get(damaged.id)).toThrow('损坏')
    expect(() => service.restore(damaged.id)).toThrow('损坏')
    expect(manager.documents.get(docId)).toEqual(current)
    expect(service.get(old.id)?.content).toEqual(doc.content)
    expect(service.restore(old.id)).toMatchObject({ title: doc.title, plainText: doc.plainText, content: doc.content })
    expect(service.list(docId)[0]?.reason).toBe('pre_restore')
  })

  it('does not replace a live draft whose content cannot be backed up safely', () => {
    const { id: docId } = manager.documents.create({ plainText: '初稿' })
    const point = service.create({ docId })!
    manager.documents.update(docId, { plainText: '新写的段落' })
    manager.db.run("UPDATE documents SET content_json='{}' WHERE id=?", docId)
    const current = manager.documents.get(docId)
    expect(() => service.restore(point.id)).toThrow('无法安全备份')
    expect(manager.documents.get(docId)).toEqual(current)
    expect(service.list(docId)).toEqual([point])
  })

  it('rejects trashed documents and foreign or corrupt block payloads without ever taking ownership', () => {
    const { id: docId } = manager.documents.create({ plainText: '我的文档' })
    const snapshot = service.create({ docId })!
    const foreign = manager.documents.create({ plainText: 'other' })
    manager.db.run("UPDATE snapshots SET content_json=json_set(content_json,'$.lineIds[0]',?) WHERE id=?",
      foreign.blocks[0]!.id, snapshot.id)
    expect(() => service.restore(snapshot.id)).toThrow('其他文档')
    expect(manager.documents.get(foreign.id)).toEqual(foreign)
    manager.documents.softDelete(docId)
    expect(() => service.restore(snapshot.id)).toThrow('回收站')
    expect(() => service.create({ docId })).toThrow('回收站')
    expect(service.get(uuidv7())).toBeNull()
    expect(() => service.restore(uuidv7())).toThrow('历史版本')
    manager.createVault(join(root, 'other'))
    expect(service.list(docId)).toEqual([])
    expect(service.get(snapshot.id)).toBeNull()
  })
})
