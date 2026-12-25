import { mkdtempSync, rmSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  closePane, closeTabInPane, createInitialLayout, findLeaf, listLeaves, moveTabBetweenPanes,
  openTabInPane, splitPane, updateSplitRatio, workbenchArgValidators, workbenchLayoutSchema, type PaneTab
} from '../../src/shared/contracts/workbench'
import { dailyNote } from '../../src/shared/text'
import { uuidv7 } from '../../src/shared/ids'
import {
  createWorkbenchHandlers, DailyTemplateService, getPreferences, TreeService, updatePreferences
} from '../../src/main/features/workbench'
import { VaultManager } from '../../src/main/vault/vaultManager'

function tab(id: string): PaneTab { return { id, kind: 'document', refId: id } }

describe('split workbench', () => {
  it('opens, replaces and reactivates a tab without changing the previous tree', () => {
    const empty = createInitialLayout()
    expect(empty).toMatchObject({ tabs: [], activeTabId: null })
    const a = openTabInPane(empty, empty.id, tab('a'), true)
    const b = openTabInPane(a, empty.id, tab('b'))
    const again = openTabInPane(b, empty.id, tab('a'))
    const replaced = openTabInPane(again, empty.id, tab('c'), true)
    expect(findLeaf(replaced, empty.id)).toEqual({ ...empty, tabs: [tab('c'), tab('b')], activeTabId: 'c' })
    expect(findLeaf(b, empty.id)?.activeTabId).toBe('b')
    expect(findLeaf(again, empty.id)?.tabs).toHaveLength(2)
    expect(openTabInPane(b, 'stale', tab('d'))).toBe(b)
    expect(findLeaf(b, 'stale')).toBeNull()
  })

  it('keeps nested panes independent and focuses the nearest neighbor on collapse', () => {
    const a = createInitialLayout(tab('a'))
    const right = splitPane(a, a.id, 'horizontal', tab('b'))
    const down = splitPane(right.root, right.newPaneId, 'vertical', tab('c'))
    expect(down.root).toMatchObject({
      direction: 'horizontal', ratio: .5, first: a,
      second: { direction: 'vertical', first: { id: right.newPaneId }, second: { id: down.newPaneId } }
    })
    expect(listLeaves(down.root).map(pane => pane.activeTabId)).toEqual(['a', 'b', 'c'])
    expect(listLeaves(down.root)[0]).toBe(a)
    const closed = closeTabInPane(down.root, right.newPaneId, 'b')
    expect(closed.nextActivePaneId).toBe(down.newPaneId)
    expect(closed.root).toMatchObject({ direction: 'horizontal', first: a, second: { id: down.newPaneId } })
    expect(closeTabInPane(closed.root, down.newPaneId, 'c')).toEqual({ root: a, nextActivePaneId: a.id })
    expect(closeTabInPane(a, a.id, 'a').root).toEqual({ ...a, tabs: [], activeTabId: null })
    expect(closeTabInPane(a, a.id, 'missing').root).toBe(a)
    const empty = splitPane(a, a.id, 'horizontal')
    expect(closePane(empty.root, empty.newPaneId).root).toBe(a)
  })

  it('moves and reorders tabs, preserves unrelated selection and prunes empty source panes', () => {
    const a = createInitialLayout(tab('a'))
    const ab = openTabInPane(a, a.id, tab('b'))
    const { root, newPaneId } = splitPane(ab, a.id, 'vertical', tab('c'))
    const moved = moveTabBetweenPanes(root, a.id, newPaneId, 'a', 0)
    expect(findLeaf(moved, a.id)?.activeTabId).toBe('b')
    expect(findLeaf(moved, newPaneId)).toMatchObject({ tabs: [tab('a'), tab('c')], activeTabId: 'a' })
    const reordered = moveTabBetweenPanes(moved, newPaneId, newPaneId, 'a', 20)
    const merged = moveTabBetweenPanes(reordered, a.id, newPaneId, 'b', -1)
    expect(merged).toMatchObject({ type: 'leaf', tabs: [tab('b'), tab('c'), tab('a')], activeTabId: 'b' })
    expect(closeTabInPane(merged, newPaneId, 'b').root).toMatchObject({ activeTabId: 'c' })
    expect(moveTabBetweenPanes(root, a.id, 'absent', 'b')).toBe(root)
    expect(moveTabBetweenPanes(root, a.id, newPaneId, 'missing')).toBe(root)
  })

  it('clamps nested sashes, ignores invalid events, and rejects corrupt snapshots', () => {
    const first = createInitialLayout(tab('A'))
    const { root } = splitPane(first, first.id, 'vertical')
    if (root.type !== 'split') throw new Error('expected split')
    expect(updateSplitRatio(root, root.id, -3)).toMatchObject({ ratio: .15 })
    expect(updateSplitRatio(root, root.id, 4)).toMatchObject({ ratio: .85 })
    expect(updateSplitRatio(root, root.id, Number.NaN)).toBe(root)
    expect(updateSplitRatio(root, first.id, .25)).toBe(root)
    const layout = { layout: root, activePaneId: first.id }
    expect(workbenchLayoutSchema.parse(layout)).toEqual(layout)
    for (const invalid of [
      { ...layout, activePaneId: root.id },
      { ...layout, layout: { ...root, ratio: 1 } },
      { ...layout, layout: { ...root, second: first } },
      { ...layout, layout: { ...first, activeTabId: 'missing' } },
      { ...layout, layout: { ...first, tabs: [tab('A'), tab('A')] } }
    ]) expect(workbenchLayoutSchema.safeParse(invalid).success).toBe(false)
  })
})

describe('workbench vault services', () => {
  let root: string
  let manager: VaultManager
  beforeEach(() => {
    root = mkdtempSync(resolve('src/main/features/workbench/.test-'))
    manager = new VaultManager(join(root, 'profile'), join(root, 'vault'))
    manager.initialize()
  })
  afterEach(() => {
    manager.close()
    rmSync(root, { recursive: true, force: true })
  })

  function siblings() {
    const parentId = manager.documents.create({ title: 'Parent' }).id
    const child = (title: string) => manager.documents.create({ title, parentId })
    const a = child('A'), b = child('B'), c = child('C')
    const order = () => manager.documents.listTree().filter(row => row.parentId === parentId).map(row => row.title)
    return { parentId, a, b, c, order }
  }

  it('reorders in one fractional write and accepts first, last and single-anchor positions', () => {
    const { parentId, a, b, c, order } = siblings()
    const trash = manager.documents.create({ title: '已删除' })
    manager.documents.softDelete(trash.id)
    const fresh = TreeService.moveDocument(manager, { id: c.id, parentId, beforeId: a.id, afterId: b.id })
    expect(fresh).toEqual(manager.documents.listTree(true))
    expect(order()).toEqual(['A', 'C', 'B'])
    const changed = manager.documents.get(c.id)!
    expect(a.rank < changed.rank && changed.rank < b.rank).toBe(true)
    expect(changed.revision).toBe(c.revision + 1)
    expect(changed.updatedAt).toBeGreaterThanOrEqual(c.updatedAt)
    expect(manager.documents.get(a.id)).toEqual(a)
    expect(manager.documents.get(b.id)).toEqual(b)
    TreeService.moveDocument(manager, { id: b.id, parentId, afterId: a.id })
    expect(order()).toEqual(['B', 'A', 'C'])
    TreeService.moveDocument(manager, { id: c.id, parentId, beforeId: b.id })
    expect(order()).toEqual(['B', 'C', 'A'])
    TreeService.moveDocument(manager, { id: b.id, parentId })
    expect(order()).toEqual(['C', 'A', 'B'])
  })

  it('reparents entire subtrees at root and below pages, rejecting self and ancestor cycles', () => {
    const { parentId, a, b, c, order } = siblings()
    const child = manager.documents.create({ parentId: a.id })
    const move = TreeService.moveDocument
    move(manager, { id: a.id, parentId: c.id })
    expect(order()).toEqual(['B', 'C'])
    expect(manager.documents.get(child.id)?.parentId).toBe(a.id)
    const before = manager.documents.listTree()
    for (const input of [
      { id: a.id, parentId: a.id }, { id: parentId, parentId: child.id },
      { id: a.id, parentId: uuidv7() }, { id: b.id, parentId, afterId: child.id },
      { id: a.id, parentId, beforeId: c.id, afterId: b.id }, { id: c.id, parentId, beforeId: c.id }
    ]) expect(() => move(manager, input)).toThrow()
    expect(manager.documents.listTree()).toEqual(before)
    move(manager, { id: a.id, parentId: null, afterId: parentId })
    expect(manager.documents.get(a.id)?.parentId).toBeNull()
    manager.documents.softDelete(c.id)
    expect(() => move(manager, { id: a.id, parentId: c.id })).toThrow()
    expect(() => move(manager, { id: c.id, parentId: a.id })).toThrow()
    expect(() => move(manager, { id: a.id, parentId, beforeId: c.id })).toThrow()
  })

  it('repairs duplicate ranks in BINARY order and rolls the whole rebalance back on failure', () => {
    const { parentId, a, b, c, order } = siblings()
    manager.db.run('UPDATE documents SET rank=? WHERE id=?', a.rank, b.id)
    const before = manager.documents.listTree()
    const move = () => TreeService.moveDocument(manager, { id: c.id, parentId, beforeId: a.id, afterId: b.id })
    manager.db.exec(`CREATE TEMP TRIGGER stop_move BEFORE UPDATE ON documents WHEN old.title='C'
      BEGIN SELECT RAISE(ABORT, 'interrupted'); END`)
    expect(move).toThrow(/interrupted/)
    expect(manager.documents.listTree()).toEqual(before)
    manager.db.exec('DROP TRIGGER stop_move')
    const ranks = move().filter(doc => doc.parentId === parentId).map(doc => doc.rank)
    expect(order()).toEqual(['A', 'C', 'B'])
    expect(ranks[0]! < ranks[1]! && ranks[1]! < ranks[2]!).toBe(true)
  })

  it('seeds the four structured templates once, even when the first user action is save', () => {
    const source = manager.documents.create({ title: '随笔', plainText: '今天' })
    const saved = DailyTemplateService.saveAsTemplate(manager, { docId: source.id })
    DailyTemplateService.ensureBuiltInTemplates(manager.db)
    const templates = DailyTemplateService.listTemplates(manager)
    expect(templates.map(item => item.title)).toEqual(['会议纪要', '每周复盘', '项目方案 Brief', '读书笔记', '随笔'])
    for (const item of templates.slice(0, 4)) {
      expect(manager.documents.get(item.id)?.blocks.filter(block => block.type === 'heading')).toHaveLength(4)
    }
    manager.documents.softDelete(saved.id)
    expect(DailyTemplateService.listTemplates(manager)).toEqual(templates.slice(0, 4))
  })

  it('creates independent, searchable copies with presentation and tags but no personal flags', () => {
    const source = manager.documents.create({
      title: '笔记', plainText: '## 小结\n可复用的正文', tagNames: ['手记'], isPinned: true,
      isFavorite: true, fullWidth: false, fontFamily: 'serif', cover: 'mountains', icon: 'pen'
    })
    const template = DailyTemplateService.saveAsTemplate(manager, { docId: source.id, title: ' 我的模板 ' })
    expect(template).toMatchObject({ kind: 'template', title: '我的模板', isPinned: false, isFavorite: false })
    const page = DailyTemplateService.createFromTemplate(manager,
      { templateId: template.id, title: '第二篇', parentId: source.id })
    expect(page).toMatchObject({
      kind: 'page', parentId: source.id, title: '第二篇', plainText: source.plainText, tags: source.tags,
      fullWidth: false, fontFamily: 'serif', icon: 'pen', cover: 'mountains', dailyKey: null, revision: 1
    })
    expect(page.blocks[0]?.id).not.toBe(template.blocks[0]?.id)
    expect(page.blocks[0]?.id).not.toBe(source.blocks[0]?.id)
    expect(manager.search.query('可复用').map(item => item.id)).toContain(page.id)
    manager.documents.update(page.id, { plainText: '改写' })
    expect(manager.documents.get(template.id)).toEqual(template)
    manager.documents.softDelete(template.id)
    for (const templateId of [template.id, source.id, uuidv7()]) {
      expect(() => DailyTemplateService.createFromTemplate(manager, { templateId })).toThrow()
    }
    expect(() => DailyTemplateService.saveAsTemplate(manager, { docId: template.id })).toThrow()
  })

  it('keeps structured content, marks and block identities consistent for templates, pages and dailies', () => {
    const source = manager.documents.create({ title: '带格式文档', plainText: '结构标题\n重点内容' })
    const nodes = [
      { type: 'heading', attrs: { blockId: source.blocks[0]!.id, level: 2 },
        content: [{ type: 'text', text: '结构标题' }] },
      { type: 'callout', attrs: { blockId: source.blocks[1]!.id, tone: 'info' },
        content: [{ type: 'paragraph', content: [{ type: 'text', text: '重点内容', marks: [{ type: 'bold' }] }] }] }
    ]
    manager.db.run('UPDATE documents SET content_json=? WHERE id=?',
      JSON.stringify({ type: 'doc', content: nodes }), source.id)
    for (const node of nodes) manager.db.run('UPDATE blocks SET type=?, content_json=? WHERE id=?',
      node.type, JSON.stringify(node), node.attrs.blockId)
    const template = DailyTemplateService.saveAsTemplate(manager, { docId: source.id })
    const page = DailyTemplateService.createFromTemplate(manager, { templateId: template.id })
    updatePreferences(manager, { vaultId: manager.vaultId, dailyTemplateId: template.id })
    const daily = DailyTemplateService.openOrCreateDaily(manager, '2037-01-03')
    const copies = [template, page, daily]
    for (const copy of copies) {
      const expected = nodes.map((node, i) => ({
        ...node, attrs: { ...node.attrs, blockId: copy.blocks[i]!.id }
      }))
      expect(copy.content.content).toEqual(expected)
      expect(copy.blocks.map(block => block.content)).toEqual(expected)
      expect(copy.blocks.every(block => block.docId === copy.id && block.revision === 1)).toBe(true)
    }
    expect(new Set([source, ...copies].flatMap(doc => doc.blocks.map(block => block.id))).size).toBe(8)
    expect(manager.search.query('重点内容').map(hit => hit.id)).toEqual(expect.arrayContaining(copies.map(doc => doc.id)))
    const before = manager.documents.listTree()
    manager.db.run('UPDATE blocks SET deleted_at=1 WHERE id=?', source.blocks[1]!.id)
    expect(() => DailyTemplateService.saveAsTemplate(manager, { docId: source.id })).toThrow(/内容块/)
    expect(manager.documents.listTree()).toEqual(before)
  })

  it('reuses daily notes, filters the active month, preserves edits and handles leap days', () => {
    const { openOrCreateDaily, listDailyDates } = DailyTemplateService
    const leap = openOrCreateDaily(manager, '2028-02-29')
    expect(leap).toMatchObject({ kind: 'daily', title: '2028-02-29', dailyKey: '2028-02-29' })
    expect(leap.plainText).toBe(dailyNote(new Date(2028, 1, 29)).plainText)
    expect(leap.plainText).toBe('## 今日记录\n\n\n## 想法与灵感\n\n\n## 明日计划\n')
    expect(leap.plainText).not.toContain('# 2028-02-29')
    const edited = manager.documents.update(leap.id, { plainText: '晴天' })
    expect(openOrCreateDaily(manager, '2028-02-29')).toEqual(edited)
    openOrCreateDaily(manager, '2028-03-01')
    const first = openOrCreateDaily(manager, '2028-02-01')
    manager.documents.softDelete(openOrCreateDaily(manager, '2028-02-02').id)
    expect(listDailyDates(manager.db, '2028-02')).toEqual([
      { dailyKey: '2028-02-01', docId: first.id, wordCount: first.wordCount },
      { dailyKey: '2028-02-29', docId: leap.id, wordCount: 2 }
    ])
    expect(() => openOrCreateDaily(manager, '2027-02-29')).toThrow()
    expect(() => listDailyDates(manager.db, '2028-%')).toThrow()
  })

  it('persists independent layout and daily-template choices without corrupting M0 settings', () => {
    const vaultId = manager.vaultId
    const template = DailyTemplateService.listTemplates(manager)[1]!
    const initial = createInitialLayout(tab('one'))
    const { root: layout, newPaneId: activePaneId } = splitPane(initial, initial.id, 'vertical', tab('two'))
    updatePreferences(manager, { vaultId, dailyTemplateId: template.id })
    updatePreferences(manager, { vaultId, layout: { layout, activePaneId } })
    const expected = { vaultId, layout: { layout, activePaneId }, dailyTemplateId: template.id }
    expect(getPreferences(manager, vaultId)).toEqual(expected)
    manager.updateSettings({ theme: 'deep-obsidian' })
    manager.close()
    manager.initialize()
    expect(getPreferences(manager, vaultId)).toEqual(expected)
    const day = DailyTemplateService.openOrCreateDaily(manager, '2025-06-04')
    expect(day.plainText).toEqual(manager.documents.get(template.id)?.plainText)
    expect(() => updatePreferences(manager, { vaultId, dailyTemplateId: day.id })).toThrow()
    manager.documents.softDelete(template.id)
    expect(getPreferences(manager, vaultId).dailyTemplateId).toBeNull()
    expect(DailyTemplateService.openOrCreateDaily(manager, '2025-06-05').plainText).toContain('今日记录')
    expect(DailyTemplateService.openOrCreateDaily(manager, '2025-06-04')).toEqual(day)
    manager.db.run("UPDATE workbench_preferences SET layout_json='invalid'")
    expect(getPreferences(manager, vaultId).layout).toBeNull()
  })

  it('empties only trash, counts nested documents, and cascades without broken references', () => {
    const { parentId, a, b } = siblings()
    const keep = manager.documents.create({ title: '保留', plainText: '仍能搜索' })
    manager.documents.softDelete(a.id)
    manager.documents.softDelete(parentId)
    expect(DailyTemplateService.emptyTrash(manager)).toEqual({ deletedCount: 4 })
    expect(DailyTemplateService.emptyTrash(manager)).toEqual({ deletedCount: 0 })
    expect(manager.documents.get(b.id)).toBeNull()
    expect(manager.documents.get(keep.id)).toEqual(keep)
    expect(manager.db.all('SELECT id FROM blocks WHERE doc_id=?', a.id)).toEqual([])
    expect(manager.db.all('PRAGMA foreign_key_check')).toEqual([])
    expect(manager.search.query('仍能搜索')[0]?.id).toBe(keep.id)
  })

  it('validates tuples and dispatches against the current vault, rejecting stale preference writes', () => {
    const handlers = createWorkbenchHandlers(manager)
    expect(Object.keys(handlers).sort()).toEqual(Object.keys(workbenchArgValidators).sort())
    const old = manager.vaultId
    const template = handlers['workbench:listTemplates']()[0]!
    expect(() => handlers['workbench:openOrCreateDaily']('2028-13-01')).toThrow(/参数/)
    expect(() => handlers['workbench:moveDocument']({ id: 'bad', parentId: null })).toThrow(/参数/)
    expect(workbenchArgValidators['workbench:emptyTrash'].safeParse([false]).success).toBe(false)
    expect(workbenchArgValidators['workbench:saveAsTemplate'].safeParse([{ docId: old, extra: 1 }]).success).toBe(false)
    manager.createVault(join(root, 'another'))
    expect(() => handlers['workbench:createFromTemplate']({ templateId: template.id })).toThrow()
    expect(() => handlers['workbench:updatePreferences']({ vaultId: old, layout: null })).toThrow()
    expect(handlers['workbench:getPreferences'](manager.vaultId).layout).toBeNull()
    expect(handlers['workbench:listTemplates']()).toHaveLength(4)
  })
})
