import { EventEmitter } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import type { RequestOptions } from 'node:https'
import { Readable } from 'node:stream'
import { join } from 'node:path'
import { convertToOpenAITool } from '@langchain/core/utils/function_calling'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { markdownToRich, ProposalExecutor } from '../../src/main/features/ai/agent/executor'
import { createVaultAgentTools, type VaultAgentToolBundle } from '../../src/main/features/ai/agent/tools'
import { fetchWebpage } from '../../src/main/features/ai/agent/tools/webFetchTool'
import { CanvasRepo } from '../../src/main/features/canvas/canvasRepo'
import { DatabaseRepo } from '../../src/main/features/database/databaseRepo'
import { submitQuickCapture } from '../../src/main/features/desktop/quickCaptureService'
import { saveRichContent } from '../../src/main/features/editor/richDocumentService'
import { getBacklinks, syncDocumentLinks } from '../../src/main/features/knowledge/linkRepo'
import { getSnapshot, listSnapshots } from '../../src/main/features/portability/snapshotService'
import { TasksService } from '../../src/main/features/tasks/tasksService'
import { VaultManager } from '../../src/main/vault/vaultManager'
import type { AgentProposalAction, AgentWriteProposal } from '../../src/shared/contracts/agent'
import { getNodesInsideFrame } from '../../src/shared/contracts/canvas'
import { extractPlainTextFromDoc, richBlockDocSchema } from '../../src/shared/contracts/editor'
import { extractLinksFromRichDoc } from '../../src/shared/contracts/knowledge'
import { richDocToMarkdown } from '../../src/shared/contracts/portability'
import { uuidv7 } from '../../src/shared/ids'
import { localDateKey } from '../../src/shared/text'

const connection = vi.hoisted(() =>
  vi.fn<(url: URL, options: RequestOptions, respond: (body: Readable) => void) => EventEmitter>())
vi.mock('node:https', async original => ({ ...await original<typeof import('node:https')>(), get: connection }))

let vault: VaultManager
let bundle: VaultAgentToolBundle
let executor: ProposalExecutor
let dbs: DatabaseRepo
let boards: CanvasRepo
let tasks: TasksService
let root: string
const resolveHost = async () => ['93.184.216.34']

beforeEach(() => {
  root = mkdtempSync(join(process.cwd(), 'node_modules', '.agent-tools-'))
  vault = new VaultManager(join(root, 'profile'), join(root, 'vault'))
  vault.initialize()
  bundle = createVaultAgentTools({ vault, resolveHost })
  executor = new ProposalExecutor({ vault })
  dbs = new DatabaseRepo(vault)
  boards = new CanvasRepo(vault)
  tasks = new TasksService(vault)
  return () => {
    vi.useRealTimers()
    vi.restoreAllMocks()
    vault.close()
    rmSync(root, { recursive: true, force: true })
  }
})

async function invoke(name: string, input: Record<string, unknown> = {}, tools = bundle) {
  const tool = [...tools.readTools, ...tools.writeTools].find(item => item.name === name)!
  const result: unknown = await tool.invoke(input)
  return z.string().parse(result)
}

async function read(name: string, input: Record<string, unknown> = {}) {
  const result = await invoke(name, input)
  const data: unknown = JSON.parse(result)
  expect(data).not.toHaveProperty('error')
  return z.record(z.string(), z.unknown()).parse(data)
}

async function propose(name: string, input: Record<string, unknown>) {
  expect(await invoke('propose_' + name, input)).toContain('等待用户审批')
}

function proposal(actions = bundle.drainProposals()): AgentWriteProposal {
  return { interruptId: uuidv7(), createdAt: Date.now(), summary: '归档项目', actions }
}

function execute(actions = bundle.drainProposals()) {
  return executor.executeProposal(proposal(actions), { approvedActionIds: actions.map(a => a.id) })
}

function rich(docId: string, markdown: string) {
  const content = markdownToRich(markdown)
  const doc = saveRichContent(vault, { docId, content, plainText: extractPlainTextFromDoc(content) })
  syncDocumentLinks(vault.db, docId)
  return doc
}

function original(id: string) {
  const { title, content, plainText, tags, parentId, rank, blocks, wordCount } = vault.documents.get(id)!
  return { title, content, plainText, parentId, rank, wordCount, tags: tags.map(t => t.id).sort(),
    blocks: blocks.map(({ id, type, plainText, content }) => ({ id, type, plainText, content })) }
}

function indexContains(id: string, phrase: string, expected: boolean) {
  for (const table of ['documents_fts_trigram', 'documents_fts_unicode']) {
    expect(!!vault.db.get(`SELECT 1 FROM ${table} WHERE doc_id=? AND ${table} MATCH ?`, id, phrase)).toBe(expected)
  }
}

describe('LangChain vault tools', () => {
  it('publishes 16 strict, model-serializable schemas and rejects extra arguments', async () => {
    expect(bundle.readTools).toHaveLength(9)
    expect(bundle.writeTools).toHaveLength(7)
    const tools = [...bundle.readTools, ...bundle.writeTools]
    expect(new Set(tools.map(t => t.name)).size).toBe(16)
    for (const tool of tools) {
      expect(convertToOpenAITool(tool).function.parameters).toMatchObject({ type: 'object', additionalProperties: false })
    }
    await expect(invoke('get_vault_overview', { sql: 'invalid' })).rejects.toThrow()
    await expect(invoke('propose_create_document', { title: '页', markdown: '', autoApplyEligible: true })).rejects.toThrow()
    expect(bundle.drainProposals()).toEqual([])
  })

  it('reads hierarchy, tags, filtered FTS, blocks, both link directions and tasks without writes', async () => {
    const folder = vault.documents.create({ kind: 'folder', title: '调研' })
    const target = vault.documents.create({ title: '索引目标' })
    const page = vault.documents.create({ title: '报告', parentId: folder.id, tagNames: ['实测'] })
    const doc = rich(page.id, '## 标题\n**UniqueProbe** [[索引目标]]\n- [ ] 待核对\n- [x] 已发布')
    const source = vault.documents.create({ title: '提纲', plainText: '参见 [[报告]] 第三章' })
    syncDocumentLinks(vault.db, source.id)
    const daily = vault.documents.create({ kind: 'daily', dailyKey: '2025-05-01', plainText: 'UniqueProbe' })
    const old = vault.documents.create({ plainText: 'UniqueProbe' })
    vault.db.run('UPDATE documents SET updated_at=1 WHERE id=?', old.id)
    const before = vault.db.get('SELECT total_changes()')
    const overview = await read('get_vault_overview')
    expect(overview.tree).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: page.id, parentId: folder.id, title: '报告' }),
      expect.objectContaining({ id: folder.id, kind: 'folder' })
    ]))
    expect(overview.tags).toContainEqual(expect.objectContaining({ name: '实测', count: 1 }))
    const search = await read('search_vault', { query: 'uniqueprobe', tag: '实测', folderId: folder.id,
      entityTypes: ['doc'], limit: 2, days: 1 })
    expect(search.results).toMatchObject([{ docId: doc.id, entityType: 'doc', blockId: doc.blocks[1]!.id, citation: 1 }])
    expect((await read('search_vault', { query: 'UniqueProbe', entityTypes: ['daily'] })).results)
      .toMatchObject([{ docId: daily.id, citation: 2 }])
    expect((await read('search_vault', { query: 'UniqueProbe', days: 1 })).results).toHaveLength(2)
    expect((await read('search_vault', { query: 'UniqueProbe', tag: '查无此标签' })).results).toEqual([])
    const first = await read('read_document', { docId: doc.id, maxChars: 75 })
    const second = await read('read_document', { docId: doc.id, offsetChars: first.nextOffset })
    expect(first).toMatchObject({ title: '报告', tags: ['实测'], path: '调研 / 报告', hasMore: true, nextOffset: 75, citation: 1 })
    expect(second.hasMore).toBe(false)
    const full = await read('read_document', { docId: doc.id })
    expect(String(first.markdown) + String(second.markdown)).toBe(full.markdown)
    expect(full.markdown).toContain('[block:' + doc.blocks[1]!.id + ']\n**UniqueProbe** [[索引目标]]')
    expect(await read('get_links', { docId: doc.id })).toMatchObject({
      backlinks: [{ sourceDocId: source.id, snippet: expect.stringContaining('第三章') }],
      outgoing: [{ targetDocId: target.id, snippet: expect.stringContaining('UniqueProbe') }]
    })
    expect(await read('list_tasks', { docId: doc.id, status: 'done', query: '发布' })).toMatchObject({
      tasks: [{ docId: doc.id, docTitle: '报告', status: 'done', blockId: doc.blocks[2]!.id, text: '已发布' }]
    })
    expect(await read('list_tasks', { docId: doc.id })).toMatchObject({ tasks: [{ status: 'open', text: '待核对' }] })
    expect(bundle.collectCitations()).toMatchObject([{ index: 1, docId: doc.id }, { index: 2, docId: daily.id }])
    expect(vault.db.get('SELECT total_changes()')).toEqual(before)
    bundle.resetTurn()
    expect(bundle.collectCitations()).toEqual([])
  })

  it('finds database row titles, property text, choices and canvas node text', async () => {
    const db = dbs.create({ title: '观测记录' }).database
    const note = dbs.addProperty(db.id, { type: 'text', name: '地点' })
    const field = dbs.addProperty(db.id, { type: 'select', name: '状态', config: {
      options: [{ id: 'ready', label: '可用', color: 'green' }]
    } })
    const record = dbs.createRow(db.id, { title: '望远镜', values: { [note.id]: '星桥路', [field.id]: '可用' } })
    dbs.createRow(db.id, { title: '相机' })
    const board = boards.create({ title: '观测流程' }).canvas
    const node = { id: uuidv7(), kind: 'sticky' as const, refDocId: null, refBlockId: null, updatedAt: Date.now(),
      canvasId: board.id, data: { text: '星桥路入口' }, x: 0, y: 0, width: 100, height: 100, zIndex: 0 }
    boards.saveGraph({ canvasId: board.id, nodes: [node], edges: [] })
    const overview = await read('get_vault_overview')
    expect(overview.databases).toContainEqual({ id: db.id, title: db.title, rowCount: 2 })
    expect(overview.canvases).toContainEqual({ id: board.id, title: board.title, nodeCount: 1 })
    expect((await read('search_vault', { query: '星桥路' })).results).toEqual(expect.arrayContaining([
      expect.objectContaining({ entityType: 'database', databaseId: db.id }),
      expect.objectContaining({ entityType: 'canvas', canvasId: board.id })
    ]))
    expect((await read('search_vault', { query: '望远镜', entityTypes: ['database'] })).results)
      .toMatchObject([{ databaseId: db.id }])
    vault.db.run('UPDATE databases SET updated_at=1 WHERE id=?', db.id)
    expect((await read('search_vault', { query: '可用', entityTypes: ['database'], days: 1 })).results)
      .toContainEqual(expect.objectContaining({ databaseId: db.id, snippet: '可用' }))
    expect((await read('search_vault', { query: '星桥路', entityTypes: ['canvas'], days: 1 })).results)
      .toMatchObject([{ canvasId: board.id }])
    expect(await read('query_database', { databaseId: db.id, query: '可用' })).toMatchObject({
      rowCount: 2, properties: [{ type: 'title' }, { name: '地点', type: 'text' },
        { name: '状态', options: [{ id: 'ready', label: '可用' }] }],
      rows: [{ rowId: record.id, title: '望远镜', values: { 地点: '星桥路', 状态: '可用' } }]
    })
    expect(await read('read_canvas', { canvasId: board.id })).toMatchObject({
      title: board.title, nodes: [{ id: node.id, text: node.data.text }], edges: []
    })
    expect(bundle.collectCitations()).toEqual([])
  })

  it('reads recent diaries by local calendar date and extracts both quick-capture destinations', async () => {
    const previous = submitQuickCapture(vault, { target: 'inbox', content: '上个月的旧速记' })
    vault.db.run('UPDATE blocks SET created_at=1,updated_at=1 WHERE doc_id=?', previous.docId)
    const today = submitQuickCapture(vault, { target: 'daily', content: '今天看见彩虹' })
    const inbox = submitQuickCapture(vault, { target: 'inbox', content: '记录想法' })
    const old = vault.documents.create({ kind: 'daily', dailyKey: '2001-01-01', plainText: '远古日记' })
    const result = await read('list_recent_activity', { days: 1 })
    expect(result.daily).toMatchObject([{ docId: today.docId, dailyKey: localDateKey() }])
    expect(result.quickCaptures).toHaveLength(2)
    expect(result.quickCaptures).toEqual(expect.arrayContaining([
      expect.objectContaining({ docId: today.docId, text: '今天看见彩虹' }),
      expect.objectContaining({ docId: inbox.docId, text: '记录想法' })
    ]))
    expect(result.active).toContainEqual(expect.objectContaining({ docId: inbox.docId }))
    expect(bundle.collectCitations().map(c => c.docId)).not.toContain(old.id)
    bundle.resetTurn()
    expect((await read('list_recent_activity', { includeDaily: false })).daily).toEqual([])
    expect(bundle.collectCitations().map(c => c.docId)).not.toContain(today.docId)
  })

  it('bounds the tree and returns valid, resumable JSON for long Markdown', async () => {
    vault.db.transaction(() => {
      for (let i = 0; i < 205; i++) vault.documents.create({ title: '页' + i })
    })
    const doc = vault.documents.create({ plainText: '中'.repeat(9001) })
    const tree = await read('get_vault_overview')
    expect(tree.totalNodes).toBeGreaterThan(205)
    expect(tree.tree).toHaveLength(200)
    const first = await read('read_document', { docId: doc.id })
    expect(first.markdown).toHaveLength(8000)
    expect(first.nextOffset).toBe(8000)
    expect((await read('read_document', { docId: doc.id, offsetChars: 8000 })).hasMore).toBe(false)
  })
})

describe('public web reader', () => {
  const url = 'https://reader.example/test'
  it('blocks non-HTTP, credentials, private, local, encoded and mixed DNS answers before transport', async () => {
    const fetchImpl = vi.fn<typeof fetch>()
    const hosts = ['localhost', 'LOCALHOST.', 'mail.localhost', 'printer.local', 'secrets.internal.', '0.0.0.0',
      '127.0.0.1', '127.22.33.44', '127.1', '2130706433', '0x7f000001', '0177.0.0.1', '10.99.22.1',
      '169.254.169.254', '172.16.0.1', '172.31.255.254', '192.168.0.9', '100.64.0.1', '224.0.0.1',
      '[::]', '[::1]', '[::ffff:127.0.0.1]', '[::ffff:c0a8:101]', '[fc00::1]', '[fdab::1]', '[fe80::1]', '[febf::1]']
    for (const blocked of ['file:///tmp/file', 'ftp://example.com', 'https://a:b@reader.example',
      ...hosts.map(host => 'http://' + host + '/page')]) {
      await expect(fetchWebpage({ url: blocked }, { fetchImpl, resolveHost })).rejects.toThrow(/禁止|仅允许/)
    }
    const mixed = createVaultAgentTools({ vault, fetchImpl, resolveHost: async () => [
      { address: '93.184.216.34', family: 4 }, { address: 'fe80::dead', family: 6 }
    ] })
    await expect(invoke('fetch_webpage', { url }, mixed)).rejects.toThrow(/私网/)
    expect(fetchImpl).not.toHaveBeenCalled()
  })

  it('pins native TLS requests to validated addresses without a second DNS resolution', async () => {
    const dns = vi.fn(async () => ['93.184.216.34', '2606:4700:4700::1111'])
    connection.mockImplementationOnce((target, options, respond) => {
      expect(target.href).toBe(url)
      expect(options.agent).toBe(false)
      expect(options.lookup).toBeTypeOf('function')
      options.lookup!(target.hostname, { all: true }, (error, addresses) => {
        expect(error).toBeNull()
        expect(addresses).toEqual([{ address: '93.184.216.34', family: 4 }, { address: '2606:4700:4700::1111', family: 6 }])
      })
      options.lookup!(target.hostname, {}, (error, address, family) => {
        expect(error).toBeNull()
        expect([address, family]).toEqual(['93.184.216.34', 4])
      })
      const bytes = Buffer.from('文本分块🌈')
      respond(Object.assign(Readable.from([bytes.subarray(0, 1), bytes.subarray(1)]), {
        statusCode: 200, headers: { 'content-type': 'text/plain' }
      }))
      return new EventEmitter()
    })
    expect(await fetchWebpage({ url }, { resolveHost: dns })).toBe('文本分块🌈')
    expect(connection).toHaveBeenCalledTimes(1)
    expect(dns).toHaveBeenCalledExactlyOnceWith('reader.example')
  })

  it('checks every redirect, including a second DNS result for the same host', async () => {
    const redirect = (location: string) => new Response(null, { status: 302, headers: { location } })
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValueOnce(redirect('http://10.0.0.1/'))
      .mockResolvedValueOnce(redirect('/next'))
    await expect(fetchWebpage({ url }, { fetchImpl, resolveHost })).rejects.toThrow(/私网/)
    const rebind = vi.fn(resolveHost).mockResolvedValueOnce(['8.8.8.8']).mockResolvedValueOnce(['127.0.0.1'])
    await expect(fetchWebpage({ url }, { fetchImpl, resolveHost: rebind })).rejects.toThrow(/私网/)
    expect(rebind).toHaveBeenCalledTimes(2)
    expect(fetchImpl).toHaveBeenCalledTimes(2)
    expect(fetchImpl.mock.calls[0]![1]).toMatchObject({ redirect: 'manual', credentials: 'omit' })
  })

  it('extracts readable Markdown including links, tables and code, stripping navigation and active content', async () => {
    const html = `<html><head><title>小站</title><style>隐藏样式</style></head><body>
      <nav>隐藏导航<nav>内层</nav></nav><script>隐藏脚本</script><aside>隐藏广告</aside>
      <main><h1>正文</h1><p>甲 &amp; 乙 <a href="/notes?q=1&amp;x=2">阅读</a></p>
      <ul><li>列表项</li></ul><ol><li>第一步</li><li>第二步</li></ol>
      <pre><code>if (x &lt; 1) {
  x++
}</code></pre><table><tr><th>日期</th><th>进度</th></tr><tr><td>今天</td><td>完成</td></tr></table>
      <p><a href="javascript:alert(1)">安全文字</a>&#x1f308;</p></main><footer>隐藏页脚</footer></body></html>`
    const fetchImpl = vi.fn<typeof fetch>(async () => new Response(html, { headers: { 'Content-Type': 'text/html; charset=UTF-8' } }))
    const web = createVaultAgentTools({ vault, fetchImpl, resolveHost })
    const content = await invoke('fetch_webpage', { url }, web)
    for (const part of ['# 正文', '甲 & 乙 [阅读](https://reader.example/notes?q=1&x=2)', '- 列表项',
      '1. 第一步\n2. 第二步', '```\nif (x < 1) {\n  x++\n}\n```', '| 日期 | 进度 |\n| --- | --- |\n| 今天 | 完成 |', '安全文字🌈']) {
      expect(content).toContain(part)
    }
    expect(content).not.toMatch(/隐藏|内层|<script|javascript:/)
    expect(await invoke('fetch_webpage', { url, maxChars: 12 }, web)).toBe(content.slice(0, 12))
    expect(web.collectCitations()).toEqual([])
  })

  it('enforces MIME, status, declared size and streaming size even without Content-Length', async () => {
    const get = (response: Response) => fetchWebpage({ url }, { resolveHost, fetchImpl: async () => response })
    for (const type of ['text/markdown', 'text/plain', 'application/json']) {
      expect(await get(new Response('x'.repeat(9000), { headers: { 'content-type': type } }))).toHaveLength(8000)
    }
    await expect(get(new Response('bad', { status: 503 }))).rejects.toThrow('503')
    await expect(get(new Response('bad', { headers: { 'content-type': 'text/html-fake' } }))).rejects.toThrow('类型')
    await expect(get(new Response('bad', { headers: { 'content-length': '2097153' } }))).rejects.toThrow('2 MB')
    await expect(get(new Response('测'.repeat(710_000)))).rejects.toThrow('2 MB')
  })

  it('releases the response when the agent aborts while reading a stalled body', async () => {
    const cancel = vi.fn()
    const started = Promise.withResolvers<void>()
    // No eager pull during construction. Abort only once download owns the reader.
    const response = new Response(new ReadableStream<Uint8Array>({ pull() { started.resolve() }, cancel }, { highWaterMark: 0 }),
      { headers: { 'content-type': 'text/markdown' } })
    const controller = new AbortController()
    const request = fetchWebpage({ url }, { resolveHost, fetchImpl: async () => response }, controller.signal)
    await started.promise
    expect(response.body?.locked).toBe(true)
    controller.abort(new Error('用户已取消'))
    await expect(request).rejects.toThrow('用户已取消')
    await vi.waitFor(() => expect(cancel).toHaveBeenCalledTimes(1))
    expect(response.body?.locked).toBe(false)
  })

  it('bounds the whole operation, including a stalled DNS lookup', async () => {
    vi.useFakeTimers()
    const pending = fetchWebpage({ url }, { resolveHost: () => new Promise(() => {}) })
    const result = expect(pending).rejects.toThrow('超时')
    await vi.advanceTimersByTimeAsync(12_000)
    await result
  })
})

describe('proposal validation and Markdown', () => {
  it('rejects hallucinated, cross-entity and trashed targets for all seven action kinds without a single write', async () => {
    const doc = vault.documents.create({ title: '来源', plainText: '- [ ] 标记' })
    const child = vault.documents.create({ parentId: doc.id, title: '子页' })
    const missing = uuidv7()
    const deleted = vault.documents.create({ title: '旧资料' })
    vault.documents.softDelete(deleted.id)
    const db = dbs.create({ title: '工单' }).database
    const other = dbs.create({ title: '其他' }).database
    const wrongRow = dbs.createRow(other.id, { title: '别处记录' })
    const goneBoard = boards.create({ title: '过期' }).canvas
    boards.delete(goneBoard.id)
    const invalid: [string, Record<string, unknown>][] = [
      ['create_document', { title: '文档', parentId: missing, markdown: '' }],
      ['create_document', { title: '文档', parentId: deleted.id, markdown: '' }],
      ['edit_document', { docId: missing, editMode: 'replace_full', markdown: '假文档' }],
      ['edit_document', { docId: doc.id, editMode: 'replace_block', targetBlockId: child.blocks[0]!.id, markdown: '假块' }],
      ['organize_doc', { docId: doc.id, moveToParentId: child.id }],
      ['organize_doc', { docId: doc.id, moveToParentId: deleted.id }],
      ['organize_doc', { docId: doc.id, addLinks: [{ targetDocId: deleted.id }] }],
      ['cleanup_inbox', { sourceDocId: doc.id, groups: [{ targetDocId: missing, items: ['条目'] }] }],
      ['cleanup_inbox', { sourceDocId: doc.id, groups: [{ targetTitle: '档案', parentId: missing, items: ['条目'] }] }],
      ['manage_tasks', { operations: [{ op: 'add', docId: deleted.id, text: '幽灵任务' }] }],
      ['manage_tasks', { operations: [{ op: 'toggle', docId: doc.id, blockId: missing, text: '标记' }] }],
      ['manage_tasks', { operations: [{ op: 'defer_to_today', docId: child.id, blockId: doc.blocks[0]!.id, text: '标记' }] }],
      ['database_action', { operation: 'upsert_rows', databaseId: missing, rows: [{ title: '新纪录' }] }],
      ['database_action', { operation: 'upsert_rows', databaseId: db.id, rows: [{ rowId: wrongRow.id, title: '越权' }] }],
      ['database_action', { operation: 'embed_in_doc', databaseId: db.id, embedDocId: deleted.id }],
      ['database_action', { operation: 'create_database', databaseTitle: '日程', properties: [{ type: 'date', name: '日期' }],
        rows: [{ title: '错误日期', values: { 日期: '2026-02-29' } }] }],
      ['canvas_nodes', { canvasId: goneBoard.id, nodes: [{ type: 'text', key: 'a', text: 'x' }] }],
      ['canvas_nodes', { canvasTitle: '板', nodes: [{ type: 'doc_card', key: 'a', docId: missing }] }],
      ['canvas_nodes', { canvasTitle: '板', nodes: [{ type: 'note', key: 'a' }], edges: [{ fromKey: 'a', toKey: 'b' }] }]
    ]
    const before = vault.db.get('SELECT total_changes()')
    for (const [kind, input] of invalid) {
      expect(await invoke('propose_' + kind, input), kind).toContain('未生成提案')
    }
    expect(bundle.drainProposals()).toEqual([])
    await propose('create_document', { title: '尚未执行', markdown: '# 标题' })
    bundle.resetTurn()
    expect(bundle.drainProposals()).toEqual([])
    expect(vault.db.get('SELECT total_changes()')).toEqual(before)
  })

  it('creates TipTap blocks, inline marks, nested lists and real wiki atoms outside code', () => {
    const doc = richBlockDocSchema.parse(markdownToRich([
      '# 章', '## 节', '### 子节', '**粗体** *斜体* _斜体二_ `[[示例]]` [链接](https://example.com) [[页面|别名]]',
      '- 项', '  - 嵌套', '3. 序号', '- [ ] 开始', '- [x] 结束', '> 引用', '```ts', 'const label = "[[字面量]]"', '```', '---'
    ].join('\n')))
    const nodes = doc.content!
    expect(nodes.map(n => n.type)).toEqual(['heading', 'heading', 'heading', 'paragraph', 'bulletList', 'orderedList',
      'taskList', 'blockquote', 'codeBlock', 'horizontalRule'])
    expect(nodes.slice(0, 3).map(n => n.attrs?.level)).toEqual([1, 2, 3])
    expect(nodes[3]!.content?.flatMap(n => n.marks?.map(m => m.type) ?? []))
      .toEqual(['bold', 'italic', 'italic', 'code', 'link'])
    expect(nodes[4]!.content?.[0]?.content?.[1]?.type).toBe('bulletList')
    expect(nodes[5]!.attrs?.start).toBe(3)
    expect(nodes[6]!.content?.map(n => n.attrs?.checked)).toEqual([false, true])
    expect(nodes[8]!.attrs?.language).toBe('ts')
    expect(extractLinksFromRichDoc(doc)).toMatchObject([{ kind: 'wikilink', targetTitle: '页面', alias: '别名' }])
  })

  it('preserves code, escaped wiki syntax, embedded blocks and paragraph identities outside the edit', async () => {
    const parsed = markdownToRich('`___`\n___\n\\[[并非引用]]\n```\n[[代码]]\n```')
    expect(parsed.content?.map(n => n.type)).toEqual(['paragraph', 'horizontalRule', 'paragraph', 'codeBlock'])
    expect(extractLinksFromRichDoc(parsed)).toEqual([])
    const docId = vault.documents.create({ title: '复杂文档' }).id
    const detail = dbs.get(dbs.list()[0]!.id)!
    const embedded = { type: 'embeddedDatabase', attrs: {
      blockId: uuidv7(), title: detail.database.title, databaseId: detail.database.id, viewId: detail.views[0]!.id
    } }
    const target = markdownToRich('替换我').content![0]!
    const content = { type: 'doc' as const, content: [embedded, target, ...parsed.content!] }
    saveRichContent(vault, { docId, content, plainText: extractPlainTextFromDoc(content) })
    await propose('edit_document', { docId, editMode: 'replace_block', targetBlockId: target.attrs?.blockId, markdown: '更改' })
    const result = await execute()
    expect(result.failed).toEqual([])
    const saved = vault.documents.get(docId)!.content.content
    expect(saved[0]).toEqual(embedded)
    expect(saved[1]!.attrs?.blockId).toBe(target.attrs?.blockId)
    expect(saved.slice(2)).toEqual(parsed.content)
    await executor.rollback(result.executionId)
    expect(vault.documents.get(docId)?.content).toEqual(content)
  })

  it('previews exact block and section changes without flattening neighboring rich nodes after serialization', async () => {
    const page = rich(vault.documents.create({ title: '分节' }).id, '## 一\n**保留**\n### 子节\n原文\n## 二\n下一章')
    const docId = page.id
    const targetBlockId = page.blocks[3]!.id
    const before = richDocToMarkdown(page.content, page.plainText)
    await propose('edit_document', { docId, targetBlockId, editMode: 'replace_block', markdown: '改写', summary: '指定块' })
    await propose('edit_document', { docId, editMode: 'append_section', sectionHeading: '一', markdown: '补充' })
    await propose('edit_document', { docId, editMode: 'replace_full', markdown: '全文' })
    const actions = bundle.drainProposals()
    expect(actions).toMatchObject([
      { beforeMarkdown: before, afterMarkdown: before.replace('原文', '改写'), autoApplyEligible: false },
      { beforeMarkdown: before, afterMarkdown: before.replace('## 二', '补充\n\n## 二') },
      { beforeMarkdown: before, afterMarkdown: '全文' }
    ])
    const section = await execute([structuredClone(actions[1]!)])
    expect(section.failed).toEqual([])
    const saved = vault.documents.get(docId)!
    expect(richDocToMarkdown(saved.content, saved.plainText)).toBe(before.replace('## 二', '补充\n\n## 二'))
    expect(saved.content.content.slice(0, 4)).toEqual(page.content.content.slice(0, 4))
    expect(saved.content.content.slice(-2)).toEqual(page.content.content.slice(-2))
    await executor.rollback(section.executionId)
    expect(vault.documents.get(docId)!.content).toEqual(page.content)
    const replaced = await execute([actions[2]!])
    expect(replaced.failed).toEqual([])
    expect(vault.documents.get(docId)?.plainText).toBe('全文')
    await executor.rollback(replaced.executionId)
    expect(vault.documents.get(docId)!.content).toEqual(page.content)
  })
})

describe('approved execution and atomic rollback', () => {
  it('applies all seven actions, snapshots before mutation, refreshes links and both FTS indexes, then undoes after reopening', async () => {
    const docs = vault.documents
    const folder = docs.create({ kind: 'folder', title: '项目' })
    const page = docs.create({ title: '周记', plainText: '开头\nPreviousNeedle\n结尾', tagNames: ['旧标签'] })
    const target = docs.create({ title: '参考笔记' })
    const related = docs.create({ title: '术语表' })
    const taskPage = docs.create({ title: '任务清单', plainText: '- [ ] 第一项\n- [ ] 第二项\n- [ ] 延续项' })
    const today = docs.create({ kind: 'daily' })
    const source = docs.create({ title: '收集箱', plainText: '- 原始记录' })
    const archive = rich(docs.create({ title: '档案' }).id, '## 资料\n**原始格式**')
    const embed = docs.create({ title: '进度板', plainText: '表格如下' })
    const protectedIds = [page.id, taskPage.id, today.id, source.id, archive.id, embed.id]
    const originals = protectedIds.map(original)
    const before = vault.db.get('SELECT total_changes()')
    await propose('create_document', { title: '阶段总结', parentId: folder.id, icon: 'book', tags: ['阶段'],
      markdown: '# 结论\nCreatedNeedle [[参考笔记]]' })
    await propose('edit_document', { docId: page.id, editMode: 'replace_block', targetBlockId: page.blocks[1]!.id,
      markdown: 'NewSearchNeedle [[参考笔记]]', summary: '更新周记' })
    await propose('organize_doc', { docId: page.id, moveToParentId: folder.id, addTags: ['新标签'], removeTags: ['旧标签'],
      addLinks: [{ targetDocId: related.id, targetTitle: '模型误记的标题', reason: '参阅定义' }] })
    await propose('cleanup_inbox', { sourceDocId: source.id, markSourceProcessed: true, groups: [
      { targetDocId: archive.id, items: ['归档内容'], extractedTasks: ['联系同事'] },
      { targetDocId: null, targetTitle: '专题', parentId: folder.id, items: ['新专题内容'] }
    ] })
    const blockId = taskPage.blocks[0]!.id
    await propose('manage_tasks', { operations: [
      { op: 'toggle', docId: taskPage.id, blockId, text: '第二项', checked: true },
      { op: 'defer_to_today', docId: taskPage.id, blockId, text: '延续项' },
      { op: 'add', docId: taskPage.id, text: '新任务' }
    ] })
    await propose('database_action', { operation: 'create_database', databaseTitle: '发布清单',
      parentId: folder.id, embedDocId: embed.id, properties: [
        { name: '负责人', type: 'text' }, { name: '评分', type: 'number' }, { name: '状态', type: 'select' },
        { name: '方向', type: 'multi_select' }, { name: '日期', type: 'date' }, { name: '验收', type: 'checkbox' },
        { name: '链接', type: 'url' }
      ], rows: [{ title: '交付', values: { 负责人: '同事甲', 评分: 9, 状态: '完成', 方向: ['调研', '制作'],
        日期: '2026-12-01', 验收: true, 链接: 'https://example.org/' } }] })
    await propose('canvas_nodes', { canvasTitle: '架构白板', parentId: folder.id,
      frames: [{ key: 'group', title: '文献', color: 'sky' }],
      nodes: [{ key: 'a', type: 'note', frameKey: 'group', text: '便签' },
        { key: 'b', type: 'doc_card', frameKey: 'group', docId: page.id },
        { key: 'c', type: 'text', text: '结论' }],
      edges: [{ fromKey: 'a', toKey: 'b', label: '引文' }, { fromKey: 'b', toKey: 'c' }] })
    const actions = bundle.drainProposals()
    expect(bundle.drainProposals()).toEqual([])
    expect(actions.map(a => a.autoApplyEligible)).toEqual([true, false, true, false, false, false, false])
    expect(actions[0]).toMatchObject({ parentTitle: folder.title })
    expect(actions[1]).toMatchObject({ docTitle: page.title, beforeMarkdown: page.plainText,
      afterMarkdown: '开头\nNewSearchNeedle [[参考笔记]]\n结尾' })
    expect(actions[2]).toMatchObject({ moveToParentTitle: folder.title, addLinks: [{ targetTitle: related.title }] })
    expect(vault.db.get('SELECT total_changes()')).toEqual(before)

    const result = await execute(actions)
    expect(result.failed).toEqual([])
    expect(result.appliedCount).toBe(7)
    expect(result.rejectedActionIds).toEqual([])
    const handle = result.rollback!
    expect(handle.snapshotIds.map(item => item.docId).sort()).toEqual([...protectedIds].sort())
    for (const { docId, snapshotId } of handle.snapshotIds) {
      const prior = originals[protectedIds.indexOf(docId)]!
      expect(getSnapshot(vault, snapshotId)).toMatchObject({ docId, reason: 'manual', title: 'Agent 变更前自动快照',
        documentTitle: prior.title, content: prior.content, plainText: prior.plainText })
    }
    expect(handle.createdDocIds).toHaveLength(3)
    const [createdId, topicId, rowDocId] = handle.createdDocIds
    expect(result.touchedDocIds.sort()).toEqual([...protectedIds, ...handle.createdDocIds].sort())
    expect(docs.get(createdId!)).toMatchObject({ title: '阶段总结', icon: 'book', parentId: folder.id, tags: [{ name: '阶段' }] })
    expect(docs.get(topicId!)).toMatchObject({ title: '专题', parentId: folder.id, plainText: '新专题内容' })
    expect(docs.get(page.id)).toMatchObject({ parentId: folder.id, tags: [{ name: '新标签' }] })
    expect(docs.get(page.id)?.blocks.slice(0, 3).map(b => b.id)).toEqual(page.blocks.map(b => b.id))
    indexContains(page.id, 'NewSearchNeedle', true)
    indexContains(page.id, 'PreviousNeedle', false)
    indexContains(createdId!, 'CreatedNeedle', true)
    expect(getBacklinks(vault.db, target.id).backlinks.map(b => b.sourceDocId).sort()).toEqual([createdId, page.id].sort())
    expect(getBacklinks(vault.db, related.id).backlinks[0]?.sourceDocId).toBe(page.id)
    expect(docs.get(source.id)?.plainText).toContain('已整理')
    expect(docs.get(archive.id)?.plainText).toContain('归档内容')
    expect(tasks.list().items).toEqual(expect.arrayContaining([
      expect.objectContaining({ docId: taskPage.id, text: '第一项', checked: false }),
      expect.objectContaining({ docId: taskPage.id, text: '第二项', checked: true }),
      expect.objectContaining({ docId: taskPage.id, text: '新任务', checked: false }),
      expect.objectContaining({ docId: today.id, text: '延续项', checked: false }),
      expect.objectContaining({ docId: archive.id, text: '联系同事', checked: false })
    ]))
    const databaseId = handle.createdDatabaseIds[0]!
    expect(result.touchedDatabaseIds).toEqual([databaseId])
    expect(await read('query_database', { databaseId })).toMatchObject({
      rows: [{ docId: rowDocId, title: '交付', values: { 评分: 9, 状态: '完成', 方向: ['调研', '制作'], 验收: true } }]
    })
    expect(docs.get(embed.id)?.content.content.at(-1)).toMatchObject({
      type: 'embeddedDatabase', attrs: { databaseId, viewId: dbs.get(databaseId)!.views[0]!.id, title: '发布清单' }
    })
    const canvasId = handle.createdCanvasIds[0]!
    expect(result.touchedCanvasIds).toEqual([canvasId])
    const graph = boards.get(canvasId)!
    const [frame, a, b, c] = graph.nodes
    expect(getNodesInsideFrame(frame!, graph.nodes)).toEqual([a, b])
    expect(a!.x + a!.width).toBeLessThan(b!.x)
    expect(b).toMatchObject({ kind: 'document_card', refDocId: page.id })
    expect(c!.y).toBeGreaterThan(frame!.y + frame!.height)
    expect(await read('read_canvas', { canvasId })).toMatchObject({
      frames: [{ title: '文献', nodeIds: [a!.id, b!.id] }], edges: [{ sourceNodeId: a!.id, targetNodeId: b!.id, label: '引文' },
        { sourceNodeId: b!.id, targetNodeId: c!.id }]
    })

    vault.close()
    vault.initialize()
    const reopened = new ProposalExecutor({ vault })
    const undo = await reopened.rollback(result.executionId)
    expect(undo.ok).toBe(true)
    expect(undo.restoredDocIds.sort()).toEqual([...protectedIds].sort())
    expect(undo.removedIds.sort()).toEqual([...handle.createdDocIds, databaseId, canvasId].sort())
    expect(protectedIds.map(original)).toEqual(originals)
    indexContains(page.id, 'PreviousNeedle', true)
    indexContains(page.id, 'NewSearchNeedle', false)
    indexContains(createdId!, 'CreatedNeedle', false)
    for (const id of handle.createdDocIds) expect(vault.documents.get(id)?.deletedAt).toBeTypeOf('number')
    for (const table of ['database_rows', 'database_properties', 'database_views']) {
      expect(vault.db.get(`SELECT 1 FROM ${table} WHERE database_id=? AND deleted_at IS NULL`, databaseId)).toBeUndefined()
    }
    for (const table of ['canvas_nodes', 'canvas_edges']) {
      expect(vault.db.get(`SELECT 1 FROM ${table} WHERE canvas_id=? AND deleted_at IS NULL`, canvasId)).toBeUndefined()
    }
    expect(dbs.get(databaseId)).toBeNull()
    expect(boards.get(canvasId)).toBeNull()
    expect(vault.documents.listTags(true).map(t => t.name)).not.toContain('新标签')
    expect(getBacklinks(vault.db, target.id).backlinks).toEqual([])
    expect(getBacklinks(vault.db, related.id).backlinks).toEqual([])
    expect(vault.db.all('PRAGMA foreign_key_check')).toEqual([])
    await expect(reopened.rollback(result.executionId)).rejects.toThrow('已回滚')
  })

  it('isolates failed actions, honors partial approval and invokes approved MCP operations outside the transaction', async () => {
    const doc = vault.documents.create({ title: '备忘', plainText: '初稿' })
    await propose('edit_document', { docId: doc.id, editMode: 'replace_full', markdown: '替换' })
    await propose('create_document', { title: '同意的操作', markdown: '批准' })
    await propose('create_document', { title: '未批准的操作', markdown: '拒绝' })
    vault.documents.update(doc.id, { plainText: '人工修改' })
    const mcp: AgentProposalAction = { id: uuidv7(), kind: 'mcp_tool_call', serverId: 'server', serverName: '工具',
      toolName: 'publish', args: { approved: true }, description: '经审批', autoApplyEligible: false }
    const denied = { ...mcp, id: uuidv7() }
    const actions = [...bundle.drainProposals(), mcp, denied]
    const invokeMcp = vi.fn(async () => 'ok')
    const result = await executor.executeProposal(proposal(actions), {
      approvedActionIds: [actions[0]!.id, actions[1]!.id, mcp.id, mcp.id, 'unknown']
    }, invokeMcp)
    expect(invokeMcp).toHaveBeenCalledExactlyOnceWith('server', 'publish', mcp.args)
    expect(result).toMatchObject({ approvedActionIds: [actions[0]!.id, actions[1]!.id, mcp.id],
      rejectedActionIds: [actions[2]!.id, denied.id], appliedCount: 2, failed: [{ actionId: actions[0]!.id }] })
    expect(result.rollback?.snapshotIds).toEqual([])
    expect(listSnapshots(vault, doc.id)).toEqual([])
    expect(vault.documents.get(doc.id)?.plainText).toBe('人工修改')
    expect(vault.documents.listTree().map(d => d.title)).not.toContain('未批准的操作')
    const mcpOnly = await execute([mcp])
    expect(mcpOnly).toMatchObject({ appliedCount: 0, rollback: null, failed: [{ actionId: mcp.id }] })
    await executor.rollback(result.executionId)
    expect(vault.documents.listTree().map(d => d.title)).not.toContain('同意的操作')
  })
})

describe('existing data, conflicts and failure recovery', () => {
  it('reverses upserts, standalone embedding and layout additions while retaining existing rows and graph', async () => {
    const oldDb = dbs.create({ title: '交付表' }).database
    const databaseId = oldDb.id
    const score = dbs.addProperty(databaseId, { name: '分值', type: 'number' })
    const note = dbs.addProperty(databaseId, { name: '补充', type: 'text' })
    const row = dbs.createRow(databaseId, { title: '已有记录', values: { [score.id]: 3, [note.id]: '未修改' },
      plainText: '保留记录正文' })
    const embed = rich(vault.documents.create({ title: '嵌入目标' }).id, '## 计划\n**高亮**')
    const previous = original(embed.id)
    const graph = boards.get(boards.list()[0]!.id)!
    const canvasId = graph.canvas.id
    await propose('database_action', { operation: 'upsert_rows', databaseId,
      rows: [{ rowId: row.id, title: '修订记录', values: { 分值: 4 } }, { title: '增加记录', values: { [note.id]: '样例' } }] })
    await propose('database_action', { operation: 'embed_in_doc', databaseId, embedDocId: embed.id })
    await propose('canvas_nodes', { canvasId, frames: [{ key: '组', title: '素材' }],
      nodes: [{ key: 'a', type: 'text', text: '一', frameKey: '组' }, { key: 'b', type: 'note', text: '二', frameKey: '组' }],
      edges: [{ fromKey: 'a', toKey: 'b' }] })
    const result = await execute()
    expect(result.failed).toEqual([])
    expect(result.touchedDatabaseIds).toEqual([databaseId])
    expect(result.rollback?.createdDatabaseIds).toEqual([])
    expect(result.rollback?.createdCanvasIds).toEqual([])
    expect(result.rollback?.snapshotIds.map(item => item.docId)).toEqual([row.docId, embed.id])
    expect(vault.documents.get(embed.id)?.content.content.at(-1)).toMatchObject({ type: 'embeddedDatabase', attrs: { databaseId } })
    const current = dbs.get(databaseId)!
    expect(current.rows).toMatchObject([
      { id: row.id, title: '修订记录', values: { [score.id]: 4, [note.id]: '未修改' } },
      { title: '增加记录', values: { [note.id]: '样例' } }
    ])
    const board = boards.get(canvasId)!
    expect(board.edges).toHaveLength(graph.edges.length + 1)
    expect(board.nodes).toHaveLength(graph.nodes.length + 3)
    const right = Math.max(...graph.nodes.map(n => n.x + n.width))
    expect(board.nodes.slice(-3).every(node => node.x > right)).toBe(true)
    await executor.rollback(result.executionId)
    expect(dbs.get(databaseId)?.rows).toMatchObject([{ id: row.id, title: row.title, values: row.values }])
    expect(vault.documents.get(current.rows[1]!.docId)?.deletedAt).toBeTypeOf('number')
    expect(original(embed.id)).toEqual(previous)
    expect(boards.get(canvasId)).toMatchObject({ nodes: graph.nodes, edges: graph.edges })
  })

  it('rolls back a mid-write failure to a savepoint and keeps only the successful action in history', async () => {
    const host = vault.documents.create({ title: '目标' })
    await propose('database_action', { operation: 'create_database', databaseTitle: '应全部撤销', embedDocId: host.id,
      rows: [{ title: '第一条' }, { title: '第二条' }] })
    await propose('create_document', { title: '独立有效', markdown: '正常' })
    const actions = bundle.drainProposals()
    vault.db.exec(`CREATE TEMP TRIGGER fail_agent_row BEFORE INSERT ON database_rows
      WHEN (SELECT title FROM documents WHERE id=NEW.doc_id)='第二条' BEGIN SELECT RAISE(ABORT,'插入失败'); END`)
    const result = await execute(actions)
    expect(result).toMatchObject({ appliedCount: 1, failed: [{ actionId: actions[0]!.id, message: '插入失败' }],
      rollback: { createdDatabaseIds: [], snapshotIds: [] } })
    expect(result.rollback?.createdDocIds).toHaveLength(1)
    expect(listSnapshots(vault, host.id)).toHaveLength(0)
    expect(vault.db.get("SELECT 1 FROM databases WHERE title='应全部撤销'")).toBeUndefined()
    expect(vault.db.get("SELECT 1 FROM documents WHERE title IN ('第一条','第二条')")).toBeUndefined()
    await executor.rollback(result.executionId)
  })

  it('marks an implicitly created daily as new, deduplicates deferrals and restores the previous journal', async () => {
    const existing = vault.documents.create({ kind: 'daily' })
    vault.documents.softDelete(existing.id)
    const prior = vault.documents.create({ kind: 'daily', dailyKey: '2020-02-02', plainText: '- [ ] 昨日事项' })
    const operation = { op: 'defer_to_today', docId: prior.id, text: '昨日事项', blockId: prior.blocks[0]!.id }
    await propose('manage_tasks', { operations: [{ op: 'add', text: '今日事项' }, operation] })
    await propose('manage_tasks', { operations: [operation] })
    const result = await execute()
    expect(result.failed).toEqual([])
    expect(result.rollback?.createdDocIds).toHaveLength(1)
    const daily = result.rollback!.createdDocIds[0]!
    expect(tasks.list().items.filter(task => task.docId === daily).map(task => task.text)).toEqual(['今日事项', '昨日事项'])
    await executor.rollback(result.executionId)
    expect(vault.documents.get(daily)?.deletedAt).toBeTypeOf('number')
    expect(vault.documents.get(existing.id)?.deletedAt).toBeTypeOf('number')
    expect(vault.documents.get(prior.id)?.plainText).toBe(prior.plainText)
  })

  it('keeps rollback atomic when a snapshot is missing and scopes a shared history to the correct vault', async () => {
    const path = join(root, 'rollbacks.db')
    executor = new ProposalExecutor({ vault, rollbackDbPath: path })
    const doc = vault.documents.create({ title: '原稿', plainText: '老内容' })
    await propose('edit_document', { docId: doc.id, editMode: 'append_section', sectionHeading: '缺少此节', markdown: '新增' })
    await propose('create_document', { title: '同时新建', markdown: '临时内容' })
    const result = await execute()
    expect(result.failed).toEqual([])
    const id = result.rollback!.createdDocIds[0]!
    const snapshot = result.rollback!.snapshotIds[0]!.snapshotId
    const active = vault.vaultRoot
    vault.createVault(join(root, 'other'))
    await expect(executor.rollback(result.executionId)).rejects.toThrow('当前知识库')
    vault.switchVault(active)
    vault.db.run('UPDATE snapshots SET deleted_at=1 WHERE id=?', snapshot)
    await expect(executor.rollback(result.executionId)).rejects.toThrow('快照')
    expect(vault.documents.get(id)?.deletedAt).toBeNull()
    expect(vault.documents.get(doc.id)?.plainText).toContain('新增')
    vault.db.run('UPDATE snapshots SET deleted_at=NULL WHERE id=?', snapshot)
    await new ProposalExecutor({ vault, rollbackDbPath: path }).rollback(result.executionId)
    expect(vault.documents.get(doc.id)?.plainText).toBe('老内容')
    expect(vault.documents.get(id)?.deletedAt).toBeTypeOf('number')
  })

  it('preserves later human edits and children, supports reverse-order undo and rechecks approvals', async () => {
    executor = new ProposalExecutor({ vault, rollbackDbPath: ':memory:' })
    const doc = vault.documents.create({ title: '保留', plainText: '初版' })
    await propose('edit_document', { docId: doc.id, editMode: 'replace_full', markdown: '二版' })
    const actions = bundle.drainProposals()
    const rejected = await executor.executeProposal(proposal(actions), { approvedActionIds: [] })
    expect(rejected).toMatchObject({ rollback: null, appliedCount: 0, rejectedActionIds: [actions[0]!.id] })
    await expect(execute([actions[0]!, actions[0]!])).rejects.toThrow('重复')
    const first = await execute(actions)
    await propose('edit_document', { docId: doc.id, editMode: 'replace_full', markdown: '三版' })
    const second = await execute()
    await expect(executor.rollback(first.executionId)).rejects.toThrow('已变化')
    await executor.rollback(second.executionId)
    await executor.rollback(first.executionId)
    expect(vault.documents.get(doc.id)?.plainText).toBe('初版')

    await propose('create_document', { title: '项目', markdown: '基础' })
    const created = await execute()
    const parentId = created.rollback!.createdDocIds[0]!
    const child = vault.documents.create({ parentId, title: '后续创作' })
    await expect(executor.rollback(created.executionId)).rejects.toThrow('已变化')
    expect(vault.documents.get(child.id)?.deletedAt).toBeNull()
  })
})

describe('large vault and ordering boundaries', () => {
  it('applies date filters before the result cap even when older title hits dominate the search', async () => {
    vault.db.transaction(() => {
      for (let i = 0; i < 102; i++) vault.documents.create({ title: 'CandidateNeedle' })
      vault.db.run("UPDATE documents SET updated_at=1 WHERE title='CandidateNeedle'")
    })
    const folder = vault.documents.create({ kind: 'folder', title: '新归档' })
    const page = vault.documents.create({ parentId: folder.id, title: '近期项目',
      plainText: '新的 CandidateNeedle 资料', tagNames: ['最新'] })
    expect((await read('search_vault', { query: 'CandidateNeedle', days: 1, limit: 1 })).results)
      .toMatchObject([{ docId: page.id, snippet: expect.stringContaining('CandidateNeedle') }])
    expect((await read('search_vault', { query: '资料', days: 1, folderId: folder.id, tag: '最新' })).results)
      .toMatchObject([{ docId: page.id }])
  })

  it('only numbers citations actually returned in bounded JSON', async () => {
    vault.db.transaction(() => {
      for (let i = 0; i < 75; i++) vault.documents.create({ title: 'BudgetToken' + i + '字'.repeat(920) })
    })
    const output = await invoke('search_vault', { query: 'BudgetToken', limit: 100 })
    const data = z.object({ truncated: z.literal(true), results: z.array(z.object({ docId: z.uuidv7(), citation: z.number() })) })
      .parse(JSON.parse(output))
    expect(output.length).toBeLessThan(50_000)
    expect(data.results.length).toBeGreaterThan(0)
    expect(bundle.collectCitations().map(ref => ref.docId)).toEqual(data.results.map(hit => hit.docId))
    expect(data.results.map(hit => hit.citation)).toEqual(data.results.map((_, i) => i + 1))
  })

  it('resolves forward wiki links in the same batch and cleans both directions on rollback', async () => {
    const prior = vault.documents.create({ title: '已有来源', plainText: '[[待创建乙]]' })
    await propose('create_document', { title: '待创建甲', markdown: '参阅 [[待创建乙]]' })
    await propose('create_document', { title: '待创建乙', markdown: '参阅 [[待创建甲]]' })
    const result = await execute()
    const [a, b] = result.rollback!.createdDocIds
    expect(getBacklinks(vault.db, a!).backlinks.map(item => item.sourceDocId)).toEqual([b])
    expect(getBacklinks(vault.db, b!).backlinks.map(item => item.sourceDocId).sort()).toEqual([prior.id, a].sort())
    await executor.rollback(result.executionId)
    expect(vault.db.get('SELECT 1 FROM links WHERE deleted_at IS NULL AND target_doc_id IN (?,?)', a!, b!)).toBeUndefined()
  })

  it('restores swapped parent/child positions without an intermediate directory cycle', async () => {
    const parent = vault.documents.create({ title: '甲' })
    const child = vault.documents.create({ parentId: parent.id, title: '乙' })
    await propose('organize_doc', { docId: child.id, moveToParentId: null })
    const actions = bundle.drainProposals()
    // Simulate a second, previously approved move now valid in this proposal's order.
    actions.push({ id: uuidv7(), kind: 'organize_doc', docId: parent.id, docTitle: parent.title,
      moveToParentId: child.id, moveToParentTitle: child.title, autoApplyEligible: true })
    const result = await execute(actions)
    expect(result.failed).toEqual([])
    await executor.rollback(result.executionId)
    expect(vault.documents.get(child.id)?.parentId).toBe(parent.id)
    expect(vault.documents.get(parent.id)?.parentId).toBeNull()
  })
})
