import { rankBetween, uuidv7 } from '../../shared/ids'
import { wordCount } from '../../shared/text'
import type {
  CreateDocumentInput, DocumentDetail, DocumentSummary, Tag, UpdateDocumentInput
} from '../../shared/types'

export function toSummary(doc: DocumentDetail): DocumentSummary {
  const { blocks, backlinks, plainText, content, ...summary } = doc
  return summary
}

export function draft<T extends DocumentSummary>(doc: T, patch: UpdateDocumentInput, tags: Tag[]): T {
  const now = Date.now()
  const { tagNames, ...changes } = patch
  return {
    ...doc, ...changes, updatedAt: now,
    wordCount: patch.plainText === undefined ? doc.wordCount : wordCount(patch.plainText),
    tags: tagNames?.map(name => tags.find(tag => tag.name === name) ?? {
      id: uuidv7(), name, color: null, createdAt: now, updatedAt: now, deletedAt: null, revision: 1
    }) ?? doc.tags
  }
}

export function placeholder(input: CreateDocumentInput, docs: DocumentSummary[], tags: Tag[]): DocumentDetail {
  const now = Date.now()
  const parentId = input.parentId ?? null
  const last = docs.filter(item => item.parentId === parentId).at(-1)
  const initial: DocumentDetail = {
    id: input.id ?? uuidv7(), title: '', icon: null, cover: null, fontFamily: null, fullWidth: null,
    kind: input.kind ?? 'page',
    dailyKey: input.dailyKey ?? null, plainText: '', content: { type: 'doc', content: [] },
    parentId, rank: rankBetween(last?.rank ?? null), blocks: [], tags: [], backlinks: [], wordCount: 0,
    isFavorite: false, isPinned: false, revision: 1, deletedAt: null, createdAt: now, updatedAt: now
  }
  return draft(initial, input, tags)
}

export function branchIds(docs: DocumentSummary[], root: string) {
  const ids = new Set([root])
  const children = new Map<string, string[]>()
  for (const doc of docs) {
    if (!doc.parentId) continue
    const items = children.get(doc.parentId) ?? []
    items.push(doc.id)
    children.set(doc.parentId, items)
  }
  for (const id of ids) {
    for (const child of children.get(id) ?? []) ids.add(child)
  }
  return ids
}

export function activate(tabs: string[], current: string | null, id: string, replace = false) {
  if (tabs.includes(id)) return tabs
  if (replace && current) return tabs.map(tab => tab === current ? id : tab)
  return [...tabs, id]
}

export function closeTabs(tabs: string[], activeId: string | null, removed: Set<string>) {
  const next = tabs.filter(id => !removed.has(id))
  if (!activeId || !removed.has(activeId)) return { tabs: next, activeId }
  const position = tabs.indexOf(activeId)
  return { tabs: next, activeId: next[Math.min(position, next.length - 1)] ?? null }
}
