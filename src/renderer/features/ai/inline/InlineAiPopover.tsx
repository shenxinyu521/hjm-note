import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react'
import {
  autoUpdate, flip, FloatingPortal, offset, shift, size, useDismiss, useFloating, useInteractions, type VirtualElement
} from '@floating-ui/react'
import { motion, useReducedMotion } from 'motion/react'
import { ArrowUp, ArrowUpRight, CornerDownLeft, Feather, ListPlus, Plus, RotateCcw, Square, Star, X } from 'lucide-react'
import { Command } from 'cmdk'
import { posToDOMRect, type Editor } from '@tiptap/react'
import { closeHistory, isHistoryTransaction } from '@tiptap/pm/history'
import { Slice } from '@tiptap/pm/model'
import type { EditorState, Transaction } from '@tiptap/pm/state'
import type { AiApi, AiInlineAction, AiInlineRequest, AiStreamEvent, AiTokenUsage } from '../../../../shared/contracts/ai'
import { markdownToRichDoc } from '../../../../shared/contracts/editor'
import { richDocToMarkdown } from '../../../../shared/contracts/portability'
import { uuidv7 } from '../../../../shared/ids'
import { SPRING_SNAPPY } from '../../../motion'
import { DiffPreview } from './DiffPreview'
import { useInlinePresets, type InlinePresetProps } from './useInlinePresets'
import './ai-inline.css'

const presets = [
  ['polish', '润色'], ['summarize', '总结'], ['expand', '扩写'], ['shorten', '精简'],
  ['fix_grammar', '纠错'], ['translate_en', '译为英文'], ['translate_zh', '译为中文'], ['continue', '续写']
] as const

type Phase = 'compose' | 'stream' | 'review' | 'refine'
type Request = Omit<AiInlineRequest, 'requestId'>
interface InlineConnection extends InlinePresetProps {
  api: Pick<AiApi, 'startInlineStream' | 'abortStream'> & Partial<Pick<AiApi, 'getSettings' | 'updateSettings'>>
  onHandoffToAgent?: (payload: { selectionText: string; prompt?: string }) => void
  onStreamEvent: (listener: (event: AiStreamEvent) => void) => () => void
}

export interface InlineAiPopoverProps extends InlineConnection {
  enabled?: boolean
  anchor?: Element | VirtualElement
  selectionText: string
  surroundingContext?: string
  docTitle?: string
  onReplace: (markdown: string) => void
  onInsertBelow: (markdown: string) => void
  onClose: () => void
}

function composing(event: { isComposing: boolean; keyCode: number }) {
  return event.isComposing || event.keyCode === 229
}

/** Mount at an editor range, or omit the anchor when the host already positions its own popover. */
export function InlineAiPopover(props: InlineAiPopoverProps) {
  if (props.enabled === false) return null
  return props.anchor ? <Anchored {...props} anchor={props.anchor} /> : <InlineSurface {...props} />
}

function Anchored(props: InlineAiPopoverProps & { anchor: Element | VirtualElement }) {
  const { anchor, onClose } = props
  const { refs, context, floatingStyles, isPositioned } = useFloating({
    open: true, placement: 'bottom-start', strategy: 'fixed',
    whileElementsMounted: autoUpdate,
    onOpenChange: open => { if (!open) onClose() },
    middleware: [
      offset(8), flip({ padding: 12 }), shift({ padding: 12 }),
      size({ padding: 12, apply({ availableHeight, elements }) {
        elements.floating.style.setProperty('--ai-available', Math.max(96, availableHeight) + 'px')
      } })
    ]
  })
  useLayoutEffect(() => { refs.setReference(anchor) }, [anchor, refs])
  const dismiss = useDismiss(context, { escapeKey: false })
  const { getFloatingProps } = useInteractions([dismiss])
  const owner = anchor instanceof Element ? anchor : anchor.contextElement
  return <FloatingPortal root={owner?.closest<HTMLElement>('[role="dialog"]') ?? undefined}>
    <div ref={refs.setFloating} className="ai-inline-layer" {...getFloatingProps()}
      style={{ ...floatingStyles, opacity: isPositioned ? 1 : 0 }}>
      <InlineSurface {...props} />
    </div>
  </FloatingPortal>
}

function InlineSurface({ api, onStreamEvent, selectionText, surroundingContext, docTitle,
  onClose, onReplace, onInsertBelow, onHandoffToAgent, customPresets, onSavePresets }: InlineAiPopoverProps) {
  const favorites = useInlinePresets(api, { customPresets, onSavePresets })
  const reduced = useReducedMotion()
  const [phase, setPhase] = useState<Phase>('compose')
  const [prompt, setPrompt] = useState('')
  const [output, setOutput] = useState('')
  const [result, setResult] = useState('')
  const [usage, setUsage] = useState<AiTokenUsage>()
  const [error, setError] = useState('')
  const last = useRef<Request | null>(null)
  const active = useRef<{ id: string; cancel: () => void; resume: Phase; request: Request } | null>(null)
  const input = useRef<HTMLTextAreaElement>(null)
  const primary = useRef<HTMLButtonElement>(null)
  const stopButton = useRef<HTMLButtonElement>(null)
  const reading = useRef<HTMLDivElement>(null)
  const follow = useRef(true)
  const ime = useRef(false)
  const hasSelection = !!selectionText.trim()
  const actions = hasSelection ? presets : presets.filter(([id]) => id === 'continue')
  const editing = phase === 'compose' || phase === 'refine'
  const transition = reduced ? { duration: 0 } : SPRING_SNAPPY

  useLayoutEffect(() => {
    const focus = phase === 'stream' ? stopButton : phase === 'review' ? primary : input
    focus.current?.focus({ preventScroll: true })
    ime.current = false
  }, [phase])
  useLayoutEffect(() => {
    const node = reading.current
    if (node && follow.current) node.scrollTop = node.scrollHeight
  }, [output])

  useLayoutEffect(() => onStreamEvent(event => {
    const job = active.current
    if (!job || event.requestId !== job.id || event.type === 'citations') return
    if (event.type === 'delta') {
      setOutput(text => text + event.delta)
      return
    }
    active.current = null
    if (event.type === 'done' && event.fullText.trim()) {
      last.current = job.request
      setUsage(event.usage)
      setResult(event.fullText)
      setPrompt('')
      setPhase('review')
    } else {
      if (event.type !== 'aborted') setError(event.type === 'error' ? event.message : '没有生成正文，请重试')
      setPhase(job.resume)
    }
  }), [onStreamEvent])

  useEffect(() => () => {
    const job = active.current
    active.current = null
    job?.cancel()
  }, [])

  function stop() {
    const job = active.current
    if (!job) return
    active.current = null
    job.cancel()
    setPhase(job.resume)
  }

  function start(request: Request) {
    if (active.current || ime.current) return
    if (request.selectionText.length > 24_000) {
      setError('选区超过 24,000 字符，请分段处理')
      return
    }
    const id = uuidv7()
    const cancel = () => { void api.abortStream(id).catch(() => setError('停止失败，请检查连接')) }
    active.current = { id, cancel, resume: phase, request }
    follow.current = true
    setPhase('stream')
    setError('')
    setOutput('')
    void api.startInlineStream({ ...request, requestId: id }).catch(() => {
      if (active.current?.id !== id) return
      active.current = null
      setError('无法开始生成，请检查 AI 设置后重试')
      setPhase(phase)
    })
  }

  function submit(action: AiInlineAction, instruction = prompt) {
    if (action === 'custom' && !instruction.trim()) return
    start({
      action, selectionText: phase === 'refine' ? result : selectionText,
      surroundingContext: surroundingContext?.slice(-8000).toWellFormed(),
      docTitle: docTitle?.slice(0, 256).toWellFormed(),
      customPrompt: action === 'custom' ? instruction.trim() : undefined
    })
  }

  const collected = favorites.items.some(item => item.prompt === prompt.trim())
  const handoff = onHandoffToAgent && <button type="button" data-testid="ai-inline-handoff" className="ai-handoff"
    title="交给 Agent 深挖" onClick={() => {
      const instruction = prompt.trim() || last.current?.customPrompt
      onClose()
      onHandoffToAgent(instruction ? { selectionText, prompt: instruction } : { selectionText })
    }}>转交 Agent <ArrowUpRight size={13} /></button>

  function accept(replace: boolean) {
    if (phase !== 'review') return
    try {
      if (!replace || !hasSelection) onInsertBelow(result)
      else if (result !== selectionText) onReplace(result)
      onClose()
    } catch {
      setError('文档或选区已变化，未写入结果。请复制正文后重新选择位置。')
    }
  }

  function onKeyDown(event: KeyboardEvent<HTMLElement>) {
    event.stopPropagation()
    if (ime.current || composing(event.nativeEvent)) return
    const { key } = event
    if (key === 'Escape') {
      event.preventDefault()
      if (phase === 'stream') stop()
      else if (phase === 'refine') { setPhase('review'); setError(''); setPrompt('') }
      else onClose()
    } else if (key === 'Enter' && phase === 'review' && (event.metaKey || event.ctrlKey)) {
      event.preventDefault()
      accept(hasSelection)
    } else if (event.target === input.current && key === 'Enter' && !event.shiftKey) {
      event.preventDefault()
      if (!event.repeat) submit('custom')
    } else if (phase === 'compose' && ['ArrowDown', 'ArrowUp', 'ArrowLeft', 'ArrowRight'].includes(key)) {
      const buttons = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('[data-ai-preset]')]
      const i = buttons.findIndex(item => item === event.target)
      if (i < 0 && (key !== 'ArrowDown' || event.target !== input.current || prompt)) return
      event.preventDefault()
      if (key === 'ArrowUp') input.current?.focus()
      else buttons[(i + (key === 'ArrowLeft' ? -1 : 1) + buttons.length) % buttons.length]?.focus()
    }
  }

  return <motion.section role="dialog" aria-label="内联写作助手" className="ai-inline"
    data-testid="ai-inline-popover" data-phase={phase} onKeyDown={onKeyDown}
    initial={reduced ? false : { y: 4, scale: .97, opacity: 0 }}
    animate={{ y: 0, scale: 1, opacity: 1 }} transition={transition}>
    {phase !== 'stream' && result && <DiffPreview original={hasSelection ? selectionText : ''} result={result} />}
    {editing && <div className="ai-compose">
      <div className="ai-prompt">
        <Feather size={16} aria-hidden />
        <textarea rows={1} maxLength={2000} ref={input} value={prompt} aria-label="编辑指令"
          data-testid="ai-inline-prompt" placeholder={phase === 'refine' ? '继续微调这版文字…'
            : hasSelection ? '希望怎样修改或续写？' : '想从这里写点什么？'}
          onCompositionStart={() => { ime.current = true }} onCompositionEnd={() => { ime.current = false }}
          onChange={event => setPrompt(event.target.value)} />
        <button type="button" className="ai-send" aria-label="发送指令" title="发送指令 ↵" data-testid="ai-inline-send"
          disabled={!prompt.trim()} onClick={() => submit('custom')}><ArrowUp size={15} /></button>
        <button type="button" aria-label={phase === 'refine' ? '返回审阅' : '关闭'} data-testid="ai-inline-close"
          onClick={() => {
            if (phase === 'refine') { setPhase('review'); setPrompt(''); setError('') }
            else onClose()
          }}><X size={15} /></button>
      </div>
      {phase === 'compose' && <div role="group" aria-label="快捷编辑" className="ai-presets">
        {actions.map(([action, label]) => <button type="button" key={action} data-ai-preset=""
          data-testid={'ai-preset-' + action} onClick={() => submit(action)}>{label}</button>)}
        {favorites.items.map(item => <motion.div className="ai-favorite" key={item.id}
          initial={reduced ? false : { opacity: 0, scale: .97 }} animate={{ opacity: 1, scale: 1 }} transition={transition}>
          <button type="button" data-ai-preset="" data-testid={'ai-preset-custom-' + item.id}
            title={item.prompt} onClick={() => submit('custom', item.prompt)}>
            <Star size={12} /><span>{item.label}</span>
          </button>
          {favorites.writable && <button type="button" className="ai-unfavorite" aria-label={'移除常用指令 ' + item.label}
            disabled={favorites.busy} onClick={() => {
              void favorites.remove(item.id)
              input.current?.focus()
            }}><X size={12} /></button>}
        </motion.div>)}
        <span aria-hidden><kbd>↓</kbd> 选择</span>
      </div>}
      {(favorites.writable || handoff) && <div className="ai-inline-tools">
        {favorites.writable && <button type="button" data-testid="ai-inline-save-preset"
          disabled={favorites.busy || !prompt.trim() || collected} onClick={() => {
            favorites.add(prompt)
            input.current?.focus()
          }}>
          {collected ? <><Star size={13} />已收藏</> : <><Plus size={13} />存为常用</>}
        </button>}
        {handoff}
      </div>}
      {favorites.error && <div role="alert" className="ai-inline-error">{favorites.error}</div>}
    </div>}
    {phase === 'stream' && <div className="ai-writing">
      <div className="ai-writing-head">
        <span role="status"><motion.i aria-hidden className="ai-breath"
          animate={reduced ? undefined : { opacity: [.45, 1, .45], scale: [.9, 1.15, .9] }}
          transition={{ duration: 1.6, repeat: Infinity }} />正在生成</span>
        <button type="button" data-testid="ai-inline-stop" ref={stopButton} onClick={stop}>
          <Square size={10} fill="currentColor" />停止 <kbd>Esc</kbd>
        </button>
      </div>
      {output && <div className="ai-ink" ref={reading} data-testid="ai-inline-output" tabIndex={0}
        onScroll={({ currentTarget: el }) => { follow.current = el.scrollHeight - el.scrollTop - el.clientHeight < 24 }}>
        {output}
      </div>}
    </div>}
    {error && <div role="alert" className="ai-inline-error" data-testid="ai-inline-error">{error}</div>}
    {phase === 'review' && <motion.div className="ai-review" data-testid="ai-inline-actions"
      initial={reduced ? false : { opacity: 0, y: 4 }} animate={{ opacity: 1, y: 0 }} transition={transition}>
      {(usage || handoff) && <div className="ai-review-meta">
        {usage && <span className="ai-inline-usage" data-testid="ai-inline-usage"
          title={'输入 ' + usage.inputTokens + (usage.cachedInputTokens ? '（缓存命中 ' + usage.cachedInputTokens + '）' : '') +
            ' · 输出 ' + usage.outputTokens + (usage.cost !== undefined && usage.cost > 0
              ? ' · ' + (usage.currency === 'USD' ? '$' : '¥') + usage.cost.toFixed(usage.cost < 0.01 ? 4 : 2) : '')}>
          {usage.estimated && '约 '}{usage.totalTokens} tokens
          {usage.cost !== undefined && usage.cost > 0 && (' · ' + (usage.currency === 'USD' ? '$' : '¥') +
            (usage.cost < 0.0001 ? '<0.0001' : usage.cost.toFixed(usage.cost < 0.01 ? 4 : 2)))}
        </span>}
        {handoff}
      </div>}
      {hasSelection && <button className="ai-apply" ref={primary} type="button" data-testid="ai-inline-replace"
        onClick={() => accept(true)}>替换选区 <kbd>⌘↵</kbd></button>}
      <button type="button" data-testid="ai-inline-insert" className={hasSelection ? '' : 'ai-apply'}
        ref={hasSelection ? undefined : primary} onClick={() => accept(false)}>
        <ListPlus size={15} />插入下方{!hasSelection && <kbd>⌘↵</kbd>}
      </button>
      <button type="button" data-testid="ai-inline-refine" onClick={() => { setError(''); setPhase('refine') }}>
        <CornerDownLeft size={14} />继续微调
      </button>
      <button type="button" data-testid="ai-inline-regenerate" aria-label="重新生成" title="重新生成"
        onClick={() => { if (last.current) start(last.current) }}><RotateCcw size={14} /></button>
      <button type="button" className="ai-discard" data-testid="ai-inline-discard" onClick={onClose}>放弃</button>
    </motion.div>}
  </motion.section>
}

const openEvent = 'hjm:open-inline-ai'
type Target = { from: number; to: number; doc: EditorState['doc'] }

export function isInlineShortcut(event: Pick<globalThis.KeyboardEvent,
  'key' | 'keyCode' | 'isComposing' | 'metaKey' | 'ctrlKey' | 'altKey' | 'shiftKey' | 'repeat'>) {
  return !composing(event) && !event.repeat && !event.altKey && !event.shiftKey &&
    (event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'j'
}

export function inlineSlashRange({ selection }: EditorState) {
  const { $from, from, empty } = selection
  if (!empty || !$from.parent.isTextblock || $from.parent.type.spec.code) return null
  const after = $from.parent.textBetween($from.parentOffset, Math.min($from.parentOffset + 1, $from.parent.content.size))
  if (/\S/.test(after)) return null
  const before = $from.parent.textBetween(Math.max(0, $from.parentOffset - 4), $from.parentOffset, '', '\ufffc')
  return /(?:^|\s)\/ai$/i.test(before) ? { from: from - 3, to: from } : null
}

/** Explicit selections don't need unrelated text from the rest of the document.
 * Only cursor-based writing uses the preceding context. */
export function inlineEditorText({ doc, selection: { from, to, empty } }: EditorState) {
  if (empty) {
    const preceding = doc.textBetween(Math.max(0, from - 8000), from, '\n')
    return { selectionText: '', surroundingContext: preceding.toWellFormed() }
  }
  const slice = doc.slice(from, to).content
  const content = slice.firstChild?.isInline ? [{ type: 'paragraph', content: slice.toJSON() }] : slice.toJSON()
  return { selectionText: richDocToMarkdown({ type: 'doc', content }, doc.textBetween(from, to, '\n')) }
}

/** Build a single undoable transaction, only while the reviewed range still belongs
 * to this document. Parse Markdown as editor nodes, never as model-provided HTML. */
export function inlineEditTransaction(state: EditorState, target: Target, markdown: string, below: boolean) {
  if (state.doc !== target.doc || !markdown.trim()) return null
  const content = state.schema.nodeFromJSON(markdownToRichDoc(markdown)).content
  const tr = closeHistory(state.tr)
  if (below) {
    const end = state.doc.resolve(target.to)
    tr.insert(end.depth ? end.after(1) : target.to, content)
  } else {
    const openStart = content.firstChild?.type.name === 'paragraph' ? 1 : 0
    const openEnd = content.lastChild?.type.name === 'paragraph' ? 1 : 0
    tr.replaceRange(target.from, target.to, new Slice(content, openStart, openEnd))
  }
  return tr.docChanged ? tr.scrollIntoView() : null
}

export interface InlineAiEditorProps extends InlineConnection {
  editor: Editor
  enabled: boolean
  docTitle?: string
}

interface Session extends Target {
  id: string
  anchor: VirtualElement
  selectionText: string
  surroundingContext?: string
}

/** Optional TipTap host. Mount once per editor, so split panes keep their own selections. */
export function InlineAiEditor({ editor, enabled, docTitle, ...connection }: InlineAiEditorProps) {
  const [session, setSession] = useState<Session | null>(null)
  useEffect(() => {
    setSession(null)
    if (!enabled || editor.isDestroyed) return
    const root = editor.view.dom
    function open() {
      if (editor.isDestroyed || !editor.isEditable || editor.view.composing) return
      const { doc, selection: { from, to } } = editor.state
      setSession({
        id: uuidv7(), doc, from, to, ...inlineEditorText(editor.state),
        anchor: {
          contextElement: root,
          getBoundingClientRect: () => editor.isDestroyed || editor.state.doc !== doc
            ? root.getBoundingClientRect() : posToDOMRect(editor.view, to, to)
        }
      })
    }
    function shortcut(event: globalThis.KeyboardEvent) {
      if (event.defaultPrevented || !isInlineShortcut(event) || editor.view.composing || !editor.isEditable) return
      event.preventDefault()
      event.stopPropagation()
      open()
    }
    function slash({ transaction }: { transaction: Transaction }) {
      if (isHistoryTransaction(transaction) || transaction.getMeta('paste') || transaction.getMeta('uiEvent')) return
      if (!editor.isFocused || !editor.isEditable || editor.view.composing || editor.isActive('code')) return
      const range = inlineSlashRange(editor.state)
      if (range && editor.commands.deleteRange(range)) open()
    }
    root.addEventListener('keydown', shortcut, true)
    root.addEventListener(openEvent, open)
    editor.on('update', slash)
    return () => {
      root.removeEventListener('keydown', shortcut, true)
      root.removeEventListener(openEvent, open)
      editor.off('update', slash)
    }
  }, [editor, enabled])

  if (!enabled || !session) return null
  function apply(text: string, below: boolean) {
    if (!session || editor.isDestroyed || !editor.isEditable) throw new Error()
    const tr = inlineEditTransaction(editor.state, session, text, below)
    if (!tr) throw new Error()
    editor.view.dispatch(tr)
  }
  return <InlineAiPopover key={session.id} {...connection} anchor={session.anchor} docTitle={docTitle}
    selectionText={session.selectionText} surroundingContext={session.surroundingContext}
    onReplace={text => apply(text, false)} onInsertBelow={text => apply(text, true)}
    onClose={() => {
      setSession(null)
      if (!editor.isDestroyed) editor.view.focus()
    }} />
}

/** Palette contribution for the shell's Command.Group. */
export function InlineAiCommands({ editor, enabled, onDismiss }: {
  editor?: Editor | null; enabled: boolean; onDismiss: () => void
}) {
  if (!enabled || !editor?.isEditable) return null
  return <Command.Item value="AI 内联写作助手" keywords={['/ai', '润色', '续写', '翻译', '常用指令', '转交 Agent']} onSelect={() => {
    onDismiss()
    requestAnimationFrame(() => {
      if (!editor.isDestroyed) editor.view.dom.dispatchEvent(new CustomEvent(openEvent))
    })
  }}><Feather size={16} /><span className="grow">内联写作助手</span><kbd>⌘J</kbd></Command.Item>
}
