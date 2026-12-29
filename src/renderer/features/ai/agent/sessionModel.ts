import type {
  AgentExecutionResult, AgentMessage, AgentRunStatus, AgentSessionDetail, AgentSessionSummary, AgentStreamEvent
} from '../../../../shared/contracts/agent'
import { uuidv7 } from '../../../../shared/ids'
import type { VaultMutation } from './types'

export function summaryOf({ messages: _messages, ...summary }: AgentSessionDetail): AgentSessionSummary {
  return summary
}

export function upsert(sessions: AgentSessionSummary[], summary: AgentSessionSummary) {
  return [summary, ...sessions.filter(item => item.id !== summary.id)].sort((a, b) => b.updatedAt - a.updatedAt)
}

export function touched(result: AgentExecutionResult): VaultMutation {
  return { docIds: result.touchedDocIds, databaseIds: result.touchedDatabaseIds, canvasIds: result.touchedCanvasIds }
}

/** Reconcile the persisted session interrupt with its final assistant turn.
 * The text can be complete while its actions are still awaiting approval. */
export function hydrateSession(session: AgentSessionDetail): AgentSessionDetail {
  const last = session.messages.at(-1)
  if (session.status === 'running' && last?.role !== 'assistant') {
    const placeholder: AgentMessage = {
      id: uuidv7(), sessionId: session.id, role: 'assistant', status: 'streaming', content: '',
      createdAt: session.updatedAt, updatedAt: session.updatedAt
    }
    return { ...session, messages: [...session.messages, placeholder] }
  }
  if (last?.role !== 'assistant') return session
  const pending = session.hasPendingInterrupt || session.status === 'awaiting_plan' || session.status === 'awaiting_approval'
  if (last.writeProposal && (last.status === 'awaiting_approval' || (pending && session.status !== 'awaiting_plan'))) {
    return replaceLast(session, { ...last, status: 'awaiting_approval' }, 'awaiting_approval')
  }
  if (last.planProposal && (last.status === 'awaiting_plan' || pending)) {
    return replaceLast(session, { ...last, status: 'awaiting_plan' }, 'awaiting_plan')
  }
  return session
}

export function pendingMessage(session: AgentSessionDetail | null) {
  if (!session) return
  const message = session.messages.at(-1)
  if (message?.role !== 'assistant') return
  if (message.status === 'awaiting_plan' && message.planProposal) return message
  if (message.status === 'awaiting_approval' && message.writeProposal) return message
}

export function replaceLast(session: AgentSessionDetail, message: AgentMessage, status: AgentRunStatus): AgentSessionDetail {
  return {
    ...session, messages: [...session.messages.slice(0, -1), message],
    hasPendingInterrupt: status === 'awaiting_plan' || status === 'awaiting_approval',
    status, updatedAt: message.updatedAt, messageCount: session.messages.length
  }
}

function statusFor(message: AgentMessage): AgentRunStatus {
  if (message.status === 'done') return 'completed'
  if (message.status === 'streaming') return 'running'
  return message.status
}

/** A run has one assistant turn. Replace step snapshots by ID and charge only usage deltas. */
export function applyEvent(session: AgentSessionDetail, event: AgentStreamEvent): AgentSessionDetail {
  const last = session.messages.at(-1)
  if (last?.role !== 'assistant') return session
  let message: AgentMessage = { ...last, updatedAt: Date.now() }
  switch (event.type) {
    case 'step': {
      const steps = [...last.steps ?? []]
      const index = steps.findIndex(step => step.id === event.step.id)
      if (index === -1) steps.push(event.step)
      else steps[index] = { ...steps[index]!, ...event.step }
      message.steps = steps
      break
    }
    case 'reasoning_delta': message.reasoning = (message.reasoning ?? '') + event.delta; break
    case 'delta': message.content += event.delta; break
    case 'citations': message.citations = event.citations; break
    case 'usage': message.usage = event.usage; break
    case 'plan_interrupt':
      message.status = 'awaiting_plan'
      message.planProposal = event.proposal
      break
    case 'approval_interrupt':
      message.status = 'awaiting_approval'
      message.writeProposal = event.proposal
      break
    case 'execution_result': message.executionResult = event.result; break
    case 'done':
      // The persisted reply is authoritative, but a provider may only include
      // tool results, usage or sources in the preceding incremental events.
      message = { ...message, ...event.message,
        reasoning: event.message.reasoning ?? last.reasoning,
        executionResult: event.message.executionResult ?? last.executionResult,
        writeProposal: event.message.writeProposal ?? last.writeProposal,
        usage: event.message.usage ?? last.usage }
      break
    case 'aborted': message.status = 'aborted'; break
    case 'error': message.status = 'error'; message.error = event.message; break
    case 'status':
      if (event.status === 'aborted' || event.status === 'error') message.status = event.status
      else if (event.status === 'completed' && last.status === 'streaming') message.status = 'done'
      else return session // Wait for the payload before exposing an interrupt.
  }
  const next = replaceLast(session, message, statusFor(message))
  next.totalTokens += (message.usage?.totalTokens ?? 0) - (last.usage?.totalTokens ?? 0)
  return next
}
