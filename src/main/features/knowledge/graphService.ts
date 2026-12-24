import { titleKey, type GraphData, type GraphEdge, type GraphNode, type GraphQueryOptions } from '../../../shared/contracts/knowledge'
import { displayTitle } from '../../../shared/text'
import type { Connection } from '../../db/connection'
import { liveLinks } from './linkRepo'

interface Page {
  id: string
  title: string
  icon: string | null
  parentId: string | null
  wordCount: number
}
interface Membership { id: string; name: string; docId: string }

function rootGroups(pages: Map<string, Page>) {
  const groups = new Map<string, string>()
  for (const page of pages.values()) {
    let root = page
    const path = new Set<string>()
    while (root.parentId && !groups.has(root.id) && !path.has(root.id)) {
      path.add(root.id)
      const parent = pages.get(root.parentId)
      if (!parent) break
      root = parent
    }
    const group = groups.get(root.id) ?? root.id
    groups.set(root.id, group)
    for (const id of path) groups.set(id, group)
  }
  return groups
}

function neighborhood(center: string, depth: 1 | 2, neighbors: Map<string, Set<string>>) {
  const seen = new Set([center])
  let frontier = [center]
  for (let hop = 0; hop < depth; hop++) {
    const next: string[] = []
    for (const id of frontier) {
      for (const other of neighbors.get(id) ?? []) {
        if (seen.has(other)) continue
        seen.add(other)
        next.push(other)
      }
    }
    frontier = next
  }
  return seen
}

export function getGraph(db: Connection, options: GraphQueryOptions = {}): GraphData {
  const pages = new Map(db.all<Page>(`SELECT id, title, icon, parent_id AS parentId, word_count AS wordCount
    FROM documents WHERE deleted_at IS NULL ORDER BY id`).map(item => [item.id, item]))
  const memberships = db.all<Membership>(`SELECT t.id, t.name, dt.doc_id AS docId FROM document_tags dt
    JOIN tags t ON t.id=dt.tag_id WHERE t.deleted_at IS NULL ORDER BY dt.rowid`)
  const primary = new Map<string, string>()
  const tagged = new Set<string>()
  const roots = rootGroups(pages)
  const search = titleKey(options.search ?? '')
  const matchingTags = new Set<string>()
  for (const tag of memberships) {
    if (!primary.has(tag.docId)) primary.set(tag.docId, tag.id)
    if (options.tagId === tag.id) tagged.add(tag.docId)
    if (options.includeTags && search && titleKey('#' + tag.name).includes(search)) matchingTags.add(tag.docId)
  }

  const nodes = new Map<string, GraphNode>()
  for (const page of pages.values()) {
    if (options.tagId && !tagged.has(page.id)) continue
    const label = displayTitle(page.title)
    if (search && !matchingTags.has(page.id) && !titleKey(label).includes(search)) continue
    nodes.set(page.id, { id: page.id, label, kind: 'document', icon: page.icon, degree: 0,
      group: primary.get(page.id) ?? roots.get(page.id) ?? null, wordCount: page.wordCount })
  }

  // Different referencing blocks make useful backlinks, but a single visible relationship.
  const edges = db.all<GraphEdge>(`SELECT DISTINCT l.source_doc_id AS source, l.target_doc_id AS target, l.kind
    ${liveLinks} AND l.source_doc_id<>l.target_doc_id ORDER BY source, target, l.kind`)
    .filter(edge => nodes.has(edge.source) && nodes.has(edge.target))
  if (options.includeTags) {
    for (const { id, name, docId } of memberships) {
      if (!nodes.has(docId)) continue
      if (!nodes.has(id)) nodes.set(id, { id, label: name, kind: 'tag', icon: null, degree: 0, group: id, wordCount: 0 })
      edges.push({ source: docId, target: id, kind: 'tag' })
    }
  }

  const neighbors = new Map<string, Set<string>>()
  for (const id of nodes.keys()) neighbors.set(id, new Set())
  for (const { source, target } of edges) {
    neighbors.get(source)!.add(target)
    neighbors.get(target)!.add(source)
  }
  // The local graph is induced on the undirected BFS result. Keep original edge directions.
  const visible = options.centerDocId
    ? neighborhood(options.centerDocId, options.depth ?? 1, neighbors) : undefined
  const result: GraphNode[] = []
  for (const node of nodes.values()) {
    if (visible && !visible.has(node.id)) continue
    for (const other of neighbors.get(node.id)!) {
      if (!visible || visible.has(other)) node.degree++
    }
    if (options.includeOrphans === false && !node.degree && node.id !== options.centerDocId) continue
    result.push(node)
  }
  return { nodes: result, edges: visible
    ? edges.filter(edge => visible.has(edge.source) && visible.has(edge.target)) : edges }
}

export const GraphService = { getGraph }
