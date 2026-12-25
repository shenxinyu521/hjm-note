import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { DatabaseRepo } from '../../src/main/features/database'
import { submitQuickCapture } from '../../src/main/features/desktop/quickCaptureService'
import { saveRichContent } from '../../src/main/features/editor/richDocumentService'
import { createTaskHandlers, TasksService } from '../../src/main/features/tasks'
import { updatePreferences } from '../../src/main/features/workbench/preferences'
import { VaultManager } from '../../src/main/vault/vaultManager'
import {
  computeBoundingBox, getNodesInsideFrame, saveCanvasGraphSchema, type CanvasGraph, type CanvasNode, type CanvasPoint
} from '../../src/shared/contracts/canvas'
import { viewConfigSchema } from '../../src/shared/contracts/database'
import { extractPlainTextFromDoc, markdownToRichDoc } from '../../src/shared/contracts/editor'
import { createTasksApi, taskArgValidators, tasksOverviewSchema, type TaskItemRecord } from '../../src/shared/contracts/tasks'
import { DatabaseQueryEngine } from '../../src/shared/formula'
import { uuidv7 } from '../../src/shared/ids'
import { localDateKey } from '../../src/shared/text'

let folder: string
let manager: VaultManager
let tasks: TasksService
const today = '2026-03-02'

function setup() {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date(2026, 2, 2, 9))
  folder = mkdtempSync(join(tmpdir(), 'hjm-productivity-'))
  manager = new VaultManager(join(folder, 'profile'), join(folder, 'vault'))
  manager.initialize()
  tasks = new TasksService(manager)
  return () => {
    vi.restoreAllMocks()
    vi.useRealTimers()
    manager.close()
    rmSync(folder, { recursive: true, force: true })
  }
}

function rich(docId: string, markdown: string) {
  const content = markdownToRichDoc(markdown)
  return saveRichContent(manager, { docId, content, plainText: extractPlainTextFromDoc(content) })
}

function toggle({ docId, blockId, taskIndex, checked }: TaskItemRecord) {
  return tasks.toggle({ docId, blockId, taskIndex, checked: !checked })
}

describe('global task records in the active vault', () => {
  beforeEach(setup)

  it('scans live pages, legacy checklists, rows and nested items in priority order without a migration', () => {
    const schema = manager.db.all('SELECT name, sql FROM sqlite_schema ORDER BY name')
    const daily = manager.documents.create({ kind: 'daily', dailyKey: today })
    const legacy = manager.documents.create({ title: '旧稿', plainText: '- [ ] 旧任务\n```\n- [ ] 示例\n```' })
    manager.documents.create({ kind: 'template', plainText: '- [ ] 模板' })
    const trash = manager.documents.create({ plainText: '- [ ] 回收站' })
    manager.documents.softDelete(trash.id)
    rich(daily.id, '- [x] 已完成\n- [ ] 今天 #日程\n  - [ ] 子项 #项目/甲 #项目/甲\n\n- [x] 第二组')
    vi.setSystemTime(Date.now() + 1000)
    const row = manager.documents.create({ kind: 'database_row' })
    rich(row.id, '- [ ] 数据行\n- [x] 数据行完成')
    const overview = tasksOverviewSchema.parse(tasks.list())
    expect(overview).toMatchObject({ todayCount: 4, todayCompleted: 2, totalOpen: 4, totalCompleted: 3 })
    expect(overview.items.map(item => item.text)).toEqual([
      '今天 #日程', '子项 #项目/甲 #项目/甲', '数据行', '旧任务', '已完成', '第二组', '数据行完成'
    ])
    expect(overview.items[1]).toMatchObject({ taskIndex: 2, tags: ['项目/甲'], blockId: overview.items[0]!.blockId })
    expect(overview.items[3]!.blockId).toBe(legacy.blocks[0]!.id)
    expect(overview.items[5]!.taskIndex).toBe(0)
    expect(new Set(overview.items.map(item => item.key)).size).toBe(7)
    expect(manager.documents.get(legacy.id)).toEqual(legacy)
    expect(manager.db.all('SELECT name, sql FROM sqlite_schema ORDER BY name')).toEqual(schema)
  })

  it('batch-reads legacy line identities without loading full documents or treating rich prose as checklists', () => {
    const docs = Array.from({ length: 24 }, (_, i) => manager.documents.create({
      plainText: `## 旧日程 ${i}\n\n- [ ] 核对 ${i}\n- [X] 完成 ${i}`
    }))
    const content = markdownToRichDoc('普通段落')
    content.content![0]!.content![0]!.text = '- [ ] 这是纯文本'
    saveRichContent(manager, { docId: manager.documents.create().id, content, plainText: extractPlainTextFromDoc(content) })
    const get = vi.spyOn(manager.documents, 'get')
    const { items } = tasks.list()
    expect(get).not.toHaveBeenCalled()
    expect(items).toHaveLength(48)
    for (const doc of docs) {
      expect(items.filter(item => item.docId === doc.id)).toMatchObject([
        { blockId: doc.blocks[2]!.id, checked: false, taskIndex: 0 },
        { blockId: doc.blocks[2]!.id, checked: true, taskIndex: 1 }
      ])
    }
  })

  it('targets exactly one nested item, retaining block identities, marks and both FTS indexes', () => {
    const doc = rich(manager.documents.create().id, '## **标题**\n- [ ] 外层\n  - [ ] **NestedNeedle**\n- [ ] 末项')
    const target = tasks.list().items.find(item => item.text === 'NestedNeedle')!
    for (const index of ['documents_fts_trigram', 'documents_fts_unicode']) {
      manager.db.run(`DELETE FROM ${index} WHERE doc_id=?`, doc.id)
    }
    vi.setSystemTime(Date.now() + 1000)
    const checked = toggle(target)
    expect(checked).toMatchObject({ key: target.key, checked: true, updatedAt: Date.now() })
    const saved = manager.documents.get(doc.id)!
    expect(saved.revision).toBe(doc.revision + 1)
    expect(saved.updatedAt).toBe(Date.now())
    expect(saved.blocks[0]).toEqual(doc.blocks[0])
    expect(saved.blocks[1]!.id).toBe(target.blockId)
    expect(saved.blocks[1]!.revision).toBe(doc.blocks[1]!.revision + 1)
    expect(saved.blocks[1]!.content).toEqual(saved.content.content[1])
    const expected = structuredClone(doc.content)
    expected.content[1]!.content![0]!.content![1]!.content![0]!.attrs!.checked = true
    expect(saved.content).toEqual(expected)
    expect(saved.plainText).toBe(extractPlainTextFromDoc(expected))
    for (const index of ['documents_fts_trigram', 'documents_fts_unicode']) {
      expect(manager.db.all(`SELECT doc_id FROM ${index} WHERE ${index} MATCH ?`, 'NestedNeedle'))
        .toEqual([{ doc_id: doc.id }])
    }
    expect(toggle(target)).toEqual(checked)
    expect(() => toggle({ ...target, taskIndex: 42 })).toThrow()
    expect(() => toggle({ ...target, blockId: uuidv7() })).toThrow()
    expect(manager.documents.get(doc.id)).toEqual(saved)
  })

  it('rolls back blocks, document and the first index when the second index fails', () => {
    const item = tasks.quickAdd({ text: 'RollbackNeedle' })
    const original = manager.documents.get(item.docId)
    const { db } = manager
    db.run('DELETE FROM documents_fts_trigram WHERE doc_id=?', item.docId)
    const run = db.run.bind(db)
    vi.spyOn(db, 'run').mockImplementation((sql, ...args) => {
      if (sql.includes('documents_fts_unicode')) throw new Error('FTS failed')
      return run(sql, ...args)
    })
    expect(() => toggle(item)).toThrow('FTS failed')
    expect(manager.documents.get(item.docId)).toEqual(original)
    expect(db.get('SELECT 1 FROM documents_fts_trigram WHERE doc_id=?', item.docId)).toBeUndefined()
    expect(tasks.list().items[0]?.checked).toBe(false)
  })

  it('appends literal input to any live source, resolves tags, and rejects invalid or trashed targets', () => {
    const old = manager.documents.create({ title: '旧任务', plainText: '- [ ] 改旧稿\n- [x] 校对' })
    expect(toggle(tasks.list().items[0]!)).toMatchObject({ checked: true, blockId: old.blocks[0]!.id })
    const task = tasks.quickAdd({ docId: old.id, text: '  写初稿 #写作 #v1_1 #写作  ' })
    expect(task).toMatchObject({ docId: old.id, checked: false, tags: ['写作', 'v1_1'], text: '写初稿 #写作 #v1_1 #写作' })
    expect(manager.documents.get(old.id)?.content.content.at(-1)?.type).toBe('taskList')
    expect(manager.search.query('写初稿')[0]?.id).toBe(old.id)
    manager.documents.softDelete(old.id)
    expect(() => toggle(task)).toThrow()
    expect(() => tasks.quickAdd({ docId: old.id, text: '无效' })).toThrow()
    const template = manager.documents.create({ kind: 'template' })
    expect(() => tasks.quickAdd({ docId: template.id, text: '无效' })).toThrow()
    const handlers = createTaskHandlers(manager)
    expect(() => handlers['tasks:quickAdd']({ text: ' ' })).toThrow('请求参数无效')
    expect(taskArgValidators['tasks:toggle'].safeParse([task]).success).toBe(false)
    expect(taskArgValidators['tasks:list'].safeParse([false]).success).toBe(false)
    expect(tasks.list().items).toEqual([])
  })

  it('refuses folder containers even when the document repository returns their metadata', () => {
    const doc = manager.documents.create({ title: '项目归档' })
    const item = tasks.quickAdd({ docId: doc.id, text: '复核' })
    const saved = manager.documents.get(doc.id)!
    // Model the folders track's additional kind without introducing its migration on this branch.
    const container = structuredClone(saved)
    Reflect.set(container, 'kind', 'folder')
    const get = vi.spyOn(manager.documents, 'get').mockReturnValueOnce(container).mockReturnValueOnce(container)
    expect(() => tasks.quickAdd({ docId: doc.id, text: '不可写入' })).toThrow('不可编辑')
    expect(() => toggle(item)).toThrow('不可编辑')
    get.mockRestore()
    expect(manager.documents.get(doc.id)).toEqual(saved)
    expect(tasksOverviewSchema.safeParse({ ...tasks.list(), items: [{ ...item, docKind: 'folder' }] }).success).toBe(false)
  })

  it('keeps captures, quick-add and rollover inside the same daily section without crossing list types', () => {
    manager.documents.create({ kind: 'daily', dailyKey: '2026-03-01', plainText: '- [ ] 带上相机' })
    const { docId } = submitQuickCapture(manager, { target: 'daily', content: '日出时间' })
    const first = manager.documents.get(docId)!
    const boundary = first.content.content.findIndex(node => node.type === 'bulletList')
    const original = first.content.content.slice(boundary + 1)
    const task = tasks.quickAdd({ text: '规划路线' })
    expect(tasks.rolloverYesterday()).toEqual({ dailyDocId: docId, rolledOverCount: 1 })
    submitQuickCapture(manager, { target: 'daily', content: '码头集合' })
    submitQuickCapture(manager, { target: 'daily', content: '记录潮汐' })
    const result = manager.documents.get(docId)!
    const nodes = result.content.content
    const entries = nodes.slice(boundary, boundary + 4)
    expect(entries.map(node => node.type)).toEqual(['bulletList', 'taskList', 'taskList', 'bulletList'])
    expect(entries[0]).toEqual(first.content.content[boundary])
    expect(entries[1]!.attrs?.blockId).toBe(task.blockId)
    expect(entries[3]!.content).toHaveLength(2)
    expect(nodes.slice(boundary + 4)).toEqual(original)
    expect(result.plainText).toMatch(/今日记录.*日出时间.*规划路线.*带上相机.*码头集合.*记录潮汐.*想法与灵感.*明日计划/s)
    expect(toggle(task).checked).toBe(true)
    expect(tasks.rolloverYesterday().rolledOverCount).toBe(0)
  })

  it('uses the latest earlier journal, including gaps, and deduplicates both journals on repeated rollover', () => {
    manager.documents.create({ kind: 'daily', dailyKey: '2026-02-22', plainText: '- [ ] 更早' })
    const prior = rich(manager.documents.create({ kind: 'daily', dailyKey: '2026-02-26' }).id,
      '- [ ] **发送 周报**\n  - [ ] 附图\n  - [x] 删除草稿\n- [ ] 发送   周报\n- [ ] 今日已做\n- [x] 不顺延')
    const removed = manager.documents.create({ kind: 'daily', dailyKey: '2026-03-01', plainText: '- [ ] 已删除' })
    manager.documents.softDelete(removed.id)
    manager.documents.create({ kind: 'daily', dailyKey: '2026-03-03', plainText: '- [ ] 明天' })
    const daily = rich(manager.documents.create({ kind: 'daily', dailyKey: today }).id, '- [x] 今日已做')
    expect(tasks.list().yesterdayRolloverCount).toBe(2)
    expect(tasks.rolloverYesterday()).toEqual({ dailyDocId: daily.id, rolledOverCount: 2 })
    const saved = manager.documents.get(daily.id)!
    expect(saved.revision).toBe(daily.revision + 1)
    expect(saved.blocks[0]).toEqual(daily.blocks[0])
    expect(saved.blocks[1]!.content.content![0]!.content![0]!.content![0]!.marks).toEqual([{ type: 'bold' }])
    expect(tasks.list().items.filter(item => item.dailyKey === today).map(item => item.text))
      .toEqual(['发送 周报', '附图', '今日已做'])
    expect(tasks.list().yesterdayRolloverCount).toBe(0)
    expect(tasks.rolloverYesterday()).toEqual({ dailyDocId: daily.id, rolledOverCount: 0 })
    expect(manager.documents.get(daily.id)).toEqual(saved)
    expect(manager.documents.get(prior.id)).toEqual(prior)
  })

  it('respects daily templates before the first write and never skips an empty previous journal', () => {
    const template = manager.documents.create({ kind: 'template', plainText: '- [ ] 晨读' })
    updatePreferences(manager, { vaultId: manager.vaultId, dailyTemplateId: template.id })
    const old = manager.documents.create({ kind: 'daily', dailyKey: today })
    rich(old.id, '- [ ] 晨读\n- [ ] 出门')
    vi.setSystemTime(new Date(2026, 2, 3, 9))
    expect(tasks.list().yesterdayRolloverCount).toBe(1)
    expect(manager.documents.listTree().find(doc => doc.dailyKey === localDateKey())).toBeUndefined()
    expect(tasks.rolloverYesterday().rolledOverCount).toBe(1)
    expect(tasks.list().todayCount).toBe(2)
    manager.documents.create({ kind: 'daily', dailyKey: '2026-03-04' })
    vi.setSystemTime(new Date(2026, 2, 5, 9))
    expect(tasks.list().yesterdayRolloverCount).toBe(0)
    expect(tasks.rolloverYesterday().rolledOverCount).toBe(0)
  })

  it('rolls back a newly created journal on failure and deduplicates normalized text across restarts', () => {
    const previous = rich(manager.documents.create({ kind: 'daily', dailyKey: today }).id, '- [ ] Café\n- [ ] Cafe\u0301')
    vi.setSystemTime(new Date(2026, 2, 3, 9))
    const { db } = manager
    const run = db.run.bind(db)
    const failure = vi.spyOn(db, 'run').mockImplementation((sql, ...args) => {
      if (sql.includes('UPDATE documents SET content_json=?, plain_text=')) throw new Error('append failed')
      return run(sql, ...args)
    })
    expect(tasks.list().yesterdayRolloverCount).toBe(1)
    expect(() => tasks.rolloverYesterday()).toThrow('append failed')
    expect(() => tasks.quickAdd({ text: '未提交' })).toThrow('append failed')
    expect(db.get('SELECT id FROM documents WHERE daily_key=?', localDateKey())).toBeUndefined()
    expect(manager.documents.get(previous.id)).toEqual(previous)
    failure.mockRestore()
    const added = tasks.quickAdd({ text: '今日第一项 #规划' })
    expect(added).toMatchObject({ docKind: 'daily', dailyKey: localDateKey(), tags: ['规划'] })
    expect(tasks.rolloverYesterday()).toEqual({ dailyDocId: added.docId, rolledOverCount: 1 })
    const committed = manager.documents.get(added.docId)
    manager.close()
    manager.initialize()
    expect(tasks.rolloverYesterday()).toEqual({ dailyDocId: added.docId, rolledOverCount: 0 })
    expect(manager.documents.get(added.docId)).toEqual(committed)
    expect(tasks.list().todayCount).toBe(2)
  })

  it('keeps the IPC boundary narrow, validates responses and follows vault switches', async () => {
    const handlers = createTaskHandlers(manager)
    const api = createTasksApi(async (channel, ...args) => {
      if (channel === 'tasks:quickAdd') {
        const [input] = taskArgValidators['tasks:quickAdd'].parse(args)
        return { ok: true, value: handlers['tasks:quickAdd'](input) }
      }
      if (channel === 'tasks:list') return handlers['tasks:list']()
      if (channel === 'tasks:rolloverYesterday') return { ok: false, message: '无法顺延' }
      return { ok: true, value: {} }
    })
    const task = await api.quickAdd({ text: '1' })
    expect((await api.list()).items).toEqual([task])
    await expect(api.toggle(task)).rejects.toThrow()
    await expect(api.rolloverYesterday()).rejects.toThrow('无法顺延')
    manager.createVault(join(folder, 'other'))
    expect((await api.list()).items).toEqual([])
  })
})

describe('database view settings and row bodies', () => {
  beforeEach(setup)

  it('persists width limits and computes every summary against filtered and searched rows', () => {
    const repo = new DatabaseRepo(manager)
    const { database, properties, views } = repo.create({ title: '估算' })
    const title = properties[0]!.id
    const hours = repo.addProperty(database.id, { type: 'number', name: '工时' }).id
    const done = repo.addProperty(database.id, { type: 'checkbox', name: '完成' }).id
    for (const [name, n, checked] of [['甲方案', 2, true], ['乙方案', 6, false], ['丙方案', -5, true], ['丁', 100, false]] as const) {
      repo.createRow(database.id, { title: name, values: { [hours]: n, [done]: checked } })
    }
    const config = viewConfigSchema.parse({
      filter: { conjunction: 'and', conditions: [{ propertyId: hours, id: 'positive', operator: 'gte', value: 0 }] },
      columnWidths: { [title]: 64, [hours]: 1600 },
      summaries: { [title]: 'count', [hours]: 'sum', [done]: 'percent_checked' }
    })
    for (const width of [63, 1601]) {
      expect(() => repo.updateView(views[0]!.id, { config: { columnWidths: { [hours]: width } } })).toThrow()
    }
    repo.updateView(views[0]!.id, { config })
    manager.close()
    manager.initialize()
    const detail = repo.get(database.id)!
    expect(detail.views[0]!.config).toEqual(config)
    const engine = new DatabaseQueryEngine(detail)
    expect(engine.query(config, '方案').summaries).toEqual({ [title]: 2, [hours]: 8, [done]: .5 })
    expect(engine.query(config, '不存在').summaries).toEqual({ [title]: 0, [hours]: 0, [done]: 0 })
    for (const [summary, expected] of [['min', 2], ['avg', 4], ['max', 6], ['none', undefined]] as const) {
      expect(engine.query({ ...config, summaries: { [hours]: summary } }, '方案').summaries[hours]).toBe(expected)
    }
  })

  it('clones a rich template with independent UUIDv7 blocks, links, tasks and FTS while retaining row identity', () => {
    const repo = new DatabaseRepo(manager)
    const { database } = repo.create({ title: '审阅' })
    const destination = manager.documents.create({ title: '目标文档' })
    const source = rich(manager.documents.create({ kind: 'template', title: '发布流程' }).id,
      '## **验收**\n- [ ] TemplateNeedle [[目标文档]]\n  - [x] 已确认')
    const board = repo.addView(database.id, { type: 'board', name: '看板', config: { rowTemplateDocId: source.id } })
    const docId = uuidv7()
    const first = repo.createRow(database.id, { docId, title: '新行' })
    const second = repo.createRow(database.id)
    expect(first.docId).toBe(docId)
    const doc = manager.documents.get(first.docId)!
    const other = manager.documents.get(second.docId)!
    expect(doc).toMatchObject({ title: '新行', kind: 'database_row', plainText: source.plainText })
    expect(doc.blocks.map(block => block.type)).toEqual(['heading', 'taskList'])
    expect(doc.blocks.map(block => block.content)).toEqual(doc.content.content)
    expect(doc.content.content[0]!.content).toEqual(source.content.content[0]!.content)
    const blocks = [source, doc, other].flatMap(item => item.blocks)
    expect(new Set(blocks.map(block => block.id)).size).toBe(6)
    expect(manager.documents.get(destination.id)?.backlinks.map(item => item.id)).toContain(docId)
    expect(manager.search.query('TemplateNeedle').map(item => item.id)).toContain(docId)
    const task = tasks.list().items.find(item => item.docId === docId && !item.checked)!
    toggle(task)
    expect(manager.documents.get(source.id)).toEqual(source)
    expect(manager.documents.get(second.docId)).toEqual(other)
    const explicit = repo.createRow(database.id, { plainText: '原始正文' })
    expect(manager.documents.get(explicit.docId)?.plainText).toBe('原始正文')
    repo.updateView(board.id, { config: { rowTemplateDocId: null } })
    expect(manager.documents.get(repo.createRow(database.id).docId)?.plainText).toBe('')
  })

  it('copies legacy templates and rejects invalid, stale or conflicting creations atomically', () => {
    const repo = new DatabaseRepo(manager)
    const { database, views } = repo.create({ title: '工作台' })
    const view = views[0]!.id
    const template = manager.documents.create({ kind: 'template', plainText: '## 标题\n- [ ] 归档' })
    const bind = (rowTemplateDocId: string) => repo.updateView(view, { config: { rowTemplateDocId } })
    expect(() => bind('invalid')).toThrow()
    expect(() => bind(manager.documents.create().id)).toThrow()
    bind(template.id)
    const first = repo.createRow(database.id)
    expect(manager.documents.get(first.docId)?.plainText).toEqual(template.plainText)
    expect(tasks.list().items).toMatchObject([{ text: '归档', docId: first.docId }])
    const aborted = uuidv7()
    expect(() => repo.createRow(database.id, { id: first.id, docId: aborted })).toThrow()
    expect(manager.documents.get(aborted)).toBeNull()
    manager.documents.softDelete(template.id)
    expect(() => repo.createRow(database.id, { docId: aborted })).toThrow('默认行模板不可用')
    expect(repo.get(database.id)?.rows).toHaveLength(1)
    expect(manager.documents.get(aborted)).toBeNull()
    expect(manager.db.all('PRAGMA foreign_key_check')).toEqual([])
  })
})

// Exercise the actual renderer utilities without adding the DOM project to tsconfig.node.
const layout = await vi.importActual<{
  alignNodes(nodes: CanvasNode[], direction: string): CanvasNode[]
  distributeNodes(nodes: CanvasNode[], direction: string): CanvasNode[]
  tidyUp(nodes: CanvasNode[], gap?: number): CanvasNode[]
  layoutSelection(nodes: CanvasNode[], ids: Set<string>, action: string): CanvasNode[]
}>('../../src/renderer/features/canvas/layoutTools')
const drops = await vi.importActual<{
  MAX_FOLDER_CARDS: number
  FOLDER_MIME: string
  DOCUMENT_MIME: string
  readCanvasDrop(data: { types: string[]; getData: () => string }): unknown
  folderNodes(id: string, nodes: CanvasNode[], title: string, docIds: string[], point: CanvasPoint): CanvasNode[]
}>('../../src/renderer/features/canvas/drops')
const { renderCanvasSvg, renderCanvasPng } = await vi.importActual<{
  renderCanvasSvg(graph: CanvasGraph, options?: {
    frameId?: string; background?: string; cards?: Map<string, { title: string; excerpt?: string }>
    images?: Map<string, string>
  }): string
  renderCanvasPng(graph: CanvasGraph): Promise<unknown>
}>('../../src/renderer/features/canvas/canvasExport')

const canvasId = uuidv7()
function node(x: number, y: number, width: number, height: number, patch: Partial<CanvasNode> = {}): CanvasNode {
  return { id: uuidv7(), canvasId, x, y, width, height, kind: 'sticky', data: {}, refDocId: null, refBlockId: null,
    updatedAt: 1, zIndex: 1, ...patch }
}

describe('world-space selection geometry', () => {
  const boxes = [node(200, -80, 100, 40), node(-40, 300, 50, 80), node(40, 100, 30, 60)]

  it('aligns all six sides and centers against the common bounds without mutating inputs or changing z-order', () => {
    const source = structuredClone(boxes)
    const box = computeBoundingBox(boxes)!
    for (const [direction, axis, size, factor] of [
      ['left', 'x', 'width', 0], ['centerX', 'x', 'width', .5], ['right', 'x', 'width', 1],
      ['top', 'y', 'height', 0], ['centerY', 'y', 'height', .5], ['bottom', 'y', 'height', 1]
    ] as const) {
      const aligned = layout.alignNodes(boxes, direction)
      aligned.forEach((item, index) => {
        expect(item[axis] + factor * item[size]).toBe(box[axis] + factor * box[size])
        expect({ ...item, [axis]: source[index]![axis] }).toEqual(source[index])
      })
    }
    expect(boxes).toEqual(source)
    expect(layout.alignNodes([], 'top')).toEqual([])
  })

  it('spaces unlike sizes edge-to-edge while preserving outer bounds, axes, and original array order', () => {
    for (const [direction, axis, size] of [['horizontal', 'x', 'width'], ['vertical', 'y', 'height']] as const) {
      const result = layout.distributeNodes(boxes, direction)
      expect(result.map(item => item.id)).toEqual(boxes.map(item => item.id))
      expect(computeBoundingBox(result)).toEqual(computeBoundingBox(boxes))
      const [a, b, c] = result.sort((a, b) => a[axis] - b[axis])
      expect(b![axis] - a![axis] - a![size]).toBe(c![axis] - b![axis] - b![size])
      expect(layout.distributeNodes(boxes.slice(0, 2), direction)).toEqual(boxes.slice(0, 2))
    }
  })

  it('tidies uneven cards in spatial reading order, is stable on repetition, and moves a frame as one unit', () => {
    const mixed = [node(200, -10, 55, 40), node(0, 4, 80, 75), node(190, 145, 120, 100), node(-10, 140, 70, 80)]
    const result = layout.tidyUp(mixed, 16)
    expect(result.map(({ x, y }) => [x, y])).toEqual([[86, -10], [-10, -10], [86, 81], [-10, 81]])
    expect(layout.tidyUp(result, 16)).toEqual(result)
    const frame = node(0, 0, 500, 420, { kind: 'frame' })
    const child = node(40, 30, 50, 50)
    const outside = node(800, 650, 100, 50)
    const other = node(990, 550, 100, 50)
    const nodes = [frame, child, outside, other]
    const ids = new Set([frame.id, child.id, outside.id])
    const aligned = layout.layoutSelection(nodes, ids, 'right')
    expect(aligned[0]!.x).toBe(400)
    expect(aligned[1]!.x).toBe(440)
    expect(aligned[2]).toBe(outside)
    expect(aligned[3]).toBe(other)
    expect(layout.layoutSelection(aligned, ids, 'right')).toBe(aligned)
  })

  it('validates drops, bounds folder size and builds a single persistable group with live document references', () => {
    const docs = Array.from({ length: 20 }, () => uuidv7())
    const payload = { folderTitle: '项目', childDocIds: docs }
    expect(drops.readCanvasDrop({ types: [drops.FOLDER_MIME], getData: () => JSON.stringify(payload) })).toEqual(payload)
    expect(drops.readCanvasDrop({ types: [drops.DOCUMENT_MIME], getData: () => docs[0]! })).toEqual({ docId: docs[0] })
    expect(() => drops.readCanvasDrop({ types: [drops.DOCUMENT_MIME], getData: () => 'not-an-id' })).toThrow()
    const at = { x: -30, y: 80 }
    const nodes = drops.folderNodes(canvasId, boxes, payload.folderTitle, [docs[0]!, ...docs], at)
    const frame = nodes[0]!
    const cards = getNodesInsideFrame(frame, nodes)
    expect(frame).toMatchObject({ kind: 'frame', data: { text: '项目' } })
    expect(frame.x + frame.width / 2).toBe(at.x)
    expect(frame.y + frame.height / 2).toBe(at.y)
    expect(cards.map(card => card.refDocId)).toEqual(docs.slice(0, drops.MAX_FOLDER_CARDS))
    expect(cards.every(card => card.kind === 'document_card' && card.x >= frame.x && card.y >= frame.y + 44 &&
      card.x + card.width <= frame.x + frame.width && card.y + card.height <= frame.y + frame.height)).toBe(true)
    expect(saveCanvasGraphSchema.safeParse({ canvasId, nodes, edges: [] }).success).toBe(true)
    expect(drops.folderNodes(canvasId, [], '空文件夹', [], at)).toHaveLength(1)
    expect(() => drops.folderNodes(canvasId, [], '错误位置', docs, { x: NaN, y: 3 })).toThrow('位置无效')
  })
})

describe('offline canvas exports', () => {
  const frame = node(-100, -200, 800, 600, { kind: 'frame', data: { text: '研究 & <方案>' } })
  const note = node(-80, -140, 215, 180, { data: { text: '标题\n甲 & 乙 <script>\n中文🙂', tone: 'amber' } })
  const card = node(220, -150, 312, 200, { kind: 'block_card', refBlockId: uuidv7() })
  const outside = node(900, 800, 216, 176, { data: { text: '框外内容' } })
  const image = node(460, 150, 100, 100, { kind: 'image', data: { alt: '图像', assetId: uuidv7() } })
  const stroke = node(50, 130, 100, 80, { kind: 'drawing', data: { points: [
    { x: 0, y: 0 }, { x: .5, y: 1 }, { x: 1, y: .5 }
  ] } })
  const graph: CanvasGraph = {
    nodes: [frame, note, card, stroke, outside, image,
      node(20, 60, 140, 80, { kind: 'shape', data: { shape: 'diamond', text: '判断' } }),
      node(200, 70, 100, 80, { kind: 'shape', data: { shape: 'ellipse' } }),
      node(340, 60, 180, 60, { kind: 'text', data: { text: '独立文本' } })],
    edges: [
      { id: uuidv7(), canvasId, sourceNodeId: note.id, targetNodeId: card.id, label: 'A → B',
        updatedAt: 0, style: { dashed: true, arrowStart: true, arrowEnd: true } },
      { id: uuidv7(), canvasId, sourceNodeId: card.id, targetNodeId: outside.id, label: '跨框连线',
        updatedAt: 0, style: { arrowEnd: true } }
    ]
  }

  it('emits self-contained vector elements, readable CJK, escaped card titles, curves and normalized strokes', () => {
    const svg = renderCanvasSvg(graph, {
      cards: new Map([[card.id, { title: '读书 & "摘要"', excerpt: '本地摘录' }]]),
      images: new Map([[image.id, 'https://example.invalid/external.png']])
    })
    expect(svg).toContain('viewBox="-140 -240 1296 1256"')
    for (const fragment of ['<pattern', '研究 &amp; &lt;方案&gt;', '甲 &amp; 乙 &lt;script&gt;', '中文🙂',
      '读书 &amp; &quot;摘要&quot;', '本地摘录', '独立文本', '框外内容', '跨框连线', '<polygon', '<ellipse',
      'marker-start="url(#arrow-paper)"', 'marker-end="url(#arrow-paper)"', 'stroke-dasharray="7 5"',
      ' C ', 'M 0 0 Q 50 80 75 60 L 100 40']) expect(svg).toContain(fragment)
    expect(svg).not.toMatch(/<foreignObject|<script|href=|https:|hjm-asset:|NaN|undefined/)
    expect(renderCanvasSvg({ nodes: [], edges: [] })).toContain('<svg')
  })

  it('limits a solid-background export to the frame and internal connectors without consulting the viewport', () => {
    const svg = renderCanvasSvg(graph, { frameId: frame.id, background: 'solid' })
    expect(svg).toContain('width="800" height="600" viewBox="-100 -200 800 600"')
    expect(svg).toContain('A → B')
    expect(svg).not.toMatch(/跨框连线|框外内容|<pattern/)
    expect(() => renderCanvasSvg(graph, { frameId: note.id })).toThrow('画框')
  })

  it('shares card excerpts with live cards and keeps wrapped words, emoji and raster images self-contained', async () => {
    const { cardExcerpt } = await vi.importActual<{ cardExcerpt(text: string): string }>(
      '../../src/renderer/features/canvas/cardSource')
    const excerpt = cardExcerpt('## **清单**\n- [打开文档](action:open)\n- [[主页|首页]]')
    expect(excerpt).toBe('清单 打开文档 首页')
    const local = 'data:image/png;base64,iVBORw0KGgo='
    const svg = renderCanvasSvg({ nodes: [card, image], edges: [] }, {
      cards: new Map([[card.id, { title: '资料', excerpt: '今日工作计划 👩🏽‍💻 product architecture' }]]),
      images: new Map([[image.id, local]])
    })
    expect(svg).toContain('👩🏽‍💻')
    expect(svg).toContain('architecture')
    expect(svg).toContain(`href="${local}"`)
    const narrow = node(0, 0, 100, 176, { data: { text: '整理文件。查阅文献。' } })
    const text = renderCanvasSvg({ nodes: [narrow], edges: [] })
    expect(text).toContain('文件。')
    expect(text).not.toMatch(/<tspan[^>]*>。/)
  })

  it('rasterizes the SVG offscreen at exactly 2x and refuses oversized allocations before decoding', async () => {
    const drawImage = vi.fn()
    const image = { src: '', decode: vi.fn(async () => undefined) }
    const convertToBlob = vi.fn(async () => 'png')
    vi.stubGlobal('Image', class { constructor() { return image } })
    vi.stubGlobal('OffscreenCanvas', class {
      getContext() { return { drawImage } }
      convertToBlob = convertToBlob
    })
    try {
      await expect(renderCanvasPng({ nodes: [note], edges: [] })).resolves.toBe('png')
      expect(image.src).toMatch(/^data:image\/svg\+xml/)
      expect(decodeURIComponent(image.src)).toContain('width="590" height="520"')
      expect(drawImage).toHaveBeenCalledWith(image, 0, 0, 590, 520)
      expect(convertToBlob).toHaveBeenCalledWith({ type: 'image/png' })
      await expect(renderCanvasPng({ nodes: [node(0, 0, 50000, 100)], edges: [] })).rejects.toThrow('SVG')
      expect(image.decode).toHaveBeenCalledTimes(1)
    } finally { vi.unstubAllGlobals() }
  })
})
