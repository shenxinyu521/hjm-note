import { Command, INTERRUPT, isInterrupted } from '@langchain/langgraph'
import { z } from 'zod'
import {
  agentResumeInputSchema, agentSendInputSchema,
  type AgentIpcContract, type AgentMessage, type AgentResumeInput, type AgentRunStatus, type AgentSendInput, type AgentStreamEvent,
  type CreateAgentSessionInput, type SaveAgentSkillInput
} from '../../../../../shared/contracts/agent'
import { defaultAgentAiPreferences, type AiTokenUsage, type McpServerConfig } from '../../../../../shared/contracts/ai'
import { uuidv7 } from '../../../../../shared/ids'
import type { AiRuntime } from '../../providers/aiRuntime'
import { AiStreamError, isVisionError, visionUnsupported } from '../../providers/sseParser'
import { abortable, safeAiError } from '../../providers/streamProviders'
import { McpManager } from '../mcp/mcpManager'
import { AgentSessionStore } from '../storage/sessionStore'
import {
  addUsage, createAgentGraph, type AgentGraphOptions, type AgentGraphState,
  type AgentInterrupt, type AgentProgress
} from './agentGraph'
import { turnMessages } from './context'
import { createAgentModel } from './modelFactory'
import type { AgentProposalExecutor, AgentToolBundle } from './types'

type ServiceContract = {
  [K in keyof AgentIpcContract as K extends `agent:${infer Method}` ? Method : never]:
    (...args: Parameters<AgentIpcContract[K]>) => ReturnType<AgentIpcContract[K]> | Promise<ReturnType<AgentIpcContract[K]>>
}

export interface AgentServiceOptions {
  vaultRoot: string
  ai: Pick<AiRuntime, 'getSettings' | 'resolveModelProvider'>
  /** Return an independent bundle per invocation to isolate concurrent conversations. */
  createToolBundle: () => AgentToolBundle
  executor: AgentProposalExecutor
  emit: (event: AgentStreamEvent) => void
  modelFactory?: AgentGraphOptions['modelFactory']
  mcp?: McpManager
}

type Turn = {
  sessionId: string
  runId: string
  user: AgentMessage
  assistant: AgentMessage
  controller: AbortController
  task?: Promise<void>
} & (
  | { input: AgentSendInput; skill?: string; resume?: never }
  | { input?: never; resume: AgentResumeInput }
)

const pauseIdentity = z.object({
  kind: z.enum(['plan', 'approval']), proposal: z.object({ interruptId: z.string() })
})

/** One service owns the open vault's sidecar and MCP clients. The caller owns AiRuntime. */
export class AgentService implements ServiceContract {
  private readonly store: AgentSessionStore
  private readonly mcp: McpManager
  private readonly active = new Map<string, Turn>()
  private readonly rollbacks = new Map<string, ReturnType<AgentProposalExecutor['rollback']>>()
  private closing?: Promise<void>

  constructor(private readonly options: AgentServiceOptions) {
    this.store = new AgentSessionStore(options.vaultRoot)
    this.store.recoverAbandonedRuns()
    this.mcp = options.mcp ?? new McpManager()
  }

  listSessions() { return this.store.listSessions() }
  getSession(sessionId: string) { return this.store.getSession(sessionId) }
  createSession(input?: CreateAgentSessionInput) { return this.store.createSession(input) }
  renameSession(sessionId: string, title: string) { return this.store.renameSession(sessionId, title) }

  async deleteSession(sessionId: string) {
    const turn = this.active.get(sessionId)
    if (turn) {
      turn.controller.abort()
      await turn.task
    }
    return this.store.deleteSession(sessionId)
  }

  listSkills() { return this.store.listSkills() }
  saveSkill(input: SaveAgentSkillInput) { return this.store.saveSkill(input) }
  deleteSkill(skillId: string) { return this.store.deleteSkill(skillId) }
  getUsageStats() { return this.store.getUsageStats() }
  /** Also suitable as the sink for AiRuntime.onUsageRecorded. */
  readonly recordUsage = (usage: AiTokenUsage) => this.store.recordUsage(usage)

  async listMcpStatus() {
    const settings = await this.options.ai.getSettings()
    await this.mcp.configure(settings.mcpServers ?? [])
    return this.mcp.listMcpStatus()
  }

  testMcpServer(config: McpServerConfig) { return this.mcp.testServer(config) }

  async rollbackExecution(executionId: string) {
    if (this.closing) throw new Error('知识库正在关闭')
    const current = this.rollbacks.get(executionId)
    if (current) return current
    const pending = this.options.executor.rollback(executionId).then(result => {
      // A later usage/done event must not overwrite an undo performed during streaming.
      for (const { assistant } of this.active.values()) {
        const execution = assistant.executionResult
        if (execution?.executionId === executionId && execution.rollback) {
          assistant.executionResult = { ...execution, rollback: { ...execution.rollback, rolledBack: true } }
        }
      }
      this.store.markRolledBack(executionId)
      return result
    }).finally(() => this.rollbacks.delete(executionId))
    this.rollbacks.set(executionId, pending)
    return pending
  }

  private available(sessionId: string) {
    if (this.closing) throw new Error('知识库正在关闭')
    if (this.active.has(sessionId)) throw new Error('当前会话正在运行，请先停止本次任务')
  }

  sendMessage(value: AgentSendInput) {
    const input = agentSendInputSchema.parse(value)
    const { sessionId, runId } = input
    this.available(sessionId)
    for (const image of input.images ?? []) {
      const [header, data] = image.dataUrl.split(',', 2)
      if (!data || header !== 'data:' + image.mimeType + ';base64' || Buffer.byteLength(data, 'base64') > 4 * 1024 * 1024) {
        throw new Error('请检查图片类型，单张图片不能超过 4 MB')
      }
    }
    const skill = input.skillId ? this.listSkills().find(item => item.id === input.skillId) : undefined
    if (input.skillId && !skill) throw new Error('所选技能已不存在')
    const mode = value.mode ?? skill?.defaultMode ?? this.store.findSession(sessionId)?.mode ?? input.mode
    const now = Date.now()
    const base = { sessionId, mode, createdAt: now, updatedAt: now }
    const user: AgentMessage = {
      ...base, id: uuidv7(), role: 'user', content: input.prompt, contexts: input.contexts, images: input.images, status: 'done'
    }
    const assistant: AgentMessage = {
      ...base, id: uuidv7(), role: 'assistant', content: '', steps: [], citations: [], status: 'streaming',
      ...(input.model ? { model: input.model } : {}),
      ...(input.reasoningEffort ? { reasoningEffort: input.reasoningEffort } : {})
    }
    this.store.beginTurn(runId, user, assistant)
    this.start({ sessionId, runId, user, assistant, input, skill: skill?.promptTemplate, controller: new AbortController() })
    return { sessionId, runId, userMessageId: user.id, assistantMessageId: assistant.id }
  }

  resumeInterrupt(input: AgentResumeInput) {
    const resume = agentResumeInputSchema.parse(input)
    const { sessionId, runId, interruptId, approvedActionIds } = resume
    this.available(sessionId)
    const pending = this.store.pendingTurn(sessionId)
    if (!pending) throw new Error('当前会话没有等待处理的审批')
    const { user, assistant } = pending
    const writing = assistant.status === 'awaiting_approval'
    const proposal = writing ? assistant.writeProposal : assistant.planProposal
    if (proposal?.interruptId !== interruptId) throw new Error('该审批已失效，请刷新会话')
    if (writing && resume.decision === 'approve') {
      const valid = new Set(assistant.writeProposal?.actions.map(item => item.id))
      if (!approvedActionIds?.length || approvedActionIds.some(id => !valid.has(id))) throw new Error('请勾选有效的审批项')
    }
    this.start({ sessionId, runId, user, assistant, resume, controller: new AbortController() })
    return { sessionId, runId }
  }

  abortRun(sessionId: string) {
    const turn = this.active.get(sessionId)
    if (turn) turn.controller.abort()
    else {
      const pending = this.store.pendingTurn(sessionId)
      if (pending) {
        const { assistant, runId } = pending
        this.store.saveAssistant({ ...assistant, status: 'aborted', planProposal: null, writeProposal: null, updatedAt: Date.now() })
        this.publish({ sessionId, runId, type: 'status', status: 'aborted' })
        this.publish({ sessionId, runId, type: 'aborted' })
      }
    }
    return { ok: true } as const
  }

  private publish(event: AgentStreamEvent) {
    try { this.options.emit(event) } catch { /* the window can close mid-stream */ }
  }

  private status(turn: Turn, status: AgentRunStatus) {
    this.publish({ sessionId: turn.sessionId, runId: turn.runId, type: 'status', status })
  }

  private start(turn: Turn) {
    this.active.set(turn.sessionId, turn)
    turn.task = Promise.resolve().then(() => this.run(turn)).finally(() => {
      if (this.active.get(turn.sessionId) === turn) this.active.delete(turn.sessionId)
    })
  }

  private progress(turn: Turn, event: AgentProgress) {
    if (turn.controller.signal.aborted && event.type !== 'execution_result') return
    const { assistant, sessionId, runId } = turn
    assistant.updatedAt = Date.now()
    switch (event.type) {
      case 'reasoning_delta': assistant.reasoning = (assistant.reasoning ?? '') + event.delta; break
      case 'delta': assistant.content += event.delta; break
      case 'step': {
        const steps = assistant.steps ??= []
        const index = steps.findIndex(step => step.id === event.step.id)
        if (index >= 0) steps[index] = event.step
        else steps.push(event.step)
        break
      }
      case 'citations': assistant.citations = event.citations; break
      case 'execution_result':
        assistant.executionResult = event.result
        this.store.saveAssistant(assistant)
        break
      case 'usage':
        assistant.usage = addUsage(assistant.usage, event.usage)
        this.store.saveAssistant(assistant, event.usage)
        return this.publish({ sessionId, runId, ...event, usage: assistant.usage })
    }
    this.publish({ sessionId, runId, ...event })
  }

  private async run(turn: Turn) {
    const { sessionId, runId, user, assistant, controller, resume } = turn
    const { ai, executor, modelFactory } = this.options
    let signal = controller.signal
    const ids = { sessionId, runId }
    let entered = false
    try {
      signal.throwIfAborted()
      this.status(turn, 'running')
      const resolved = modelFactory ? undefined : await abortable(ai.resolveModelProvider(signal), signal)
      if (resolved?.provider.signal) signal = AbortSignal.any([signal, resolved.provider.signal])
      signal.throwIfAborted()
      const settings = resolved?.settings ?? await abortable(ai.getSettings(), signal)
      if (!settings.enabled) throw new AiStreamError('AI 知识副驾驶已关闭，请先在偏好设置中开启')
      await abortable(this.mcp.configure(settings.mcpServers ?? []), signal)
      const toolBundle = this.options.createToolBundle()
      toolBundle.resetTurn()
      const graph = createAgentGraph({
        checkpointer: this.store.checkpointer, toolBundle, executor, mcp: this.mcp, images: user.images,
        signal, trustMode: settings.trustMode ?? defaultAgentAiPreferences.trustMode,
        emit: event => this.progress(turn, event),
        modelFactory: modelFactory ?? (request => createAgentModel(resolved!.provider, {
          ...request, temperature: settings.temperature
        }))
      })
      // Cancel at the I/O and node boundaries. A graph-level abort races the
      // executor, which has no cancellation contract, and could close SQLite
      // before its in-flight transaction returns the rollback handle.
      const config = { configurable: { thread_id: sessionId }, recursionLimit: 110 }
      let initial: Parameters<typeof graph.invoke>[0]
      if (resume) {
        const snapshot = await graph.getState(config)
        const pause = pauseIdentity.safeParse(snapshot.tasks.flatMap(task => task.interrupts)[0]?.value)
        const kind = assistant.status === 'awaiting_plan' ? 'plan' : 'approval'
        if (!pause.success || pause.data.proposal.interruptId !== resume.interruptId || pause.data.kind !== kind) {
          throw new AiStreamError('无法匹配待审批的检查点，请刷新会话')
        }
        signal.throwIfAborted()
        initial = new Command({ resume })
        assistant.status = 'streaming'
        assistant.planProposal = null
        assistant.writeProposal = null
        assistant.updatedAt = Date.now()
        this.store.saveAssistant(assistant)
      } else {
        const history = this.store.history(sessionId)
        const selectedModel = turn.input.model ?? (settings.provider === 'cloud' ? settings.cloudModel : undefined)
        const selectedEffort = turn.input.reasoningEffort ?? settings.reasoningEffort
        if (selectedModel && !assistant.model) assistant.model = selectedModel
        if (selectedEffort && !assistant.reasoningEffort) assistant.reasoningEffort = selectedEffort
        initial = {
          runId, userMessageId: user.id, mode: user.mode ?? 'agent',
          model: selectedModel, reasoningEffort: selectedEffort,
          planApproved: false, stepCount: 0,
          maxSteps: settings.maxStepsPerRun ?? defaultAgentAiPreferences.maxStepsPerRun,
          trustMode: settings.trustMode ?? defaultAgentAiPreferences.trustMode,
          messages: turnMessages(history, user, turn.input, settings.customSystemPrompt, turn.skill),
          pendingPlan: null, pendingProposal: null, approvedActionIds: [], mcpBindings: {},
          executionResult: null, usage: null, quota: null, citations: []
        } satisfies AgentGraphState
      }
      entered = true
      const result = await graph.invoke(initial, config)
      signal.throwIfAborted()
      assistant.updatedAt = Date.now()
      const pause = isInterrupted<AgentInterrupt>(result) ? result[INTERRUPT][0]?.value : undefined
      if (pause?.kind === 'plan') {
        assistant.status = 'awaiting_plan'
        assistant.planProposal = pause.proposal
      } else if (pause?.kind === 'approval') {
        assistant.status = 'awaiting_approval'
        assistant.writeProposal = pause.proposal
      } else assistant.status = 'done'
      // The graph has flushed the native interrupt. Commit the visible message
      // before notifying a renderer that might synchronously approve or quit.
      this.store.saveAssistant(assistant)
      this.active.delete(sessionId)
      this.status(turn, assistant.status === 'done' ? 'completed' : assistant.status)
      if (pause?.kind === 'plan') this.publish({ ...ids, type: 'plan_interrupt', proposal: pause.proposal })
      else if (pause?.kind === 'approval') this.publish({ ...ids, type: 'approval_interrupt', proposal: pause.proposal })
      else this.publish({ ...ids, type: 'done', message: assistant, ...(result.quota && { quota: result.quota }) })
    } catch (cause) {
      const aborted = signal.aborted || (cause instanceof Error && cause.name === 'AbortError')
      const error = user.images?.length && isVisionError(cause) ? visionUnsupported : safeAiError(cause)
      // Login/keychain errors before a resume must leave the original interrupt available.
      const retryable = resume && !entered && !aborted
      if (!retryable) {
        assistant.status = aborted ? 'aborted' : 'error'
        assistant.error = aborted ? null : error
        assistant.updatedAt = Date.now()
        assistant.steps = assistant.steps?.map(step => step.status === 'running'
          ? { ...step, status: 'error', error: aborted ? '已停止' : error, finishedAt: assistant.updatedAt } : step)
        try { this.store.saveAssistant(assistant) }
        catch { /* Still notify the window if storage itself failed. */ }
      }
      this.active.delete(sessionId)
      this.status(turn, retryable ? (assistant.status === 'awaiting_plan' ? 'awaiting_plan' : 'awaiting_approval')
        : aborted ? 'aborted' : 'error')
      this.publish(aborted ? { ...ids, type: 'aborted' } : { ...ids, type: 'error', message: error })
    }
  }

  dispose(): Promise<void> {
    if (!this.closing) {
      const turns = [...this.active.values()]
      for (const turn of turns) turn.controller.abort()
      this.closing = Promise.allSettled([this.mcp.dispose(), ...turns.map(turn => turn.task), ...this.rollbacks.values()])
        .then(() => this.store.close())
    }
    return this.closing
  }
}
