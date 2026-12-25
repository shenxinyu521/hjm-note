import {
  createInitialLayout, findLeaf, listLeaves, type PaneTab, type SplitNode, type WorkbenchLayout
} from '../../shared/contracts/workbench'
import type { CanvasSummary } from '../../shared/contracts/canvas'
import type { DatabaseSummary } from '../../shared/contracts/database'
import type { DocumentSummary } from '../../shared/types'
import { isTreeKind, treeTitle } from '../features/workbench/treeModel'

export function isTreePage(doc: DocumentSummary) {
  return doc.deletedAt === null && isTreeKind(doc.kind)
}

export function selectedTab({ layout, activePaneId }: WorkbenchLayout) {
  const pane = findLeaf(layout, activePaneId)
  return pane?.tabs.find(tab => tab.id === pane.activeTabId)
}

export function documentTab(doc: DocumentSummary): PaneTab {
  return { kind: 'document', id: doc.id, refId: doc.id, title: treeTitle(doc) }
}

/** Keep split copies independent. Drop unavailable tabs and collapse only newly empty branches. */
export function reconcileLayout(snapshot: WorkbenchLayout | null, docs: DocumentSummary[],
  databases: DatabaseSummary[], canvases: CanvasSummary[] = []): WorkbenchLayout {
  if (!snapshot) {
    const first = docs.find(doc => doc.deletedAt === null && doc.kind === 'page') ??
      docs.find(doc => doc.deletedAt === null && doc.kind === 'daily')
    const layout = createInitialLayout(first && documentTab(first))
    return { layout, activePaneId: layout.id }
  }
  const pages = new Map(docs.filter(d => d.deletedAt === null).map(d => [d.id, d]))
  const boards = new Map(canvases.map(board => [board.id, board]))
  const tables = new Map(databases.map(db => [db.id, db]))
  function resolve(tab: PaneTab): PaneTab | null {
    let title: string
    switch (tab.kind) {
      case 'document': {
        const doc = pages.get(tab.refId)
        if (!doc) return null
        title = treeTitle(doc)
        break
      }
      case 'database': {
        const db = tables.get(tab.refId)
        if (!db) return null
        title = db.title.trim() || '未命名数据库'
        break
      }
      case 'canvas': {
        const board = boards.get(tab.refId)
        if (!board || board.deletedAt !== null) return null
        title = board.title.trim() || '未命名白板'
        break
      }
      case 'graph': title = '知识图谱'; break
      case 'tasks': title = '今日与待办'; break
      case 'trash': title = '回收站'; break
      default: return null
    }
    return title === tab.title ? tab : { ...tab, title }
  }
  function visit(node: SplitNode): SplitNode | null {
    if (node.type === 'split') {
      const first = visit(node.first)
      const second = visit(node.second)
      if (!first || !second) return first ?? second
      return first === node.first && second === node.second ? node : { ...node, first, second }
    }
    const tabs = node.tabs.map(resolve).filter(tab => tab !== null)
    if (tabs.length === node.tabs.length && tabs.every((tab, i) => tab === node.tabs[i])) return node
    if (!tabs.length) return null
    const index = node.tabs.findIndex(tab => tab.id === node.activeTabId)
    const activeTabId = tabs.some(tab => tab.id === node.activeTabId) ? node.activeTabId :
      tabs[Math.min(index, tabs.length - 1)]!.id
    return { ...node, tabs, activeTabId }
  }
  const layout = visit(snapshot.layout) ?? createInitialLayout()
  const activePaneId = findLeaf(layout, snapshot.activePaneId)?.id ?? listLeaves(layout)[0]!.id
  return { layout, activePaneId }
}
