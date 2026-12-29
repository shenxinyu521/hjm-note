import type { DatabaseSync, SQLOutputValue } from 'node:sqlite'
import {
  agentArgValidators, BUILTIN_AGENT_SKILLS, createAgentSessionSchema, saveAgentSkillSchema,
  type AgentExecutionResult, type AgentMessage, type AgentMode, type AgentRunStatus,
  type AgentSessionDetail, type AgentSessionSummary, type AgentSkill,
  type CreateAgentSessionInput, type SaveAgentSkillInput
} from '../../../../../shared/contracts/agent'
import type { AiLocalUsageStats, AiTokenUsage } from '../../../../../shared/contracts/ai'
import { uuidv7 } from '../../../../../shared/ids'
import { localDateKey } from '../../../../../shared/text'
import { tokenUsageSchema } from '../../providers/sseParser'
import { SqliteCheckpointSaver } from './checkpointSaver'
import { entityColumns, openAgentDatabase, transaction } from './database'

const schema = `
  CREATE TABLE IF NOT EXISTS agent_sessions (
    ${entityColumns}, title TEXT NOT NULL, mode TEXT NOT NULL CHECK (mode IN ('agent','plan')),
    status TEXT NOT NULL, total_tokens INTEGER NOT NULL DEFAULT 0,
    has_pending_interrupt INTEGER NOT NULL DEFAULT 0 CHECK (has_pending_interrupt IN (0,1))
  ) STRICT;
  CREATE INDEX IF NOT EXISTS agent_sessions_recent ON agent_sessions(updated_at DESC) WHERE deleted_at IS NULL;
  CREATE TABLE IF NOT EXISTS agent_messages (
    ${entityColumns}, session_id TEXT NOT NULL REFERENCES agent_sessions(id), run_id TEXT NOT NULL,
    role TEXT NOT NULL CHECK (role IN ('user','assistant')), content TEXT NOT NULL, mode TEXT NOT NULL,
    status TEXT NOT NULL, error TEXT, reasoning TEXT, model TEXT, reasoning_effort TEXT,
    contexts_json TEXT, images_json TEXT, steps_json TEXT,
    citations_json TEXT, plan_json TEXT, proposal_json TEXT, execution_json TEXT, usage_json TEXT,
    UNIQUE (session_id, run_id, role)
  ) STRICT;
  CREATE INDEX IF NOT EXISTS agent_message_history ON agent_messages(session_id) WHERE deleted_at IS NULL;
  CREATE TABLE IF NOT EXISTS agent_skills (
    ${entityColumns}, slash_command TEXT NOT NULL, name TEXT NOT NULL,
    description TEXT NOT NULL, prompt_template TEXT NOT NULL, default_mode TEXT NOT NULL
  ) STRICT;
  CREATE UNIQUE INDEX IF NOT EXISTS agent_slash_command ON agent_skills(slash_command) WHERE deleted_at IS NULL;
  CREATE TABLE IF NOT EXISTS ai_local_usage_daily (
    ${entityColumns}, day_key TEXT NOT NULL UNIQUE, input_tokens INTEGER NOT NULL CHECK (input_tokens >= 0),
    output_tokens INTEGER NOT NULL CHECK (output_tokens >= 0), total_tokens INTEGER NOT NULL CHECK (total_tokens >= 0),
    request_count INTEGER NOT NULL CHECK (request_count >= 0)
  ) STRICT;`

type Row = Record<string, SQLOutputValue>
const sessionSelect = `SELECT s.*, (SELECT count(*) FROM agent_messages m
  WHERE m.session_id = s.id AND m.deleted_at IS NULL) message_count
  FROM agent_sessions s WHERE s.deleted_at IS NULL`

function summary(row: Row): AgentSessionSummary {
  return {
    id: String(row.id), title: String(row.title), mode: row.mode as AgentMode, status: row.status as AgentRunStatus,
    messageCount: Number(row.message_count), totalTokens: Number(row.total_tokens),
    hasPendingInterrupt: row.has_pending_interrupt === 1, createdAt: Number(row.created_at), updatedAt: Number(row.updated_at)
  }
}

function json(value: unknown) {
  return value == null ? null : JSON.stringify(value)
}

function parse<T>(value: SQLOutputValue | undefined): T | undefined {
  return typeof value === 'string' ? JSON.parse(value) as T : undefined
}

function message(row: Row): AgentMessage {
  return {
    id: String(row.id), sessionId: String(row.session_id), role: row.role as AgentMessage['role'],
    content: String(row.content),
    ...(typeof row.reasoning === 'string' && row.reasoning ? { reasoning: row.reasoning } : {}),
    ...(typeof row.model === 'string' && row.model ? { model: row.model } : {}),
    ...(typeof row.reasoning_effort === 'string' && row.reasoning_effort
      ? { reasoningEffort: row.reasoning_effort as AgentMessage['reasoningEffort'] } : {}),
    mode: row.mode as AgentMode, status: row.status as AgentMessage['status'],
    contexts: parse(row.contexts_json), images: parse(row.images_json), steps: parse(row.steps_json),
    citations: parse(row.citations_json), planProposal: parse(row.plan_json), writeProposal: parse(row.proposal_json),
    executionResult: parse(row.execution_json), usage: parse(row.usage_json), error: row.error as string | null,
    createdAt: Number(row.created_at), updatedAt: Number(row.updated_at)
  }
}

function statusOf(status: AgentMessage['status']): AgentRunStatus {
  if (status === 'done') return 'completed'
  if (status === 'streaming') return 'running'
  return status
}

export class AgentSessionStore {
  readonly db: DatabaseSync
  readonly checkpointer: SqliteCheckpointSaver

  constructor(vaultRoot: string) {
    this.db = openAgentDatabase(vaultRoot)
    try {
      transaction(this.db, () => {
        this.db.exec(schema)
        const existing = new Set(
          this.db.prepare('PRAGMA table_info(agent_messages)').all().map(row => String(row.name))
        )
        for (const col of ['reasoning TEXT', 'model TEXT', 'reasoning_effort TEXT']) {
          const name = col.split(' ', 1)[0]!
          if (!existing.has(name)) this.db.exec(`ALTER TABLE agent_messages ADD COLUMN ${col}`)
        }
      })
      this.checkpointer = new SqliteCheckpointSaver(this.db)
    } catch (error) {
      this.close()
      throw error
    }
  }

  close() {
    if (this.db.isOpen) this.db.close()
  }

  /** Called once by the owning service. Suspended runs remain resumable. */
  recoverAbandonedRuns() {
    const now = Date.now()
    transaction(this.db, () => {
      this.db.prepare(`UPDATE agent_messages SET status = 'aborted', updated_at = ?, revision = revision + 1
        WHERE status = 'streaming' AND deleted_at IS NULL`).run(now)
      this.db.prepare(`UPDATE agent_sessions SET status = 'aborted', updated_at = ?, revision = revision + 1
        WHERE status = 'running' AND deleted_at IS NULL`).run(now)
    })
  }

  listSessions(): AgentSessionSummary[] {
    return this.db.prepare(sessionSelect + ' ORDER BY s.updated_at DESC, s.id DESC').all().map(summary)
  }

  findSession(id: string) {
    const row = this.db.prepare(sessionSelect + ' AND s.id = ?').get(id)
    return row ? summary(row) : null
  }

  getSession(id: string): AgentSessionDetail | null {
    const session = this.findSession(id)
    if (!session) return null
    const rows = this.db.prepare('SELECT * FROM agent_messages WHERE session_id = ? AND deleted_at IS NULL ORDER BY rowid').all(id)
    return { ...session, messages: rows.map(message) }
  }

  createSession(input: CreateAgentSessionInput = {}): AgentSessionDetail {
    const { title, mode = 'agent' } = createAgentSessionSchema.parse(input)
    const now = Date.now()
    const id = uuidv7()
    this.db.prepare(`INSERT INTO agent_sessions (id, created_at, updated_at, title, mode, status)
      VALUES (?, ?, ?, ?, ?, 'idle')`).run(id, now, now, title?.trim() || '新会话', mode)
    return { ...this.findSession(id)!, messages: [] }
  }

  renameSession(id: string, title: string) {
    const [, name] = agentArgValidators['agent:renameSession'].parse([id, title])
    const result = this.db.prepare(`UPDATE agent_sessions SET title = ?, updated_at = ?, revision = revision + 1
      WHERE id = ? AND deleted_at IS NULL`).run(name, Date.now(), id)
    if (!result.changes) throw new Error('会话不存在')
    return this.findSession(id)!
  }

  deleteSession(id: string) {
    transaction(this.db, () => {
      const now = Date.now()
      for (const [table, column] of [['agent_messages', 'session_id'], ['agent_sessions', 'id']] as const) {
        this.db.prepare(`UPDATE ${table} SET deleted_at = ?, updated_at = ?, revision = revision + 1
          WHERE ${column} = ? AND deleted_at IS NULL`).run(now, now, id)
      }
      this.checkpointer.clearThread(id)
    })
    return { ok: true } as const
  }

  /** Read only recent text. Loading years of image attachments for every turn is unnecessary. */
  history(sessionId: string, limit = 40) {
    return this.db.prepare(`SELECT role, content FROM agent_messages m WHERE session_id = ?
      AND deleted_at IS NULL AND status = 'done' AND EXISTS (
        SELECT 1 FROM agent_messages a WHERE a.session_id = m.session_id AND a.run_id = m.run_id
          AND a.role = 'assistant' AND a.status = 'done' AND a.deleted_at IS NULL
      ) ORDER BY m.rowid DESC LIMIT ?`).all(sessionId, limit)
      .reverse().map(row => ({ role: row.role as AgentMessage['role'], content: String(row.content) }))
  }

  beginTurn(runId: string, user: AgentMessage, assistant: AgentMessage) {
    transaction(this.db, () => {
      const session = this.findSession(user.sessionId)
      if (!session) throw new Error('会话不存在')
      if (session.status === 'running' || session.hasPendingInterrupt) throw new Error('请先结束当前任务或处理待审批项')
      if (this.db.prepare('SELECT 1 FROM agent_messages WHERE session_id = ? AND run_id = ?').get(session.id, runId)) {
        throw new Error('本次请求已提交')
      }
      // A new turn is seeded from the durable transcript. Keep checkpoints only
      // for the current turn so old tool results do not grow quadratically.
      this.checkpointer.clearThread(session.id)
      const insert = this.db.prepare(`INSERT INTO agent_messages
        (id, created_at, updated_at, session_id, run_id, role, content, mode, status, model, reasoning_effort, contexts_json, images_json)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      for (const item of [user, assistant]) {
        insert.run(item.id, item.createdAt, item.updatedAt, session.id, runId, item.role, item.content,
          item.mode ?? session.mode, item.status, item.model ?? null, item.reasoningEffort ?? null,
          json(item.contexts), json(item.images))
      }
      const title = session.title === '新会话' && !session.messageCount
        ? user.content.replace(/\s+/g, ' ').slice(0, 60).toWellFormed() : session.title
      this.db.prepare(`UPDATE agent_sessions SET mode = ?, status = 'running', title = ?,
        updated_at = ?, revision = revision + 1 WHERE id = ?`)
        .run(user.mode ?? session.mode, title, assistant.updatedAt, session.id)
    })
  }

  pendingTurn(sessionId: string) {
    const rows = this.db.prepare(`SELECT * FROM agent_messages WHERE session_id = ? AND deleted_at IS NULL
      ORDER BY rowid DESC LIMIT 2`).all(sessionId)
    const [assistant, user] = rows
    if (!assistant || !user || assistant.run_id !== user.run_id ||
        (assistant.status !== 'awaiting_approval' && assistant.status !== 'awaiting_plan')) return null
    return { runId: String(assistant.run_id), assistant: message(assistant), user: message(user) }
  }

  saveAssistant(item: AgentMessage, stepUsage?: AiTokenUsage) {
    transaction(this.db, () => {
      const status = statusOf(item.status)
      const waiting = status === 'awaiting_approval' || status === 'awaiting_plan'
      const previous = this.db.prepare("SELECT json_extract(usage_json, '$.totalTokens') tokens FROM agent_messages WHERE id = ?")
        .get(item.id)
      const change = (item.usage?.totalTokens ?? 0) - Number(previous?.tokens ?? 0)
      const result = this.db.prepare(`UPDATE agent_messages SET content = ?, reasoning = ?, model = ?, reasoning_effort = ?,
        status = ?, error = ?, steps_json = ?,
        citations_json = ?, plan_json = ?, proposal_json = ?, execution_json = ?, usage_json = ?,
        updated_at = ?, revision = revision + 1 WHERE id = ? AND session_id = ? AND role = 'assistant' AND deleted_at IS NULL`)
        .run(item.content, item.reasoning ?? null, item.model ?? null, item.reasoningEffort ?? null,
          item.status, item.error ?? null, json(item.steps), json(item.citations), json(item.planProposal),
          json(item.writeProposal), json(item.executionResult), json(item.usage), item.updatedAt, item.id, item.sessionId)
      if (!result.changes) throw new Error('回复不存在或已删除')
      this.db.prepare(`UPDATE agent_sessions SET status = ?, has_pending_interrupt = ?, updated_at = ?,
        revision = revision + 1, total_tokens = total_tokens + ? WHERE id = ? AND deleted_at IS NULL`)
        .run(status, Number(waiting), item.updatedAt, change, item.sessionId)
      if (stepUsage) this.recordUsage(stepUsage)
      if (status === 'aborted') this.checkpointer.clearThread(item.sessionId)
    })
  }

  markRolledBack(executionId: string) {
    const row = this.db.prepare(`SELECT id, execution_json FROM agent_messages WHERE deleted_at IS NULL
      AND json_extract(execution_json, '$.executionId') = ?`).get(executionId)
    const result = parse<AgentExecutionResult>(row?.execution_json)
    if (!row || !result?.rollback) return
    result.rollback.rolledBack = true
    this.db.prepare('UPDATE agent_messages SET execution_json = ?, updated_at = ?, revision = revision + 1 WHERE id = ?')
      .run(json(result), Date.now(), String(row.id))
  }

  listSkills(): AgentSkill[] {
    const custom = this.db.prepare(`SELECT * FROM agent_skills WHERE deleted_at IS NULL ORDER BY created_at, id`).all()
    return [
      ...BUILTIN_AGENT_SKILLS.map(skill => ({ ...skill, createdAt: 0, updatedAt: 0 })),
      ...custom.map(row => ({
        id: String(row.id), slashCommand: String(row.slash_command), name: String(row.name),
        description: String(row.description), promptTemplate: String(row.prompt_template), defaultMode: row.default_mode as AgentMode,
        builtin: false, createdAt: Number(row.created_at), updatedAt: Number(row.updated_at)
      }))
    ]
  }

  saveSkill(input: SaveAgentSkillInput): AgentSkill {
    const skill = saveAgentSkillSchema.parse(input)
    const command = skill.slashCommand.replace(/^\/+/, '').trim()
    if (!command) throw new Error('请输入斜杠触发词')
    const skills = this.listSkills()
    const previous = skills.find(item => item.id === skill.id)
    if (previous?.builtin) throw new Error('内置技能不可修改')
    if (skill.id && !previous) throw new Error('找不到要编辑的技能')
    if (skills.some(item => item.id !== skill.id && item.slashCommand === command)) throw new Error('斜杠触发词已存在')
    const now = Date.now()
    const id = skill.id ?? uuidv7()
    this.db.prepare(`INSERT INTO agent_skills
      (id, created_at, updated_at, slash_command, name, description, prompt_template, default_mode)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET slash_command = excluded.slash_command, name = excluded.name,
        description = excluded.description, prompt_template = excluded.prompt_template, default_mode = excluded.default_mode,
        updated_at = excluded.updated_at, revision = revision + 1`)
      .run(id, now, now, command, skill.name, skill.description, skill.promptTemplate, skill.defaultMode)
    return { ...skill, id, slashCommand: command, builtin: false, createdAt: previous?.createdAt ?? now, updatedAt: now }
  }

  deleteSkill(id: string) {
    if (BUILTIN_AGENT_SKILLS.some(item => item.id === id)) throw new Error('内置技能不可删除')
    const now = Date.now()
    this.db.prepare(`UPDATE agent_skills SET deleted_at = ?, updated_at = ?, revision = revision + 1
      WHERE id = ? AND deleted_at IS NULL`).run(now, now, id)
    return { ok: true } as const
  }

  recordUsage(usage: AiTokenUsage) {
    const { inputTokens, outputTokens, totalTokens } = tokenUsageSchema.parse(usage)
    const now = Date.now()
    this.db.prepare(`INSERT INTO ai_local_usage_daily
      (id, created_at, updated_at, day_key, input_tokens, output_tokens, total_tokens, request_count)
      VALUES (?, ?, ?, ?, ?, ?, ?, 1) ON CONFLICT(day_key) DO UPDATE SET
        input_tokens = input_tokens + excluded.input_tokens, output_tokens = output_tokens + excluded.output_tokens,
        total_tokens = total_tokens + excluded.total_tokens, request_count = request_count + 1,
        updated_at = excluded.updated_at, revision = revision + 1`)
      .run(uuidv7(), now, now, localDateKey(new Date(now)), inputTokens, outputTokens, totalTokens)
  }

  getUsageStats(): AiLocalUsageStats {
    const today = this.db.prepare('SELECT * FROM ai_local_usage_daily WHERE day_key = ? AND deleted_at IS NULL').get(localDateKey())
    const all = this.db.prepare('SELECT sum(total_tokens) total FROM ai_local_usage_daily WHERE deleted_at IS NULL').get()
    return {
      inputTokensToday: Number(today?.input_tokens ?? 0), outputTokensToday: Number(today?.output_tokens ?? 0),
      totalTokensToday: Number(today?.total_tokens ?? 0), totalTokensAllTime: Number(all?.total ?? 0),
      requestCountToday: Number(today?.request_count ?? 0)
    }
  }
}
