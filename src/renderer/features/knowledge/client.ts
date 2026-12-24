import { useCallback, useEffect, useState } from 'react'
import { scanKnowledgeText, titleKey, type KnowledgeApi, type TransclusionPayload } from '../../../shared/contracts/knowledge'
import type { DocumentSummary } from '../../../shared/types'
import { displayTitle } from '../../../shared/text'

export type Page = Pick<DocumentSummary, 'id' | 'title' | 'icon' | 'updatedAt' | 'deletedAt'>
export interface KnowledgeClient {
  knowledge: KnowledgeApi
  documents: {
    listTree: () => Promise<Page[]>
    create: (input: { title: string; id?: string }) => Promise<Page>
  }
  subscribe?: (listener: () => void) => () => void
}

export interface KnowledgeNavigation {
  client?: KnowledgeClient
  onOpenDocument: (docId: string, blockId?: string) => void
}

export interface KnowledgeOptions extends KnowledgeNavigation {
  docId: string
  onCreateDocument?: (title: string, id: string) => Promise<Page>
  onError?: (message: string) => void
}

export interface Target {
  docId?: string
  blockId?: string
  title?: string
}

export function getClient(client?: KnowledgeClient): KnowledgeClient {
  if (client) return client
  const bridge: typeof window.hjmnote & { knowledge?: KnowledgeApi } = window.hjmnote
  if (!bridge?.knowledge) throw new Error('知识库连接暂不可用')
  return { documents: bridge.documents, knowledge: bridge.knowledge }
}

const listeners = new Set<() => void>()
export function notifyKnowledgeChanged() {
  for (const refresh of listeners) refresh()
}

/** Call after the editor's save promise resolves, never on a pre-save keystroke. */
export async function syncKnowledgeDocument(docId: string, client?: KnowledgeClient) {
  const result = await getClient(client).knowledge.syncDocumentLinks(docId)
  notifyKnowledgeChanged()
  return result
}

// Hide stale responses after page/vault changes. Subscriptions deliver immediate
// updates. A visibility-gated fallback also picks up edits outside this renderer.
export function useKnowledgeQuery<T>(load: (() => Promise<T>) | null, client?: KnowledgeClient, live = false) {
  const [state, setState] = useState<{ load: typeof load; data?: T; error?: string }>()
  const [version, setVersion] = useState(0)
  const refresh = useCallback(() => setVersion(value => value + 1), [])
  useEffect(() => {
    if (!load) return
    let canceled = false
    let request = 0
    const run = () => {
      const current = ++request
      void Promise.resolve().then(load).then(data => {
        if (!canceled && current === request) setState({ load, data })
      }, () => {
        if (!canceled && current === request) setState({ load, error: '暂时无法读取知识库' })
      })
    }
    run()
    listeners.add(run)
    const unsubscribe = client?.subscribe?.(run)
    window.addEventListener('focus', run)
    const timer = live && !unsubscribe ? window.setInterval(() => {
      if (!document.hidden) run()
    }, 4000) : undefined
    return () => {
      canceled = true
      listeners.delete(run)
      unsubscribe?.()
      window.removeEventListener('focus', run)
      window.clearInterval(timer)
    }
  }, [client, live, load, version])
  const current = state?.load === load ? state : undefined
  return { data: current?.data, error: current?.error, refresh }
}

export function pageResolver(client: KnowledgeClient) {
  let pages: Promise<Page[]> | undefined
  return async (title: string) => {
    pages ??= client.documents.listTree()
    const key = titleKey(title)
    const matches = (await pages).filter(page => !page.deletedAt && (page.id === title || titleKey(page.title) === key))
    return matches.sort((a, b) => a.id < b.id ? -1 : 1).find(page => page.id === title) ?? matches[0]
  }
}

export async function resolveTarget(client: KnowledgeClient, target: Target, find = pageResolver(client)) {
  if (target.blockId) return client.knowledge.resolveTransclusion({ blockId: target.blockId })
  const docId = target.docId ?? (target.title && (await find(target.title))?.id)
  if (!docId) return undefined
  return client.knowledge.resolveTransclusion({ docId })
}

export function sourceLabel(payload: TransclusionPayload) {
  return displayTitle(payload.docTitle)
}

export function previewText(text: string, limit: number) {
  let display = ''
  let offset = 0
  for (const { from, to, link } of scanKnowledgeText(text)) {
    if (!link) continue
    display += text.slice(offset, from) + (link.alias || link.targetTitle || '块引用')
    offset = to
    if (display.length > limit * 2) break
  }
  return shortText(display + text.slice(offset), limit)
}

export function shortText(text: string, limit = 56) {
  const line = text.trim().replace(/\s+/gu, ' ').replace(/^#{1,6}\s+/, '')
  if (line.length <= limit) return line
  const cut = Array.from(line.slice(0, limit * 2 + 2))
  return cut.length > limit ? cut.slice(0, limit).join('') + '…' : line
}
