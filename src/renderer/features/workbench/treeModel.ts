import type { CanvasSummary } from '../../../shared/contracts/canvas'
import type { DatabaseSummary } from '../../../shared/contracts/database'
import type { MoveDocumentInput } from '../../../shared/contracts/workbench'
import { displayTitle } from '../../../shared/text'
import type { DocumentKind, DocumentSummary } from '../../../shared/types'

export function isTreeKind(kind: DocumentKind) {
  return kind === 'page' || kind === 'daily' || kind === 'folder'
}

/**
 * Auto-created root daily notes live in the dedicated Daily Hub (calendar + recent list)
 * rather than cluttering the root of the Knowledge Directory. Daily notes explicitly filed
 * inside a folder/page, or ones that own nested children, stay visible in the tree.
 */
export function filterKnowledgeTreeDocs(
  docs: DocumentSummary[],
  databases: DatabaseSummary[] = [],
  canvases: CanvasSummary[] = []
): DocumentSummary[] {
  const active = docs.filter(doc => doc.deletedAt === null && isTreeKind(doc.kind))
  const withChildren = new Set<string>()
  for (const doc of active) if (doc.parentId) withChildren.add(doc.parentId)
  for (const db of databases) if (db.deletedAt === null && db.docId) withChildren.add(db.docId)
  for (const canvas of canvases) if (canvas.deletedAt === null && canvas.parentId) withChildren.add(canvas.parentId)
  return active.filter(doc => doc.kind !== 'daily' || doc.parentId !== null || withChildren.has(doc.id))
}

export function listRecentDailyDocs(docs: DocumentSummary[]): DocumentSummary[] {
  return docs
    .filter(doc => doc.deletedAt === null && doc.kind === 'daily')
    .sort((a, b) => {
      const keyA = a.dailyKey ?? a.title
      const keyB = b.dailyKey ?? b.title
      if (keyA !== keyB) return keyA < keyB ? 1 : -1
      return b.updatedAt - a.updatedAt || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0)
    })
}

export function treeTitle(doc: Pick<DocumentSummary, 'kind' | 'title'>) {
  return doc.kind === 'folder' ? doc.title.trim() || '未命名文件夹' : displayTitle(doc.title)
}

export type DropZone = 'before' | 'inside' | 'after'
export interface TreeRow {
  doc: DocumentSummary
  depth: number
  position: number
  count: number
  childCount: number
  hasChildren: boolean
}
export interface TreeIndex {
  byId: Map<string, DocumentSummary>
  groups: Map<string | null, DocumentSummary[]>
}

function compare(a: DocumentSummary, b: DocumentSummary) {
  if (a.rank !== b.rank) return a.rank < b.rank ? -1 : 1
  return a.id === b.id ? 0 : a.id < b.id ? -1 : 1
}

/** Build once per data change. A pending move is visual only until SQLite supplies the real rank. */
export function indexTree(docs: DocumentSummary[], move?: MoveDocumentInput): TreeIndex {
  const byId = new Map<string, DocumentSummary>()
  const groups = new Map<string | null, DocumentSummary[]>()
  for (const doc of docs) {
    if (doc.deletedAt !== null || !isTreeKind(doc.kind)) continue
    byId.set(doc.id, doc)
    if (move?.id === doc.id) continue
    const group = groups.get(doc.parentId)
    if (group) group.push(doc)
    else groups.set(doc.parentId, [doc])
  }
  for (const group of groups.values()) group.sort(compare)
  if (move && byId.has(move.id)) {
    const doc = { ...byId.get(move.id)!, parentId: move.parentId }
    byId.set(doc.id, doc)
    const group = groups.get(doc.parentId) ?? []
    const anchor = group.findIndex(item => item.id === (move.afterId ?? move.beforeId))
    const at = anchor < 0 ? group.length : anchor + Number(!move.afterId)
    group.splice(at, 0, doc)
    groups.set(doc.parentId, group)
  }
  return { byId, groups }
}

export function visibleRows({ groups }: TreeIndex, collapsed: ReadonlySet<string>) {
  const rows: TreeRow[] = []
  const stack: TreeRow[] = []
  function push(parent: string | null, depth: number) {
    const group = groups.get(parent)
    if (!group) return
    for (let i = group.length - 1; i >= 0; i--) {
      const doc = group[i]!
      const childCount = groups.get(doc.id)?.length ?? 0
      stack.push({ doc, depth, count: group.length, position: i + 1, childCount, hasChildren: childCount > 0 })
    }
  }
  push(null, 0)
  while (stack.length) {
    const row = stack.pop()!
    rows.push(row)
    if (row.hasChildren && !collapsed.has(row.doc.id)) push(row.doc.id, row.depth + 1)
  }
  return rows
}

/** Each page contributes once, including pages nested directly under other pages. */
export function folderDocumentCounts(docs: DocumentSummary[]) {
  const counts = new Map<string, number>()
  const rows = visibleRows(indexTree(docs), new Set())
  for (const { doc } of rows.reverse()) {
    if (!doc.parentId) continue
    const total = (counts.get(doc.id) ?? 0) + Number(doc.kind !== 'folder')
    counts.set(doc.parentId, (counts.get(doc.parentId) ?? 0) + total)
  }
  return counts
}

export function dropInput(tree: TreeIndex, id: string, targetId: string, zone: DropZone): MoveDocumentInput | null {
  const target = tree.byId.get(targetId)
  const source = tree.byId.get(id)
  if (!target || !source || id === targetId) return null
  const parentId = zone === 'inside' ? target.id : target.parentId
  const visited = new Set([id])
  for (let parent = parentId; parent; parent = tree.byId.get(parent)?.parentId ?? null) {
    if (visited.has(parent)) return null
    visited.add(parent)
  }
  const group = tree.groups.get(parentId) ?? []
  const siblings = group.filter(item => item.id !== id)
  const index = zone === 'inside' ? siblings.length
    : siblings.indexOf(target) + Number(zone === 'after')
  if (source.parentId === parentId && index === group.indexOf(source)) return null
  return { id, parentId, beforeId: siblings[index - 1]?.id ?? null, afterId: siblings[index]?.id ?? null }
}

export function keyboardMove(tree: TreeIndex, doc: DocumentSummary, key: string) {
  const group = tree.groups.get(doc.parentId) ?? []
  const index = group.indexOf(doc)
  if (key === 'ArrowLeft' && doc.parentId) return dropInput(tree, doc.id, doc.parentId, 'after')
  if (key === 'ArrowRight' && index > 0) return dropInput(tree, doc.id, group[index - 1]!.id, 'inside')
  if (key === 'ArrowUp' && index > 0) return dropInput(tree, doc.id, group[index - 1]!.id, 'before')
  if (key === 'ArrowDown' && index + 1 < group.length) return dropInput(tree, doc.id, group[index + 1]!.id, 'after')
  return null
}

export type UnifiedEntityType = 'document' | 'database' | 'canvas'
export type UnifiedTreeItem = { id: string; parentId: string | null; title: string } & (
  | { entityType: 'document'; doc: DocumentSummary }
  | { entityType: 'database'; database: DatabaseSummary }
  | { entityType: 'canvas'; canvas: CanvasSummary }
)
export type CollectionItem = Extract<UnifiedTreeItem, { entityType: 'database' | 'canvas' }>
export interface UnifiedTreeRow extends Omit<TreeRow, 'doc'> {
  item: UnifiedTreeItem
}
export interface UnifiedTreeIndex {
  documents: TreeIndex
  byId: Map<string, UnifiedTreeItem>
  groups: Map<string | null, UnifiedTreeItem[]>
}

/** Keep rank anchors document-only. Collections sort together after the ranked siblings. */
export function indexUnifiedTree(docs: DocumentSummary[], databases: DatabaseSummary[] = [],
  canvases: CanvasSummary[] = [], pendingMove?: MoveDocumentInput): UnifiedTreeIndex {
  const visible = docs.filter(doc => doc.deletedAt === null && isTreeKind(doc.kind))
  const ids = new Set(visible.map(doc => doc.id))
  const parent = (id: string | null) => id && ids.has(id) ? id : null
  // A missing or trashed ancestor only changes the projection, never the stored foreign key.
  const documents = indexTree(visible.map(doc => doc.parentId && !ids.has(doc.parentId)
    ? { ...doc, parentId: null } : doc), pendingMove)
  const byId = new Map<string, UnifiedTreeItem>()
  const groups = new Map<string | null, UnifiedTreeItem[]>()
  function append(item: UnifiedTreeItem) {
    byId.set(item.id, item)
    const group = groups.get(item.parentId)
    if (group) group.push(item)
    else groups.set(item.parentId, [item])
  }
  for (const group of documents.groups.values()) {
    for (const doc of group) append({
      entityType: 'document', id: doc.id, parentId: doc.parentId, title: treeTitle(doc), doc
    })
  }
  const collections: CollectionItem[] = []
  for (const database of databases) {
    if (database.deletedAt === null) collections.push({
      entityType: 'database', id: database.id, parentId: parent(database.docId),
      title: database.title.trim() || '未命名数据库', database
    })
  }
  for (const canvas of canvases) {
    if (canvas.deletedAt === null) collections.push({
      entityType: 'canvas', id: canvas.id, parentId: parent(canvas.parentId),
      title: canvas.title.trim() || '未命名白板', canvas
    })
  }
  const updated = (item: CollectionItem) => item.entityType === 'database' ? item.database.updatedAt : item.canvas.updatedAt
  collections.sort((a, b) => updated(b) - updated(a) || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0))
  collections.forEach(append)
  return { documents, byId, groups }
}

export function visibleUnifiedRows({ groups }: UnifiedTreeIndex, collapsed: ReadonlySet<string> = new Set()) {
  const rows: UnifiedTreeRow[] = []
  const stack: UnifiedTreeRow[] = []
  function push(parent: string | null, depth: number) {
    const group = groups.get(parent)
    if (!group) return
    for (let i = group.length - 1; i >= 0; i--) {
      const item = group[i]!
      const childCount = groups.get(item.id)?.length ?? 0
      stack.push({ item, depth, position: i + 1, count: group.length, childCount, hasChildren: childCount > 0 })
    }
  }
  push(null, 0)
  while (stack.length) {
    const row = stack.pop()!
    rows.push(row)
    if (row.hasChildren && !collapsed.has(row.item.id)) push(row.item.id, row.depth + 1)
  }
  return rows
}

/** Count each non-folder item once, even under nested pages or collapsed folders. */
export function folderItemCounts(docs: DocumentSummary[] | UnifiedTreeIndex,
  databases: DatabaseSummary[] = [], canvases: CanvasSummary[] = []) {
  const tree = Array.isArray(docs) ? indexUnifiedTree(docs, databases, canvases) : docs
  const counts = new Map<string, number>()
  for (const { item } of visibleUnifiedRows(tree).reverse()) {
    const folder = item.entityType === 'document' && item.doc.kind === 'folder'
    const children = counts.get(item.id) ?? 0
    if (folder) counts.set(item.id, children)
    if (item.parentId) counts.set(item.parentId, (counts.get(item.parentId) ?? 0) + children + Number(!folder))
  }
  return counts
}

/** A valid move to the root is { parentId: null }. A null result means no drop. */
export function unifiedCollectionParentForDrop(tree: UnifiedTreeIndex, targetItem: UnifiedTreeItem,
  zone: DropZone, source?: CollectionItem): { parentId: string | null } | null {
  const target = tree.byId.get(targetItem.id)
  if (!target || (zone === 'inside' && target.entityType !== 'document')) return null
  const parentId = zone === 'inside' ? target.id : target.parentId
  return source?.parentId === parentId ? null : { parentId }
}
