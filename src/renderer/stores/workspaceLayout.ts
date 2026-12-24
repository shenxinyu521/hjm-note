import {
  createInitialLayout, findLeaf, listLeaves, type PaneTab, type SplitNode, type WorkbenchLayout
} from '../../shared/contracts/workbench'
import type { DatabaseSummary } from '../../shared/contracts/database'
import type { DocumentSummary } from '../../shared/types'
import { displayTitle } from '../../shared/text'

export function isTreePage(doc: DocumentSummary) {
  return doc.deletedAt === null && (doc.kind === 'page' || doc.kind === 'daily')
}

export function selectedTab({ layout, activePaneId }: WorkbenchLayout) {
  const pane = findLeaf(layout, activePaneId)
  return pane?.tabs.find(tab => tab.id === pane.activeTabId)
}

export function documentTab(doc: DocumentSummary): PaneTab {
  return { kind: 'document', id: doc.id, refId: doc.id, title: displayTitle(doc.title) }
}

/** Keep split copies independent. Drop unavailable tabs and collapse only newly empty branches. */
export function reconcileLayout(snapshot: WorkbenchLayout | null, docs: DocumentSummary[],
  databases: DatabaseSummary[]): WorkbenchLayout {
  if (!snapshot) {
    const first = docs.find(isTreePage)
    const layout = createInitialLayout(first && documentTab(first))
    return { layout, activePaneId: layout.id }
  }
  const pages = new Map(docs.filter(d => d.deletedAt === null).map(d => [d.id, d]))
  const tables = new Map(databases.map(db => [db.id, db]))
  function resolve(tab: PaneTab): PaneTab | null {
    let title: string
    switch (tab.kind) {
      case 'document': {
        const doc = pages.get(tab.refId)
        if (!doc) return null
        title = displayTitle(doc.title)
        break
      }
      case 'database': {
        const db = tables.get(tab.refId)
        if (!db) return null
        title = db.title.trim() || '未命名数据库'
        break
      }
      case 'graph': title = '知识图谱'; break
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
