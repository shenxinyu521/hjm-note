import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { build } from 'vite'
import react from '@vitejs/plugin-react'
import { Connection } from '../../src/main/db/connection'
import { migrate } from '../../src/main/db/migrations'
import { DocumentRepo } from '../../src/main/db/repositories/documentRepo'
import { SearchRepo } from '../../src/main/db/repositories/searchRepo'
import { CanvasRepo } from '../../src/main/features/canvas/canvasRepo'
import { DatabaseRepo } from '../../src/main/features/database/databaseRepo'
import type { CanvasNode } from '../../src/shared/contracts/canvas'
import {
  searchEntityTypes, unifiedSearchArgValidators, unifiedSearchOptionsSchema,
  type UnifiedSearchHit, type UnifiedSearchOptions
} from '../../src/shared/contracts/search'
import { uuidv7 } from '../../src/shared/ids'

describe('unified search IPC boundary', () => {
  const args = unifiedSearchArgValidators['search:queryUnified']
  it('accepts omitted options, applies defaults and validates every filter', () => {
    expect(args.safeParse(['一']).success).toBe(true)
    expect(args.safeParse(['一', undefined]).success).toBe(true)
    expect(args.parse(['一', {}])).toEqual(['一', { entityType: 'all', titleOnly: false, limit: 40 }])
    expect(searchEntityTypes).toEqual(['all', 'page', 'daily', 'folder', 'database', 'canvas'])
    for (const entityType of searchEntityTypes) {
      const options = { entityType, tagId: uuidv7(), folderId: uuidv7(), limit: 100, titleOnly: true }
      expect(args.parse(['x'.repeat(512), options])[1]).toEqual(options)
    }
  })

  it('rejects untrusted keys, non-v7 IDs, invalid types and excessive input', () => {
    for (const value of [null, { limit: 0 }, { limit: 101 }, { limit: 1.5 }, { titleOnly: 1 },
      { tagId: crypto.randomUUID() }, { folderId: '' }, { entityType: 'template' }, { sort: 'soon' }]) {
      expect(unifiedSearchOptionsSchema.safeParse(value).success).toBe(false)
    }
    for (const input of [[], [7], ['a\0b'], ['x'.repeat(513)], ['q', {}, 'extra']]) {
      expect(args.safeParse(input).success).toBe(false)
    }
  })
})

function sticky(canvasId: string, text: string, zIndex = 0): CanvasNode {
  return {
    id: uuidv7(), canvasId, zIndex, kind: 'sticky', data: { text, tone: 'sage' },
    x: 0, y: 0, width: 120, height: 80, refDocId: null, refBlockId: null, updatedAt: 1
  }
}

function checkSegments(hit: UnifiedSearchHit, term: string) {
  expect(hit.titleSegments.map(s => s.text).join('')).toBe(hit.title)
  expect(hit.snippetSegments.map(s => s.text).join('')).toBe(hit.snippet)
  expect([...hit.titleSegments, ...hit.snippetSegments].some(
    s => s.match && s.text.toLowerCase() === term.toLowerCase())).toBe(true)
}

describe('SearchRepo.queryUnified in a migrated vault', () => {
  let db: Connection
  let docs: DocumentRepo
  let search: SearchRepo
  let databases: DatabaseRepo
  let canvases: CanvasRepo

  beforeEach(() => {
    db = new Connection(':memory:')
    migrate(db)
    docs = new DocumentRepo(db)
    search = new SearchRepo(db)
    databases = new DatabaseRepo({ db, documents: docs })
    canvases = new CanvasRepo({ db })
  })
  afterEach(() => db.close())

  function ids(term: string, options?: UnifiedSearchOptions) {
    return search.queryUnified(term, options).map(hit => hit.id)
  }

  it('finds one/two-character CJK, trigram infixes, supplementary characters and English prefixes', () => {
    const page = docs.create({ title: '碎片', plainText: '开场\n藏着珍珠贝壳记录𠮷🌲\nDepth plus Dimension' })
    for (const term of ['珠', '珍珠', '珍珠贝', '𠮷🌲', 'DIMENSION']) {
      const hits = search.queryUnified('  ' + term + ' ')
      expect(hits).toHaveLength(1)
      expect(hits[0]).toMatchObject({ id: page.id, entityType: 'page', breadcrumb: [],
        matchedBlockId: page.blocks[term === 'DIMENSION' ? 2 : 1]!.id })
      checkSegments(hits[0]!, term)
    }
    const prefix = search.queryUnified('dim dep')[0]!
    expect(prefix.matchedBlockId).toBe(page.blocks[2]!.id)
    checkSegments(prefix, 'dim')
    checkSegments(prefix, 'dep')
    expect(ids(' \n\t ')).toEqual([])
  })

  it('keeps FTS syntax, LIKE metacharacters and HTML literal across all three sources', () => {
    const text = '海风 !%_ " [ ** ( <mark> OR'
    const doc = docs.create({ plainText: text })
    const { database } = databases.create({ title: text })
    const { canvas } = canvases.create({ title: '板' })
    canvases.saveGraph({ canvasId: canvas.id, nodes: [sticky(canvas.id, text)], edges: [] })
    docs.create({ title: 'Unrelated' })
    for (const term of ['!', '%', '_', '!%', '%_', '!%_', '"', '[', '**', '(', '<mark>', 'OR']) {
      const hits = search.queryUnified(term)
      expect(hits.map(item => item.id).sort()).toEqual([doc.id, database.id, canvas.id].sort())
      hits.forEach(hit => checkSegments(hit, term))
    }
    expect(ids('" OR 1=1 --')).toEqual([])
  })

  it('keeps punctuation attached to words even when unicode61 would discard it', () => {
    docs.create({ title: 'C 1000 XY', plainText: 'A B flight 一起' })
    const actual = docs.create({ plainText: 'C++ 100% X_ A*B f! 一_' })
    for (const term of ['C++', '100%', 'X_', 'A*B', 'f!', '一_']) {
      expect(ids(term)).toEqual([actual.id])
      checkSegments(search.queryUnified(term)[0]!, term)
    }
  })

  it('uses the original spelling and block for unicode61 accent-insensitive prefixes', () => {
    const page = docs.create({ title: 'Étude', plainText: '前言\nCafétéria 札记' })
    const [hit] = search.queryUnified('cafe')
    expect(hit?.matchedBlockId).toBe(page.blocks[1]!.id)
    checkSegments(hit!, 'Café')
    checkSegments(search.queryUnified('etude', { titleOnly: true })[0]!, 'Étude')
    const other = docs.create({ title: 'Travel', plainText: 'Cafe and resume' })
    const reverse = search.queryUnified('résumé')[0]!
    expect(reverse.matchedBlockId).toBe(other.blocks[0]!.id)
    checkSegments(reverse, 'resume')
  })

  it('resolves the first live block by rank, including in a daily note, and follows edits', () => {
    const daily = docs.create({ kind: 'daily', title: '晨间', plainText: '热身\n航线 A\n航线 B' })
    const [first] = search.queryUnified('航线', { entityType: 'daily' })
    expect(first).toMatchObject({ matchedBlockId: daily.blocks[1]!.id, snippet: '航线 A' })
    docs.editBlock(daily.id, { type: 'delete', id: daily.blocks[1]!.id })
    expect(search.queryUnified('航线')[0]).toMatchObject({ matchedBlockId: daily.blocks[2]!.id, snippet: '航线 B' })
    expect(search.queryUnified('晨间')[0]?.matchedBlockId).toBeNull()
    expect(ids('航线', { titleOnly: true })).toEqual([])
    docs.update(daily.id, { title: '航线日志' })
    expect(search.queryUnified('航线', { titleOnly: true })[0]).toMatchObject({ id: daily.id, matchedBlockId: null })
    docs.softDelete(daily.id)
    expect(ids('航线')).toEqual([])
    docs.restore(daily.id)
    expect(search.queryUnified('航线')[0]?.matchedBlockId).toBe(daily.blocks[2]!.id)
  })

  it('selects a full phrase before a partial token and keeps long snippets safe for Unicode', () => {
    const term = '山野笔记'.repeat(26)
    const page = docs.create({ plainText: 'release notes\nkey release Plan\n序🌲' + '静'.repeat(29) + term + '结束' })
    expect(search.queryUnified('release plan')[0]?.matchedBlockId).toBe(page.blocks[1]!.id)
    const [hit] = search.queryUnified(term)
    checkSegments(hit!, term)
    expect(hit?.snippet).toMatch(/^…🌲/u)
    expect(hit?.matchedBlockId).toBe(page.blocks[2]!.id)
  })

  it('locates the first paragraph of a pasted multi-line search', () => {
    const page = docs.create({ plainText: '前言\nNorth\nStar' })
    const [hit] = search.queryUnified('North\nStar')
    expect(hit?.matchedBlockId).toBe(page.blocks[1]!.id)
    checkSegments(hit!, 'North')
  })

  it('keeps both FTS indexes constrained to the title when requested', () => {
    const mixed = docs.create({ title: 'Depth', plainText: 'Dimension' })
    const full = docs.create({ title: 'Dimension and Depth', plainText: 'Dimension' })
    expect(ids('dim dep').sort()).toEqual([mixed.id, full.id].sort())
    for (const term of ['dim dep', 'men', 'im']) {
      expect(search.queryUnified(term, { titleOnly: true })).toMatchObject([
        { id: full.id, matchedBlockId: null }
      ])
    }
  })

  it('returns the owning database once for titles, descriptions, row titles, bodies and text cells', () => {
    const { database } = databases.create({ title: '研发排期', description: '北区 Roadmap', icon: '📋' })
    const field = databases.addProperty(database.id, { name: '说明', type: 'text' })
    databases.createRow(database.id, { title: '产品里程碑', plainText: '交付流程',
      values: { [field.id]: 'Stage 预演' } })
    databases.createRow(database.id, { title: '第二里程碑' })
    for (const term of ['研发排期', 'roadmap', '里程碑', '交付', '预演', 'stage']) {
      const hits = search.queryUnified(term)
      expect(hits).toMatchObject([{ id: database.id, title: database.title, icon: '📋', entityType: 'database',
        matchedBlockId: null }])
      checkSegments(hits[0]!, term)
      expect(ids(term, { titleOnly: true })).toEqual(term === '研发排期' ? [database.id] : [])
    }
    expect(search.queryUnified('里程碑')[0]?.snippet).toBe('匹配记录：产品里程碑')
    expect(ids(field.id)).toEqual([])
    expect(ids('里程碑', { entityType: 'page' })).toEqual([])
    databases.createRow(database.id, { title: '评审记录' })
    expect(search.queryUnified('记录')[0]?.snippetSegments).toEqual([
      { text: '匹配记录：', match: false }, { text: '评审', match: false }, { text: '记录', match: true }
    ])
  })

  it('limits canvases to title and live node text, never other JSON fields', () => {
    const { canvas } = canvases.create({ title: '设计白板', icon: '🎨' })
    const note = sticky(canvas.id, 'Workshop 构想', 1)
    const front = sticky(canvas.id, '首个构想')
    canvases.saveGraph({ canvasId: canvas.id, nodes: [note, front], edges: [] })
    const [hit] = search.queryUnified('构想', { entityType: 'canvas' })
    expect(hit).toMatchObject({ id: canvas.id, title: canvas.title, icon: '🎨', matchedBlockId: null })
    expect(hit?.snippet).toContain('首个构想')
    checkSegments(hit!, '构想')
    expect(ids('白板', { titleOnly: true })).toEqual([canvas.id])
    expect(ids('shop')).toEqual([canvas.id])
    for (const term of ['sage', 'tone', 'text', 'sticky']) expect(ids(term)).toEqual([])
    expect(ids('构想', { titleOnly: true })).toEqual([])
    canvases.saveGraph({ canvasId: canvas.id, nodes: [note], edges: [] })
    expect(ids('首个')).toEqual([])
    canvases.delete(canvas.id)
    expect(ids('构想')).toEqual([])
    expect(ids('设计白板')).toEqual([])
  })

  it('filters a whole subtree, including collections under pages, and clips paths to the nearest three parents', () => {
    const root = docs.create({ kind: 'folder', title: '工作' })
    const a = docs.create({ kind: 'folder', title: '产品规划', parentId: root.id })
    const b = docs.create({ kind: 'folder', title: '季度目标', parentId: a.id, tagNames: ['重点'] })
    const tagId = b.tags[0]!.id
    const parent = docs.create({ title: '项目', parentId: b.id })
    const page = docs.create({ title: '季度回顾', parentId: parent.id, tagNames: ['重点'] })
    const daily = docs.create({ kind: 'daily', title: '例会', plainText: '季度进展', parentId: parent.id,
      tagNames: ['重点'] })
    const { database } = databases.create({ title: '任务', docId: parent.id })
    databases.createRow(database.id, { title: '季度安排' })
    const { canvas } = canvases.create({ title: '季度看板', parentId: parent.id })
    docs.create({ title: '季度外部', tagNames: ['重点'] })
    databases.create({ title: '季度收集' })
    canvases.create({ title: '季度总结', parentId: root.id })
    const scope = { folderId: a.id }
    const hits = search.queryUnified('季度', scope)
    expect(hits.map(hit => hit.entityType).sort()).toEqual(['canvas', 'daily', 'database', 'folder', 'page'])
    for (const hit of hits) {
      expect(ids('季度', { ...scope, entityType: hit.entityType })).toEqual([hit.id])
      expect(hit.breadcrumb).toEqual(hit.id === b.id ? ['工作', '产品规划'] : ['产品规划', '季度目标', '项目'])
    }
    expect(ids('季度', { ...scope, titleOnly: true }).sort()).toEqual([b.id, page.id, canvas.id].sort())
    expect(ids('季度', { ...scope, tagId }).sort()).toEqual([b.id, page.id, daily.id].sort())
    expect(ids('季度', { ...scope, tagId, entityType: 'page', titleOnly: true })).toEqual([page.id])
    expect(ids('季度', { ...scope, tagId, entityType: 'database' })).toEqual([])
    expect(ids('季度', { ...scope, tagId, entityType: 'canvas' })).toEqual([])
    expect(ids('季度', { folderId: uuidv7() })).toEqual([])
    db.run('UPDATE tags SET deleted_at=1 WHERE id=?', tagId)
    expect(ids('季度', { tagId })).toEqual([])
    docs.softDelete(a.id)
    expect(ids('季度', scope)).toEqual([])
    // v1.1 presents live collections under a trashed parent at the vault root.
    expect(search.queryUnified('季度看板')[0]?.breadcrumb).toEqual([])
    expect(search.queryUnified('季度安排')[0]?.breadcrumb).toEqual([])
  })

  it('never returns deleted records, their documents, tombstoned blocks or templates', () => {
    const { database } = databases.create({ title: '读书索引' })
    const first = databases.createRow(database.id, { title: '未公开书目' })
    const second = databases.createRow(database.id, { plainText: '未公开札记' })
    databases.deleteRow(first.id)
    db.run('UPDATE documents SET deleted_at=1 WHERE id=?', second.docId)
    docs.create({ kind: 'template', title: '未公开模板' })
    docs.create({ kind: 'database_row', title: '未公开记录' })
    const page = docs.create({ title: '正常标题', plainText: '开头\n未公开私信' })
    db.run('UPDATE blocks SET deleted_at=1 WHERE id=?', page.blocks[1]!.id)
    expect(ids('未公开')).toEqual([])
    expect(search.queryUnified('正常标题')[0]?.snippet).not.toContain('未公开私信')
    const { database: removed } = databases.create({ title: '过期表' })
    databases.createRow(removed.id, { plainText: '过期行' })
    databases.delete(removed.id)
    expect(ids('过期')).toEqual([])
  })

  it('ranks all types together before limiting and looks up only the selected body hits', () => {
    const exact = canvases.create({ title: 'north' }).canvas
    const partial = databases.create({ title: 'North star' }).database
    const page = docs.create({ plainText: 'NORTH' })
    for (let i = 0; i < 9; i++) docs.create({ plainText: 'north' })
    db.run('UPDATE documents SET updated_at=1')
    db.run('UPDATE documents SET updated_at=2 WHERE id=?', page.id)
    const get = vi.spyOn(db, 'get')
    expect(ids('NoRth', { limit: 3 })).toEqual([exact.id, partial.id, page.id])
    expect(get.mock.calls.filter(([sql]) => /FROM blocks/.test(sql))).toHaveLength(1)
    expect(ids('north', { limit: 1 })).toEqual([exact.id])
    expect(ids('north')).toEqual(ids('north'))
    expect(ids('north')).toHaveLength(12)
  })

  it('uses the default and maximum limits after filtering, with stable tie-breaking', () => {
    const pages = Array.from({ length: 103 }, () => docs.create({ title: '同名' }))
    db.run('UPDATE documents SET updated_at=1')
    const byId = pages.map(page => page.id).sort().reverse()
    expect(ids('同名')).toEqual(byId.slice(0, 40))
    expect(ids('同名', { limit: 100 })).toEqual(byId.slice(0, 100))
    expect(() => search.queryUnified('同名', { limit: -1 })).toThrow()
  })

  it('only reads row blocks for the final owning databases and never jumps into a row', () => {
    for (let i = 0; i < 4; i++) {
      const { database } = databases.create({ title: '表 ' + i })
      for (let j = 0; j < 5; j++) databases.createRow(database.id, { plainText: '折叠命中 ' + j })
    }
    const get = vi.spyOn(db, 'get')
    const hits = search.queryUnified('折叠命中', { entityType: 'database', limit: 2 })
    expect(hits).toHaveLength(2)
    expect(new Set(hits.map(hit => hit.id)).size).toBe(2)
    for (const hit of hits) {
      expect(hit.matchedBlockId).toBeNull()
      expect(hit.snippet).toBe('匹配记录：折叠命中 0')
    }
    expect(get.mock.calls.filter(([sql]) => /FROM blocks/.test(sql))).toHaveLength(2)
  })

  it('does not search stale row text or choke on invalid JSON in an unrelated row or node', () => {
    const { database } = databases.create({ title: '测试表' })
    const row = databases.createRow(database.id, { plainText: '删除内容' })
    db.run('UPDATE blocks SET deleted_at=1 WHERE doc_id=?', row.docId)
    db.run('UPDATE database_rows SET values_json=? WHERE id=?', '{', row.id)
    const { canvas } = canvases.create({ title: '测试板' })
    const broken = sticky(canvas.id, '无效')
    const active = sticky(canvas.id, '正常内容')
    canvases.saveGraph({ canvasId: canvas.id, nodes: [broken, active], edges: [] })
    db.run('UPDATE canvas_nodes SET data_json=? WHERE id=?', 'invalid', broken.id)
    expect(ids('删除内容')).toEqual([])
    expect(ids('正常内容')).toEqual([canvas.id])
    expect(ids('invalid')).toEqual([])
  })

  it('retains the existing query result shape, row/template coverage, tags and highlighting', () => {
    const page = docs.create({ title: '兼容', tagNames: ['稳定'], plainText: '## 正文' })
    const template = docs.create({ kind: 'template', title: '兼容模板' })
    const row = docs.create({ kind: 'database_row', title: '兼容行' })
    const old = search.query('兼容')
    expect(old.map(hit => hit.id).sort()).toEqual([page.id, row.id, template.id].sort())
    expect(search.query('兼容', { tagId: page.tags[0]!.id, limit: 1 })).toEqual([{
      id: page.id, title: page.title, icon: null, updatedAt: page.updatedAt, snippet: '正文',
      titleSegments: [{ text: '兼容', match: true }], snippetSegments: [{ text: '正文', match: false }]
    }])
    expect(ids('兼容')).toEqual([page.id])
    expect(search.query('兼容')).toEqual(old)
  })
})

// Keep the renderer outside the Node composite project. Vitest imports the actual implementation.
interface Entry {
  kind: 'document' | 'database' | 'canvas' | 'graph' | 'tasks' | 'trash'
  refId: string
  blockId?: string | null
  title?: string
}
interface Pane { entries: Entry[]; index: number }
type Panes = Record<string, Pane>
type Step = (state: Pane) => { state: Pane; entry: Entry | null }
type Visit = (id: string, open: (entry: Entry) => void | Promise<void>) => Promise<Entry | null>
interface HistoryStore {
  panes: Panes
  navigating: ReadonlyMap<string, Entry>
  push(id: string, entry: Entry): void
  goBack: Visit
  goForward: Visit
  prune(id: string, valid: (entry: Entry) => boolean): void
  removePane(id: string): void
  clonePane(from: string, to: string): void
  reset(): void
}

const {
  createPaneHistory, pushNavigation, canGoBack, canGoForward, goBack, goForward,
  pruneHistory, clonePaneHistory, removePaneHistory, createHistoryStore
} = await vi.importActual<{
  createPaneHistory(): Pane
  pushNavigation(state: Pane, entry: Entry): Pane
  canGoBack(state: Pane): boolean
  canGoForward(state: Pane): boolean
  goBack: Step
  goForward: Step
  pruneHistory(state: Pane, valid: (entry: Entry) => boolean): Pane
  clonePaneHistory(map: Panes, from: string, to: string): Panes
  removePaneHistory(map: Panes, id: string): Panes
  createHistoryStore(): { getState(): HistoryStore }
}>('../../src/renderer/features/workbench/historyStore')

describe('pane navigation history', () => {
  const a: Entry = { kind: 'document', refId: 'a', blockId: 'p1', title: '旧标题' }
  const b: Entry = { kind: 'database', refId: 'b' }
  const c: Entry = { kind: 'canvas', refId: 'c' }
  const stack = (...entries: Entry[]) => entries.reduce(pushNavigation, createPaneHistory())

  it('stops at both ends, replaces metadata immutably and branches only on a new target', () => {
    const empty = stack()
    expect(empty).toEqual({ entries: [], index: -1 })
    expect(canGoBack(empty)).toBe(false)
    expect(canGoForward(empty)).toBe(false)
    expect(goBack(empty)).toEqual({ state: empty, entry: null })
    expect(goForward(empty)).toEqual({ state: empty, entry: null })

    const original = stack(a, b, c)
    const back = goBack(original)
    expect(back.entry).toEqual(b)
    expect(canGoBack(back.state)).toBe(true)
    expect(canGoForward(back.state)).toBe(true)
    expect(goForward(back.state)).toEqual({ state: original, entry: c })
    const start = goBack(back.state).state
    expect(goBack(start).entry).toBeNull()
    const changed = pushNavigation(start, { kind: 'document', refId: 'a', title: '新标题' })
    expect(changed.entries).toEqual([{ ...a, title: '新标题' }, b, c])
    expect(changed.index).toBe(0)
    expect(original).toEqual({ entries: [a, b, c], index: 2 })
    const moved = pushNavigation(changed, { kind: 'document', refId: 'a', blockId: null })
    expect(moved.entries[0]).toMatchObject({ title: '新标题', blockId: null })
    const branch = pushNavigation(moved, { kind: 'graph', refId: a.refId })
    expect(branch.entries).toHaveLength(2)
    expect(branch.entries[1]?.kind).toBe('graph')
    expect(goForward(branch).entry).toBeNull()
  })

  it('retains the newest 50 targets without evicting the oldest when branching mid-stack', () => {
    const items = Array.from({ length: 57 }, (_, i) => ({ ...a, refId: String(i) }))
    const full = stack(...items)
    expect(full).toEqual({ entries: items.slice(7), index: 49 })
    expect(pushNavigation(goBack(full).state, b)).toEqual({ entries: [...items.slice(7, -1), b], index: 49 })
  })

  it('removes invalid entries while preserving the current target or the closest predecessor', () => {
    const middle = goBack(stack(a, b, c)).state
    expect(pruneHistory(middle, entry => entry.refId !== 'a')).toEqual({ entries: [b, c], index: 0 })
    expect(pruneHistory(middle, entry => entry.refId !== 'b')).toEqual({ entries: [a, c], index: 0 })
    expect(pruneHistory(middle, entry => entry.refId === 'c')).toEqual(stack(c))
    expect(pruneHistory(middle, () => false)).toEqual(stack())
    expect(pruneHistory(middle, () => true)).toBe(middle)
  })

  it('inherits the forward branch on split and removes panes without mutating the source', () => {
    const left = goBack(stack(a, b, c)).state
    const map = { left }
    const split = clonePaneHistory(map, 'left', 'right')
    expect(split.right).toEqual(left)
    expect(split.right!.entries).not.toBe(left.entries)
    expect(goForward(split.right!).entry).toEqual(c)
    expect(removePaneHistory(split, 'left')).toEqual({ right: left })
    expect(clonePaneHistory(map, 'unknown', 'right')).toBe(map)
    expect(removePaneHistory(map, 'unknown')).toBe(map)
    expect(map).toEqual({ left })
  })

  it('does not release a new navigation guard when an old vault finishes opening a target', async () => {
    const { getState } = createHistoryStore()
    const { push, goBack, reset } = getState()
    const first = Promise.withResolvers<void>()
    const second = Promise.withResolvers<void>()
    push('pane', a)
    push('pane', b)
    const oldVisit = goBack('pane', () => first.promise)
    reset()
    push('pane', c)
    push('pane', a)
    const newVisit = goBack('pane', () => second.promise)
    first.resolve()
    await oldVisit
    expect(getState().navigating.get('pane')).toEqual(c)
    push('pane', b)
    expect(getState().panes.pane).toEqual({ entries: [c, a], index: 0 })
    second.resolve()
    await newVisit
    expect(getState().navigating.size).toBe(0)
  })

  it('isolates two panes while an async open is pending and rolls back a failed navigation', async () => {
    const { getState } = createHistoryStore()
    const { push, clonePane, goBack, goForward, prune, removePane, reset } = getState()
    push('left', a)
    push('left', b)
    clonePane('left', 'right')
    const ready = Promise.withResolvers<void>()
    const opening = goBack('left', async entry => {
      expect(entry).toEqual(a)
      await ready.promise
      push('left', { ...a, blockId: null })
    })
    expect(getState().navigating.has('left')).toBe(true)
    expect(await goForward('left', vi.fn())).toBeNull()
    push('left', c)
    push('right', c)
    expect(getState().panes.right).toEqual(stack(a, b, c))
    ready.resolve()
    expect(await opening).toEqual(a)
    expect(getState().panes.left).toEqual({ entries: [a, b], index: 0 })
    await expect(goForward('left', async () => { throw new Error('离线') })).rejects.toThrow('离线')
    expect(getState().panes.left?.index).toBe(0)
    expect(getState().navigating.size).toBe(0)
    prune('right', entry => entry.refId !== 'a')
    removePane('left')
    expect(getState().panes).toEqual({ right: stack(b, c) })
    reset()
    expect(getState().panes).toEqual({})
  })
})

// The integration shell does not import the new modal yet. Compile the real renderer entry in memory.
it('bundles the standalone search dialog with its themed controls and navigation styles', async () => {
  const result = await build({
    configFile: false, plugins: [react()], logLevel: 'silent',
    build: { write: false, minify: false, lib: {
      entry: 'src/renderer/features/workbench/UnifiedSearchModal.tsx', formats: ['es'], fileName: 'search'
    } }
  })
  const outputs = (Array.isArray(result) ? result : [result]).flatMap(bundle => 'output' in bundle ? bundle.output : [])
  const entry = outputs.find(item => item.type === 'chunk' && item.isEntry)
  expect(entry?.type === 'chunk' && entry.exports).toContain('UnifiedSearchModal')
  const styles = outputs.find(item => item.type === 'asset' && item.fileName.endsWith('.css'))
  const css = styles?.type === 'asset' ? String(styles.source) : ''
  expect(css).toContain('.us-pill')
  expect(css).toContain('.wb-history-button')
  expect(css).toContain('prefers-reduced-motion')
  expect(css).not.toMatch(/#[\da-f]{3,8}\b/i)
}, 15_000)
