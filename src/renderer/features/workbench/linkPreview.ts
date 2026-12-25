import type { DocumentSummary, Tag } from '../../../shared/types'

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
