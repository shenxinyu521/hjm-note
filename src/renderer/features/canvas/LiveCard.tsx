import { lazy, Suspense, useCallback, useEffect, useState, type ReactNode } from 'react'
import * as Dialog from '@radix-ui/react-dialog'
import { ArrowUpRight, ChevronDown, FileText, Minimize2, RefreshCw, TextQuote, Unlink2 } from 'lucide-react'
import { motion, useReducedMotion } from 'motion/react'
import { canvasToScreen, type CanvasNode } from '../../../shared/contracts/canvas'
import type { TransclusionPayload } from '../../../shared/contracts/knowledge'
import { displayTitle } from '../../../shared/text'
import { PageIcon } from '../../components/common'
import { SPRING_MODAL } from '../../motion'
import { useWorkspace } from '../../stores/workspaceStore'
import { previewText, useKnowledgeQuery } from '../knowledge/client'
import type { Camera } from './camera'
import type { Size } from './model'
import { Button } from './ui'

// The default slot participates in the same autosave, block identity and split-pane draft queue as a page.
const EmbeddedEditor = lazy(async () => ({ default: (await import('../../components/EditorSurface')).RowDocument }))

export interface CardOptions {
  onOpenDocument?: (docId: string, blockId?: string) => void
  renderDocumentCard?: (docId: string) => ReactNode
}

function useSource({ refDocId, refBlockId }: CanvasNode, visible = true) {
  const load = useCallback(async (): Promise<TransclusionPayload> => {
    const { knowledge, documents } = window.hjmnote
    if (knowledge?.resolveTransclusion) return knowledge.resolveTransclusion({
      docId: refDocId ?? undefined, blockId: refBlockId ?? undefined
    })
    const page = refDocId ? await documents.get(refDocId) : undefined
    const block = page?.blocks.find(item => item.id === refBlockId)
    return {
      found: !!page && !page.deletedAt && (!refBlockId || !!block),
      docId: page?.id ?? '', docTitle: page?.title ?? '', docIcon: page?.icon ?? null,
      blockId: block?.id, blockType: block?.type, plainText: block?.plainText ?? page?.plainText ?? '',
      backlinkCount: 0
    }
  }, [refDocId, refBlockId])
  return useKnowledgeQuery(visible ? load : null, undefined, true)
}

function excerpt(value: string) {
  return previewText(value.slice(0, 1024).replace(/^\s*(?:#{1,6}|[-*+])\s+/gm, ' ')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1').replace(/\*\*(.+?)\*\*/g, '$1'), 180)
}

export function openDocument(id: string, block?: string) {
  useWorkspace.getState().navigate(id, block)
}

export function LiveCard({ node, expand, onOpenDocument = openDocument }: {
  node: CanvasNode; expand: () => void
} & CardOptions) {
  const [visible, setVisible] = useState(false)
  const observe = useCallback((card: HTMLElement | null) => {
    if (!card) return
    const observer = new IntersectionObserver(([entry]) => setVisible(!!entry?.isIntersecting),
      { root: card.closest('.cv-stage'), rootMargin: '240px' })
    observer.observe(card)
    return () => observer.disconnect()
  }, [])
  const { data, error, refresh } = useSource(node, visible)
  const block = node.kind === 'block_card'
  const missing = data && !data.found
  return <article ref={observe} className="cv-live" data-block={block} aria-busy={!data && !error}>
    <header>
      <span className="cv-page-icon"><PageIcon icon={data?.docIcon ?? null} size={17} /></span>
      <h3>{missing ? '找不到来源' : data ? displayTitle(data.docTitle) : '正在读取…'}</h3>
    </header>
    <div className="cv-excerpt">
      {error ? <button type="button" data-cv-input onClick={refresh}><RefreshCw size={13} />重新读取</button> :
        missing ? <span><Unlink2 size={14} />{block ? '原文块已移除' : '页面已移入回收站'}</span> :
          data && <p>{excerpt(data.plainText) || (block ? '空白内容块' : '此页面还没有正文')}</p>}
    </div>
    <footer>
      <span className="cv-source-label">{block ? <TextQuote size={13} /> : <FileText size={13} />}
        {block ? '内容块' : '文档'}</span>
      {data?.found && <div className="cv-card-actions" data-cv-input>
        <button type="button" onClick={expand}>展开编辑<ChevronDown size={13} /></button>
        <button type="button" onClick={() => onOpenDocument(data.docId, node.refBlockId ?? undefined)}>
          打开页面<ArrowUpRight size={13} />
        </button>
      </div>}
    </footer>
  </article>
}

interface ExpandedProps extends CardOptions {
  node: CanvasNode
  size: Size
  camera: Camera
  close: () => void
  restoreFocus: (event: Event) => void
}

export function ExpandedCard({ node, size, camera, close, restoreFocus, renderDocumentCard, onOpenDocument = openDocument }: ExpandedProps) {
  const { data, error, refresh } = useSource(node)
  const docId = data?.docId || node.refDocId
  const blockId = node.refBlockId
  const [scroll, setScroll] = useState<HTMLDivElement | null>(null)
  const reduced = useReducedMotion()
  const width = Math.min(size.width - 32, 584)
  const height = Math.min(size.height - 48, blockId ? 440 : 620)
  const view = camera.view
  const point = canvasToScreen(node, view)
  const origin = reduced ? { opacity: 0 } : {
    x: point.x - (size.width - width) / 2, y: point.y - (size.height - height) / 2,
    scaleX: node.width * view.zoom / width, scaleY: node.height * view.zoom / height, opacity: 0.45
  }

  // Both the host slot and the lazy editor can mount after the card has expanded.
  // Scroll only this card, never the containing workbench or a different pane.
  useEffect(() => {
    const body = scroll
    if (!body || !blockId) return
    function locate() {
      const target = body!.querySelector<HTMLElement>(`[data-block-id="${CSS.escape(blockId!)}"]`)
      if (!target) return false
      // Never mutate ProseMirror's DOM. Measure in local coordinates while the card scales in.
      const rect = body!.getBoundingClientRect()
      const scale = rect.height / body!.offsetHeight || 1
      const top = body!.scrollTop + (target.getBoundingClientRect().top - rect.top) / scale
      body!.style.setProperty('--cv-source-top', top + 'px')
      body!.style.setProperty('--cv-source-height', target.offsetHeight + 'px')
      body!.scrollTop = Math.max(0, top - 32)
      return true
    }
    if (locate()) return
    const observer = new MutationObserver(() => { if (locate()) observer.disconnect() })
    observer.observe(body, { childList: true, subtree: true, attributes: true, attributeFilter: ['data-block-id'] })
    return () => observer.disconnect()
  }, [blockId, scroll, data?.found])

  return <Dialog.Root open onOpenChange={open => { if (!open) close() }}>
    <Dialog.Overlay asChild>
      <motion.div className="cv-veil" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} />
    </Dialog.Overlay>
    <Dialog.Content asChild onCloseAutoFocus={restoreFocus} aria-describedby={undefined}
      onEscapeKeyDown={event => {
        if (event.isComposing || document.querySelector('.ed-overlay, .kn-picker')) event.preventDefault()
      }}>
      <motion.article className="cv-expanded" data-cv-input data-tone={node.data.tone ?? 'paper'}
        data-kind={node.kind} style={{ width, height, transformOrigin: '0 0' }}
        initial={origin} animate={{ x: 0, y: 0, scaleX: 1, scaleY: 1, opacity: 1 }} exit={origin}
        transition={reduced ? { duration: 0 } : SPRING_MODAL}>
        <header>
          <span className="cv-page-icon"><PageIcon icon={data?.docIcon ?? null} size={17} /></span>
          <Dialog.Title>{data ? displayTitle(data.docTitle) : '编辑原文'}</Dialog.Title>
          {docId && <button type="button" onClick={() => { close(); onOpenDocument(docId, blockId ?? undefined) }}>
            打开页面<ArrowUpRight size={14} />
          </button>}
          <Button label="收起编辑" shortcut="Esc" onClick={close}><Minimize2 size={15} /></Button>
        </header>
        <div ref={setScroll} className="cv-body">
          {data && !data.found ? <p className="cv-muted">原文已移除</p> :
            docId && renderDocumentCard ? renderDocumentCard(docId) :
              error ? <button type="button" onClick={refresh}>重新读取原文</button> :
                docId && data?.found && <Suspense fallback={<p className="cv-muted">正在打开正文…</p>}>
                  <EmbeddedEditor docId={docId} />
                </Suspense>}
        </div>
      </motion.article>
    </Dialog.Content>
  </Dialog.Root>
}
