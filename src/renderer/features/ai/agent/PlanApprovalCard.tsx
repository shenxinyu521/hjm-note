import { useRef, useState } from 'react'
import { Check, ListOrdered, MessageSquareText } from 'lucide-react'
import { motion } from 'motion/react'
import type { AgentPlanProposal } from '../../../../shared/contracts/agent'
import { errorText } from './AgentSessions'
import type { Review } from './types'
import { Button, composing, Reveal, useAgentMotion } from './ui'

export function ReviewActions({ interruptId, disabled, selected, onDecision }: {
  interruptId: string
  disabled?: boolean
  selected?: string[]
  onDecision: Review
}) {
  const [editing, setEditing] = useState(false)
  const [feedback, setFeedback] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const locked = useRef(false)
  const review = useRef<HTMLDivElement>(null)
  const label = selected ? '拒绝并补充意见' : '提出修改意见'
  async function decide(approve: boolean) {
    if (disabled || locked.current || (approve && selected?.length === 0)) return
    locked.current = true
    setError('')
    setBusy(true)
    try {
      await onDecision(approve ? { interruptId, decision: 'approve', ...(selected && { approvedActionIds: selected }) }
        : { interruptId, decision: 'reject', ...(feedback.trim() && { feedback: feedback.trim() }) })
    } catch (reason) { setError(errorText(reason)) }
    finally { locked.current = false; setBusy(false) }
  }

  return <div ref={review} className="ag-review">
    {!editing && <div className="ag-row ag-wrap">
      <Button className="ag-secondary" disabled={disabled || busy} onClick={() => setEditing(true)}>
        <MessageSquareText size={14} />{label}
      </Button>
      <Button className="ag-primary ag-end" disabled={disabled || busy || selected?.length === 0}
        onClick={() => void decide(true)}><Check size={14} />
        {selected ? '批准已选（' + selected.length + ' 项）' : '按计划执行'}
      </Button>
    </div>}
    <Reveal open={editing} onOpened={() => review.current?.scrollIntoView({ block: 'nearest' })}>
      <textarea autoFocus rows={3} maxLength={4000} disabled={busy} aria-label={label}
        placeholder={selected ? '说明需要调整的地方（可选）' : '希望如何调整计划？'} value={feedback}
        onChange={event => setFeedback(event.target.value)}
        onKeyDown={event => {
          if (composing(event.nativeEvent)) return
          if (event.key === 'Escape') { event.stopPropagation(); setEditing(false) }
          if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') {
            event.preventDefault()
            void decide(false)
          }
        }} />
      <div className="ag-row ag-right">
        <Button disabled={busy} onClick={() => setEditing(false)}>取消</Button>
        <Button className="ag-primary" disabled={disabled || busy} onClick={() => void decide(false)}>
          {selected ? '确认拒绝' : '提交修改意见'}
        </Button>
      </div>
    </Reveal>
    {error && <p className="ag-error" role="alert">{error}</p>}
  </div>
}

export function PlanApprovalCard({ proposal, onDecision, disabled }: {
  proposal: AgentPlanProposal; onDecision: Review; disabled?: boolean
}) {
  const { entrance, visible, snappy } = useAgentMotion()
  return <motion.section className="ag-card" aria-label="计划审批" initial={entrance} animate={visible} transition={snappy}>
    <div className="ag-card-head">
      <div className="ag-eyebrow"><ListOrdered size={15} />执行计划 <span>· {proposal.steps.length} 步</span></div>
      <h3>{proposal.summary}</h3>
    </div>
    <ol className="ag-plan">
      {proposal.steps.map((step, index) => <li key={step.id}>
        <span className="ag-number">{index + 1}</span>
        <div className="ag-grow">
          <strong>{step.title}</strong>
          {step.toolHint && <span className="ag-tag">{step.toolHint}</span>}
          <p>{step.detail}</p>
        </div>
      </li>)}
    </ol>
    <ReviewActions key={proposal.interruptId} interruptId={proposal.interruptId}
      disabled={disabled} onDecision={onDecision} />
  </motion.section>
}
