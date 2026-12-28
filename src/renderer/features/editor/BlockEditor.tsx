import { useEffect, useImperativeHandle, useLayoutEffect, useRef, useState, type Ref } from 'react'
import { EditorContent, useEditor, type AnyExtension, type Editor } from '@tiptap/react'
import type { EditorState } from '@tiptap/pm/state'
import { AnimatePresence, motion, useReducedMotion } from 'motion/react'
import { X } from 'lucide-react'
import {
  extractPlainTextFromDoc, initialRichDoc, type AssetRecord, type OutlineHeading, type RichBlockDoc,
  type SaveAssetInput, type SaveRichDocumentInput
} from '../../../shared/contracts/editor'
import { SPRING_SNAPPY } from '../../motion'
import { canDuplicateWithShortcut, copyEditorMarkdown, duplicateBlock, markdownCopyResult } from './blockActions'
import { handleEditorPaste, inSourceBlock, plainSlice } from './clipboard'
import { isExternalEditorLink } from './markdownPaste'
import { BlockHandleGutter } from './components/BlockHandleGutter'
import { LinkHoverPopover } from './components/LinkHoverPopover'
import { isComposing, ToolButton } from './components/Popover'
import { SelectionBubbleToolbar } from './components/SelectionBubbleToolbar'
import { SlashCommandMenu } from './components/SlashCommandMenu'
import { TableToolbar } from './components/TableToolbar'
import { createBaseExtensions } from './extensions'
import { openFind } from './extensions/FindReplaceExtension'
import { setTypewriterMode, typewriterEnabled } from './extensions/TypewriterExtension'
import { FindReplaceBar } from './FindReplaceBar'
import { imageTypes, uploadImages } from './uploads'
import { useDocumentNavigation, useDocumentSession } from './useDocumentSession'
import './editor.css'

export interface BlockEditorHandle {
  openFind: (replace?: boolean) => boolean
  copyAsMarkdown: () => Promise<boolean>
}

export interface BlockEditorProps {
  ref?: Ref<BlockEditorHandle>
  typewriterMode?: boolean
  docId: string
  initialContent: RichBlockDoc | null
  fallbackMarkdown?: string
  lineIds?: readonly string[]
  /** The host owns debouncing, retry and the final close barrier when this hook is present. */
  onFlush?: (docId: string) => void
  navigationKey?: object
  editable?: boolean
  /** Only the owning document can explicitly leave reading mode for replacement. */
  onRequestEdit?: () => void
  extraExtensions?: AnyExtension[]
  onSaveRichContent: (input: SaveRichDocumentInput) => void | Promise<void>
  onUploadAsset?: (input: SaveAssetInput) => Promise<AssetRecord>
  onOutlineChange?: (headings: OutlineHeading[]) => void
  onActiveHeadingChange?: (blockId: string | null) => void
  scrollToBlockId?: string | null
  /** Integration hooks for the shell palette and the four M0 welcome links. */
  onEditorReady?: (editor: Editor | null) => void
  onOpenExternalUrl?: (url: string) => void
  onGuideAction?: (action: 'new' | 'palette' | 'search' | 'switcher') => void
}

// The workspace reserves Mod-D in window capture. Register before it, but
// claim only events sent to a mounted editor's own contenteditable root.
const duplicateHandlers = new WeakMap<EventTarget, (event: KeyboardEvent) => boolean>()
function captureDuplicate(event: KeyboardEvent) {
  if (event.target && !event.defaultPrevented) duplicateHandlers.get(event.target)?.(event)
}
if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
  window.addEventListener('keydown', captureDuplicate, true)
  if (import.meta.hot) import.meta.hot.dispose(() => window.removeEventListener('keydown', captureDuplicate, true))
}

export function BlockEditor(props: BlockEditorProps) {
  return <EditorSession key={props.docId} {...props} />
}

function EditorSession(props: BlockEditorProps) {
  const { editable = true } = props
  const [content] = useState(() => initialRichDoc(props.initialContent, props.fallbackMarkdown, props.lineIds))
  const [extensions] = useState(() => createBaseExtensions(props.extraExtensions))
  const received = useRef(props.initialContent)
  const migration = useRef(!props.onFlush && (props.initialContent?.content?.length
    ? props.initialContent.content.some((node, i) => node.attrs?.blockId !== content.content?.[i]?.attrs?.blockId)
    : !!props.fallbackMarkdown))
  const invalid = useRef(false)
  const composing = useRef(false)
  const pendingPlainPaste = useRef<{ state: EditorState }>(undefined)
  const [notice, setNotice] = useState<string | null>(null)
  const [copyNotice, setCopyNotice] = useState<string>()
  const reduced = useReducedMotion()
  const file = useRef<HTMLInputElement>(null)
  const session = useDocumentSession(props)

  function images(files: FileList | undefined, pos?: number) {
    const selected = Array.from(files ?? []).filter(item => item.type.startsWith('image/'))
    if (!selected.length || !editor.isEditable) return false
    void uploadImages(editor, selected, session.callbacks.current.onUploadAsset, setNotice, pos)
    return true
  }
  // macOS Electron can send Mod-Shift-V without the corresponding paste
  // event. Let a native paste win, then fall back only for the same caret.
  function requestPlainPaste(state: EditorState) {
    const request = { state }
    pendingPlainPaste.current = request
    const current = () => pendingPlainPaste.current === request && !editor.isDestroyed && editor.isEditable &&
      !composing.current && !editor.view.composing && editor.view.hasFocus() &&
      state.doc === editor.state.doc && state.selection.eq(editor.state.selection)
    window.setTimeout(async () => {
      try {
        if (!current()) return
        const text = await navigator.clipboard.readText()
        if (current()) handleEditorPaste(editor, text, '', true)
      } catch {
        if (current()) setNotice('无法读取剪贴板，请检查粘贴权限')
      } finally {
        if (pendingPlainPaste.current === request) pendingPlainPaste.current = undefined
      }
    }, 0)
  }
  function duplicateKey(event: KeyboardEvent) {
    if (event.defaultPrevented || !(event.metaKey || event.ctrlKey) || event.shiftKey || event.altKey ||
      (event.code !== 'KeyD' && event.key.toLowerCase() !== 'd') || isComposing(event) || composing.current ||
      !editor.isEditable || editor.view.composing || !canDuplicateWithShortcut(editor.state)) return false
    event.preventDefault()
    event.stopPropagation()
    if (!event.repeat) duplicateBlock(editor)
    return true
  }
  const editor = useEditor({
    content, extensions, editable, enableContentCheck: true, shouldRerenderOnTransaction: false,
    editorProps: {
      attributes: {
        class: 'ed-content', role: 'textbox', tabindex: '0', 'aria-label': '文档正文',
        'aria-multiline': 'true', spellcheck: 'false'
      },
      handleDOMEvents: {
        compositionstart() { pendingPlainPaste.current = undefined; composing.current = true; return false },
        compositionend() { composing.current = false; return false },
        keydown(view, event) {
          // Returning true from handleDOMEvents bypasses the PM keymaps without
          // preventDefault, leaving Enter and arrow keys to the native candidate UI.
          if (isComposing(event) || composing.current || view.composing) {
            event.stopPropagation()
            return true
          }
          pendingPlainPaste.current = undefined
          if (duplicateKey(event)) return true
          if (view.editable && (event.metaKey || event.ctrlKey) && event.shiftKey && !event.altKey &&
            (event.code === 'KeyV' || event.key.toLowerCase() === 'v')) requestPlainPaste(view.state)
          if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 's' && !event.shiftKey) void session.flush()
          return false
        },
        click(_, event) {
          const href = event.target instanceof Element ? event.target.closest('a')?.getAttribute('href') : null
          if (!href) return false
          const action = href.startsWith('action:') ? href.slice(7) : ''
          if (action === 'new' || action === 'palette' || action === 'search' || action === 'switcher') {
            event.preventDefault()
            session.callbacks.current.onGuideAction?.(action)
            return true
          }
          event.preventDefault()
          if ((!editor.isEditable || event.metaKey || event.ctrlKey) && isExternalEditorLink(href)) {
            const open = session.callbacks.current.onOpenExternalUrl
            if (open) open(href)
            else window.open(href, '_blank', 'noopener')
          }
          return true
        }
      },
      // The default text parser collapses runs of blank lines. Preserve them
      // even for ordinary prose that continues through the native paste path.
      clipboardTextParser: (text, context, plain, view) =>
        plainSlice(view.state, text, plain ? undefined : context.marks()),
      handlePaste(view, event, slice, forcedPlain): boolean {
        const plainOnly = forcedPlain || !!pendingPlainPaste.current
        pendingPlainPaste.current = undefined
        const data = event.clipboardData
        if (!data || composing.current || view.composing || !view.editable) return false
        if (images(data.files)) return true
        const plain = data.getData('text/plain') || data.getData('text/markdown') ||
          (plainOnly || inSourceBlock(view.state.selection) ? slice.content.textBetween(0, slice.content.size, '\n', '\n') : '')
        return handleEditorPaste(editor, plain, data.getData('text/html'), plainOnly)
      },
      handleDrop(view, event, _, moved) {
        if (moved) return false
        const pos = view.posAtCoords({ left: event.clientX, top: event.clientY })?.pos
        return images(event.dataTransfer?.files, pos)
      }
    },
    onContentError: () => { invalid.current = true },
    onCreate: ({ editor }) => {
      if (invalid.current) return
      session.update(editor, editor.isEditable && migration.current)
      if (editor.isEditable) migration.current = false
    },
    onUpdate: ({ editor, transaction }) => {
      if (!invalid.current && transaction.docChanged) session.update(editor, editor.isEditable)
    },
    onSelectionUpdate: ({ editor }) => session.selection(editor),
    onBlur: () => { pendingPlainPaste.current = undefined; void session.flush() }
  }, [props.docId])
  useLayoutEffect(() => {
    editor.setEditable(editable && !invalid.current)
    editor.view.dom.setAttribute('aria-readonly', String(!editor.isEditable))
    if (editor.isEditable && editor.isInitialized && migration.current) {
      session.update(editor, true)
      migration.current = false
    }
    if (!editable) void session.flush()
  }, [editor, editable])
  useLayoutEffect(() => {
    if (invalid.current) return
    const dom = editor.view.dom
    let timeout: number
    function copied(event: Event) {
      if (!(event instanceof CustomEvent)) return
      setCopyNotice(event.detail ? '已复制为 Markdown' : '复制失败，请重试')
      window.clearTimeout(timeout)
      timeout = window.setTimeout(() => setCopyNotice(undefined), 1600)
    }
    duplicateHandlers.set(dom, duplicateKey)
    dom.addEventListener(markdownCopyResult, copied)
    session.callbacks.current.onEditorReady?.(editor)
    return () => {
      window.clearTimeout(timeout)
      pendingPlainPaste.current = undefined
      duplicateHandlers.delete(dom)
      dom.removeEventListener(markdownCopyResult, copied)
      session.callbacks.current.onEditorReady?.(null)
    }
  }, [editor])
  useImperativeHandle(props.ref, () => ({
    openFind: replace => !invalid.current && openFind(editor, replace, props.onRequestEdit),
    copyAsMarkdown: () => invalid.current ? Promise.resolve(false) : copyEditorMarkdown(editor, 'document')
  }), [editor, props.onRequestEdit])
  useLayoutEffect(() => {
    const enabled = props.typewriterMode ?? false
    if (!invalid.current && enabled !== typewriterEnabled(editor.state)) {
      editor.view.dispatch(setTypewriterMode(editor.state, enabled))
    }
  }, [editor, props.typewriterMode])
  useDocumentNavigation(editor, props.scrollToBlockId, session, props.navigationKey)

  // The same page can be open in a second pane or a row drawer. Mirror only
  // external snapshots, without replacing the author's selection on each key.
  useEffect(() => {
    if (!props.onFlush || invalid.current || received.current === props.initialContent) return
    received.current = props.initialContent
    if (props.initialContent?.content === session.lastDraft.current?.content) return
    const next = initialRichDoc(props.initialContent, props.fallbackMarkdown, props.lineIds)
    try {
      if (editor.state.doc.eq(editor.schema.nodeFromJSON(next))) return
      editor.chain().setMeta('addToHistory', false)
        .setContent(next, { emitUpdate: false, errorOnInvalidContent: true }).run()
      session.update(editor, false)
    } catch {
      setNotice('其他窗口中的修改包含无法显示的内容，请重新打开文档')
    }
  }, [editor, props.initialContent, props.onFlush])

  if (invalid.current) return <div className="hjm-editor">
    <div className="ed-error" role="alert">文档包含暂不支持的块，已暂停保存。请启用对应扩展。</div>
    <div className="ed-fallback">{props.fallbackMarkdown ?? extractPlainTextFromDoc(content)}</div>
  </div>

  return <div className="hjm-editor" data-editable={editable}>
    <EditorContent editor={editor} />
    <LinkHoverPopover editor={editor} onOpenExternalUrl={props.onOpenExternalUrl} />
    <FindReplaceBar editor={editor} onRequestEdit={props.onRequestEdit} />
    {editable && <>
      <input ref={file} type="file" accept={imageTypes} multiple hidden aria-label="选择本地图片"
        onChange={event => { images(event.target.files ?? undefined); event.target.value = '' }} />
      <BlockHandleGutter editor={editor} />
      <SlashCommandMenu editor={editor} onChooseImage={() => file.current?.click()} />
      <SelectionBubbleToolbar editor={editor} />
      <TableToolbar editor={editor} />
    </>}
    <AnimatePresence>
      {(notice || copyNotice || session.failed) && <motion.div role="status" className="ed-notice"
        initial={{ opacity: 0, y: reduced ? 0 : 4 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }}
        transition={reduced ? { duration: 0 } : SPRING_SNAPPY}>
        {session.failed ? <>保存失败，修改仍在编辑器中
          <button className="ed-text-btn" onClick={() => void session.flush()}>重试</button></> :
          notice ? <>{notice}<ToolButton icon={X} label="关闭提示" onClick={() => setNotice(null)} /></> : copyNotice}
      </motion.div>}
    </AnimatePresence>
  </div>
}
