import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { Connection } from '../../src/main/db/connection'
import { migrate } from '../../src/main/db/migrations'
import { DocumentRepo } from '../../src/main/db/repositories/documentRepo'
import { SearchRepo } from '../../src/main/db/repositories/searchRepo'
import { createKnowledgeHandlers, GraphService, LinkRepo } from '../../src/main/features/knowledge'
import type { VaultManager } from '../../src/main/vault/vaultManager'
import {
  extractLinksFromRichDoc, knowledgeArgValidators, parseLinksFromText, type GraphQueryOptions
} from '../../src/shared/contracts/knowledge'
import { uuidv7 } from '../../src/shared/ids'

const blockId = uuidv7()
const ref = '((' + blockId + '))'
const markdown = '[[Page]]、[[ 知识库 | 入口 ]] ![[Page]] ' + ref + ' !' + ref
const expected = [
  { kind: 'wikilink', targetTitle: 'Page', raw: '[[Page]]' },
  { kind: 'wikilink', targetTitle: '知识库', alias: '入口', raw: '[[ 知识库 | 入口 ]]' },
  { kind: 'embed_doc', targetTitle: 'Page', raw: '![[Page]]' },
  { kind: 'block_ref', targetBlockId: blockId, raw: ref },
  { kind: 'embed_block', targetBlockId: blockId, raw: '!' + ref }
]
const text = (value: string) => ({ type: 'text', text: value })
const atom = (type: string, attrs: Record<string, string>) => ({ type, attrs })
const paragraph = (id: string, ...content: unknown[]) => ({ type: 'paragraph', attrs: { blockId: id }, content })

describe('knowledge text and IPC boundaries', () => {
  it('keeps raw tokens, aliases and order in Markdown, legacy JSON and nested rich text', () => {
    expect(parseLinksFromText(markdown)).toEqual(expected)
    expect(extractLinksFromRichDoc({ type: 'doc', content: [{ type: 'paragraph', text: markdown }] })).toEqual(expected)
    const id = uuidv7()
    const doc = { type: 'doc', content: [{ type: 'bulletList', attrs: { blockId: id },
      content: [paragraph(uuidv7(), text('[[Pa'), { ...text(markdown.slice(4)), marks: [{ type: 'bold' }] })] }] }
    expect(extractLinksFromRichDoc(doc)).toEqual(expected.map(link => ({ ...link, sourceBlockId: id })))
  })

  it('extracts structured nodes and disambiguates a transclusion’s own block ID from its target', () => {
    const p = uuidv7()
    const card = uuidv7()
    const page = uuidv7()
    const doc = { type: 'doc', content: [
      paragraph(p, atom('wikiLink', { title: 'Page' }), atom('wikilink', { targetTitle: '知识库', alias: '入口' }),
        atom('blockRef', { blockId })),
      atom('transclusionCard', { blockId: card, targetBlockId: blockId }),
      atom('transclusionCard', { blockId: page, targetDocId: p, targetTitle: 'Page' })
    ] }
    expect(extractLinksFromRichDoc(doc)).toEqual([
      { ...expected[0], sourceBlockId: p }, { ...expected[1], raw: '[[知识库|入口]]', sourceBlockId: p },
      { ...expected[3], sourceBlockId: p }, { ...expected[4], sourceBlockId: card },
      { ...expected[2], sourceBlockId: page }
    ])
    expect(extractLinksFromRichDoc(atom('transclusion', { docId: p }))).toEqual([
      { kind: 'embed_doc', raw: '![[' + p + ']]', targetTitle: p }
    ])
  })

  it('ignores code, escaped tokens, incomplete syntax and unrelated node attributes', () => {
    expect(parseLinksFromText('\\[[转义]] [[ ]] [[a|]] ((not a uuid)) `[[短]]` ```\n[[长]]\n``` [[未完成')).toEqual([])
    expect(extractLinksFromRichDoc({ type: 'doc', content: [
      { type: 'codeBlock', content: [text(markdown)] }, paragraph(uuidv7(), { ...text(markdown), marks: [{ type: 'code' }] }),
      atom('image', { src: markdown }), null, 3, {}, { text: false }
    ] })).toEqual([])
    expect(extractLinksFromRichDoc(undefined)).toEqual([])
  })

  it('enforces strict tuples, UUIDv7, depth and result bounds', () => {
    const v = knowledgeArgValidators
    expect(v['knowledge:getGraph'].parse([])).toEqual([])
    expect(v['knowledge:getGraph'].safeParse([{ depth: 3 }]).success).toBe(false)
    expect(v['knowledge:getGraph'].safeParse([{ depth: 1, sql: 'bad' }]).success).toBe(false)
    expect(v['knowledge:resolveTransclusion'].safeParse([{}]).success).toBe(false)
    expect(v['knowledge:resolveTransclusion'].parse([{ blockId }])).toEqual([{ blockId }])
    expect(v['knowledge:getBacklinks'].safeParse(['not-an-id']).success).toBe(false)
    expect(v['knowledge:syncDocumentLinks'].safeParse([blockId, true]).success).toBe(false)
    expect(v['knowledge:searchBlocks'].parse(['中文'])).toEqual(['中文'])
    expect(v['knowledge:searchBlocks'].safeParse(['中文', 101]).success).toBe(false)
    expect(v['knowledge:searchBlocks'].safeParse(['\0']).success).toBe(false)
    expect(v['knowledge:linkMention'].safeParse([{ sourceDocId: uuidv7(), targetDocId: blockId, targetTitle: ' ' }]).success).toBe(false)
  })
})

let db: Connection
let docs: DocumentRepo
const sync = (id: string) => LinkRepo.syncDocumentLinks(db, id)
const back = (id: string) => LinkRepo.getBacklinks(db, id)
const graph = (options?: GraphQueryOptions) => GraphService.getGraph(db, options)
const convert = (sourceDocId: string, targetDocId: string, targetTitle: string) =>
  LinkRepo.linkMention({ db, documents: docs }, { sourceDocId, targetDocId, targetTitle })
const active = () => db.all('SELECT * FROM links WHERE deleted_at IS NULL ORDER BY id')
function rich(docId: string, id: string, node: unknown) {
  db.run('UPDATE blocks SET content_json=? WHERE id=?', JSON.stringify(node), id)
  db.run('UPDATE documents SET content_json=? WHERE id=?', JSON.stringify({ type: 'doc', content: [node] }), docId)
}

beforeEach(() => {
  db = new Connection(':memory:')
  migrate(db)
  docs = new DocumentRepo(db)
})
afterEach(() => db.close())

describe('transactional link index', () => {
  it('resolves active titles, ignores self and missing pages, preserves distinct blocks and deletes obsolete links', () => {
    const page = docs.create({ title: '知识库 Studio' })
    const source = docs.create({ title: '甲方', plainText:
      '参见 [[知识库 STUDIO|主页]] [[知识库 studio]] [[甲方]] [[未建]]\n![[知识库 Studio]]\n[[知识库 studio]]' })
    expect(sync(source.id)).toEqual({ syncedCount: 3 })
    const initial = active()
    sync(source.id)
    expect(active()).toEqual(initial)
    const { backlinks } = back(page.id)
    expect(backlinks.map(link => link.sourceBlockId)).toEqual(source.blocks.map(block => block.id))
    expect(backlinks[0]?.snippet).toContain('主页')
    expect(backlinks[0]?.snippet).not.toContain('[[')
    docs.update(source.id, { plainText: '只剩 [[知识库 studio]]' })
    expect(sync(source.id).syncedCount).toBe(1)
    expect(active()).toEqual([initial[0]])
    expect(db.all('SELECT id FROM links WHERE deleted_at IS NOT NULL AND revision=2')).toHaveLength(2)
    docs.update(source.id, { plainText: '' })
    expect(sync(source.id).syncedCount).toBe(0)
    expect(active()).toEqual([])
  })

  it('tracks incoming block references, including intra-page jumps, while hiding deleted blocks', () => {
    const target = docs.create({ title: '原文', plainText: '第一段\n第二段' })
    const id = target.blocks[0]!.id
    const token = '((' + id + '))'
    const source = docs.create({ plainText: '说明 ' + token + '\n!' + token })
    docs.update(target.id, { plainText: '第一段\n' + token })
    expect(sync(target.id).syncedCount).toBe(1)
    expect(sync(source.id).syncedCount).toBe(2)
    expect(back(target.id).blockBacklinkCounts).toEqual({ [id]: 3 })
    expect(graph().edges).toHaveLength(2)
    docs.editBlock(target.id, { type: 'delete', id })
    expect(back(target.id).backlinks).toEqual([])
    expect(graph().edges).toEqual([])
    expect(sync(source.id).syncedCount).toBe(0)
  })

  it('resolves TipTap identities across title changes without indexing the plain-text mirror twice', () => {
    const page = docs.create({ title: 'Old title' })
    const source = docs.create({ plainText: '前言 [[Old title]] 结尾' })
    const id = source.blocks[0]!.id
    rich(source.id, id, paragraph(id, text('前言 '), atom('wikiLink', { targetDocId: page.id, title: 'Old title' }), text(' 结尾')))
    docs.update(page.id, { title: '新名字' })
    expect(sync(source.id).syncedCount).toBe(1)
    expect(back(page.id).backlinks[0]).toMatchObject({ sourceBlockId: id, snippet: '前言 新名字 结尾' })
    docs.softDelete(page.id)
    expect(sync(source.id).syncedCount).toBe(0)
    docs.restore(page.id)
    expect(sync(source.id).syncedCount).toBe(1)
    docs.softDelete(source.id)
    expect(back(page.id).backlinks).toEqual([])
    expect(sync(source.id).syncedCount).toBe(0)
  })

  it('rolls back removals if an insert fails', () => {
    docs.create({ title: '甲方' })
    docs.create({ title: '乙方' })
    const source = docs.create({ plainText: '[[甲方]]' })
    sync(source.id)
    const previous = active()
    docs.update(source.id, { plainText: '[[乙方]]' })
    db.exec("CREATE TRIGGER fail BEFORE INSERT ON links BEGIN SELECT RAISE(ABORT, 'blocked'); END")
    expect(() => sync(source.id)).toThrow('blocked')
    expect(active()).toEqual(previous)
  })
})

describe('mentions, search, transclusion', () => {
  it('skips aliases, already-linked matches and code, converting just one remaining occurrence per call', () => {
    const page = docs.create({ title: 'A+B (100%)' })
    docs.create({ plainText: '![[A+B (100%)]] [[其他|A+B (100%)]] `A+B (100%)`' })
    const source = docs.create({ plainText: '[[A+B (100%)|说明]]\n这里 a+b (100%) 与 A+B (100%)' })
    sync(source.id)
    expect(back(page.id).unlinkedMentions).toEqual([expect.objectContaining({
      blockId: source.blocks[1]!.id, matchText: 'a+b (100%)', snippet: '这里 a+b (100%) 与 A+B (100%)'
    })])
    expect(convert(source.id, page.id, '过期标题').updated).toBe(false)
    expect(convert(source.id, page.id, page.title).updated).toBe(true)
    expect(docs.get(source.id)?.plainText).toBe('[[A+B (100%)|说明]]\n这里 [[A+B (100%)]] 与 A+B (100%)')
    expect(back(page.id).backlinks).toHaveLength(2)
    expect(convert(source.id, page.id, page.title).updated).toBe(true)
    expect(convert(source.id, page.id, page.title).updated).toBe(false)
    expect(back(page.id).unlinkedMentions).toEqual([])
  })

  it('does not suggest one-codepoint titles, trashed pages, self or existing chips', () => {
    const tiny = docs.create({ title: '🌱' })
    const page = docs.create({ title: '笔记', plainText: '笔记' })
    const a = docs.create({ plainText: '笔记 🌱' })
    const b = docs.create({ plainText: '笔记' })
    const id = b.blocks[0]!.id
    rich(b.id, id, paragraph(id, atom('wikiLink', { targetTitle: '笔记' })))
    expect(back(tiny.id).unlinkedMentions).toEqual([])
    docs.softDelete(a.id)
    expect(back(page.id).unlinkedMentions).toEqual([])
    expect(convert(a.id, page.id, page.title).updated).toBe(false)
  })

  it('keeps rich formatting, IDs, FTS and link data consistent across a mark boundary', () => {
    const page = docs.create({ title: '知识工作室' })
    const source = docs.create({ plainText: '去知识工作室看看' })
    const id = source.blocks[0]!.id
    const bold = { ...text('去知识'), marks: [{ type: 'bold' }] }
    rich(source.id, id, paragraph(id, bold, text('工作室看看')))
    expect(convert(source.id, page.id, page.title)).toEqual({ updated: true })
    const current = docs.get(source.id)!
    expect(current.plainText).toBe('去[[知识工作室]]看看')
    expect(current.blocks[0]).toMatchObject({ id, revision: 2, plainText: current.plainText })
    expect(current.content.content[0]).toEqual(current.blocks[0]!.content)
    expect(current.blocks[0]!.content).toMatchObject({ content: [{ ...bold, text: '去[[知识' }, text('工作室]]看看')] })
    expect(back(page.id).backlinks[0]?.sourceBlockId).toBe(id)
    expect(back(page.id).unlinkedMentions).toEqual([])
    expect(new SearchRepo(db).query('去知识')).toEqual([])
    for (const table of ['documents_fts_trigram', 'documents_fts_unicode']) {
      expect(db.get('SELECT plain_text FROM ' + table + ' WHERE doc_id=?', source.id)).toEqual({ plain_text: current.plainText })
    }
  })

  it('rolls a mention conversion back together with both FTS tables on link failure', () => {
    const target = docs.create({ title: '新链接' })
    const source = docs.create({ plainText: '下一条新链接' })
    db.exec("CREATE TRIGGER fail BEFORE INSERT ON links BEGIN SELECT RAISE(ABORT, 'abort'); END")
    expect(() => convert(source.id, target.id, target.title)).toThrow('abort')
    expect(docs.get(source.id)).toEqual(source)
    expect(new SearchRepo(db).query('一条新')).toHaveLength(1)
    expect(active()).toEqual([])
  })

  it('searches actual blocks with short, quoted, wildcard and mixed-case substring queries', () => {
    const page = docs.create({ title: '正文', plainText: '中文笔记的 Introduction\n%_ " OR 雪\n中文笔记\n' })
    for (const term of ['inTRO', '笔', '中文', '文笔记', '%_', '" OR', '%_ " OR']) {
      expect(LinkRepo.searchBlocks(db, term, 1)).toMatchObject([{ docId: page.id, docTitle: '正文' }])
    }
    expect(LinkRepo.searchBlocks(db, '中文笔记')[0]?.blockId).toBe(page.blocks[2]!.id)
    expect(LinkRepo.searchBlocks(db, '')).toHaveLength(3)
    docs.editBlock(page.id, { type: 'delete', id: page.blocks[0]!.id })
    expect(LinkRepo.searchBlocks(db, 'intro')).toEqual([])
    docs.softDelete(page.id)
    expect(LinkRepo.searchBlocks(db, '雪')).toEqual([])
  })

  it('reads live content, counts only active links and never falls through to a different document', () => {
    const page = docs.create({ title: '读书笔记', plainText: '## 序言' })
    const id = page.blocks[0]!.id
    const source = docs.create({ plainText: '!((' + id + '))\n[[读书笔记]]' })
    sync(source.id)
    const resolve = () => LinkRepo.resolveTransclusion(db, { blockId: id })
    expect(resolve()).toMatchObject({ found: true, docId: page.id, blockType: 'heading', backlinkCount: 1,
      contentJson: { text: '序言', level: 2 } })
    expect(LinkRepo.resolveTransclusion(db, { docId: page.id }).backlinkCount).toBe(2)
    expect(LinkRepo.resolveTransclusion(db, { docId: source.id, blockId: id }).found).toBe(false)
    docs.update(page.id, { plainText: '更新后的内容' })
    docs.softDelete(source.id)
    expect(resolve()).toMatchObject({ plainText: '更新后的内容', blockType: 'paragraph', backlinkCount: 0 })
    docs.softDelete(page.id)
    expect(resolve().found).toBe(false)
    expect(LinkRepo.resolveTransclusion(db, { docId: page.id }).found).toBe(false)
  })
})

describe('knowledge graph', () => {
  it('builds an induced, undirected 1/2-hop neighborhood, retaining directional links and no duplicate edges', () => {
    const a = docs.create({ title: '中心', plainText: '[[东]]\n[[东]]' })
    const b = docs.create({ title: '东', plainText: '[[南]]' })
    const c = docs.create({ title: '北', plainText: '[[中心]]' })
    const d = docs.create({ title: '南', plainText: '[[西]]' })
    const e = docs.create({ title: '西' })
    for (const page of [a, b, c, d]) sync(page.id)
    expect(graph().edges).toHaveLength(4)
    const one = graph({ centerDocId: a.id, depth: 1 })
    expect(one.nodes.map(item => item.id)).toEqual([a.id, b.id, c.id])
    expect(one.nodes.map(item => item.degree)).toEqual([2, 1, 1])
    expect(one.edges).toContainEqual({ source: c.id, target: a.id, kind: 'wikilink' })
    const two = graph({ centerDocId: a.id, depth: 2 })
    expect(two.nodes.map(item => item.id)).toEqual([a.id, b.id, c.id, d.id])
    expect(two.edges).toHaveLength(3)
    expect(graph({ centerDocId: uuidv7() })).toEqual({ nodes: [], edges: [] })
    docs.softDelete(e.id)
    expect(graph().edges).toHaveLength(3)
  })

  it('filters orphans, search and tag membership and inherits the root group', () => {
    const parent = docs.create({ title: 'Parent' })
    const child = docs.create({ title: 'Child', parentId: parent.id })
    const page = docs.create({ title: 'Page', tagNames: ['共同', '阅读'], plainText: '[[Child]]' })
    docs.create({ title: 'Paper', tagNames: ['共同'] })
    sync(page.id)
    expect(graph().nodes.find(node => node.id === child.id)?.group).toBe(parent.id)
    expect(graph().nodes.find(node => node.id === page.id)?.group).toBe(page.tags[0]!.id)
    expect(graph({ includeOrphans: false }).nodes).toHaveLength(2)
    expect(graph({ search: 'PAG' }).nodes).toMatchObject([{ id: page.id }])
    expect(graph({ tagId: page.tags[0]!.id }).nodes).toHaveLength(2)
    const tagged = graph({ includeTags: true, includeOrphans: false })
    expect(tagged.nodes.filter(node => node.kind === 'tag')).toHaveLength(2)
    expect(tagged.edges.filter(edge => edge.kind === 'tag')).toHaveLength(3)
    expect(graph({ centerDocId: page.id, depth: 2, includeTags: true }).nodes.map(node => node.label)).toContain('Paper')
    db.run('UPDATE tags SET deleted_at=1 WHERE id=?', page.tags[0]!.id)
    expect(graph({ includeTags: true }).edges.filter(edge => edge.kind === 'tag')).toHaveLength(1)
    expect(graph({ tagId: page.tags[0]!.id }).nodes).toEqual([])
  })

  it('refreshes a changed namespace and follows vault switches through the handler boundary', () => {
    const manager = { db, documents: docs } as VaultManager
    const routes = createKnowledgeHandlers(manager)
    expect(() => routes['knowledge:getBacklinks']('bad')).toThrow('请求参数无效')
    const source = docs.create({ plainText: '[[将来]]' })
    expect(routes['knowledge:getGraph']().edges).toEqual([])
    const target = docs.create({ title: '将来' })
    expect(routes['knowledge:getBacklinks'](target.id).backlinks).toHaveLength(1)
    docs.update(source.id, { plainText: '无引用' })
    expect(routes['knowledge:resolveTransclusion']({ docId: target.id }).backlinkCount).toBe(0)
    const second = new Connection(':memory:')
    try {
      migrate(second)
      Object.assign(manager, { db: second, documents: new DocumentRepo(second) })
      expect(routes['knowledge:getGraph']()).toEqual({ nodes: [], edges: [] })
    } finally { second.close() }
  })
})

describe('reference lifecycle and rich-text edge cases', () => {
  it('disambiguates highlighted plain and linked occurrences in the same context', () => {
    const page = docs.create({ title: '阅读计划' })
    const source = docs.create({ plainText: '先看[[阅读计划]]，再提到阅读计划。' })
    sync(source.id)
    const [mention] = back(page.id).unlinkedMentions
    expect(mention?.matchStart).toBe('先看阅读计划，再提到'.length)
    expect(convert(source.id, page.id, page.title).updated).toBe(true)
    expect(docs.get(source.id)?.plainText).toBe('先看[[阅读计划]]，再提到[[阅读计划]]。')
    docs.update(source.id, { plainText: '关于阅读计划，参见[[阅读计划]]。' })
    sync(source.id)
    expect(back(page.id).backlinks[0]?.matchStart).toBe('关于阅读计划，参见'.length)
  })

  it('targets the selected page even when a different page owns the same title', () => {
    const older = docs.create({ title: '会议记录' })
    const target = docs.create({ title: '会议记录' })
    const source = docs.create({ plainText: '详见会议记录。' })
    expect(convert(source.id, target.id, target.title)).toEqual({ updated: true })
    expect(docs.get(source.id)?.plainText).toBe('详见[[' + target.id + '|会议记录]]。')
    expect(back(target.id).backlinks[0]?.snippet).toBe('详见会议记录。')
    expect(back(older.id).backlinks).toHaveLength(0)
    expect(back(target.id).unlinkedMentions).toEqual([])
  })

  it('keeps code and escapes literal across paragraphs while indexing active embeds', () => {
    const target = docs.create({ title: '摘录' })
    const source = docs.create({ plainText: '```md\n[[摘录]]\n```\n\\[[摘录]]\n![[' + target.id + ']]' })
    expect(sync(source.id).syncedCount).toBe(1)
    expect(back(target.id).backlinks).toMatchObject([{ sourceBlockId: source.blocks[4]!.id, kind: 'embed_doc' }])
    expect(back(target.id).unlinkedMentions).toEqual([])
    expect(parseLinksFromText('((\n' + blockId + '))')).toEqual([])
  })

  it('reconciles incoming references when a target block disappears and is restored', () => {
    const page = docs.create({ title: '引用目标', plainText: '正文' })
    const id = page.blocks[0]!.id
    const source = docs.create({ title: '来源页', plainText: '!((' + id + '))' })
    const routes = createKnowledgeHandlers({ db, documents: docs } as VaultManager)
    const count = () => routes['knowledge:getBacklinks'](page.id).blockBacklinkCounts[id] ?? 0
    expect(count()).toBe(1)
    docs.softDelete(page.id)
    expect(count()).toBe(0)
    docs.update(source.id, { plainText: '新内容\n!((' + id + '))' })
    expect(count()).toBe(0)
    docs.restore(page.id)
    expect(count()).toBe(1)
    expect(back(page.id).backlinks[0]?.sourceBlockId).toBe(docs.get(source.id)?.blocks[1]?.id)
    docs.editBlock(page.id, { type: 'delete', id })
    expect(count()).toBe(0)
    expect(active()).toHaveLength(0)
  })

  it('updates only the affected title dependencies across a rename, trash and restore', () => {
    const page = docs.create({ title: '初稿' })
    const old = docs.create({ plainText: '[[初稿]]' })
    const next = docs.create({ plainText: '[[定稿]]' })
    const stable = docs.create({ plainText: '![[' + page.id + ']]' })
    const routes = createKnowledgeHandlers({ db, documents: docs } as VaultManager)
    const ids = () => new Set(routes['knowledge:getBacklinks'](page.id).backlinks.map(link => link.sourceDocId))
    expect(ids()).toEqual(new Set([old.id, stable.id]))
    const linkId = back(page.id).backlinks.find(link => link.sourceDocId === stable.id)?.linkId
    docs.update(page.id, { title: '定稿' })
    expect(ids()).toEqual(new Set([next.id, stable.id]))
    expect(back(page.id).backlinks.find(link => link.sourceDocId === stable.id)?.linkId).toBe(linkId)
    docs.softDelete(page.id)
    expect(ids().size).toBe(0)
    docs.restore(page.id)
    expect(ids()).toEqual(new Set([next.id, stable.id]))
  })

  it('preserves case and marks in both rich mirrors and never edits a code mark or an existing alias', () => {
    const page = docs.create({ title: 'Notebook' })
    const source = docs.create({ plainText: 'Notebook Notebook notebook' })
    const id = source.blocks[0]!.id
    const literal = { ...text('Notebook '), marks: [{ type: 'code' }] }
    const alias = atom('wikiLink', { title: '别处', alias: 'Notebook' })
    rich(source.id, id, paragraph(id, literal, alias, text(' notebook')))
    expect(convert(source.id, page.id, page.title).updated).toBe(true)
    const current = docs.get(source.id)!
    expect(current.plainText).toBe('Notebook Notebook [[Notebook]]')
    expect(current.blocks[0]!.content).toEqual(paragraph(id, literal, alias, text(' [[Notebook]]')))
    expect(back(page.id).unlinkedMentions).toEqual([])
  })

  it('clips long CJK excerpts at code-point boundaries and treats markup-like content as text', () => {
    const page = docs.create({ title: '灵感记录' })
    const source = docs.create({ plainText: '𠮷'.repeat(80) + '[[灵感记录]]' + '🌱'.repeat(100) })
    sync(source.id)
    const snippet = back(page.id).backlinks[0]!.snippet
    expect(snippet).toBe('…' + '𠮷'.repeat(40) + '灵感记录' + '🌱'.repeat(68) + '…')
    docs.update(source.id, { plainText: '<img src=x> 灵感记录' })
    expect(back(page.id).unlinkedMentions[0]?.snippet).toBe('<img src=x> 灵感记录')
  })

  it('links nested structured block atoms without treating other block IDs as targets', () => {
    const page = docs.create({ plainText: '原始块' })
    const targetBlockId = page.blocks[0]!.id
    const source = docs.create({ plainText: '引用原始块' })
    const sourceBlockId = source.blocks[0]!.id
    rich(source.id, sourceBlockId, { type: 'callout', attrs: { blockId: sourceBlockId },
      content: [paragraph(uuidv7(), text('引用'), atom('blockRef', { targetBlockId, excerpt: '原始块' }))] })
    expect(sync(source.id).syncedCount).toBe(1)
    expect(back(page.id).backlinks).toMatchObject([{ sourceBlockId, kind: 'block_ref' }])
    expect(extractLinksFromRichDoc([atom('transclusionCard', { kind: 'embed_block',
      blockId: targetBlockId, docId: page.id })])).toMatchObject([{ kind: 'embed_block', targetBlockId }])
  })

  it('filters by visible tag name with literal search strings and no dangling endpoints', () => {
    const page = docs.create({ title: '读书', tagNames: ['Paper', '文献'] })
    docs.create({ title: '其他', tagNames: ['数学'] })
    expect(graph({ search: '#pap' }).nodes).toEqual([])
    const found = graph({ search: '#pap', includeTags: true })
    expect(found.nodes.filter(n => n.kind === 'document').map(n => n.id)).toEqual([page.id])
    const ids = new Set(found.nodes.map(node => node.id))
    expect(found.edges.every(edge => ids.has(edge.source) && ids.has(edge.target))).toBe(true)
    expect(graph({ search: '%' }).nodes).toEqual([])
  })
})
