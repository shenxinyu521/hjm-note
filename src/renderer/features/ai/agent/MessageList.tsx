import { memo, useLayoutEffect, useRef, useState } from 'react'
import { ArrowDown, ArrowUpRight, BookOpenText, Brain, CalendarDays, ChevronRight, FolderInput, Orbit } from 'lucide-react'
import { agentImageAttachmentSchema, type AgentMessage, type AgentSessionDetail, type AgentSkill } from '../../../../shared/contracts/agent'
import type { VaultCitation } from '../../../../shared/contracts/ai'
import type { AgentSessions } from './AgentSessions'
import { ContextChip } from './AgentComposer'
import { AgentMarkdown, answerMarkdown, ReplyFooter } from './AgentMarkdown'
import { contextKey } from './composerModel'
import { PlanApprovalCard } from './PlanApprovalCard'
import { pendingMessage } from './sessionModel'
import { ToolStepsTrail } from './ToolStepsTrail'
import type { AgentWorkbenchDrawerProps } from './types'
import { Button, IconButton } from './ui'
import { ExecutionResultBar, WriteApprovalCard } from './WriteApprovalCard'

interface ListProps extends Pick<AgentWorkbenchDrawerProps, 'candidates' | 'onOpenCitation' | 'onOpenEntity'> {
  session: AgentSessionDetail | null
  controller: AgentSessions
  skills: AgentSkill[]
  disabled: boolean
  onSkill: (skill: AgentSkill) => void
  onSave: (title: string, markdown: string) => Promise<boolean>
}

const noCitations: VaultCitation[] = []
const suggestions = [
  ['builtin-weekly-report', '汇总近 7 天的工作进展', CalendarDays],
  ['builtin-cleanup-inbox', '整理收集箱，提取待办', FolderInput],
  ['builtin-cross-compare', '对比多篇笔记，追溯原文', BookOpenText]
] as const

const UserTurn = memo(function UserTurn({ message }: { message: AgentMessage }) {
  return <article className="ag-user" aria-label="我的指令">
    {!!message.contexts?.length && <div className="ag-row ag-wrap">
      {message.contexts.map(ref => <ContextChip key={contextKey(ref)} context={ref} />)}
    </div>}
    {!!message.images?.length && <div className="ag-images ag-row">
      {message.images.map(image => agentImageAttachmentSchema.safeParse(image).success &&
        <img key={image.id} loading="lazy" alt={image.name} src={image.dataUrl} />)}
    </div>}
    <p>{message.content}</p>
  </article>
})

function ThinkingBlock({ reasoning, thinking }: { reasoning: string; thinking: boolean }) {
  const [manual, setManual] = useState<boolean | null>(null)
  const open = manual ?? thinking
  const chars = reasoning.trim().length
  return <div className="ag-thinking" data-streaming={thinking}>
    <Button className="ag-thinking-trigger" aria-expanded={open} onClick={() => setManual(!open)}>
      <Brain size={13} />
      <span>{thinking ? '正在深度思考…' : `已思考 · ${chars} 字`}</span>
      <ChevronRight size={13} className="ag-end" />
    </Button>
    {open && <div className="ag-thinking-body">{reasoning}</div>}
  </div>
}

function AssistantTurn({ message, current, question, controller, candidates, onSave, onOpenCitation, onOpenEntity,
  disabled }: Pick<ListProps, 'controller' | 'candidates' | 'onSave' | 'onOpenCitation' | 'onOpenEntity' | 'disabled'> & {
    message: AgentMessage; current: boolean; question?: string
  }) {
  const running = message.status === 'streaming'
  const thinking = running && Boolean(message.reasoning) && !message.content
  const result = message.executionResult
  const citations = message.citations ?? noCitations
  const title = (question || message.content).trim().replace(/^#+\s*/u, '').split('\n')[0]?.slice(0, 64) || 'Agent 回复'
  return <article className="ag-assistant" aria-label="Agent 回复">
    <div className="ag-turn-label ag-row">
      <Orbit size={14} />HJM·Agent{message.mode === 'plan' && <span className="ag-tag">Plan</span>}
      {running && <span className="ag-live" role="status">{thinking ? '深度思考中' : '正在处理'}</span>}
    </div>
    {!!message.reasoning && <ThinkingBlock reasoning={message.reasoning} thinking={thinking} />}
    {!!message.steps?.length && <ToolStepsTrail steps={message.steps} running={running} />}
    {(message.content || citations.length > 0) && <AgentMarkdown text={message.content} citations={citations}
      documents={candidates.documents} onOpenCitation={onOpenCitation} streaming={running} />}
    {current && message.planProposal && message.status === 'awaiting_plan' &&
      <PlanApprovalCard key={message.planProposal.interruptId} proposal={message.planProposal}
        onDecision={controller.resume} disabled={disabled} />}
    {current && message.writeProposal && message.status === 'awaiting_approval' &&
      <WriteApprovalCard key={message.writeProposal.interruptId} proposal={message.writeProposal}
        onDecision={controller.resume} disabled={disabled} />}
    {result && <ExecutionResultBar key={result.executionId} result={result} proposal={message.writeProposal} candidates={candidates}
      onOpenCitation={onOpenCitation}
      onOpenEntity={onOpenEntity} onRollback={controller.rollback} reverted={controller.isReverted(result.executionId)} />}
    {message.status === 'error' && <p role="alert" className="ag-error">{message.error || '运行失败，请重试。'}</p>}
    {message.status === 'aborted' && <p className="ag-meta">已停止生成</p>}
    {message.status === 'done' && <ReplyFooter text={message.content} usage={message.usage}
      onSave={() => onSave(title, answerMarkdown(message.content, citations))} />}
  </article>
}

export function MessageList({ session, skills, onSkill, ...props }: ListProps) {
  const scroller = useRef<HTMLDivElement>(null)
  const follow = useRef(true)
  const [showLatest, setShowLatest] = useState(false)
  const messages = session?.messages ?? []
  const last = messages.at(-1)
  const pending = pendingMessage(session)
  useLayoutEffect(() => {
    const element = scroller.current
    if (!element) return
    if (follow.current) {
      const card = pending && element.querySelector<HTMLElement>('.ag-card')
      if (card && card.offsetHeight > element.clientHeight) element.scrollTop = card.offsetTop - 12
      else element.scrollTop = element.scrollHeight
    }
    const overflow = element.scrollHeight - element.clientHeight
    const nearBottom = overflow - element.scrollTop < 52
    if (overflow <= 64 || nearBottom) {
      follow.current = true
      setShowLatest(false)
    }
  }, [last, pending])
  return <div className="ag-conversation">
    <div className="ag-scroll" role="region" aria-label="对话记录" tabIndex={0} ref={scroller}
      onScroll={event => {
        const { scrollTop, clientHeight, scrollHeight } = event.currentTarget
        const overflow = scrollHeight - clientHeight
        follow.current = overflow - scrollTop < 52
        setShowLatest(overflow > 64 && !follow.current)
      }}>
      {!messages.length && <section className="ag-welcome">
        <h3>想从哪里开始？</h3>
        <p>挂载笔记，或选一个技能开始。</p>
        {suggestions.map(([id, label, Icon]) => {
          const skill = skills.find(item => item.id === id)
          return skill && <Button key={id} disabled={props.disabled} onClick={() => onSkill(skill)}>
            <Icon size={16} /><span className="ag-grow">{label}</span><ArrowUpRight size={13} />
          </Button>
        })}
      </section>}
      {messages.map((message, i) => message.role === 'user' ? <UserTurn key={message.id} message={message} />
        : <AssistantTurn key={message.id} message={message} current={pending === message}
          question={messages[i - 1]?.content} {...props} />)}
    </div>
    {showLatest && <IconButton label="跳到最新消息" className="ag-latest" onClick={() => {
      if (scroller.current) scroller.current.scrollTop = scroller.current.scrollHeight
    }}><ArrowDown size={15} /></IconButton>}
  </div>
}
