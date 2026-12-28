import { memo, useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react'
import * as Dialog from '@radix-ui/react-dialog'
import { Command } from 'cmdk'
import {
  ArrowUp, ArrowUpRight, BookOpenText, CalendarDays, FilePlus2, ListChecks, MessageCircle,
  RotateCcw, Square, Trash2, X
} from 'lucide-react'
import { AnimatePresence, LayoutGroup, MotionConfig, motion, useReducedMotion } from 'motion/react'
import type {
  AiApi, AiAskVaultRequest, AiReviewPeriod, AiStreamEvent, AiVaultScope, VaultCitation
} from '../../../../shared/contracts/ai'
import { uuidv7 } from '../../../../shared/ids'
import { displayTitle, localDateKey } from '../../../../shared/text'
import { SPRING_PANEL, SPRING_SNAPPY } from '../../../motion'
import {
  AssistantButton, CitationRenderer, SaveAction, citationMarkdown, type OpenCitation, type SaveDocument, type VaultAnswer
} from './CitationRenderer'
import { DailyReviewPanel, Segments, type DailyReviewPanelProps } from './DailyReviewPanel'
import { SmartOrganizeCard, type SmartOrganizeCardProps } from './SmartOrganizeCard'

const tabs = [
  { id: 'ask', label: '知识库问答', icon: MessageCircle },
  { id: 'organize', label: '智能整理', icon: ListChecks },
  { id: 'review', label: '周期复盘', icon: CalendarDays }
] as const
export type VaultAssistantTab = typeof tabs[number]['id']
type AssistantApi = Pick<AiApi, 'askVaultStream' | 'reviewStream' | 'organizeDocument' | 'abortStream'>

export interface VaultAssistantDrawerProps extends Omit<SmartOrganizeCardProps, 'onOrganizeDocument'> {
  /** Pass the active vault ID when the drawer persists across vault switches. */
  vaultId?: string
  open: boolean
  onOpenChange: (open: boolean) => void
  initialTab?: VaultAssistantTab
  currentFolder: { id: string; title: string } | null
  api: AssistantApi
  onStreamEvent: (listener: (event: AiStreamEvent) => void) => () => void
  onOpenCitation: OpenCitation
  onSaveAsDocument: SaveDocument
  onAppendToDaily: DailyReviewPanelProps['onAppendToDaily']
}

/** Render in the host's cmdk list. All three commands use the same drawer. */
export function VaultAssistantCommands({ onOpen, onDismiss }: {
  onOpen: (tab: VaultAssistantTab) => void; onDismiss: () => void
}) {
  return <Command.Group heading="知识库副驾驶">
    {tabs.map(({ id, label, icon: Icon }) => <Command.Item key={id} value={label}
      keywords={['AI', '副驾驶', id, id === 'review' ? '今日日记 周报' : id === 'organize' ? '标签 双链 待办' : '溯源 提问']}
      onSelect={() => { onDismiss(); onOpen(id) }}>
      <Icon size={16} /><span className="grow">{label}</span>{id === 'ask' && <kbd>⌘⇧A</kbd>}
    </Command.Item>)}
  </Command.Group>
}

interface Turn extends VaultAnswer {
  question: string
  scopeKey: string
}

type Acknowledgement = { requestId: string; citations: VaultCitation[] }
type Stop = () => boolean

// Install the listener before invoking IPC. A local provider can finish before
// the acknowledgement resolves. Every terminal path releases the listener once.
export function connectVaultStream(
  { api, onStreamEvent }: { api: Pick<AiApi, 'abortStream'>; onStreamEvent: VaultAssistantDrawerProps['onStreamEvent'] },
  requestId: string, invoke: () => Promise<Acknowledgement>, publish: (answer: VaultAnswer) => void
): Stop {
  let answer: VaultAnswer = { requestId, citations: [], text: '', status: 'streaming' }
  let unsubscribe = () => {}
  let receivedSources = false
  function update(change: Partial<VaultAnswer>) {
    if (answer.status !== 'streaming') return
    answer = { ...answer, ...change }
    if (answer.status !== 'streaming') unsubscribe()
    publish(answer)
  }
  function fail(cause: unknown) {
    update({ status: 'error', error: cause instanceof Error ? cause.message : '生成失败，请稍后重试' })
  }
  publish(answer)
  try {
    unsubscribe = onStreamEvent(event => {
      if (event.requestId !== requestId) return
      switch (event.type) {
        case 'citations': receivedSources = true; update({ citations: event.citations }); break
        case 'delta': update({ text: answer.text + event.delta }); break
        case 'done':
          if (event.fullText.trim()) update({ status: 'done', text: event.fullText })
          else fail(new Error('没有收到回答，请重试'))
          break
        case 'aborted': update({ status: 'aborted' }); break
        case 'error': fail(new Error(event.message)); break
      }
    })
    void invoke().then(ack => {
      if (ack.requestId !== requestId) fail(new Error('未能匹配当前请求，请重试'))
      else if (!receivedSources) update({ citations: ack.citations })
    }, fail)
  } catch (cause) {
    fail(cause)
  }
  return () => {
    if (answer.status !== 'streaming') return false
    update({ status: 'aborted' })
    void api.abortStream(requestId).catch(() => {})
    return true
  }
}

const Exchange = memo(function Exchange({ turn, onOpenCitation, onSaveAsDocument, retry, busy }: {
  turn: Turn; onOpenCitation: OpenCitation; onSaveAsDocument: SaveDocument
  retry: (question: string) => void; busy: boolean
}) {
  const reduced = useReducedMotion()
  return <motion.article className="va-turn" initial={reduced ? false : { opacity: 0, y: 4 }}
    animate={{ opacity: 1, y: 0 }} transition={SPRING_SNAPPY}>
    <h3>{turn.question}</h3>
    <CitationRenderer text={turn.text} citations={turn.citations} streaming={turn.status === 'streaming'}
      onOpenCitation={onOpenCitation} />
    {turn.status === 'done' && <SaveAction label="存为新文档" success="已存为新文档" icon={FilePlus2}
      save={() => onSaveAsDocument(Array.from(turn.question.replace(/\s+/gu, ' ')).slice(0, 64).join(''),
        citationMarkdown(turn.text, turn.citations))} />}
    {(turn.status === 'aborted' || turn.status === 'error') && <div className="va-row va-feedback">
      {turn.error ? <p className="va-error" role="alert">{turn.error}</p> : <p role="status">已停止生成</p>}
      <AssistantButton className="va-link-button" disabled={busy} onClick={() => retry(turn.question)}>
        <RotateCcw size={12} />重试
      </AssistantButton>
    </div>}
  </motion.article>
})

interface ConversationProps {
  visible: boolean
  turns: Turn[]
  scope: AiVaultScope
  target?: string
  available: boolean
  send: (question: string) => void
  stop: () => void
  onOpenCitation: OpenCitation
  onSaveAsDocument: SaveDocument
}

function Conversation({ visible, turns, scope, target, available, send, stop, onOpenCitation, onSaveAsDocument }: ConversationProps) {
  const [draft, setDraft] = useState('')
  const input = useRef<HTMLTextAreaElement>(null)
  const log = useRef<HTMLDivElement>(null)
  const follow = useRef(true)
  const previousTop = useRef(0)
  const last = turns.at(-1)
  const busy = last?.status === 'streaming'
  const questions = scope === 'document'
    ? ['这篇文档的核心结论是什么？', '有哪些行动项还没完成？', '哪些问题需要进一步确认？']
    : [target ? `关于「${Array.from(target).slice(0, 40).join('')}」，有哪些相关记录？` : '上周做过哪些项目决策？',
      '有哪些会议待办还没完成？', '读书笔记里反复出现了哪些主题？']
  useLayoutEffect(() => {
    const element = log.current
    if (!element || !visible || !last) return
    const turn = element.lastElementChild
    const prose = turn?.querySelector('.va-prose')
    if (!turn || !prose) return
    // Follow the answer, not the source cards below it. Preserve the question
    // at the top when the whole response fits inside a short window.
    const align = () => {
      if (!follow.current) return
      const bounds = element.getBoundingClientRect()
      const top = turn.getBoundingClientRect().top - bounds.top - 16
      const bottom = prose.getBoundingClientRect().bottom - bounds.bottom + Math.min(40, bounds.height / 10)
      element.scrollTop += Math.max(top, bottom)
      previousTop.current = element.scrollTop
    }
    align()
    const observer = new ResizeObserver(align)
    observer.observe(element)
    observer.observe(prose)
    return () => observer.disconnect()
  }, [last?.requestId, visible])
  function submit(question: string) {
    if (busy || !available || !question.trim()) return
    follow.current = true
    setDraft('')
    send(question.trim())
    input.current?.focus()
  }
  function keyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.key !== 'Enter' || event.shiftKey || event.nativeEvent.isComposing || event.keyCode === 229) return
    event.preventDefault()
    submit(draft)
  }
  return <>
    <span className="sr-only" role="status">{last?.status === 'done' && '回答已生成，按 Shift 加 Tab 查看来源和保存操作。'}</span>
    <div ref={log} role="log" aria-live="off" aria-label="问答记录" className="va-scroll va-log"
      onScroll={event => {
        const { scrollHeight, scrollTop, clientHeight } = event.currentTarget
        if (scrollTop < previousTop.current) follow.current = false
        if (scrollHeight - clientHeight - scrollTop < 48) follow.current = true
        previousTop.current = scrollTop
      }}>
      {!turns.length && <div className="va-welcome">
        <BookOpenText size={24} strokeWidth={1.5} />
        <h3>{available ? '想从笔记里找什么？' : '当前范围不可用'}</h3>
        <p>{available ? '回答中的双链可以直接打开原文段落。' : '请切换检索范围，或在工作区打开相应内容。'}</p>
        {available && <div className="va-questions">
          {questions.map(question => <AssistantButton key={question} onClick={() => submit(question)}>
            <span>{question}</span><ArrowUpRight size={14} />
          </AssistantButton>)}
        </div>}
      </div>}
      {turns.map(turn => <Exchange key={turn.requestId} turn={turn} retry={submit} busy={busy}
        onOpenCitation={onOpenCitation} onSaveAsDocument={onSaveAsDocument} />)}
    </div>
    <form className="va-composer" onSubmit={event => { event.preventDefault(); submit(draft) }}>
      <textarea ref={input} aria-label="向知识库提问" data-va-input rows={2} maxLength={4000}
        placeholder={turns.length ? '继续追问…' : '输入问题…'} value={draft} disabled={!available}
        onChange={event => setDraft(event.target.value)} onKeyDown={keyDown} />
      <div className="va-row">
        <span className="va-muted">{busy ? 'Esc 停止生成' : draft.length > 3600 ? draft.length + ' / 4000' : '↵ 发送 · ⇧↵ 换行'}</span>
        {busy ? <AssistantButton key="stop" className="va-send" aria-label="停止生成" title="停止生成 (Esc)"
          onClick={stop}><Square size={13} fill="currentColor" /></AssistantButton>
          : <AssistantButton key="send" type="submit" className="va-send" aria-label="发送问题" title="发送问题"
            disabled={!available || !draft.trim()}><ArrowUp size={17} /></AssistantButton>}
      </div>
    </form>
  </>
}

export function VaultAssistantDrawer(props: VaultAssistantDrawerProps) {
  return <DrawerSession key={props.vaultId} {...props} />
}

function DrawerSession(props: VaultAssistantDrawerProps) {
  const { open, onOpenChange, initialTab = 'ask', api, currentDocument, currentFolder,
    onOpenCitation, onSaveAsDocument } = props
  const [tab, setTab] = useState<VaultAssistantTab>(initialTab)
  const [scope, setScope] = useState<AiVaultScope>('vault')
  const [turns, setTurns] = useState<Turn[]>([])
  const [period, setPeriod] = useState<AiReviewPeriod>('today')
  const [reviews, setReviews] = useState<Partial<Record<AiReviewPeriod, DailyReviewPanelProps['review']>>>({})
  const askStop = useRef<Stop>(null)
  const reviewStop = useRef<Stop>(null)
  const panel = useRef<HTMLDivElement>(null)
  const restore = useRef<HTMLElement | null>(null)
  const id = useId()
  const reduced = useReducedMotion()
  const transition = reduced ? { duration: 0 } : SPRING_PANEL
  const target = scope === 'folder' ? currentFolder : scope === 'document' ? currentDocument : null
  const scopeKey = scope + '/' + (target?.id ?? '')
  const conversation = turns.filter(turn => turn.scopeKey === scopeKey)
  const busy = conversation.at(-1)?.status === 'streaming'
  const review = reviews[period]

  useLayoutEffect(() => {
    if (open) setTab(initialTab)
  }, [open, initialTab])
  useEffect(() => {
    function toggle(event: globalThis.KeyboardEvent) {
      if (!(event.metaKey || event.ctrlKey) || !event.shiftKey || event.altKey || event.code !== 'KeyA' ||
        event.repeat || event.isComposing || event.defaultPrevented) return
      event.preventDefault()
      onOpenChange(!open)
    }
    window.addEventListener('keydown', toggle)
    return () => window.removeEventListener('keydown', toggle)
  }, [open, onOpenChange])
  useEffect(() => () => { askStop.current?.() }, [scopeKey])
  useEffect(() => {
    if (!open) return
    return () => {
      askStop.current?.()
      reviewStop.current?.()
    }
  }, [open])

  function ask(question: string) {
    if (busy || (scope !== 'vault' && !target)) return
    const requestId = uuidv7()
    // A narrower scope never inherits a previous vault-wide conversation.
    const history: AiAskVaultRequest['history'] = conversation.filter(turn => turn.status === 'done')
      .slice(-10).flatMap(turn => [
        { role: 'user' as const, content: turn.question },
        { role: 'assistant' as const, content: turn.text.slice(0, 16_000) }
      ])
    const request = { requestId, question, history, scope, scopeId: target?.id }
    askStop.current = connectVaultStream(props, requestId, () => api.askVaultStream(request), answer => {
      const turn = { ...answer, question, scopeKey }
      setTurns(previous => previous.at(-1)?.requestId === requestId
        ? [...previous.slice(0, -1), turn] : [...previous, turn])
    })
  }
  function generateReview() {
    if (review?.status === 'streaming') return
    const requestId = uuidv7()
    const dailyKey = localDateKey()
    reviewStop.current = connectVaultStream(props, requestId,
      () => api.reviewStream({ requestId, period, dailyKey }),
      answer => setReviews(previous => ({ ...previous, [period]: { ...answer, dailyKey } })))
  }
  function navigate(event: KeyboardEvent<HTMLDivElement>) {
    const index = tabs.findIndex(item => item.id === tab)
    const next = event.key === 'ArrowRight' ? (index + 1) % tabs.length
      : event.key === 'ArrowLeft' ? (index + tabs.length - 1) % tabs.length
        : event.key === 'Home' ? 0 : event.key === 'End' ? tabs.length - 1 : -1
    if (next < 0) return
    event.preventDefault()
    setTab(tabs[next]!.id)
    event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="tab"]')[next]?.focus()
  }
  function section(name: VaultAssistantTab) {
    return { role: 'tabpanel', id: id + '-panel-' + name, 'aria-labelledby': id + '-tab-' + name, hidden: tab !== name }
  }

  return <MotionConfig reducedMotion="user" transition={reduced ? { duration: 0 } : SPRING_SNAPPY}>
    <AnimatePresence>
      {open && <Dialog.Root key={id} open modal={false} onOpenChange={onOpenChange}>
        <Dialog.Portal>
          <Dialog.Content asChild aria-describedby={undefined}
            onInteractOutside={event => event.preventDefault()}
            onOpenAutoFocus={event => {
              restore.current = document.activeElement instanceof HTMLElement ? document.activeElement : null
              event.preventDefault()
              const focus = initialTab === 'ask' ? '[data-va-input]:enabled' : '[aria-selected="true"]'
              panel.current?.querySelector<HTMLElement>(focus)?.focus()
            }}
            onCloseAutoFocus={event => {
              event.preventDefault()
              if (restore.current?.isConnected && document.activeElement === document.body) {
                restore.current.focus({ preventScroll: true })
              }
            }}
            onEscapeKeyDown={event => {
              if (event.isComposing || event.keyCode === 229) { event.preventDefault(); return }
              if ((tab === 'ask' && askStop.current?.()) || (tab === 'review' && reviewStop.current?.())) event.preventDefault()
            }}>
            <motion.div ref={panel} className="va-drawer" data-testid="vault-assistant-drawer"
              initial={reduced ? false : { opacity: 0, x: 48 }} animate={{ opacity: 1, x: 0 }}
              exit={{ opacity: 0, x: reduced ? 0 : 48 }} transition={transition}>
              <LayoutGroup id={id}>
                <header className="va-header">
                  <BookOpenText size={18} />
                  <Dialog.Title>知识库副驾驶</Dialog.Title>
                  <kbd>⌘⇧A</kbd>
                  {tab === 'ask' && !!conversation.length && <AssistantButton className="va-icon" title="清空会话"
                    aria-label="清空会话" onClick={() => {
                      askStop.current?.()
                      setTurns(previous => previous.filter(turn => turn.scopeKey !== scopeKey))
                      panel.current?.querySelector<HTMLTextAreaElement>('[data-va-input]')?.focus()
                    }}><Trash2 size={15} /></AssistantButton>}
                  <AssistantButton className="va-icon" title="关闭 (Esc)" aria-label="关闭知识库副驾驶"
                    onClick={() => onOpenChange(false)}><X size={16} /></AssistantButton>
                </header>
                <div className="va-tabs" role="tablist" aria-label="副驾驶视图" onKeyDown={navigate}>
                  {tabs.map(({ id: key, label, icon: Icon }) => <AssistantButton key={key} role="tab"
                    id={id + '-tab-' + key} aria-controls={id + '-panel-' + key} aria-selected={tab === key}
                    tabIndex={tab === key ? 0 : -1} onClick={() => setTab(key)}>
                    <Icon size={14} />{label}
                    {tab === key && <motion.span className="va-indicator" layoutId={reduced ? undefined : 'active-tab'} />}
                  </AssistantButton>)}
                </div>
                <div {...section('ask')} className="va-chat">
                  <div className="va-scope">
                    <Segments label="检索范围" value={scope} onChange={setScope} disabled={busy} items={[
                      { id: 'vault', label: '全库' },
                      { id: 'folder', label: '当前目录', disabled: !currentFolder, hint: currentFolder?.title || '请先打开目录' },
                      { id: 'document', label: '当前文档', disabled: !currentDocument, hint: currentDocument?.title || '请先打开文档' }
                    ]} />
                    {target && <p className="va-muted va-clip" title={target.title}>
                      {scope === 'folder' ? '目录及子目录' : '仅检索'} · {displayTitle(target.title)}
                    </p>}
                  </div>
                  <Conversation key={scopeKey} visible={tab === 'ask'} turns={conversation} scope={scope}
                    target={target?.title || currentDocument?.title}
                    available={scope === 'vault' || !!target} send={ask} stop={() => askStop.current?.()}
                    onOpenCitation={onOpenCitation} onSaveAsDocument={onSaveAsDocument} />
                </div>
                <div {...section('organize')} className="va-scroll va-panel">
                  <SmartOrganizeCard currentDocument={currentDocument} onOrganizeDocument={input => api.organizeDocument(input)}
                    onApplyTags={props.onApplyTags} onInsertLinks={props.onInsertLinks} onAppendTasks={props.onAppendTasks} />
                </div>
                <div {...section('review')} className="va-scroll va-panel">
                  <DailyReviewPanel period={period} onPeriodChange={setPeriod} review={review}
                    onGenerate={generateReview} onStop={() => reviewStop.current?.()} onOpenCitation={onOpenCitation}
                    onSaveAsDocument={onSaveAsDocument} onAppendToDaily={props.onAppendToDaily} />
                </div>
              </LayoutGroup>
            </motion.div>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>}
    </AnimatePresence>
  </MotionConfig>
}
