import { z } from 'zod'
import {
  aiReasoningEfforts,
  aiRequestIdSchema,
  mcpServerConfigSchema,
  type AiCloudQuota,
  type AiLocalUsageStats,
  type AiReasoningEffort,
  type AiTokenUsage,
  type McpServerConfig,
  type McpServerStatus,
  type VaultCitation
} from './ai'

export const agentModes = ['agent', 'plan'] as const
export type AgentMode = typeof agentModes[number]

export const agentRunStatuses = [
  'idle',
  'running',
  'awaiting_plan',
  'awaiting_approval',
  'completed',
  'aborted',
  'error'
] as const
export type AgentRunStatus = typeof agentRunStatuses[number]

export const agentToolCategories = ['read', 'write', 'web', 'mcp'] as const
export type AgentToolCategory = typeof agentToolCategories[number]

export const agentStepStatuses = ['running', 'done', 'error', 'awaiting_approval', 'rejected'] as const
export type AgentStepStatus = typeof agentStepStatuses[number]

const safeText = (max: number) =>
  z.string().max(max).refine(value => !value.includes('\0'), '内容不能包含空字符')

const imageDataUrlSchema = z.string().min(22).max(6_000_000).refine(
  value => /^data:image\/(?:png|jpeg|webp|gif);base64,[A-Za-z0-9+/=]+$/.test(value),
  '仅支持 PNG/JPEG/WebP/GIF 格式的图片'
)

export const agentSessionIdSchema = z.string().min(4).max(128).regex(/^[A-Za-z0-9_-]+$/, '无效的会话 ID')

export const agentContextRefSchema = z.discriminatedUnion('type', [
  z.strictObject({
    type: z.literal('document'),
    id: z.uuidv7(),
    title: safeText(256),
    icon: safeText(64).nullable().optional()
  }),
  z.strictObject({
    type: z.literal('folder'),
    id: z.uuidv7(),
    title: safeText(256)
  }),
  z.strictObject({
    type: z.literal('database'),
    id: z.uuidv7(),
    title: safeText(256)
  }),
  z.strictObject({
    type: z.literal('tag'),
    id: z.uuidv7(),
    name: safeText(128)
  }),
  z.strictObject({
    type: z.literal('daily'),
    dailyKey: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    title: safeText(128)
  }),
  z.strictObject({
    type: z.literal('selection'),
    docId: z.uuidv7(),
    docTitle: safeText(256),
    text: safeText(16_000)
  })
])
export type AgentContextRef = z.infer<typeof agentContextRefSchema>

export const agentImageAttachmentSchema = z.strictObject({
  id: agentSessionIdSchema,
  name: safeText(160),
  mimeType: z.enum(['image/png', 'image/jpeg', 'image/webp', 'image/gif']),
  dataUrl: imageDataUrlSchema,
  sizeBytes: z.int().min(1).max(4 * 1024 * 1024)
})
export type AgentImageAttachment = z.infer<typeof agentImageAttachmentSchema>

export interface AgentToolStep {
  id: string
  toolName: string
  label: string
  category: AgentToolCategory
  status: AgentStepStatus
  summary?: string
  argsPreview?: string
  startedAt: number
  finishedAt?: number
  error?: string
}

export interface AgentPlanStep {
  id: string
  title: string
  detail: string
  toolHint?: string
}

export interface AgentPlanProposal {
  interruptId: string
  summary: string
  steps: AgentPlanStep[]
  createdAt: number
}

export type AgentProposalAction =
  | {
      id: string
      kind: 'create_document'
      title: string
      parentId: string | null
      parentTitle?: string | null
      markdown: string
      tags?: string[]
      icon?: string | null
      autoApplyEligible: true
    }
  | {
      id: string
      kind: 'edit_document'
      docId: string
      docTitle: string
      editMode: 'replace_block' | 'append_section' | 'replace_full'
      targetBlockId?: string | null
      sectionHeading?: string | null
      beforeMarkdown: string
      afterMarkdown: string
      summary: string
      autoApplyEligible: false
    }
  | {
      id: string
      kind: 'organize_doc'
      docId: string
      docTitle: string
      moveToParentId?: string | null
      moveToParentTitle?: string | null
      addTags?: string[]
      removeTags?: string[]
      addLinks?: Array<{ targetDocId: string; targetTitle: string; reason?: string }>
      autoApplyEligible: true
    }
  | {
      id: string
      kind: 'cleanup_inbox'
      sourceDocId: string
      sourceDocTitle: string
      groups: Array<{
        targetDocId: string | null
        targetTitle: string
        parentId?: string | null
        items: string[]
        extractedTasks?: string[]
      }>
      markSourceProcessed?: boolean
      autoApplyEligible: false
    }
  | {
      id: string
      kind: 'manage_tasks'
      operations: Array<{
        op: 'add' | 'toggle' | 'defer_to_today'
        docId?: string | null
        docTitle?: string | null
        blockId?: string | null
        text: string
        checked?: boolean
      }>
      autoApplyEligible: false
    }
  | {
      id: string
      kind: 'database_action'
      operation: 'create_database' | 'upsert_rows' | 'embed_in_doc'
      databaseId?: string | null
      databaseTitle: string
      parentId?: string | null
      properties?: Array<{
        name: string
        type: 'text' | 'number' | 'select' | 'multi_select' | 'date' | 'checkbox' | 'url'
      }>
      rows?: Array<{
        rowId?: string | null
        title: string
        values: Record<string, unknown>
      }>
      embedDocId?: string | null
      embedDocTitle?: string | null
      autoApplyEligible: false
    }
  | {
      id: string
      kind: 'canvas_nodes'
      canvasId?: string | null
      canvasTitle: string
      parentId?: string | null
      frames?: Array<{ key: string; title: string; color?: string }>
      nodes: Array<{
        key: string
        type: 'note' | 'text' | 'doc_card'
        frameKey?: string | null
        title?: string
        text: string
        docId?: string | null
        color?: string
      }>
      edges?: Array<{ fromKey: string; toKey: string; label?: string }>
      autoApplyEligible: false
    }
  | {
      id: string
      kind: 'mcp_tool_call'
      serverId: string
      serverName: string
      toolName: string
      args: Record<string, unknown>
      description: string
      autoApplyEligible: false
    }

export interface AgentWriteProposal {
  interruptId: string
  summary: string
  actions: AgentProposalAction[]
  createdAt: number
}

export interface AgentRollbackHandle {
  executionId: string
  executedAt: number
  summary: string
  snapshotIds: Array<{ docId: string; docTitle: string; snapshotId: string }>
  createdDocIds: string[]
  createdDatabaseIds: string[]
  createdCanvasIds: string[]
  rolledBack?: boolean
}

export interface AgentExecutionResult {
  executionId: string
  approvedActionIds: string[]
  rejectedActionIds: string[]
  appliedCount: number
  failed: Array<{ actionId: string; message: string }>
  touchedDocIds: string[]
  touchedDatabaseIds: string[]
  touchedCanvasIds: string[]
  rollback: AgentRollbackHandle | null
}

export interface AgentMessage {
  id: string
  sessionId: string
  role: 'user' | 'assistant'
  content: string
  reasoning?: string
  model?: string
  reasoningEffort?: AiReasoningEffort
  mode?: AgentMode
  contexts?: AgentContextRef[]
  images?: AgentImageAttachment[]
  steps?: AgentToolStep[]
  citations?: VaultCitation[]
  planProposal?: AgentPlanProposal | null
  writeProposal?: AgentWriteProposal | null
  executionResult?: AgentExecutionResult | null
  usage?: AiTokenUsage | null
  status: 'streaming' | 'done' | 'awaiting_plan' | 'awaiting_approval' | 'aborted' | 'error'
  error?: string | null
  createdAt: number
  updatedAt: number
}

export interface AgentSessionSummary {
  id: string
  title: string
  mode: AgentMode
  status: AgentRunStatus
  messageCount: number
  totalTokens: number
  hasPendingInterrupt: boolean
  createdAt: number
  updatedAt: number
}

export interface AgentSessionDetail extends AgentSessionSummary {
  messages: AgentMessage[]
}

export interface AgentSkill {
  id: string
  slashCommand: string
  name: string
  description: string
  promptTemplate: string
  defaultMode: AgentMode
  builtin: boolean
  createdAt: number
  updatedAt: number
}

export const BUILTIN_AGENT_SKILLS: readonly Omit<AgentSkill, 'createdAt' | 'updatedAt'>[] = [
  {
    id: 'builtin-weekly-report',
    slashCommand: '周报',
    name: '近 7 天周报生成',
    description: '汇总近 7 天日记、速记与活跃文档，生成结构化周报并提炼下周重点',
    promptTemplate: '请调用工具回顾我近 7 天的日记、速记、待办完成情况与修改过的文档，整理一份清晰的周报（包含本周核心成果、待办进展、风险卡点与下周计划），最后询问是否保存到指定文档或追加到今日日记。',
    defaultMode: 'agent',
    builtin: true
  },
  {
    id: 'builtin-daily-review',
    slashCommand: '今日复盘',
    name: '今日日记复盘',
    description: '梳理今日时间轴速记与待办进度，生成简洁的今日复盘小结',
    promptTemplate: '请查看今天的日记、速记时间轴以及今日相关待办，帮我总结今天的推进、未完成事项与明日建议，并提议将复盘小结追加到今日日记末尾。',
    defaultMode: 'agent',
    builtin: true
  },
  {
    id: 'builtin-cleanup-inbox',
    slashCommand: '整理收集箱',
    name: '灵感收集箱智能归档',
    description: '按主题拆解收集箱或近期零散速记，归档进对应项目文档并提取待办',
    promptTemplate: '请查看我的灵感收集箱及近期零散速记，先浏览知识库目录结构，再按主题把这些碎片内容规划归档到最合适的现有文档或新建文档，并把其中的行动项提炼成待办。',
    defaultMode: 'plan',
    builtin: true
  },
  {
    id: 'builtin-meeting-to-table',
    slashCommand: '会议拆解',
    name: '会议纪要转待办与建表',
    description: '从当前或指定会议纪要中提炼决策、风险、责任人与待办并写入多维表',
    promptTemplate: '请读取当前文档（或我 @ 指定的会议纪要），提炼核心结论、行动项与风险清单；如有合适的多维数据库则提议新增行记录，并补充待办事项。',
    defaultMode: 'agent',
    builtin: true
  },
  {
    id: 'builtin-cross-compare',
    slashCommand: '跨文档对比',
    name: '跨文档深度对比分析',
    description: '多步检索库内相关方案/笔记，输出结构化对比矩阵并附带精准双链',
    promptTemplate: '请先检索并深读知识库中与当前主题相关的多篇文档，沿着双链核实细节，输出一份带 [[原文双链]] 引用的多维度对比分析表，并指出尚未闭环的关键问题。',
    defaultMode: 'plan',
    builtin: true
  },
  {
    id: 'builtin-build-database',
    slashCommand: '提炼建表',
    name: '从笔记自动构建多维数据库',
    description: '将当前文档或一组资料中的结构化条目提炼为多维数据库并嵌入原文',
    promptTemplate: '请阅读当前文档及我挂载的参考资料，分析其中适合结构化管理的条目，设计合理的多维数据库列结构并提取行数据，提议新建多维数据库并将其嵌入到当前文档末尾。',
    defaultMode: 'plan',
    builtin: true
  }
] as const

export const createAgentSessionSchema = z.strictObject({
  title: safeText(160).optional(),
  mode: z.enum(agentModes).optional()
})

export const agentSendInputSchema = z.strictObject({
  sessionId: agentSessionIdSchema,
  runId: aiRequestIdSchema,
  prompt: safeText(12_000).pipe(z.string().trim().min(1, '请输入给 Agent 的指令')),
  mode: z.enum(agentModes).default('agent'),
  model: safeText(128).optional(),
  reasoningEffort: z.enum(aiReasoningEfforts).optional(),
  contexts: z.array(agentContextRefSchema).max(16).optional(),
  images: z.array(agentImageAttachmentSchema).max(4).optional(),
  activeDocId: z.uuidv7().nullable().optional(),
  activeFolderId: z.uuidv7().nullable().optional(),
  skillId: z.string().min(1).max(64).nullable().optional()
})

export const agentResumeInputSchema = z.strictObject({
  sessionId: agentSessionIdSchema,
  runId: aiRequestIdSchema,
  interruptId: z.string().min(1).max(128),
  decision: z.enum(['approve', 'reject']),
  approvedActionIds: z.array(z.string().min(1).max(128)).max(64).optional(),
  feedback: safeText(4_000).optional()
})

export const saveAgentSkillSchema = z.strictObject({
  id: z.string().min(1).max(64).regex(/^[A-Za-z0-9_-]+$/).optional(),
  slashCommand: safeText(32).pipe(z.string().trim().min(1, '请输入斜杠触发词')),
  name: safeText(64).pipe(z.string().trim().min(1, '请输入技能名称')),
  description: safeText(200).default(''),
  promptTemplate: safeText(4_000).pipe(z.string().trim().min(1, '请输入技能指令模板')),
  defaultMode: z.enum(agentModes).default('agent')
})

export type CreateAgentSessionInput = z.infer<typeof createAgentSessionSchema>
export type AgentSendInput = z.input<typeof agentSendInputSchema>
export type AgentResumeInput = z.infer<typeof agentResumeInputSchema>
export type SaveAgentSkillInput = z.input<typeof saveAgentSkillSchema>

export type AgentStreamEvent =
  | { sessionId: string; runId: string; type: 'status'; status: AgentRunStatus }
  | { sessionId: string; runId: string; type: 'step'; step: AgentToolStep }
  | { sessionId: string; runId: string; type: 'reasoning_delta'; delta: string }
  | { sessionId: string; runId: string; type: 'delta'; delta: string }
  | { sessionId: string; runId: string; type: 'citations'; citations: VaultCitation[] }
  | { sessionId: string; runId: string; type: 'plan_interrupt'; proposal: AgentPlanProposal }
  | { sessionId: string; runId: string; type: 'approval_interrupt'; proposal: AgentWriteProposal }
  | { sessionId: string; runId: string; type: 'execution_result'; result: AgentExecutionResult }
  | { sessionId: string; runId: string; type: 'usage'; usage: AiTokenUsage; quota?: AiCloudQuota }
  | { sessionId: string; runId: string; type: 'done'; message: AgentMessage; quota?: AiCloudQuota }
  | { sessionId: string; runId: string; type: 'aborted' }
  | { sessionId: string; runId: string; type: 'error'; message: string }

export interface AgentIpcContract {
  'agent:listSessions': () => AgentSessionSummary[]
  'agent:getSession': (sessionId: string) => AgentSessionDetail | null
  'agent:createSession': (input?: CreateAgentSessionInput) => AgentSessionDetail
  'agent:renameSession': (sessionId: string, title: string) => AgentSessionSummary
  'agent:deleteSession': (sessionId: string) => { ok: true }
  'agent:sendMessage': (input: AgentSendInput) => {
    sessionId: string
    runId: string
    userMessageId: string
    assistantMessageId: string
  }
  'agent:resumeInterrupt': (input: AgentResumeInput) => { sessionId: string; runId: string }
  'agent:abortRun': (sessionId: string) => { ok: true }
  'agent:rollbackExecution': (executionId: string) => {
    ok: true
    restoredDocIds: string[]
    removedIds: string[]
  }
  'agent:listSkills': () => AgentSkill[]
  'agent:saveSkill': (input: SaveAgentSkillInput) => AgentSkill
  'agent:deleteSkill': (skillId: string) => { ok: true }
  'agent:listMcpStatus': () => McpServerStatus[]
  'agent:testMcpServer': (config: McpServerConfig) => McpServerStatus
  'agent:getUsageStats': () => AiLocalUsageStats
}

export type AgentApi = {
  [K in keyof AgentIpcContract as K extends `agent:${infer Method}` ? Method : never]:
    (...args: Parameters<AgentIpcContract[K]>) => Promise<ReturnType<AgentIpcContract[K]>>
}

const empty = z.tuple([])
export const agentArgValidators = {
  'agent:listSessions': empty,
  'agent:getSession': z.tuple([agentSessionIdSchema]),
  'agent:createSession': z.tuple([createAgentSessionSchema.optional()]),
  'agent:renameSession': z.tuple([agentSessionIdSchema, safeText(160).pipe(z.string().trim().min(1))]),
  'agent:deleteSession': z.tuple([agentSessionIdSchema]),
  'agent:sendMessage': z.tuple([agentSendInputSchema]),
  'agent:resumeInterrupt': z.tuple([agentResumeInputSchema]),
  'agent:abortRun': z.tuple([agentSessionIdSchema]),
  'agent:rollbackExecution': z.tuple([agentSessionIdSchema]),
  'agent:listSkills': empty,
  'agent:saveSkill': z.tuple([saveAgentSkillSchema]),
  'agent:deleteSkill': z.tuple([agentSessionIdSchema]),
  'agent:listMcpStatus': empty,
  'agent:testMcpServer': z.tuple([mcpServerConfigSchema]),
  'agent:getUsageStats': empty
} satisfies { [K in keyof AgentIpcContract]: z.ZodType<Parameters<AgentIpcContract[K]>> }
