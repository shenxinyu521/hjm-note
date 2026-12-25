import { scanKnowledgeText, titleKey } from '../../../shared/contracts/knowledge'
import type { DocumentDetail, DocumentSummary, Tag } from '../../../shared/types'

export interface DocumentPreviewData extends Pick<DocumentSummary, 'title' | 'icon' | 'cover' | 'wordCount' | 'updatedAt'> {
  tags: readonly (Pick<Tag, 'name'> | string)[]
  excerpt?: string
  /** A DocumentDetail from the existing bridge can also be used directly. */
  plainText?: string
}

export type LoadPreview = (docId: string) => Promise<DocumentPreviewData | null>
export type PreviewState =
  | { status: 'waiting' | 'loading' | 'missing' | 'error'; docId: string }
  | { status: 'ready'; docId: string; data: DocumentPreviewData }

export function previewExcerpt(data: Pick<DocumentPreviewData, 'excerpt' | 'plainText'>) {
  const source = data.excerpt ?? data.plainText ?? ''
  // Bound the work for a full document and avoid splitting a surrogate pair at the cutoff.
  const characters = Array.from(source.slice(0, 801))
  return characters.length > 400 ? characters.slice(0, 400).join('') + '…' : source
}

// One index per immutable tree snapshot. Resolve literal [[titles]] locally,
// keeping explicit IDs stable through renames and deterministic duplicate titles.
const targets = new WeakMap<DocumentSummary[], Map<string, DocumentSummary>>()
export function previewTarget(docs: DocumentSummary[], id?: string, title?: string) {
  let index = targets.get(docs)
  if (!index) {
    index = new Map()
    for (const doc of docs) {
      if (doc.deletedAt !== null) continue
      index.set(doc.id, doc)
      const key = titleKey(doc.title)
      const previous = index.get(key)
      if (key && (!previous || (previous.id !== key && doc.id < previous.id))) index.set(key, doc)
    }
    targets.set(docs, index)
  }
  return index.get(id || titleKey(title ?? ''))
}

function readableExcerpt(page: DocumentDetail) {
  // Old line-based notes store Markdown in plainText. Never parse an entire
  // long document to show its first few lines, or expose raw block IDs.
  let text = previewExcerpt(page)
  for (const { from, to, link } of scanKnowledgeText(text).reverse()) {
    if (link) text = text.slice(0, from) + (link.alias || link.targetTitle || '块引用') + text.slice(to)
  }
  return text.replace(/^#{1,6}[ \t]+/gm, '').replace(/!\[([^\]\n]*)\]\([^\n)]*\)/g, '$1')
    .replace(/\[([^\]\n]+)\]\([^\n)]*\)/g, '$1').replace(/\*\*([^*\n]+)\*\*/g, '$1')
    .replace(/\n\s*\n/g, '\n').trim()
}

/** A changed summary, deletion or vault switch invalidates its cache entry.
 * Retain only preview fields, never the full rich tree or its backlinks. */
export function createPreviewLoader(get: (id: string) => Promise<DocumentDetail | null>) {
  const previews = new WeakMap<DocumentSummary, Promise<DocumentPreviewData | null>>()
  return (summary: DocumentSummary) => {
    const cached = previews.get(summary)
    if (cached) return cached
    const pending = get(summary.id).then(page => {
      if (!page || page.deletedAt !== null) {
        previews.delete(summary)
        return null
      }
      const { title, icon, cover, tags, wordCount, updatedAt } = page
      return { title, icon, cover, tags, wordCount, updatedAt, excerpt: readableExcerpt(page) }
    }, (error: unknown) => {
      previews.delete(summary)
      throw error
    })
    previews.set(summary, pending)
    return pending
  }
}

/** One session covers both the inline reference and its portalled card. */
export function createHoverSession(publish: (state: PreviewState | null) => void) {
  let current: PreviewState | null = null
  let opening: ReturnType<typeof setTimeout> | undefined
  let closing: ReturnType<typeof setTimeout> | undefined
  let generation = 0

  function change(state: PreviewState | null) {
    current = state
    publish(state)
  }

  function keepAlive() {
    clearTimeout(closing)
    closing = undefined
  }

  function dismiss() {
    keepAlive()
    clearTimeout(opening)
    generation++
    if (current) change(null)
  }

  function enter(docId: string, load: LoadPreview) {
    keepAlive()
    if (current?.docId === docId) return
    clearTimeout(opening)
    const request = ++generation
    change({ status: 'waiting', docId })
    opening = setTimeout(async () => {
      change({ status: 'loading', docId })
      try {
        const data = await load(docId)
        if (generation !== request) return
        change(data ? { status: 'ready', docId, data } : { status: 'missing', docId })
      } catch {
        if (generation === request) change({ status: 'error', docId })
      }
    }, 260)
  }

  function leave() {
    // Leaving before the opening threshold must never show a card during the grace period.
    if (current?.status === 'waiting') dismiss()
    else if (current && !closing) closing = setTimeout(dismiss, 140)
  }

  return { enter, leave, keepAlive, dismiss }
}
