import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { uuidv7 } from '../../src/shared/ids'
import { Connection } from '../../src/main/db/connection'
import { migrate } from '../../src/main/db/migrations'
import { DocumentRepo } from '../../src/main/db/repositories/documentRepo'
import { SearchRepo } from '../../src/main/db/repositories/searchRepo'
import { seedVault } from '../../src/main/vault/seed'

describe('hybrid full-text index', () => {
  let db: Connection
  let docs: DocumentRepo
  let search: SearchRepo
  beforeEach(() => {
    db = new Connection(':memory:')
    migrate(db)
    docs = new DocumentRepo(db)
    search = new SearchRepo(db)
    seedVault(db, uuidv7())
  })
  afterEach(() => db.close())

  it.each(['architecture', 'FTS5', '双链', '本地优先', '多维数据库', '块', '笔记'])('finds and highlights %s', term => {
    const hits = search.query(term)
    expect(hits.length).toBeGreaterThan(0)
    expect(new Set(hits.map(hit => hit.id)).size).toEqual(hits.length)
    expect(hits.some(hit => [...hit.titleSegments, ...hit.snippetSegments].some(part =>
      part.match && part.text.toLowerCase() === term.toLowerCase()))).toBe(true)
  })

  it('supports unicode61 prefix terms, inner CJK matches and title priority', () => {
    const page = docs.create({ title: '碎片', plainText: '这里藏着珍珠贝壳记录，Depth plus Dimension' })
    expect(search.query('dim dep')[0]?.id).toBe(page.id)
    expect(search.query('珍珠贝')[0]?.id).toBe(page.id)
    expect(search.query('贝壳')[0]?.id).toBe(page.id)
    expect(search.query('珠')[0]?.id).toBe(page.id)
    expect(search.query('多维数据库', { limit: 1 }).map(hit => hit.title)).toEqual(['多维数据库'])
  })

  it('extracts readable context without links and headings leaking into the results', () => {
    for (const hit of search.query('笔记')) {
      expect(hit.snippet).not.toMatch(/##|\[\[|action:/)
      expect(hit.snippetSegments.map(part => part.text).join('')).toBe(hit.snippet)
    }
  })

  it('keeps both ends of CJK and emoji snippets intact and highlights the complete match', () => {
    const term = '山野笔记'
    const plainText = '序🌲' + '静'.repeat(29) + term + '风'.repeat(57) + '𠮷' + '云'.repeat(60)
    const page = docs.create({ plainText })
    const [hit] = search.query(term)
    expect(hit?.id).toBe(page.id)
    expect(hit?.snippet).toMatch(/^…🌲.*𠮷…$/u)
    expect(hit?.snippetSegments.filter(item => item.match)).toEqual([{ text: term, match: true }])
    const phrase = '春夏秋冬'.repeat(26)
    docs.update(page.id, { plainText: '开头' + phrase + '结尾' })
    expect(search.query(phrase)[0]?.snippetSegments.some(item => item.match && item.text === phrase)).toBe(true)
  })

  it('treats LIKE wildcards and FTS operators as text, clipping long snippets without HTML injection', () => {
    const page = docs.create({ title: '奇特字符 %_', plainText: '远'.repeat(300) + '<mark>** " OR [ { ()' })
    for (const literal of ['%', '_', '%_', '"', '[', '(', '**', '<mark>']) {
      const [hit] = search.query(literal)
      expect(hit?.id).toBe(page.id)
      expect(hit?.snippet.length).toBeLessThanOrEqual(150)
      expect(hit?.snippetSegments.map(s => s.text).join('')).toBe(hit?.snippet)
    }
    expect(search.query('  ')).toEqual([])
    expect(search.query('" OR 1=1 --')).toEqual([])
  })

  it('updates both indexes on title/body changes and keeps trash and tag filters consistent', () => {
    const page = docs.create({ title: '海风', plainText: 'Birdwatching', tagNames: ['沿岸'] })
    const other = docs.create({ title: '海风信笺' })
    const tagId = page.tags[0]!.id
    expect(search.query('海风', { tagId }).map(hit => hit.id)).toEqual([page.id])
    expect(search.query('海风')).toHaveLength(2)
    docs.update(page.id, { plainText: 'Wilderness', title: '松林深处' })
    expect(search.query('Birdwatching')).toEqual([])
    expect(search.query('海风')[0]?.id).toBe(other.id)
    expect(search.query('松林深')[0]?.id).toBe(page.id)
    docs.softDelete(page.id)
    expect(search.query('Wilderness')).toEqual([])
    expect(search.query('松')).toEqual([])
    docs.restore(page.id)
    expect(search.query('Wilderness')).toHaveLength(1)
    docs.softDelete(page.id)
    docs.permanentDelete(page.id)
    for (const table of ['documents_fts_trigram', 'documents_fts_unicode']) {
      expect(db.get(`SELECT doc_id FROM ${table} WHERE doc_id=?`, page.id)).toBeUndefined()
    }
  })

  it('rolls a partial reindex back with the document and block writes', () => {
    const page = docs.create({ title: '事务示例', plainText: '原始版本' })
    db.exec('DROP TABLE documents_fts_unicode')
    expect(() => docs.update(page.id, { title: '有错误', plainText: '半成品' })).toThrow()
    expect(docs.get(page.id)).toEqual(page)
    expect(db.get('SELECT plain_text FROM documents_fts_trigram WHERE doc_id=?', page.id))
      .toEqual({ plain_text: '原始版本' })
  })

  it('retains one index row per active document across compaction, edits and repeated restores', () => {
    const first = docs.create({ title: 'Deleted before vacuum' })
    const kept = docs.create({ title: '旧版本标题', plainText: 'Before editing' })
    docs.softDelete(first.id)
    docs.permanentDelete(first.id)
    db.exec('VACUUM')
    for (let i = 0; i < 3; i++) {
      docs.update(kept.id, { title: '修订后标题', plainText: 'After editing ' + i })
      docs.softDelete(kept.id)
      docs.restore(kept.id)
    }
    expect(search.query('Before')).toEqual([])
    expect(search.query('旧版本')).toEqual([])
    expect(search.query('After')).toHaveLength(1)
    for (const index of ['documents_fts_trigram', 'documents_fts_unicode']) {
      expect(db.all(`SELECT doc_id FROM ${index} WHERE doc_id=?`, kept.id)).toEqual([{ doc_id: kept.id }])
      expect(db.get(`SELECT count(*) AS n FROM ${index}`)).toEqual({ n: docs.listTree().length })
    }
  })
})
