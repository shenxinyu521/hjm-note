import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { useEditorState, type Editor } from '@tiptap/react'
import { autoUpdate, FloatingPortal, offset, shift, size, useFloating } from '@floating-ui/react'
import { AnimatePresence, motion, useReducedMotion } from 'motion/react'
import { ArrowDown, ArrowUp, CaseSensitive, ChevronRight, X } from 'lucide-react'
import { SPRING_SNAPPY } from '../../motion'
import { isComposing, ToolButton } from './components/Popover'
import {
  findState, findTransaction, nextMatch, openFind, prevMatch, replaceAll, replaceCurrent
} from './extensions/FindReplaceExtension'
import { editorScroller, revealBlock, scrollBehavior } from './navigation'

export function FindReplaceBar({ editor, onRequestEdit }: { editor: Editor; onRequestEdit?: () => void }) {
  const { mode, query, caseSensitive, index, count, focusRequest, scrollRequest, editable } = useEditorState({
    editor, selector: ({ editor }) => {
      const { mode, query, caseSensitive, index, matches, focusRequest, scrollRequest } = findState(editor.state)
      return { mode, query, caseSensitive, index, count: matches.length, focusRequest, scrollRequest, editable: editor.isEditable }
    }
  })
  const [replacement, setReplacement] = useState('')
  const [preedit, setPreedit] = useState<string | null>(null)
  const composing = useRef(false)
  const undoEditor = useRef(false)
  const input = useRef<HTMLInputElement>(null)
  const reduced = useReducedMotion()
  const transition = reduced ? { duration: 0 } : SPRING_SNAPPY
  const replacing = mode === 'replace' && editable
  const { refs, floatingStyles, isPositioned } = useFloating({
    open: !!mode, strategy: 'fixed', placement: 'bottom-end', whileElementsMounted: autoUpdate,
    middleware: [
      offset(({ rects }) => ({ mainAxis: 12 - rects.reference.height, crossAxis: -12 })),
      shift({ padding: 10, crossAxis: true }),
      size({ apply({ elements, rects, availableWidth }) {
        elements.floating.style.width = Math.min(394, rects.reference.width - 24, availableWidth) + 'px'
      } })
    ]
  })

  function close() {
    composing.current = false
    undoEditor.current = false
    setPreedit(null)
    editor.view.dispatch(findTransaction(editor.state, { type: 'close' }))
    if (editor.isEditable) editor.view.focus()
    else editor.view.dom.focus({ preventScroll: true })
  }

  useEffect(() => {
    const root = editor.view.dom
    const host = root.closest('.document-stage') ?? root.closest('.hjm-editor')
    function shortcut(event: KeyboardEvent) {
      const find = (event.metaKey || event.ctrlKey) && !event.shiftKey && (event.code === 'KeyF' || event.key.toLowerCase() === 'f')
      if (!find && event.key !== 'Escape') return
      if (event.defaultPrevented || editor.isDestroyed || isComposing(event) || composing.current || editor.view.composing) return
      const target = event.target
      if (target instanceof Element && target.closest('.db-workspace')) return
      const inside = target instanceof Element && (host?.contains(target) || refs.floating.current?.contains(target))
      // A newly opened page may have no focused control. Only the active
      // document (never a second split or a background card) owns that key.
      if (!inside && !(target === document.body && root ===
        document.querySelector('.wb-leaf[data-active="true"] .document-stage .ed-content'))) return
      if (find) {
        event.preventDefault()
        event.stopPropagation()
        openFind(editor, event.altKey, onRequestEdit)
      } else if (findState(editor.state).mode && target instanceof Node && root.contains(target)) {
        event.preventDefault()
        event.stopPropagation()
        close()
      }
    }
    document.addEventListener('keydown', shortcut, true)
    return () => document.removeEventListener('keydown', shortcut, true)
  }, [editor, refs, onRequestEdit])

  useLayoutEffect(() => {
    if (!mode) return
    const scroller = editorScroller(editor.view.dom)
    refs.setReference(scroller === document.documentElement ? editor.view.dom : scroller)
    // Reflow in a resized split pane can move the active result off screen.
    const resize = new ResizeObserver(() => {
      if (editor.isDestroyed || !refs.floating.current?.contains(document.activeElement)) return
      editor.view.dom.querySelector('.ed-find-active')?.scrollIntoView({ block: 'center', inline: 'nearest', behavior: scrollBehavior() })
    })
    resize.observe(scroller)
    return () => resize.disconnect()
  }, [editor, mode, refs])
  useLayoutEffect(() => {
    if (!mode || !isPositioned) return
    // The positioned portal is already mounted. A deferred focus here can
    // steal the user's first keystroke from the newly expanded replace field.
    input.current?.focus({ preventScroll: true })
    input.current?.select()
  }, [focusRequest, isPositioned, mode])
  useLayoutEffect(() => {
    if (!mode || !scrollRequest) return
    const target = editor.view.dom.querySelector('.ed-find-active')
    if (!target) return
    revealBlock(target)
    const frame = requestAnimationFrame(() => {
      target.scrollIntoView({ block: 'center', inline: 'nearest', behavior: scrollBehavior() })
    })
    return () => cancelAnimationFrame(frame)
  }, [editor, mode, scrollRequest])

  function search(value: string, sensitive = caseSensitive) {
    undoEditor.current = false
    editor.view.dispatch(findTransaction(editor.state, { type: 'search', query: value, caseSensitive: sensitive }))
  }
  function step(previous: boolean) {
    if (composing.current || editor.view.composing) return
    editor.view.dispatch(previous ? prevMatch(editor.state) : nextMatch(editor.state))
  }
  function replace(all: boolean) {
    if (composing.current || editor.view.composing || !editor.isEditable) return
    const tr = (all ? replaceAll : replaceCurrent)(editor.state, replacement)
    if (!tr) return
    undoEditor.current = tr.docChanged
    editor.view.dispatch(tr)
  }
  const rest = reduced ? { opacity: 0 } : { opacity: 0, scale: .97, x: 6, y: -4 }
  const portal = editor.view.dom.closest<HTMLElement>('[role="dialog"]')
  return <AnimatePresence>
    {mode && <FloatingPortal root={portal ?? undefined}>
      <div className="ed-overlay ed-find-host" ref={refs.setFloating} style={{
        ...floatingStyles, visibility: isPositioned ? undefined : 'hidden'
      }}>
        <motion.div role="search" aria-label="文档内查找" className="ed-find-bar"
          initial={rest} animate={{ opacity: 1, x: 0, y: 0, scale: 1 }} exit={rest} transition={transition}
          onClick={event => event.stopPropagation()}
          onMouseDown={event => { if (event.target instanceof Element && event.target.closest('button')) event.preventDefault() }}
          onCompositionStart={() => { composing.current = true }}
          onCompositionEnd={event => {
            composing.current = false
            if (event.target === input.current) {
              setPreedit(null)
              search(input.current.value)
            }
          }}
          onKeyDown={event => {
            event.stopPropagation()
            if (isComposing(event.nativeEvent) || composing.current || editor.view.composing) return
            if (event.key === 'Escape') {
              event.preventDefault()
              close()
            } else if (event.key === 'Enter' && event.target instanceof HTMLInputElement) {
              event.preventDefault()
              if (event.target === input.current) step(event.shiftKey)
              else replace(false)
            } else if (undoEditor.current && editor.isEditable && (event.metaKey || event.ctrlKey) &&
              event.key.toLowerCase() === 'z' && !event.shiftKey) {
              // Immediately after a replacement Cmd-Z belongs to the document,
              // not the native history of the still-focused search field.
              event.preventDefault()
              undoEditor.current = false
              editor.commands.undo()
            }
          }}>
          <div className="ed-find-row">
            {(editable || onRequestEdit) && <ToolButton icon={ChevronRight} label={replacing ? '收起替换' : '展开替换'}
              aria-expanded={replacing} className="ed-find-expand" onClick={() => {
                if (composing.current) return
                if (!editable) onRequestEdit?.()
                editor.view.dispatch(findTransaction(editor.state, { type: 'open', replace: !replacing }))
              }} />}
            <label className="ed-find-input">
              <input ref={input} aria-label="查找" placeholder="查找" spellCheck={false} value={preedit ?? query}
                onChange={event => {
                  if (composing.current) setPreedit(event.target.value)
                  else search(event.target.value)
                }} />
              <span role="status" aria-live="polite">{index + 1} / {count}</span>
            </label>
            <ToolButton icon={CaseSensitive} label="区分大小写" aria-pressed={caseSensitive}
              onClick={() => { if (!composing.current) search(query, !caseSensitive) }} />
            <ToolButton icon={ArrowUp} label="上一个匹配" shortcut="⇧↩" disabled={!count} onClick={() => step(true)} />
            <ToolButton icon={ArrowDown} label="下一个匹配" shortcut="↩" disabled={!count} onClick={() => step(false)} />
            <ToolButton icon={X} label="关闭查找" shortcut="Esc" onClick={close} />
          </div>
          <AnimatePresence initial={false}>
            {replacing && <motion.div className="ed-find-replace" initial={{ opacity: 0, height: 0 }}
              animate={{ opacity: 1, height: 'auto' }} exit={{ opacity: 0, height: 0 }} transition={transition}>
              <div className="ed-find-row">
                <label className="ed-find-input">
                  <input aria-label="替换为" placeholder="替换为" value={replacement} spellCheck={false}
                    onChange={event => { undoEditor.current = false; setReplacement(event.target.value) }} />
                </label>
                <button type="button" className="ed-text-btn" disabled={!count} onClick={() => replace(false)}>替换</button>
                <button type="button" className="ed-primary" disabled={!count} onClick={() => replace(true)}>全部替换</button>
              </div>
            </motion.div>}
          </AnimatePresence>
        </motion.div>
      </div>
    </FloatingPortal>}
  </AnimatePresence>
}
