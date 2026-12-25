import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { z } from 'zod'
import { createEditorHandlers, RichDocumentService, saveRichContent } from '../../src/main/features/editor'
import { VaultManager } from '../../src/main/vault/vaultManager'
import {
  editorArgValidators, extractOutlineFromDoc, extractPlainTextFromDoc, initialRichDoc,
  markdownToRichDoc, outlineHeadingSchema, richBlockDocSchema, type RichBlockDoc
} from '../../src/shared/contracts/editor'
import { uuidv7 } from '../../src/shared/ids'
import { wordCount } from '../../src/shared/text'

const fixture = () => {
  const root = mkdtempSync(join(tmpdir(), 'hjm-rich-'))
  const manager = new VaultManager(join(root, 'prefs'), join(root, 'vault'))
  manager.initialize()
  return { root, manager }
}

function input(docId: string, content: RichBlockDoc) {
  return { docId, content, plainText: extractPlainTextFromDoc(content) }
}

describe('M0 migration and ProseMirror contracts', () => {
  it('retains empty lines, inline semantics, actions, wiki syntax and whitespace', () => {
    const doc = markdownToRichDoc('# 欢迎\r\n\r\n- [新建文档](action:new)  记录\r\n- **加粗** `⌘K` [[双链]]\n')
    const nodes = doc.content!
    expect(nodes.map(node => node.type)).toEqual(['heading', 'paragraph', 'bulletList', 'paragraph'])
    const ids = nodes.map(node => z.uuidv7().parse(node.attrs?.blockId))
    expect(new Set(ids).size).toBe(4)
    const list = nodes[2]!.content!
    expect(list[0]?.content?.[0]?.content?.[0]).toMatchObject({ text: '新建文档', marks: [
      { type: 'link', attrs: { href: 'action:new' } }
    ] })
    expect(list[1]?.content?.[0]?.content).toMatchObject([
      { marks: [{ type: 'bold' }], text: '加粗' }, { text: ' ' },
      { marks: [{ type: 'code' }], text: '⌘K' }, { text: ' ' }, { text: '[[双链]]' }
    ])
    expect(extractPlainTextFromDoc(doc)).toBe('欢迎\n\n新建文档  记录\n加粗 ⌘K [[双链]]\n')
    expect(richBlockDocSchema.parse(doc)).toEqual(doc)
    expect(initialRichDoc(doc, '旧版')).toEqual(doc)
  })

  it('handles nested lists, tasks, quotes, code fences, diagrams, unclosed delimiters and literal HTML', () => {
    const doc = markdownToRichDoc('3. 春\n   - [x] 雨\n   - [ ] 风\n4. 夏\n> <b>秋</b>\n> **冬\n' +
      '```typescript\nlet x = 2\n  x++\n```\n```mermaid\ngraph LR\n```\n---\n```txt')
    expect(doc.content?.map(node => node.type)).toEqual([
      'orderedList', 'blockquote', 'codeBlock', 'mermaidBlock', 'horizontalRule', 'paragraph'
    ])
    expect(doc.content?.[0]?.attrs?.start).toBe(3)
    expect(doc.content?.[0]?.content?.[0]?.content?.[1]?.content?.map(item => item.attrs?.checked)).toEqual([true, false])
    expect(extractPlainTextFromDoc(doc)).toBe('春\n雨\n风\n夏\n<b>秋</b>\n**冬\nlet x = 2\n  x++\ngraph LR\n\n```txt')
    expect(extractPlainTextFromDoc(markdownToRichDoc('[危险](javascript:bad)'))).toBe('[危险](javascript:bad)')
    expect(initialRichDoc(null).content?.[0]?.type).toBe('paragraph')
  })

  it('extracts nested headings with PM offsets, inline atoms, table cells and collapsed text', () => {
    const [a, b, c, d, e] = Array.from({ length: 5 }, () => uuidv7())
    const doc: RichBlockDoc = { type: 'doc', content: [
      { type: 'paragraph', attrs: { blockId: a }, content: [{ type: 'text', text: '🍂' }] },
      { type: 'callout', attrs: { blockId: b }, content: [
        { type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text: '摘要' }] },
        { type: 'toggleBlock', attrs: { title: '折叠' }, content: [
          { type: 'columns', content: [
            { type: 'column', content: [{ type: 'heading', attrs: { level: 3, blockId: e },
              content: [{ type: 'text', text: '甲' }, { type: 'mathInline', attrs: { latex: 'x' } }] }] },
            { type: 'column', content: [{ type: 'table', content: [{ type: 'tableRow', content: [
              { type: 'tableHeader', content: [{ type: 'paragraph', content: [{ type: 'text', text: '乙' }] }] },
              { type: 'tableCell', content: [{ type: 'paragraph', content: [
                { type: 'text', text: '丙' }, { type: 'hardBreak' }, { type: 'text', text: '丁' }
              ] }] }
            ] }] }] }
          ] }
        ] }
      ] },
      { type: 'mathBlock', attrs: { blockId: c, latex: 'x^2' } },
      { type: 'imageBlock', attrs: { blockId: d, caption: '图注' } },
      ...markdownToRichDoc('- [x] 归档').content!
    ] }
    expect(extractPlainTextFromDoc(doc)).toBe('🍂\n摘要\n折叠\n甲x\n乙\t丙\n丁\nx^2\n图注\n归档')
    expect(outlineHeadingSchema.array().parse(extractOutlineFromDoc(doc))).toEqual([
      { blockId: b, level: 2, text: '摘要', position: 5 },
      { blockId: e, level: 3, text: '甲x', position: 12 }
    ])
  })

  it('rejects malformed IPC payloads and repairs duplicate initial IDs without mutating the input', () => {
    const docId = uuidv7()
    const node = markdownToRichDoc('正文').content![0]!
    const parse = editorArgValidators['editor:saveRichContent']
    const duplicate: RichBlockDoc = { type: 'doc', content: [node, node] }
    expect(parse.safeParse([input(docId, duplicate)]).success).toBe(false)
    expect(parse.safeParse([input(docId, { type: 'doc', content: [{ type: 'paragraph' }] })]).success).toBe(false)
    expect(parse.safeParse([input('invalid', markdownToRichDoc('a'))]).success).toBe(false)
    expect(parse.safeParse([input(docId, initialRichDoc(duplicate)), {}]).success).toBe(false)
    expect(parse.safeParse([input(docId, initialRichDoc(duplicate))]).success).toBe(true)
    expect(duplicate.content![0]).toBe(duplicate.content![1])
    expect(richBlockDocSchema.safeParse({ type: 'doc', content: [
      { ...node, content: [{ type: 'text', text: '' }] }
    ] }).success).toBe(false)
  })
})

describe('rich document service', () => {
  let root: string
  let manager: VaultManager
  beforeEach(() => {
    const setup = fixture()
    root = setup.root
    manager = setup.manager
  })
  afterEach(() => {
    manager.close()
    rmSync(root, { recursive: true, force: true })
  })

  it('opens actual welcome and daily JSON with or without fallback Markdown', () => {
    for (const page of manager.documents.listTree()) {
      const detail = manager.documents.get(page.id)!
      const doc = initialRichDoc(detail.content)
      const text = extractPlainTextFromDoc(doc)
      expect(extractPlainTextFromDoc(initialRichDoc(detail.content, detail.plainText))).toBe(text)
      expect(richBlockDocSchema.safeParse(doc).success).toBe(true)
      if (page.title === '欢迎使用 HJM·NOTE') {
        expect(text).toContain('[[知识库架构]]')
        expect(extractOutlineFromDoc(doc).map(item => item.text)).toEqual(['快速开始', '组织你的笔记', '本地优先'])
      }
      if (page.kind === 'daily') expect(text).toBe('今日记录\n\n\n想法与灵感\n\n\n明日计划\n')
    }
  })

  it('round-trips content, ranks and revisions across inserts, drag, delete, undo and reopen', () => {
    const service = new RichDocumentService(manager)
    const page = manager.documents.create({ title: '墨色', plainText: '旧版' })
    const doc = markdownToRichDoc('甲\n乙\n丙\n丁')
    const initial = service.saveRichContent(input(page.id, doc))
    expect(initial.content).toEqual(doc)
    expect(initial.blocks.map(block => block.id)).toEqual(doc.content?.map(node => node.attrs?.blockId))
    expect(initial.revision).toBe(page.revision + 1)
    const [a, b, c, d] = doc.content!
    const save = (content: RichBlockDoc['content']) =>
      service.saveRichContent(input(page.id, { type: 'doc', content })).blocks
    const added = markdownToRichDoc('新').content![0]!
    const inserted = save([a!, added, b!, c!, d!])
    expect(inserted.filter(block => block.plainText !== '新')).toEqual(initial.blocks)
    const moved = save([d!, a!, added, b!, c!])
    expect(moved.slice(1)).toEqual(inserted.slice(0, 4))
    expect(moved[0]).toMatchObject({ id: initial.blocks[3]!.id, revision: 2 })
    expect(moved[0]!.rank < moved[1]!.rank).toBe(true)
    const edited = { ...a!, content: [{ type: 'text', text: '春山' }] }
    const removed = save([d!, edited, b!, c!])
    expect(removed[1]).toMatchObject({ id: moved[1]!.id, rank: moved[1]!.rank, revision: 2, plainText: '春山' })
    expect(manager.db.get('SELECT revision FROM blocks WHERE id=? AND deleted_at IS NOT NULL',
      inserted[1]!.id)).toEqual({ revision: 2 })
    const restored = save([d!, edited, added, b!, c!])
    expect(restored[2]).toMatchObject({ id: inserted[1]!.id, rank: inserted[1]!.rank, revision: 3 })
    manager.close()
    manager.initialize()
    expect(manager.documents.get(page.id)?.blocks).toEqual(restored)
  })

  it('restores a deleted block into an occupied rank interval without rewriting live neighbours', () => {
    const page = manager.documents.create()
    const [first, middle, last, extra] = markdownToRichDoc('一\n二\n三\n新').content!
    const save = (content: RichBlockDoc['content']) =>
      saveRichContent(manager, input(page.id, { type: 'doc', content })).blocks
    const before = save([first!, middle!, last!])
    save([first!, last!])
    const reused = save([first!, extra!, last!])
    expect(reused[1]!.rank).toBe(before[1]!.rank)
    const undo = save([first!, extra!, middle!, last!])
    expect(undo.filter(row => row.id !== before[1]!.id)).toEqual(reused)
    expect(undo[2]!.rank > reused[1]!.rank && undo[2]!.rank < reused[2]!.rank).toBe(true)
    expect(save([])).toEqual([])
    expect(save([first!, extra!, middle!, last!]).map(row => row.rank)).toEqual(undo.map(row => row.rank))
  })

  it('updates both FTS5 indexes and counts, including after VACUUM and via the handlers', () => {
    const page = manager.documents.create({ title: '青绿', plainText: '原始版本' })
    const save = createEditorHandlers(manager)['editor:saveRichContent']
    manager.db.exec('VACUUM')
    const doc = markdownToRichDoc('## 轻舟已过万重山\n- **Heliotrope** on the water')
    const detail = save(input(page.id, doc))
    expect(detail.wordCount).toBe(wordCount(detail.plainText))
    expect(detail.blocks[1]?.plainText).toBe('Heliotrope on the water')
    expect(manager.search.query('过万重')[0]?.id).toBe(page.id)
    expect(manager.search.query('wat helio')[0]?.id).toBe(page.id)
    expect(manager.search.query('原始版本')).toEqual([])
    save(input(page.id, markdownToRichDoc('换一种颜色')))
    for (const name of ['documents_fts_unicode', 'documents_fts_trigram']) {
      expect(manager.db.all(`SELECT title, plain_text FROM ${name} WHERE doc_id=?`, page.id))
        .toEqual([{ title: '青绿', plain_text: '换一种颜色' }])
    }
    expect(manager.search.query('helio')).toEqual([])
  })

  it('rolls back block ID collisions, deleted pages and a failed second index write', () => {
    const page = manager.documents.create({ plainText: '保留' })
    const foreign = manager.documents.create().blocks[0]!.id
    const doc = markdownToRichDoc('更改\n尝试')
    doc.content![1]!.attrs!.blockId = foreign
    expect(() => saveRichContent(manager, input(page.id, doc))).toThrow()
    expect(manager.documents.get(page.id)).toEqual(page)
    manager.documents.softDelete(page.id)
    expect(() => saveRichContent(manager, input(page.id, markdownToRichDoc('更改')))).toThrow(/回收站/)
    const before = manager.documents.restore(page.id)
    manager.db.exec('DROP TABLE documents_fts_unicode')
    expect(() => saveRichContent(manager, input(page.id, markdownToRichDoc('更改')))).toThrow()
    expect(manager.documents.get(page.id)).toEqual(before)
    expect(manager.db.get('SELECT plain_text FROM documents_fts_trigram WHERE doc_id=?', page.id))
      .toEqual({ plain_text: '保留' })
  })
})

it('keeps persisted M0 block addresses across Markdown grouping and indexes readable knowledge labels', () => {
  const lines = ['## 开始', '- 阅读', '- 标注', '复盘']
  const ids = lines.map(() => uuidv7())
  const rich = initialRichDoc(null, lines.join('\n'), ids)
  expect(rich.content!.map(node => node.attrs?.blockId)).toEqual([ids[0], ids[1], ids[3]])
  expect(extractPlainTextFromDoc({ type: 'doc', content: [
    { type: 'paragraph', content: [{ type: 'wikiLink', attrs: { alias: '主题', targetTitle: '原名' } },
      { type: 'blockRef', attrs: { excerpt: '摘录' } }] },
    { type: 'transclusionCard', attrs: { targetTitle: '复盘' } }
  ] })).toBe('主题摘录\n复盘')
})
