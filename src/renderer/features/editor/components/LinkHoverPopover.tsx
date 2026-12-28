import { useCallback, useEffect, useId, useRef, useState } from 'react'
import { getMarkRange, useEditorState, type Editor } from '@tiptap/react'
import { TextSelection } from '@tiptap/pm/state'
import { ExternalLink, Link2, Link2Off, Pencil, Check, X } from 'lucide-react'
import { AnimatePresence, motion, useReducedMotion } from 'motion/react'
import { SPRING_SNAPPY } from '../../../motion'
import { isExternalEditorLink } from '../markdownPaste'
import { CopyButton } from './CopyButton'
import { isComposing, Popover, ToolButton } from './Popover'

interface Props {
  editor: Editor
  onOpenExternalUrl?: (url: string) => void
}

function anchorAtCaret(editor: Editor) {
  const { selection, schema } = editor.state
  if (!selection.empty || !(selection instanceof TextSelection) || !schema.marks.link) return null
  const range = getMarkRange(selection.$from, schema.marks.link)
  if (!range) return null
  const { node } = editor.view.domAtPos(range.from, 1)
  return (node instanceof Element ? node : node.parentElement)?.closest<HTMLAnchorElement>('a[href]') ?? null
}

function shortAddress(href: string) {
  const chars = Array.from(href)
  return chars.length > 34 ? chars.slice(0, 33).join('') + '…' : href
}

export function LinkHoverPopover({ editor, onOpenExternalUrl }: Props) {
  const id = useId()
  const [anchor, setAnchor] = useState<HTMLAnchorElement | null>(null)
  const [draft, setDraft] = useState<string>()
  const timer = useRef<number>(undefined)
  const reduced = useReducedMotion()
  const editable = useEditorState({ editor, selector: ({ editor }) => editor.isEditable })
  const cancel = useCallback(() => window.clearTimeout(timer.current), [])
  const dismiss = useCallback(() => {
    cancel()
    setAnchor(null)
    setDraft(undefined)
  }, [cancel])
  const leave = useCallback(() => {
    cancel()
    // Allow crossing the gap between the document and the floating portal.
    timer.current = window.setTimeout(() => {
      if (editor.isDestroyed || document.getElementById(id)?.matches(':hover, :focus-within')) return
      if (anchor && editor.isFocused && anchorAtCaret(editor) === anchor) return
      dismiss()
    }, 180)
  }, [anchor, cancel, dismiss, editor, id])

  useEffect(() => {
    const dom = editor.view.dom
    function show(link: HTMLAnchorElement | null, immediate = false) {
      cancel()
      if (!link || !isExternalEditorLink(link.getAttribute('href') ?? '') || editor.view.composing) {
        dismiss()
        return false
      }
      if (link === anchor && !immediate) return true
      const open = () => {
        if (!dom.contains(link) || editor.isDestroyed || editor.view.composing) return
        setDraft(undefined)
        setAnchor(link)
      }
      if (immediate) open()
      else timer.current = window.setTimeout(open, 200)
      return true
    }
    function over(event: PointerEvent) {
      if (event.buttons || !(event.target instanceof Element) || draft !== undefined) return
      const link = event.target.closest<HTMLAnchorElement>('a[href]')
      if (link && !(event.relatedTarget instanceof Node && link.contains(event.relatedTarget))) show(link)
    }
    function out(event: PointerEvent) {
      const link = event.target instanceof Element && event.target.closest('a[href]')
      if (link && !(event.relatedTarget instanceof Node && link.contains(event.relatedTarget))) leave()
    }
    function caret() {
      if (editor.isFocused) show(anchorAtCaret(editor))
      else if (anchor && !dom.contains(anchor)) dismiss()
    }
    function key(event: KeyboardEvent) {
      if (isComposing(event) || editor.view.composing || event.key !== 'Enter' || !event.altKey ||
        event.ctrlKey || event.metaKey || event.shiftKey || !show(anchorAtCaret(editor), true)) return
      event.preventDefault()
      event.stopPropagation()
      requestAnimationFrame(() => document.getElementById(id)?.querySelector('button')?.focus())
    }
    dom.addEventListener('pointerover', over)
    dom.addEventListener('pointerout', out)
    dom.addEventListener('compositionstart', dismiss)
    dom.addEventListener('keydown', key, true)
    editor.on('focus', caret).on('selectionUpdate', caret).on('update', caret).on('blur', leave)
    return () => {
      cancel()
      dom.removeEventListener('pointerover', over)
      dom.removeEventListener('pointerout', out)
      dom.removeEventListener('compositionstart', dismiss)
      dom.removeEventListener('keydown', key, true)
      editor.off('focus', caret).off('selectionUpdate', caret).off('update', caret).off('blur', leave)
    }
  }, [anchor, cancel, dismiss, draft, editor, id, leave])

  const href = anchor?.getAttribute('href') ?? ''
  const next = draft?.trim() ?? ''
  const valid = isExternalEditorLink(next)
  const transition = reduced ? { duration: 0 } : SPRING_SNAPPY
  function change(value: string | null) {
    if (!anchor || !editor.isEditable || editor.view.composing || !editor.view.dom.contains(anchor) ||
      (value !== null && !isExternalEditorLink(value))) return
    // Resolve the hovered mark at commit time. The caret can be elsewhere,
    // and the link can span several runs of bold or emphasized text.
    const { doc, schema, tr } = editor.state
    const pos = editor.view.posAtDOM(anchor, 0)
    const link = schema.marks.link!
    const range = getMarkRange(doc.resolve(pos), link, { href })
    if (!range) return dismiss()
    const { from, to } = range
    const mark = link.isInSet(doc.nodeAt(from)?.marks ?? [])
    if (!mark || mark.attrs.href !== href) return dismiss()
    if (value) tr.addMark(from, to, link.create({ ...mark.attrs, href: value }))
    else tr.removeMark(from, to, link)
    editor.view.dispatch(tr.setMeta('preventAutolink', true))
    editor.view.focus()
    dismiss()
  }
  function open() {
    if (!isExternalEditorLink(href)) return
    if (onOpenExternalUrl) onOpenExternalUrl(href)
    else window.open(href, '_blank', 'noopener')
    dismiss()
  }
  const editing = editable && draft !== undefined
  return <Popover id={id} label="链接操作" role="toolbar" anchor={isExternalEditorLink(href) ? anchor : null}
    placement="bottom" className="ed-link-pop" returnFocus={editor.view.dom} onDismiss={dismiss}>
    <div onPointerEnter={cancel} onPointerLeave={leave} onFocus={cancel} onBlur={leave}>
      <AnimatePresence initial={false} mode="wait">
        <motion.div key={editing ? 'edit' : 'actions'} initial={{ opacity: 0, y: reduced ? 0 : 4, scale: reduced ? 1 : .97 }}
          animate={{ opacity: 1, y: 0, scale: 1 }} exit={{ opacity: 0 }} transition={transition}>
          {editing ? <>
            <div className="ed-field">
              <Link2 size={14} />
              <input autoFocus aria-label="编辑链接地址" aria-invalid={!valid} value={draft} spellCheck={false}
                onFocus={event => event.currentTarget.select()} onChange={event => setDraft(event.target.value)}
                onKeyDown={event => {
                  if (!isComposing(event.nativeEvent) && event.key === 'Enter') {
                    event.preventDefault()
                    if (valid) change(next)
                  }
                }} />
              <ToolButton label="取消编辑" icon={X} onClick={() => setDraft(undefined)} />
              <ToolButton label="确认链接" disabled={!valid} icon={Check} onClick={() => change(next)} />
            </div>
            {!valid && <div role="alert" className="ed-error">请输入完整的网址或邮件地址</div>}
          </> : <div className="ed-link-actions">
            <span className="ed-link-address" title={href} dir="auto">{shortAddress(href)}</span>
            <ToolButton label="打开链接" icon={ExternalLink} onClick={open} />
            <CopyButton label="复制链接" text={href} />
            {editable && <>
              <ToolButton label="编辑链接" icon={Pencil} onClick={() => setDraft(href)} />
              <ToolButton label="移除链接" icon={Link2Off} onClick={() => change(null)} />
            </>}
          </div>}
        </motion.div>
      </AnimatePresence>
    </div>
  </Popover>
}
