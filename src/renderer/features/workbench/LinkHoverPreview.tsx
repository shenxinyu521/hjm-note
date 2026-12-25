import {
  useCallback, useEffect, useId, useState, type KeyboardEvent, type MouseEvent, type ReactNode, type RefCallback
} from 'react'
import { autoUpdate, flip, FloatingPortal, offset, shift, size, useFloating } from '@floating-ui/react'
import { AnimatePresence, motion } from 'motion/react'
import { ArrowUpRight } from 'lucide-react'
import { displayTitle } from '../../../shared/text'
import { PageIcon } from '../../components/common'
import { useWorkbenchMotion } from './useWorkbenchMotion'
import { DocumentMeta, MiniCover, TagStrip } from './DocumentMeta'
import { createHoverSession, previewExcerpt, type LoadPreview, type PreviewState } from './linkPreview'

export type { DocumentPreviewData } from './linkPreview'

export interface LinkHoverOptions {
  docId: string
  loadPreview: LoadPreview
  onOpen: (docId: string, split?: boolean) => void
}

export interface LinkHoverPreviewProps extends LinkHoverOptions {
  children: ReactNode
  className?: string
}

/** Spread referenceProps on a custom inline link and floatingProps on its preview. */
export function useLinkHoverPreview({ docId, loadPreview, onOpen }: LinkHoverOptions) {
  const id = useId()
  const [state, setState] = useState<PreviewState | null>(null)
  const [session] = useState(() => createHoverSession(setState))
  const [dismissed, setDismissed] = useState(false)
  const active = state !== null
  const preview = state?.docId === docId && state.status !== 'waiting' ? state : null
  const { refs, floatingStyles } = useFloating({
    open: !!preview, placement: 'top-start', strategy: 'fixed', transform: false, whileElementsMounted: autoUpdate,
    middleware: [offset(8), flip({ padding: 12 }), shift({ padding: 12 }),
      size({ padding: 12, apply({ elements, availableHeight }) {
        elements.floating.style.setProperty('--preview-room', Math.max(0, availableHeight) + 'px')
      } })]
  })

  const dismiss = useCallback(() => {
    // Explicit dismissal must also remove the portalled focus target immediately.
    setDismissed(true)
    session.dismiss()
  }, [session])
  useEffect(() => session.dismiss, [docId, session])
  useEffect(() => {
    if (!active) return
    function escape(event: globalThis.KeyboardEvent) {
      if (event.key !== 'Escape' || event.isComposing) return
      event.preventDefault()
      event.stopPropagation()
      if (refs.floating.current?.contains(document.activeElement) && refs.domReference.current instanceof HTMLElement) {
        refs.domReference.current.focus({ preventScroll: true })
      }
      dismiss()
    }
    document.addEventListener('keydown', escape, true)
    return () => document.removeEventListener('keydown', escape, true)
  }, [active, refs, dismiss])

  function enter() {
    setDismissed(false)
    session.enter(docId, loadPreview)
  }
  function activate(event: MouseEvent | KeyboardEvent) {
    event.preventDefault()
    event.stopPropagation()
    dismiss()
    onOpen(docId, event.metaKey || event.ctrlKey)
  }
  function keyDown(event: KeyboardEvent) {
    if (event.nativeEvent.isComposing) return
    if (event.key === 'Enter' || event.key === ' ') activate(event)
    else if (event.key === 'ArrowDown' && preview && event.target === refs.domReference.current) {
      event.preventDefault()
      event.stopPropagation()
      refs.floating.current?.focus({ preventScroll: true })
    }
  }
  const setReference: RefCallback<HTMLElement> = refs.setReference
  const referenceProps = {
    ref: setReference, role: 'link', tabIndex: 0, 'aria-expanded': !!preview,
    'aria-controls': preview ? id : undefined,
    onMouseEnter: enter, onMouseLeave: session.leave, onFocus: enter, onBlur: session.leave,
    onMouseDown: (event: MouseEvent) => event.preventDefault(), onClick: activate, onKeyDown: keyDown
  }
  const floatingProps = {
    id, ref: refs.setFloating, role: 'link', tabIndex: 0, style: floatingStyles,
    onMouseEnter: session.keepAlive, onMouseLeave: session.leave, onFocus: session.keepAlive, onBlur: session.leave,
    onClick: activate, onKeyDown: keyDown
  }
  const portal = refs.domReference.current?.closest<HTMLElement>('[role="dialog"]') ?? undefined
  return { referenceProps, floatingProps, preview, dismiss, dismissed, portal }
}

export function LinkHoverPreview({ children, className, ...options }: LinkHoverPreviewProps) {
  const { referenceProps, floatingProps, preview, dismissed, portal } = useLinkHoverPreview(options)
  const { reduced, spring } = useWorkbenchMotion()
  const data = preview?.status === 'ready' ? preview.data : null
  return <>
    <span {...referenceProps} className={className ?? 'wb-preview-link'}>
      {children}{!className && <ArrowUpRight size={11} aria-hidden />}
    </span>
    {!dismissed && <AnimatePresence key={options.docId}>
      {preview && <FloatingPortal key={preview.docId} root={portal}>
        <motion.div {...floatingProps} className="wb-link-card wb-reading-glass"
          aria-label={data ? '打开 ' + displayTitle(data.title) : '文档预览'}
          initial={reduced ? false : { opacity: 0, scale: .97, y: 4 }} animate={{ opacity: 1, scale: 1, y: 0 }}
          exit={{ opacity: 0, scale: .97, y: 4 }} transition={spring}>
          <div className="wb-link-body">
            {data ? <>
              <MiniCover cover={data.cover} />
              <div className="wb-link-heading"><PageIcon icon={data.icon} size={18} />
                <strong>{displayTitle(data.title)}</strong>
              </div>
              <p>{previewExcerpt(data) || '页面暂无正文'}</p>
              <TagStrip tags={data.tags} />
              <DocumentMeta label={data.wordCount.toLocaleString() + ' 字'} updatedAt={data.updatedAt} />
            </> : <span role="status">{preview.status === 'error' ? '预览加载失败'
              : preview.status === 'missing' ? '找不到引用的文档' : '正在读取预览…'}</span>}
          </div>
          <div className="wb-link-hint">点击打开 · ⌘ 点击分屏对照<ArrowUpRight size={13} /></div>
        </motion.div>
      </FloatingPortal>}
    </AnimatePresence>}
  </>
}
