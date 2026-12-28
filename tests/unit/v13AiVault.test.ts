import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { build, createServer } from 'vite'
import react from '@vitejs/plugin-react'
import { createElement, type ComponentType } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { Connection } from '../../src/main/db/connection'
import { migrate } from '../../src/main/db/migrations'
import { DocumentRepo } from '../../src/main/db/repositories/documentRepo'
import {
  VaultAssistantService, VaultRetriever, extractKeywords, parseCitations, parseOrganizeResponse,
  type VaultAiStreamer, type VaultEventSink
} from '../../src/main/features/ai/rag'
import { syncDocumentLinks } from '../../src/main/features/knowledge/linkRepo'
import {
  cloudAiStreamRequestSchema, type AiApi, type AiChatMessage, type AiStreamEvent, type VaultCitation
} from '../../src/shared/contracts/ai'
import { uuidv7 } from '../../src/shared/ids'

const quota = { enabled: true, usedToday: 2, dailyLimit: 10, model: 'fixture' }

class FakeStreamer implements VaultAiStreamer {
  messages: AiChatMessage[] = []
  signal?: AbortSignal
  completion = ''
  async *streamChat(messages: AiChatMessage[], options?: { signal?: AbortSignal }) {
    this.messages = messages
    this.signal = options?.signal
    yield '采用增量同步['
    yield '1]。'
    return { quota }
  }
  async completeChat(messages: AiChatMessage[]) {
    this.messages = messages
    return this.completion
  }
}

function observe() {
  const events: AiStreamEvent[] = []
  const { resolve, promise } = Promise.withResolvers<void>()
  const emit: VaultEventSink = event => {
    events.push(event)
    if (event.type !== 'citations' && event.type !== 'delta') resolve()
  }
  return { events, emit, finished: promise }
}

let db: Connection
let docs: DocumentRepo
let retriever: VaultRetriever
let service: VaultAssistantService
let ai: FakeStreamer

beforeEach(() => {
  const directory = mkdtempSync(join(tmpdir(), 'hjm-ai-vault-'))
  db = new Connection(join(directory, 'vault.db'))
  migrate(db)
  docs = new DocumentRepo(db)
  retriever = new VaultRetriever(db)
  ai = new FakeStreamer()
  service = new VaultAssistantService(db, ai)
  return () => {
    service.dispose()
    vi.useRealTimers()
    db.close()
    rmSync(directory, { recursive: true, force: true })
  }
})

describe('local bilingual vault retrieval', () => {
  const question = '上周关于云同步架构的决策是什么？'

  it('ranks the strongest paragraph and preserves its stable identity and adjacent context', () => {
    const page = docs.create({ title: '云同步架构', icon: 'cloud',
      plainText: '排期下周确认\n服务端架构评估\n云同步架构决策采用增量同步\n负责人周五回访' })
    docs.create({ title: '会议纪要', plainText: '架构评估' })
    docs.create({ title: '旅行', plainText: '下周去爬山' })
    const terms = extractKeywords(question)
    expect(terms).toEqual(expect.arrayContaining(['云同步', '同步架构', '决策']))
    expect(terms).not.toContain('上周')
    const [hit] = retriever.retrieve({ question })
    expect(hit).toMatchObject({ index: 1, docId: page.id, title: page.title, icon: 'cloud', blockId: page.blocks[2]!.id })
    expect(hit?.snippet).toEqual('服务端架构评估\n云同步架构决策采用增量同步\n负责人周五回访')
    const edited = docs.update(page.id, { plainText: '新增行\n' + page.plainText })
    expect(retriever.retrieve({ question })[0]?.blockId).toBe(edited.blocks[3]!.id)
  })

  it('keeps compound words intact and uses the full available page for a generic question', () => {
    const question = '请问关于请求和和谐的笔记有哪些？'
    expect(extractKeywords(question)).toEqual(expect.arrayContaining(['请求', '和谐']))
    const page = docs.create({ plainText: '开头\n起因\n请求评审\n后续安排\n最终结论' })
    for (const query of ['概括一下', '请求']) {
      const [hit] = retriever.retrieve({ question: query, scope: 'document', scopeId: page.id })
      expect(hit?.snippet).toEqual(page.plainText)
    }
  })

  it('uses both FTS indexes, matches CJK infixes and treats operators as plain terms', () => {
    const doc = docs.create({ title: '随记', plainText: '散步\n我们途经湖畔咖啡馆\nCafé Offline synchronisation' })
    expect(retriever.retrieve({ question: '咖啡' })[0]?.blockId).toBe(doc.blocks[1]!.id)
    expect(retriever.retrieve({ question: 'What was the "cafe" OR offl*?' })[0]?.blockId).toBe(doc.blocks[2]!.id)
    expect(retriever.retrieve({ question: '咖啡馆' })[0]?.docId).toBe(doc.id)
    expect(retriever.retrieve({ question: 'the AND or %% ! * "(((' })).toEqual([])
    expect(retriever.retrieve({ question: '无关主题海王星' })).toEqual([])
  })

  it('isolates a recursive folder before limiting, also through pages, and fails closed without a target', () => {
    const root = docs.create({ kind: 'folder', title: '实验室' })
    const page = docs.create({ parentId: root.id, title: '研讨' })
    const nested = docs.create({ parentId: page.id, kind: 'folder', title: '子目录' })
    const target = docs.create({ parentId: nested.id, plainText: '前言\n云同步架构\n结论' })
    for (let i = 0; i < 70; i++) docs.create({ title: '云同步架构决策' })
    const hits = retriever.retrieve({ question, scope: 'folder', scopeId: root.id })
    expect(hits).toMatchObject([{ docId: target.id, blockId: target.blocks[1]!.id }])
    expect(retriever.retrieve({ question, scope: 'folder', scopeId: page.id })).toEqual([])
    expect(retriever.retrieve({ question, scope: 'folder' })).toEqual([])
    expect(retriever.retrieve({ question, scope: 'document' })).toEqual([])
    expect(retriever.retrieve({ question, scope: 'document', scopeId: target.id })).toMatchObject([
      { docId: target.id, blockId: target.blocks[1]!.id }
    ])
    expect(retriever.retrieve({ question: '概括一下', scope: 'document', scopeId: target.id })[0]?.docId).toBe(target.id)
    docs.softDelete(root.id)
    expect(retriever.retrieve({ question, scope: 'folder', scopeId: root.id })).toEqual([])
    expect(retriever.retrieve({ question, scope: 'document', scopeId: target.id })).toEqual([])
  })

  it('excludes templates, folders and tombstones even when an FTS row is stale', () => {
    expect(retriever.retrieve({ question })).toEqual([])
    docs.create({ kind: 'template', title: '云同步架构' })
    docs.create({ kind: 'folder', title: '云同步架构' })
    const deleted = docs.create({ title: '云同步架构' })
    docs.softDelete(deleted.id)
    const stale = docs.create({ plainText: '序言\n云同步架构决策' })
    db.run('UPDATE blocks SET deleted_at=1 WHERE id=?', stale.blocks[1]!.id)
    expect(retriever.retrieve({ question })).toEqual([])
    const page = docs.create({ title: '云同步架构' })
    db.run('UPDATE documents SET deleted_at=1 WHERE id=?', page.id)
    expect(retriever.retrieve({ question })).toEqual([])
  })

  it('recalls tag-only matches and distinguishes title, freshness and live inbound links', () => {
    const tagged = docs.create({ title: '演示稿', tagNames: ['冰川观测'] })
    expect(retriever.retrieve({ question: '冰川观测' })[0]).toMatchObject({ docId: tagged.id, snippet: '#冰川观测' })
    const old = docs.create({ title: '旧稿', plainText: '冰川观测' })
    db.run('UPDATE documents SET updated_at=0 WHERE id=?', old.id)
    const current = docs.create({ title: '新稿', plainText: '冰川观测' })
    const linked = docs.create({ title: '简报', plainText: '冰川观测' })
    const title = docs.create({ title: '冰川观测' })
    const source = docs.create({ plainText: '[[简报]]' })
    syncDocumentLinks(db, source.id)
    const hits = retriever.retrieve({ question: '冰川观测' })
    expect(hits.map(hit => hit.docId)).toEqual([title.id, tagged.id, linked.id, current.id, old.id])
    docs.softDelete(source.id)
    const after = retriever.retrieve({ question: '冰川观测' })
    expect(after.find(hit => hit.docId === linked.id)!.score).toBeLessThan(hits[2]!.score)
  })

  it('centres long paragraphs around the match, caps the prompt and numbers only the top six', () => {
    for (let i = 0; i < 9; i++) docs.create({ title: '文稿 ' + i,
      plainText: '🌲'.repeat(2200) + '深山观测站' + '𠮷'.repeat(2200) })
    const hits = retriever.retrieve({ question: '深山观测站' })
    expect(hits.map(hit => hit.index)).toEqual([1, 2, 3, 4, 5, 6])
    expect(hits.reduce((size, hit) => size + hit.snippet.length + hit.title.length, 0)).toBeLessThan(8000)
    for (const hit of hits) {
      expect(hit.snippet).toContain('深山观测站')
      expect(hit.snippet.isWellFormed()).toBe(true)
    }
  })
})

describe('citation and suggestion parsing', () => {
  const first: VaultCitation = { index: 1, docId: uuidv7(), blockId: uuidv7(), title: '初稿', icon: null, snippet: '原文', score: 1 }
  const second = { ...first, index: 2, docId: uuidv7(), title: '终稿' }

  it('coordinates isolated, adjacent, repeated, invalid and still-streaming markers', () => {
    expect(parseCitations('见[1][2]。另见[1]，[0][3][02][', [second, first])).toEqual([
      { type: 'text', text: '见' }, { type: 'citation', citation: first }, { type: 'citation', citation: second },
      { type: 'text', text: '。另见' }, { type: 'citation', citation: first }, { type: 'text', text: '，[0][3][02][' }
    ])
    const text = '`[1]` [[1]] \\[1] [1](https://example.test)\n```\n[1]\n```'
    expect(parseCitations(text, [first])).toEqual([{ type: 'text', text }])
    expect(parseCitations('', [])).toEqual([])
  })

  it('recovers fenced JSON, ignores prose, degrades individual fields and never trusts model metadata', () => {
    const catalog = { docId: second.docId, candidates: [first], currentTags: ['已有'], tags: [{ id: uuidv7(), name: 'SQLite' }] }
    const raw = JSON.stringify({
      summary: '保留带有 } 和 "{" 的摘要',
      suggestedTags: ['已有', '  #sqlite ', { name: 'SQLITE' }, false, { name: '标签', reason: 12 }],
      suggestedLinks: [{ docId: first.docId, title: '伪造标题', icon: 'fake', reason: '前期方案' }, first.docId, null],
      extractedTasks: ['- [ ] 复查', '复查', '- [x] 已经完成', 23]
    })
    expect(parseOrganizeResponse('分析好了！\n```json\n' + raw + '\n```\n希望有帮助。', catalog)).toEqual({
      docId: second.docId, summary: '保留带有 } 和 "{" 的摘要',
      suggestedTags: [{ name: 'SQLite', existingTagId: catalog.tags[0]!.id, reason: '' },
        { name: '标签', existingTagId: null, reason: '' }],
      suggestedLinks: [{ docId: first.docId, title: '初稿', icon: null, reason: '前期方案' }],
      extractedTasks: ['复查']
    })
    expect(parseOrganizeResponse('无关 {oops} 前缀 {"summary":"一句话","extractedTasks":false} 后缀', catalog))
      .toMatchObject({ summary: '一句话', extractedTasks: [] })
    expect(parseOrganizeResponse('{"summary":"保留 ,} 字样","extractedTasks":["核对",],}', catalog))
      .toMatchObject({ summary: '保留 ,} 字样', extractedTasks: ['核对'] })
    expect(parseOrganizeResponse('错误的 JSON {', catalog)).toEqual({
      docId: second.docId, summary: '', suggestedTags: [], suggestedLinks: [], extractedTasks: []
    })
  })
})

describe('request lifecycle', () => {
  it('sends evidence before even the first chunk, preserves scoped follow-ups and returns quota exactly once', async () => {
    const scope = docs.create({ kind: 'folder' })
    const page = docs.create({ parentId: scope.id, title: '云同步方案', plainText: '采用增量同步' })
    docs.create({ title: '云同步方案 · 机密', plainText: '绝不外发' })
    const { events, emit, finished } = observe()
    const requestId = uuidv7()
    const ack = service.askVaultStream({
      requestId, scope: 'folder', scopeId: scope.id, question: '为什么？',
      history: [{ role: 'user', content: '云同步方案是什么' }, { role: 'assistant', content: '增量同步[9]' }]
    }, emit)
    expect(ack.citations).toMatchObject([{ docId: page.id }])
    expect(events).toEqual([{ ...ack, type: 'citations' }])
    await finished
    expect(events).toEqual([
      { ...ack, type: 'citations' }, { requestId, type: 'delta', delta: '采用增量同步[' },
      { requestId, type: 'delta', delta: '1]。' }, { requestId, type: 'done', quota, fullText: '采用增量同步[1]。' }
    ])
    expect(ai.messages.map(message => message.role)).toEqual(['system', 'user', 'assistant', 'user'])
    expect(ai.messages[2]?.content).toBe('增量同步')
    expect(ai.messages.at(-1)?.content).toContain('[1] 《云同步方案》')
    expect(JSON.stringify(ai.messages)).not.toContain('绝不外发')
    expect(ai.messages[0]?.content).toContain('只用本轮存在的编号')
    service.abortStream(requestId)
    expect(events).toHaveLength(4)
  })

  it('carries a topic through successive follow-ups without retrieving a previous topic or model guesses', async () => {
    const target = docs.create({ title: '云同步方案' })
    docs.create({ title: '旅行日记' })
    docs.create({ title: '编造的线索' })
    const { emit, finished } = observe()
    const { citations } = service.askVaultStream({
      requestId: uuidv7(), question: '那还有呢？', history: [
        { role: 'user', content: '旅行日记' }, { role: 'assistant', content: '出发' },
        { role: 'user', content: '云同步方案' }, { role: 'assistant', content: '编造的线索' },
        { role: 'user', content: '为什么？' }, { role: 'assistant', content: '详情' }
      ]
    }, emit)
    await finished
    expect(citations.map(hit => hit.docId)).toEqual([target.id])
  })

  it('cancels organization and open chat when the vault closes, before reading the DB again', async () => {
    const source = docs.create({ title: '笔记整理' })
    const request = service.organizeDocument({ docId: source.id })
    const { events, emit, finished } = observe()
    service.askVaultStream({ requestId: uuidv7(), question: '笔记整理' }, emit)
    service.dispose()
    await expect(request).rejects.toThrow('知识库已关闭')
    await finished
    expect(events.map(event => event.type)).toEqual(['citations', 'aborted'])
    expect(ai.signal?.aborted).toBe(true)
    expect(() => service.reviewStream({ requestId: uuidv7(), period: 'week' }, emit)).toThrow('知识库已关闭')
  })

  it('supplies an explicit no-evidence instruction and validates inputs before contacting the provider', async () => {
    const { emit, finished } = observe()
    expect(() => service.askVaultStream({ question: '  ', requestId: uuidv7() }, emit)).toThrow()
    expect(ai.messages).toEqual([])
    expect(service.askVaultStream({ requestId: uuidv7(), question: '材料呢？' }, emit).citations).toEqual([])
    await finished
    expect(ai.messages.at(-1)?.content).toContain('当前知识库未检索到相关记录')
  })

  it('aborts on a delta and suppresses all late chunks without disturbing a simultaneous stream', async () => {
    const id = uuidv7()
    const first = observe()
    const second = observe()
    service.askVaultStream({ requestId: id, question: '架构' }, event => {
      first.emit(event)
      if (event.type === 'delta') service.abortStream(id)
    })
    const signal = ai.signal
    expect(() => service.reviewStream({ requestId: id, period: 'today' }, second.emit)).toThrow('正在生成')
    service.reviewStream({ requestId: uuidv7(), period: 'week' }, second.emit)
    await Promise.all([first.finished, second.finished])
    expect(signal?.aborted).toBe(true)
    expect(first.events.map(event => event.type)).toEqual(['citations', 'delta', 'aborted'])
    expect(second.events.map(event => event.type)).toEqual(['citations', 'delta', 'delta', 'done'])
  })

  it('emits one terminal error and accepts a retry using the same request ID', async () => {
    const failing = new VaultAssistantService(db, {
      async *streamChat() { yield '部分'; throw new Error('请检查模型设置') },
      completeChat: async () => ''
    })
    const input = { question: '测试', requestId: uuidv7() }
    for (let i = 0; i < 2; i++) {
      const { events, emit, finished } = observe()
      failing.askVaultStream(input, emit)
      await finished
      expect(events.map(event => event.type)).toEqual(['citations', 'delta', 'error'])
      expect(events.at(-1)).toMatchObject({ message: '请检查模型设置' })
    }
  })
})

describe('grounded organization', () => {
  it('keeps only real unlinked candidates, matches existing tags and limits new names', async () => {
    const source = docs.create({ title: '云同步研究', plainText: '待评审部署策略。\n[[云同步设计]]', tagNames: ['研究'] })
    const linked = docs.create({ title: '云同步设计' })
    const reverse = docs.create({ title: '云同步旧稿', plainText: '[[云同步研究]]' })
    const candidate = docs.create({ title: '部署策略', icon: 'book', tagNames: ['架构'] })
    const unrelated = docs.create({ title: '短途旅行' })
    syncDocumentLinks(db, source.id)
    syncDocumentLinks(db, reverse.id)
    ai.completion = JSON.stringify({
      docId: unrelated.id,
      suggestedTags: ['研究', { name: '架构', existingTagId: 'fake', reason: '主题匹配' }, '标签一', '标签二', '标签三'],
      suggestedLinks: [source.id, linked.id, reverse.id, unrelated.id, uuidv7(), candidate.id].map(docId => ({
        docId, title: '虚假名称', reason: '相关讨论'
      })),
      extractedTasks: ['评审部署策略']
    })
    const result = await service.organizeDocument({ docId: source.id })
    expect(result.docId).toBe(source.id)
    expect(result.suggestedLinks).toEqual([{ docId: candidate.id, title: candidate.title, icon: 'book', reason: '相关讨论' }])
    expect(result.suggestedTags).toEqual([
      { name: '架构', existingTagId: candidate.tags[0]!.id, reason: '主题匹配' },
      { name: '标签一', existingTagId: null, reason: '' }, { name: '标签二', existingTagId: null, reason: '' }
    ])
    expect(result.extractedTasks).toEqual(['评审部署策略'])
    const prompt = ai.messages.at(-1)!.content
    expect(prompt).toContain(candidate.id)
    expect(prompt).not.toContain(linked.id)
    expect(prompt).not.toContain(reverse.id)
    expect(prompt).toContain('架构')
    expect(docs.get(source.id)?.revision).toBe(source.revision)
  })

  it('recognizes not-yet-indexed wiki links, rechecks tag IDs, and rejects a deleted source', async () => {
    const source = docs.create({ title: '流式接口', plainText: '参考 [[流式接口初稿|最初的设计]]' })
    const existing = docs.create({ title: '流式接口初稿' })
    const candidate = docs.create({ title: '流式接口终稿' })
    ai.completion = JSON.stringify({ suggestedLinks: [existing.id, candidate.id], suggestedTags: ['接口设计'] })
    const pending = service.organizeDocument({ docId: source.id })
    const tagged = docs.create({ tagNames: ['接口设计'] })
    const suggestion = await pending
    expect(suggestion.suggestedLinks.map(link => link.docId)).toEqual([candidate.id])
    expect(suggestion.suggestedTags[0]?.existingTagId).toBe(tagged.tags[0]!.id)
    expect(ai.messages.at(-1)?.content).not.toContain(existing.id)
    const retry = service.organizeDocument({ docId: source.id })
    docs.softDelete(source.id)
    await expect(retry).rejects.toThrow('找不到')
  })

  it('rechecks the eight allowed documents after generation and respects the cloud message limit', async () => {
    const source = docs.create({ title: '冰川观测', plainText: '"\n'.repeat(8000) })
    for (let i = 0; i < 11; i++) docs.create({ title: '冰川观测站 ' + i })
    const { candidates } = retriever.organizeContext(source.id)
    expect(candidates).toHaveLength(8)
    ai.completion = JSON.stringify({ suggestedLinks: candidates })
    const request = service.organizeDocument({ docId: source.id })
    docs.softDelete(candidates[0]!.docId)
    docs.update(candidates[1]!.docId, { plainText: '[[冰川观测]]' })
    syncDocumentLinks(db, candidates[1]!.docId)
    expect((await request).suggestedLinks.map(link => link.docId)).toEqual(candidates.slice(2).map(item => item.docId))
    expect(cloudAiStreamRequestSchema.safeParse({ messages: ai.messages }).success).toBe(true)
    docs.softDelete(source.id)
    await expect(service.organizeDocument({ docId: source.id })).rejects.toThrow('找不到')
  })
})

describe('local calendar review windows', () => {
  const dailyKey = '2026-03-10'
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date(2026, 2, 10, 18))
  })

  it('reads the requested diary, timestamps and task states from legacy and rich blocks', async () => {
    const diary = docs.create({ kind: 'daily', dailyKey, title: dailyKey, plainText: '- **09:25** 确定选题\n- [x] 搜集材料' })
    const doc = docs.create({ title: '组会', plainText: '定稿\n寄出' })
    const tasks = { type: 'taskList', content: ['定稿', '寄出'].map((text, i) => ({
      type: 'taskItem', attrs: { checked: i === 0 },
      content: [{ type: 'paragraph', content: [{ type: 'text', text }] }]
    })) }
    db.run("UPDATE blocks SET type='taskList', content_json=?, plain_text=? WHERE id=?",
      JSON.stringify(tasks), doc.plainText, doc.blocks[0]!.id)
    db.run('UPDATE blocks SET deleted_at=1 WHERE id=?', doc.blocks[1]!.id)
    docs.create({ kind: 'daily', dailyKey: '2026-03-09', plainText: '不属于今天' })
    docs.create({ kind: 'template', plainText: '不应传递' })
    docs.softDelete(docs.create({ title: '已删除' }).id)
    const { events, emit, finished } = observe()
    const { citations } = service.reviewStream({ period: 'today', requestId: uuidv7() }, emit)
    expect(citations.map(c => c.docId)).toEqual([diary.id, doc.id])
    expect(citations[0]?.snippet).toContain('09:25')
    expect(citations[0]?.snippet).toContain('- [x] 搜集材料')
    expect(citations[1]?.snippet).toContain('- [x] 定稿\n- [ ] 寄出')
    await finished
    expect(events.map(event => event.type)).toEqual(['citations', 'delta', 'delta', 'done'])
    expect(ai.messages[0]?.content).toContain('明日优先事项')
    expect(ai.messages.at(-1)?.content).toContain(dailyKey)
  })

  it('uses seven inclusive calendar dates, excludes the next midnight and includes recently edited notes', async () => {
    const make = (title: string, date: Date) => {
      vi.setSystemTime(date)
      return docs.create({ title, plainText: title + '的内容' })
    }
    const earlier = make('早期记录', new Date(2026, 2, 3, 23, 59, 59, 999))
    const revised = make('旧笔记', new Date(2026, 1, 1))
    const first = make('第一天', new Date(2026, 2, 4))
    const previous = docs.create({ kind: 'daily', dailyKey: '2026-03-04', title: '第一天日记' })
    const last = make('最后一天', new Date(2026, 2, 10, 23, 59, 59, 999))
    docs.update(revised.id, { plainText: '最新进展' })
    make('未来记录', new Date(2026, 2, 11))
    const { emit, finished } = observe()
    const { citations } = service.reviewStream({ period: 'week', dailyKey, requestId: uuidv7() }, emit)
    await finished
    const ids = citations.map(citation => citation.docId)
    expect(new Set(ids)).toEqual(new Set([first.id, previous.id, last.id, revised.id]))
    expect(ids).not.toContain(earlier.id)
    expect(ai.messages[0]?.content).toContain('下周行动建议')
    expect(ai.messages.at(-1)?.content).toContain('最新进展')
    expect(retriever.collectReview('today', dailyKey).map(c => c.docId).sort()).toEqual([last.id, revised.id].sort())
    expect(() => retriever.collectReview('today', '2026-02-30')).toThrow('日期无效')
  })

  it('breaks timestamp ties by word count and limits a busy week to ten live notes', () => {
    for (let i = 1; i <= 12; i++) docs.create({ title: String(i), plainText: '文'.repeat(i) })
    const hits = retriever.collectReview('week')
    expect(hits).toHaveLength(10)
    expect(hits[0]?.title).toBe('12')
    expect(hits.at(-1)?.title).toBe('3')
  })
})

// The integration track owns the shell. Exercise this entry directly in memory,
// so a missing stylesheet or broken renderer import cannot hide behind tree shaking.
describe('standalone assistant renderer', () => {
  const root = 'src/renderer/features/ai/assistant'
  it('bundles all public surfaces and their stylesheet without a preload or provider', async () => {
    const result = await build({ configFile: false, plugins: [react()], logLevel: 'silent',
      build: { write: false, minify: false, lib: { entry: root + '/index.ts', formats: ['es'], fileName: 'assistant' } } })
    const outputs = (Array.isArray(result) ? result : [result]).flatMap(bundle => 'output' in bundle ? bundle.output : [])
    const entry = outputs.find(item => item.type === 'chunk' && item.isEntry)
    expect(entry?.type === 'chunk' && entry.exports).toEqual(expect.arrayContaining([
      'VaultAssistantDrawer', 'VaultAssistantCommands', 'CitationRenderer', 'DailyReviewPanel', 'SmartOrganizeCard'
    ]))
    expect(outputs.some(item => item.fileName.endsWith('.css'))).toBe(true)
  }, 15_000)

  async function loadRenderer() {
    const server = await createServer({ configFile: false, appType: 'custom', plugins: [react()], logLevel: 'silent',
      server: { middlewareMode: true, hmr: false, ws: false, watch: null }, optimizeDeps: { noDiscovery: true } })
    try {
      const renderer = await server.ssrLoadModule('/' + root + '/CitationRenderer.tsx')
      const drawer = await server.ssrLoadModule('/' + root + '/VaultAssistantDrawer.tsx')
      return {
        render: renderer.CitationRenderer as ComponentType<{
          text: string; citations: VaultCitation[]; onOpenCitation: () => void
        }>,
        markdown: renderer.citationMarkdown as (text: string, sources: VaultCitation[]) => string,
        connect: drawer.connectVaultStream as (
          client: { onStreamEvent: (sink: VaultEventSink) => () => void; api: Pick<AiApi, 'abortStream'> },
          id: string, start: () => Promise<{ requestId: string; citations: VaultCitation[] }>,
          report: (answer: { status: string; text: string; citations: VaultCitation[] }) => void
        ) => () => boolean
      }
    } finally {
      await server.close()
    }
  }

  it('renders known sources only and preserves literal code, escaped text and incomplete tokens on save', async () => {
    const { render, markdown } = await loadRenderer()
    docs.create({ title: '云同步评审', plainText: '离线同步说明' })
    const citations = retriever.retrieve({ question: '云同步' })
    const text = '## 结论\n**进展**[1][1] [8] `[1]` [[1]] \\[1] <img src=x> [1'
    const html = renderToStaticMarkup(createElement(render, { text, citations, onOpenCitation: () => {} }))
    expect(html.match(/class="va-cite"/g)).toHaveLength(2)
    expect(html.match(/class="va-source"/g)).toHaveLength(1)
    expect(html).toContain('<strong>进展</strong>')
    expect(html).toContain('&lt;img src=x&gt;')
    const second = { ...citations[0]!, docId: uuidv7(), index: 2 }
    expect(markdown('[2]', [...citations, second])).toBe('[[' + second.docId + '|云同步评审]]')
    expect(markdown('[[1] [1](', citations)).toBe('[[1] [1](')
    expect(markdown(text, citations)).toEqual(
      '## 结论\n**进展**[[云同步评审]][[云同步评审]] [8] `[1]` [[1]] \\[1] <img src=x> [1')
  })

  it('subscribes before starting, ignores unrelated and late events, and cancels only a running request', async () => {
    const { connect } = await loadRenderer()
    const requestId = uuidv7()
    const unsubscribe = vi.fn()
    const abortStream = vi.fn(async (_id: string) => ({ ok: true as const }))
    let send: VaultEventSink = () => { throw new Error('missing subscription') }
    const client = { api: { abortStream }, onStreamEvent: (sink: VaultEventSink) => { send = sink; return unsubscribe } }
    const updates: string[] = []
    const stop = connect(client, requestId, async () => {
      send({ requestId: 'other', type: 'delta', delta: '其他请求' })
      send({ requestId, type: 'delta', delta: '草稿' })
      send({ requestId, type: 'done', fullText: '完成' })
      return { requestId, citations: [] }
    }, answer => updates.push(answer.status + answer.text))
    await Promise.resolve()
    expect(stop()).toBe(false)
    expect(updates).toEqual(['streaming', 'streaming草稿', 'done完成'])
    expect(unsubscribe).toHaveBeenCalledOnce()
    const cancel = connect(client, requestId, async () => ({ requestId, citations: [] }), answer => updates.push(answer.status))
    expect(cancel()).toBe(true)
    expect(cancel()).toBe(false)
    send({ requestId, type: 'done', fullText: '迟到' })
    await Promise.resolve()
    expect(updates.slice(3)).toEqual(['streaming', 'aborted'])
    expect(unsubscribe).toHaveBeenCalledTimes(2)
    expect(abortStream).toHaveBeenCalledExactlyOnceWith(requestId)
  })
})
