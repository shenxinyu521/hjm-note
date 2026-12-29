import { agentSendInputSchema } from '../../../../shared/contracts/agent'
import type {
  AgentApi, AgentExecutionResult, AgentMessage, AgentMode, AgentSendInput,
  AgentSessionDetail, AgentSessionSummary, AgentStreamEvent
} from '../../../../shared/contracts/agent'
import type { AiCloudQuota } from '../../../../shared/contracts/ai'
import { uuidv7 } from '../../../../shared/ids'
import { applyEvent, hydrateSession, pendingMessage, replaceLast, summaryOf, touched, upsert } from './sessionModel'
import type { AgentDraft, AgentWorkbenchDrawerProps, ApprovalDecision } from './types'

interface View {
  sessions: AgentSessionSummary[]
  active: AgentSessionDetail | null
  loading: boolean
  error: string
  quota: AiCloudQuota | null
}

interface Run { session: AgentSessionDetail; runId?: string; stopping?: boolean }

export function errorText(error: unknown) {
  return error instanceof Error ? error.message : '操作失败，请重试。'
}

/** Scoped to a single mounted vault. Only in-flight sessions need to stay in
 * memory when the user switches conversations. The API owns persisted history. */
export class AgentSessions {
  private view: View = { sessions: [], active: null, loading: true, error: '', quota: null }
  private listeners = new Set<() => void>()
  private runs = new Map<string, Run>()
  private notified = new Set<string>()
  private reverted = new Set<string>()
  private reverting = new Set<string>()
  private navigation = 0

  constructor(public api: AgentApi, public onMutation?: AgentWorkbenchDrawerProps['onVaultMutated']) {}

  snapshot = () => this.view
  subscribe = (listener: () => void) => {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  private update(patch: Partial<View>) {
    this.view = { ...this.view, ...patch }
    this.listeners.forEach(listener => listener())
  }

  detach() {
    // Invalidate outstanding navigation so an old vault's create response
    // cannot trigger a send in the newly selected vault.
    this.navigation++
    this.runs.clear()
    this.onMutation = undefined
  }

  setQuota(quota: AiCloudQuota | null) { this.update({ quota }) }
  clearError = () => this.update({ error: '' })

  private publish(session: AgentSessionDetail, select = false) {
    const active = select || session.id === this.view.active?.id ? session : this.view.active
    this.update({ sessions: upsert(this.view.sessions, summaryOf(session)), active })
  }

  private async navigate(load: (ticket: number) => Promise<AgentSessionDetail | null>) {
    const ticket = ++this.navigation
    this.update({ loading: true, error: '' })
    try {
      const session = await load(ticket)
      if (ticket !== this.navigation) return
      if (session) {
        // A run rehydrated after mounting has no runId until the first event.
        if (session.status === 'running' && !this.runs.has(session.id)) this.runs.set(session.id, { session })
        this.publish(this.runs.get(session.id)?.session ?? session, true)
      } else this.update({ active: null })
      return session
    } catch (error) {
      if (ticket === this.navigation) this.update({ error: errorText(error) })
    } finally {
      if (ticket === this.navigation) this.update({ loading: false })
    }
  }

  private async detail(id: string) {
    const live = this.runs.get(id)
    if (live) return live.session
    const session = await this.api.getSession(id)
    if (!session) throw new Error('会话已不存在，请刷新会话列表。')
    return hydrateSession(session)
  }

  refresh = () => this.navigate(async ticket => {
    const sessions = await this.api.listSessions()
    if (ticket !== this.navigation) return null
    const list = sessions.map(item => {
      const live = this.runs.get(item.id)
      return live ? summaryOf(live.session) : item
    }).sort((a, b) => b.updatedAt - a.updatedAt)
    this.update({ sessions: list })
    const current = list.find(item => item.id === this.view.active?.id) ?? list[0]
    return current ? this.detail(current.id) : null
  })

  select = (id: string) => this.navigate(() => this.detail(id))
  create = (mode: AgentMode = 'agent') => this.navigate(() => this.api.createSession({ mode }))

  async rename(id: string, title: string) {
    const previous = this.view.sessions.find(item => item.id === id)
    if (!previous || previous.title === title) return
    const setTitle = (value: string) => {
      const run = this.runs.get(id)
      if (run) run.session = { ...run.session, title: value }
      const { active, sessions } = this.view
      this.update({ sessions: sessions.map(item => item.id === id ? { ...item, title: value } : item),
        active: active?.id === id ? { ...active, title: value } : active })
    }
    setTitle(title)
    try { setTitle((await this.api.renameSession(id, title)).title) }
    catch (error) { setTitle(previous.title); throw error }
  }

  async remove(id: string) {
    if (this.runs.get(id)?.session.status === 'running') throw new Error('请先停止正在执行的任务。')
    const previous = this.view.sessions.find(item => item.id === id)
    this.update({ sessions: this.view.sessions.filter(item => item.id !== id) })
    try { await this.api.deleteSession(id) }
    catch (error) {
      if (previous) this.update({ sessions: upsert(this.view.sessions, previous) })
      throw error
    }
    this.runs.delete(id)
    if (this.view.active?.id === id && this.listeners.size) {
      this.update({ active: null })
      const next = this.view.sessions[0]
      if (next) await this.select(next.id)
    }
  }

  private async start(session: AgentSessionDetail, runId: string, invoke: () => Promise<void>) {
    const before = this.view.active
    const run: Run = { session, runId }
    this.runs.set(session.id, run)
    // Keep the review form mounted until the IPC accepts the decision. A
    // rejected request must not silently re-select unchecked writes on retry.
    const reviewing = !!pendingMessage(before)
    if (!reviewing) this.publish(session, true)
    try {
      await invoke()
      if (reviewing && this.runs.get(session.id) === run) this.publish(run.session)
    } catch (error) {
      if (this.runs.get(session.id) !== run) return
      this.runs.delete(session.id)
      if (before) this.publish(before)
      throw error
    }
  }

  async send(draft: AgentDraft, activeDocId?: string, activeFolderId?: string) {
    if (this.view.loading) throw new Error('正在切换会话。')
    const session = this.view.active
    if (!session) throw new Error(this.view.error || '创建会话失败。')
    if (this.runs.get(session.id)?.session.status === 'running' || session.status === 'running' || pendingMessage(session)) throw new Error('请先完成当前任务。')
    const runId = uuidv7()
    const input: AgentSendInput = {
      ...draft,
      ...(draft.model ? { model: draft.model } : {}),
      ...(draft.reasoningEffort ? { reasoningEffort: draft.reasoningEffort } : {}),
      sessionId: session.id, runId, activeDocId, activeFolderId
    }
    if (!agentSendInputSchema.safeParse(input).success) throw new Error('请检查指令、上下文及图片是否有效。')
    const now = Date.now()
    const common = { sessionId: session.id, mode: draft.mode, createdAt: now, updatedAt: now }
    const user: AgentMessage = {
      ...common, id: uuidv7(), role: 'user', status: 'done', content: draft.prompt,
      contexts: draft.contexts, images: draft.images
    }
    const assistant: AgentMessage = {
      ...common, id: uuidv7(), role: 'assistant', status: 'streaming', content: '',
      ...(draft.model ? { model: draft.model } : {}),
      ...(draft.reasoningEffort ? { reasoningEffort: draft.reasoningEffort } : {})
    }
    const messages = [...session.messages, user, assistant]
    const next = { ...session, mode: draft.mode, messages }
    await this.start(replaceLast(next, assistant, 'running'), runId, async () => {
      const response = await this.api.sendMessage(input)
      const run = this.runs.get(session.id)
      if (run?.runId !== runId) return
      const current = run.session.messages.map(item => item.id === user.id ? { ...item, id: response.userMessageId }
        : item.id === assistant.id ? { ...item, id: response.assistantMessageId } : item)
      run.session = { ...run.session, messages: current }
      this.publish(run.session)
    })
  }

  resume = async (decision: ApprovalDecision) => {
    const session = this.view.active
    const message = pendingMessage(session)
    const proposal = message?.status === 'awaiting_plan' ? message.planProposal : message?.writeProposal
    if (!session || !message || this.runs.has(session.id) || decision.interruptId !== proposal?.interruptId || this.view.loading) {
      throw new Error('此审批已失效，请重新打开会话。')
    }
    const runId = uuidv7()
    const next = replaceLast(session, { ...message, status: 'streaming', updatedAt: Date.now(),
      planProposal: null, writeProposal: decision.decision === 'approve' ? message.writeProposal : null }, 'running')
    await this.start(next, runId, async () => {
      await this.api.resumeInterrupt({ ...decision, sessionId: session.id, runId })
    })
  }

  receive = (event: AgentStreamEvent) => {
    const run = this.runs.get(event.sessionId)
    if (!run || (run.runId && run.runId !== event.runId)) return
    // A terminal status can precede the persisted done/error payload. Ignore
    // stray deltas during that gap without preventing the next user turn.
    if (run.session.status !== 'running' &&
      event.type !== 'done' && event.type !== 'error' && event.type !== 'usage') return
    run.runId = event.runId
    if ((event.type === 'usage' || event.type === 'done') && event.quota) this.setQuota(event.quota)
    run.session = applyEvent(run.session, event)
    this.publish(run.session)
    if (event.type === 'done' || event.type === 'aborted' || event.type === 'error' ||
      event.type === 'plan_interrupt' || event.type === 'approval_interrupt') {
      this.runs.delete(event.sessionId)
    }
    const result = event.type === 'execution_result' ? event.result
      : event.type === 'done' ? event.message.executionResult : null
    if (result && result.appliedCount > 0 && !this.notified.has(result.executionId)) {
      this.notified.add(result.executionId)
      this.onMutation?.(touched(result))
    }
  }

  abort = async () => {
    const id = this.view.active?.id
    const run = id && this.runs.get(id)
    if (!run || run.stopping) return
    run.stopping = true
    try {
      await this.api.abortRun(id)
      if (this.runs.get(id) === run) this.receive({ sessionId: id, runId: run.runId ?? '', type: 'aborted' })
    } catch (error) {
      run.stopping = false
      if (this.runs.get(id) === run) this.update({ error: errorText(error) })
    }
  }

  isReverted = (id: string) => this.reverted.has(id)

  rollback = async (result: AgentExecutionResult) => {
    const { executionId, rollback } = result
    if (!rollback || rollback.rolledBack || this.isReverted(executionId) || this.reverting.has(executionId)) return
    this.reverting.add(executionId)
    try {
      const { restoredDocIds, removedIds } = await this.api.rollbackExecution(executionId)
      this.reverted.add(executionId)
      this.update({})
      const affected = touched(result)
      const removed = new Set(removedIds)
      this.onMutation?.({
        docIds: [...new Set([...restoredDocIds, ...affected.docIds, ...rollback.createdDocIds.filter(id => removed.has(id))])],
        databaseIds: [...new Set([...affected.databaseIds, ...rollback.createdDatabaseIds.filter(id => removed.has(id))])],
        canvasIds: [...new Set([...affected.canvasIds, ...rollback.createdCanvasIds.filter(id => removed.has(id))])]
      })
    } finally { this.reverting.delete(executionId) }
  }
}
