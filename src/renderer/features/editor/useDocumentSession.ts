import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { Editor } from '@tiptap/react'
import {
  extractOutlineFromDoc, extractPlainTextFromDoc, type OutlineHeading, type RichBlockDoc, type SaveRichDocumentInput
} from '../../../shared/contracts/editor'
import type { BlockEditorProps } from './BlockEditor'

/** One session per document. Keep at most one save in flight and one newer snapshot. */
export function useDocumentSession(props: BlockEditorProps) {
  const latest = useRef(props)
  latest.current = props
  const headings = useRef<OutlineHeading[]>([])
  const initialized = useRef(false)
  const currentHeading = useRef<string | null | undefined>(undefined)
  const lastDraft = useRef<RichBlockDoc | null>(null)
  const pending = useRef<SaveRichDocumentInput | null>(null)
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const saving = useRef(false)
  const [failed, setFailed] = useState(false)

  function active(id: string | null) {
    if (currentHeading.current === id) return
    currentHeading.current = id
    latest.current.onActiveHeadingChange?.(id)
  }
  function selection(editor: Editor) {
    const pos = editor.state.selection.head
    active(headings.current.findLast(item => item.position <= pos)?.blockId ?? null)
  }
  async function flush() {
    if (latest.current.onFlush) {
      latest.current.onFlush(props.docId)
      return
    }
    clearTimeout(timer.current)
    const input = pending.current
    if (!input || saving.current) return
    pending.current = null
    saving.current = true
    try {
      await latest.current.onSaveRichContent(input)
      setFailed(false)
    } catch {
      if (!pending.current) {
        pending.current = input
        setFailed(true)
        return
      }
    } finally { saving.current = false }
    if (pending.current) void flush()
  }
  function update(editor: Editor, save: boolean) {
    const content = editor.getJSON() as RichBlockDoc
    const next = extractOutlineFromDoc(content)
    if (!initialized.current || next.length !== headings.current.length || next.some((item, i) => {
      const old = headings.current[i]!
      return item.blockId !== old.blockId || item.level !== old.level || item.text !== old.text || item.position !== old.position
    })) {
      initialized.current = true
      headings.current = next
      latest.current.onOutlineChange?.(next)
    }
    selection(editor)
    if (!save) return
    const input = { docId: props.docId, content, plainText: extractPlainTextFromDoc(content) }
    if (latest.current.onFlush) {
      lastDraft.current = content
      void latest.current.onSaveRichContent(input)
      return
    }
    pending.current = input
    clearTimeout(timer.current)
    timer.current = setTimeout(flush, 260)
  }
  useEffect(() => () => { void flush() }, [])
  return { callbacks: latest, lastDraft, headings, active, selection, update, flush, failed }
}

export function useDocumentNavigation(editor: Editor, blockId: string | null | undefined,
  session: ReturnType<typeof useDocumentSession>, navigationKey?: object) {
  const active = useRef(session.active)
  active.current = session.active
  useLayoutEffect(() => {
    const scroller = editor.view.dom.closest('.stage-scroll') ?? window
    let frame = 0
    function scroll() {
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(() => {
        if (editor.isDestroyed) return
        const atEnd = scroller instanceof Element && scroller.scrollTop > 0 &&
          scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight <= 1
        const edge = atEnd ? scroller.getBoundingClientRect().bottom :
          (scroller instanceof Element ? scroller.getBoundingClientRect().top : 0) + 72
        const heading = session.headings.current.findLast(item => {
          const dom = editor.view.nodeDOM(item.position)
          return dom instanceof Element && !dom.closest('[inert]') && dom.getBoundingClientRect().top <= edge
        })
        active.current(heading?.blockId ?? null)
      })
    }
    scroller.addEventListener('scroll', scroll, { passive: true })
    return () => {
      cancelAnimationFrame(frame)
      scroller.removeEventListener('scroll', scroll)
    }
  }, [editor, session.headings])

  useEffect(() => {
    if (!blockId) return
    let target: number | undefined
    editor.state.doc.descendants((node, pos) => {
      if (node.attrs.blockId === blockId) target = pos
      return target === undefined
    })
    if (target === undefined) return
    const dom = editor.view.nodeDOM(target)
    if (!(dom instanceof HTMLElement)) return
    for (let parent = dom.parentElement; parent; parent = parent.parentElement) {
      if (parent.matches('.ed-toggle-body[inert]')) parent.previousElementSibling?.querySelector('button')?.click()
    }
    const frame = requestAnimationFrame(() => {
      dom.scrollIntoView({ block: 'start', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth' })
      if (editor.state.doc.nodeAt(target!)?.type.name === 'heading') active.current(blockId)
    })
    return () => cancelAnimationFrame(frame)
  }, [blockId, editor, navigationKey])
}
