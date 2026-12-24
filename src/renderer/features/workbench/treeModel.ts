import type { MoveDocumentInput } from '../../../shared/contracts/workbench'
import type { DocumentSummary } from '../../../shared/types'

export type DropZone = 'before' | 'inside' | 'after'
export interface TreeRow {
  doc: DocumentSummary
  depth: number
  position: number
  count: number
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
    if (doc.deletedAt !== null) continue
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
    const at = group.findIndex(item => item.id === move.afterId)
    group.splice(at < 0 ? group.length : at, 0, doc)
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
      stack.push({ doc, depth, count: group.length, position: i + 1, hasChildren: groups.has(doc.id) })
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
