import { createServer } from 'node:http'
import { existsSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AIMessage, AIMessageChunk, HumanMessage, SystemMessage, ToolMessage, type BaseMessage } from '@langchain/core/messages'
import { tool } from '@langchain/core/tools'
import { BaseChatModel, type BaseChatModelCallOptions, type BindToolsInput } from '@langchain/core/language_models/chat_models'
import { ChatGenerationChunk, type ChatResult } from '@langchain/core/outputs'
import { convertToOpenAITool } from '@langchain/core/utils/function_calling'
import { ChatAnthropic } from '@langchain/anthropic'
import { ChatOpenAI } from '@langchain/openai'
import { z } from 'zod'
import { createAgentModel, HjmCloudChatModel } from '../../src/main/features/ai/agent/runtime/modelFactory'
import { cloudAiStreamRequestSchema } from '../../src/shared/contracts/ai'
import { Annotation, Command, END, interrupt, START, StateGraph } from '@langchain/langgraph'
import { emptyCheckpoint, INTERRUPT } from '@langchain/langgraph-checkpoint'
import { AiRuntime } from '../../src/main/features/ai/providers'
import { SqliteCheckpointSaver } from '../../src/main/features/ai/agent/storage/checkpointSaver'
import { AgentSessionStore } from '../../src/main/features/ai/agent/storage/sessionStore'
import { trimContext } from '../../src/main/features/ai/agent/runtime/context'
import { McpManager, type McpClientFactory } from '../../src/main/features/ai/agent/mcp/mcpManager'
import { AgentService, type AgentServiceOptions, type AgentToolBundle, type AgentProposalExecutor } from '../../src/main/features/ai/agent/runtime'
import { uuidv7 } from '../../src/shared/ids'
import { BUILTIN_AGENT_SKILLS, type AgentProposalAction, type AgentStreamEvent } from '../../src/shared/contracts/agent'
import type { AiStreamEvent, McpServerConfig } from '../../src/shared/contracts/ai'

let root: string
const dispose: Array<() => void | Promise<void>> = []
const usage = { inputTokens: 11, outputTokens: 4, totalTokens: 15 }
const quota = {
  enabled: true, usedToday: 2, dailyLimit: 3, model: 'test-model', dailyTokenLimit: 6000,
  usedTokensToday: 120, inputTokensToday: 88, outputTokensToday: 32, bonusTokens: 10,
  unlimited: false, outputTokenWeight: 2, maxStepsPerRun: 12, estimatedCostCnyToday: 0.012
}
const auth = { serverUrl: 'https://cloud.example/', accessToken: 'test-access-token' }
const sse = (...frames: unknown[]) => new Response(frames.map(frame =>
  'data: ' + (typeof frame === 'string' ? frame : JSON.stringify(frame)) + '\r\n\r\n').join(''))

beforeEach(() => { root = mkdtempSync(join(tmpdir(), 'hjm-agent-')) })
afterEach(async () => {
  vi.useRealTimers()
  for (const close of dispose.splice(0).reverse()) await close()
  rmSync(root, { recursive: true, force: true })
})

async function collectAsync<T>(source: AsyncIterable<T>) {
  const result: T[] = []
  for await (const item of source) result.push(item)
  return result
}

function openStore() {
  const store = new AgentSessionStore(root)
  dispose.push(() => store.close())
  return store
}

describe('agent sidecar and LangGraph checkpointer', () => {
  it('reopens a suspended native graph with typed messages and no replay of completed nodes', async () => {
    const state = Annotation.Root({ messages: Annotation<HumanMessage[]>(), decision: Annotation<string>() })
    const prepare = vi.fn(() => ({ messages: [new HumanMessage('保留我')] }))
    const compile = (checkpointer: SqliteCheckpointSaver) => new StateGraph(state)
      .addNode('prepare', prepare)
      .addNode('review', values => ({
        decision: interrupt<string, string>(values.messages[0]!.text)
      }))
      .addEdge(START, 'prepare').addEdge('prepare', 'review').addEdge('review', END)
      .compile({ checkpointer })
    const config = { configurable: { thread_id: 'thread-test' } }
    const original = new SqliteCheckpointSaver(root)
    dispose.push(() => original.close())
    await compile(original).invoke({ messages: [] }, config)
    expect((await original.getTuple(config))?.pendingWrites?.some(([, channel]) => channel === INTERRUPT)).toBe(true)
    original.close()

    const reopened = new SqliteCheckpointSaver(root)
    dispose.push(() => reopened.close())
    const graph = compile(reopened)
    expect((await graph.getState(config)).next).toEqual(['review'])
    const result = await graph.invoke(new Command({ resume: 'approved' }), config)
    expect(result.messages[0]).toBeInstanceOf(HumanMessage)
    expect(result.decision).toBe('approved')
    expect(prepare).toHaveBeenCalledOnce()
  })

  it('round trips namespaces, blobs, parents, ordered pending writes, filters and deletes by thread', async () => {
    const { db, checkpointer: saver } = openStore()
    const cfg = { configurable: { thread_id: 'one', checkpoint_ns: 'scope' } }
    const first = { ...emptyCheckpoint(), id: '0001', channel_values: { answer: new AIMessage('你好') } }
    const parent = await saver.put(cfg, first, { source: 'input', step: -1, parents: {} }, {})
    const next = await saver.put(parent, { ...emptyCheckpoint(), id: '0002' }, { source: 'loop', step: 0, parents: {} }, {})
    await saver.putWrites(next, [['blob', new Uint8Array([3, 7])], [INTERRUPT, 'old']], 'a', 'path2')
    await saver.putWrites(next, [['blob', 'ignore'], [INTERRUPT, 'new']], 'a', 'path2')
    await saver.putWrites(next, [['answer', 'earlier']], 'z', 'path1')
    const tuple = await saver.getTuple(cfg)
    expect(tuple?.parentConfig).toEqual(parent)
    expect(tuple?.pendingWrites).toEqual([
      ['z', 'answer', 'earlier'], ['a', INTERRUPT, 'new'], ['a', 'blob', new Uint8Array([3, 7])]
    ])
    expect((await saver.get(parent))?.channel_values.answer).toBeInstanceOf(AIMessage)
    expect(await saver.getTuple({ configurable: { thread_id: 'one' } })).toBeUndefined()
    expect(await collectAsync(saver.list(cfg, { before: next }))).toHaveLength(1)
    expect(await collectAsync(saver.list({}, { filter: { source: 'input' }, limit: 1 })))
      .toMatchObject([{ config: parent }])
    expect(await collectAsync(saver.list(cfg, { limit: 0 }))).toHaveLength(0)
    await saver.put({ configurable: { thread_id: 'other' } }, first, { source: 'loop', step: 0, parents: {} }, {})
    await saver.deleteThread('one')
    expect(await saver.getTuple(cfg)).toBeUndefined()
    expect(await collectAsync(saver.list())).toHaveLength(1)
    expect(db.prepare('SELECT * FROM lg_writes').all()).toHaveLength(0)
    await expect(saver.putWrites(cfg, [], 'id')).rejects.toThrow('checkpoint_id')
  })

  it('isolates the WAL database, persists editable skills and totals by local calendar date', () => {
    const store = openStore()
    const { db } = store
    expect(existsSync(join(root, '.hjmnote', 'agent-sessions.db'))).toBe(true)
    expect(existsSync(join(root, '.hjmnote', 'vault.db'))).toBe(false)
    expect(db.prepare('PRAGMA journal_mode').get()?.journal_mode).toBe('wal')
    expect(db.prepare('PRAGMA busy_timeout').get()?.timeout).toBe(5000)
    expect(db.prepare('PRAGMA foreign_keys').get()?.foreign_keys).toBe(1)
    expect(db.prepare("SELECT name FROM pragma_table_list WHERE strict = 1").all()).toHaveLength(6)
    const session = store.createSession({ mode: 'plan' })
    expect(store.renameSession(session.id, ' 我的计划 ').title).toBe('我的计划')
    const skill = store.saveSkill({ slashCommand: '/摘要', name: '总结', promptTemplate: '简述' })
    expect(skill).toMatchObject({ slashCommand: '摘要', defaultMode: 'agent', builtin: false })
    expect(() => store.deleteSkill(BUILTIN_AGENT_SKILLS[0]!.id)).toThrow('内置')
    expect(() => store.saveSkill(skillInput(BUILTIN_AGENT_SKILLS[0]!.id))).toThrow('内置')
    expect(() => store.saveSkill({ slashCommand: '摘要', name: '重复', promptTemplate: '重复' })).toThrow('已存在')
    store.saveSkill({ ...skillInput(skill.id), defaultMode: 'plan' })
    vi.useFakeTimers()
    vi.setSystemTime(new Date(2026, 9, 1, 23, 59))
    store.recordUsage(usage)
    store.recordUsage(usage)
    expect(store.getUsageStats().requestCountToday).toBe(2)
    store.close()
    vi.setSystemTime(new Date(2026, 9, 2, 0, 1))
    const reopened = openStore()
    expect(reopened.listSkills()).toHaveLength(BUILTIN_AGENT_SKILLS.length + 1)
    expect(reopened.listSkills().at(-1)).toMatchObject({ id: skill.id, defaultMode: 'plan' })
    reopened.deleteSkill(skill.id)
    expect(reopened.listSkills()).toHaveLength(BUILTIN_AGENT_SKILLS.length)
    reopened.recordUsage(usage)
    expect(reopened.getUsageStats()).toEqual({
      totalTokensAllTime: 45, totalTokensToday: 15, inputTokensToday: 11, outputTokensToday: 4, requestCountToday: 1
    })
    expect(() => reopened.recordUsage({ ...usage, inputTokens: -1 })).toThrow()
    reopened.deleteSession(session.id)
    expect(reopened.getSession(session.id)).toBeNull()
    expect(reopened.listSessions()).toEqual([])
    expect(reopened.db.prepare('SELECT revision FROM agent_sessions WHERE deleted_at IS NOT NULL').get()?.revision).toBe(3)
  })

  it('rejects imported symlinks for the sidecar or its journaling files', () => {
    const store = openStore()
    store.close()
    symlinkSync(join(root, 'elsewhere'), join(root, '.hjmnote', 'agent-sessions.db-wal'))
    expect(() => new AgentSessionStore(root)).toThrow('独立')
  })
})

function skillInput(id?: string) {
  return { id, slashCommand: '摘要', name: '总结', promptTemplate: '简述' }
}

describe('v1.4 model preferences and actual token usage', () => {
  it('persists multilingual presets and MCP configurations and refuses legacy provider selection', async () => {
    const ai = new AiRuntime({ vaultRoot: root })
    const presets = Array.from({ length: 20 }, (_, i) => ({ id: 'id-' + i, label: '简写', prompt: '简'.repeat(1000) }))
    const mcpServers = [{ id: 'svc', name: '文档', transport: 'http' as const, url: 'https://example.test/mcp',
      enabled: false, requireApproval: true }]
    const patch = { customInlinePresets: presets, mcpServers, trustMode: 'light_trust' as const, maxStepsPerRun: 20 }
    await ai.updateSettings(patch)
    const file = join(root, '.hjmnote', 'ai-settings.json')
    const raw = readFileSync(file, 'utf8')
    writeFileSync(file, JSON.stringify({ ...JSON.parse(raw), provider: 'ollama', ollamaModel: null }))
    expect(await new AiRuntime({ vaultRoot: root }).getSettings()).toMatchObject({ ...patch, provider: 'cloud' })
    await expect(ai.updateSettings({ provider: 'ollama' })).rejects.toThrow('已取消本地 Ollama 支持')
    await expect(ai.updateSettings({ mcpServers: [...mcpServers, ...mcpServers] })).rejects.toThrow('重复')
  })

  it('checks the endpoint on first use and ignores stale key hints in the retired settings', async () => {
    const fetchImpl = vi.fn<typeof fetch>(async () => sse({ delta: '云端' }, { done: true, quota, usage }))
    const ai = new AiRuntime({
      vaultRoot: root, fetchImpl, getCloudAuth: async () => auth,
      cipher: { encryptString: text => Buffer.from(text), decryptString: bytes => bytes.toString() }
    })
    await ai.setByokApiKey('old-endpoint-key')
    const file = join(root, '.hjmnote', 'ai-settings.json')
    writeFileSync(file, JSON.stringify({ ...await ai.getSettings(), provider: 'ollama', byokBaseUrl: 'https://changed.test/v1' }))
    expect(await ai.completeChat([{ role: 'user', content: '首次使用' }])).toBe('云端')
    expect(await ai.getSettings()).toMatchObject({ provider: 'cloud', byokApiKeyConfigured: false, byokApiKeyHint: null })
    expect(fetchImpl.mock.calls[0]?.[0]).toBe('https://cloud.example/api/v1/ai/chat/stream')
    expect(JSON.stringify(fetchImpl.mock.calls)).not.toContain('old-endpoint-key')
    ai.dispose()
  })

  it('does not dispatch to Cloud during a transient Keychain lock and migrates on unlock', async () => {
    let locked = false
    const fetchImpl = vi.fn<typeof fetch>()
    const ai = new AiRuntime({
      vaultRoot: root, fetchImpl, getCloudAuth: async () => auth,
      cipher: { encryptString: text => Buffer.from(text), decryptString: bytes => {
        if (locked) throw new Error('locked')
        return bytes.toString()
      } }
    })
    await ai.setByokApiKey('endpoint-key')
    writeFileSync(join(root, '.hjmnote', 'ai-settings.json'), JSON.stringify({ provider: 'ollama' }))
    locked = true
    await expect(ai.completeChat([{ role: 'user', content: '保密' }])).rejects.toThrow('钥匙串')
    expect(fetchImpl).not.toHaveBeenCalled()
    locked = false
    expect(await ai.getSettings()).toMatchObject({ provider: 'byok', byokApiKeyConfigured: true })
    ai.dispose()
  })

  it.each(['cloud', 'openai', 'anthropic'] as const)('records %s usage once from a complete SSE response', async provider => {
    const fetchImpl = vi.fn<typeof fetch>(async () => {
      if (provider === 'cloud') return sse({ delta: '好' }, { done: true, usage, quota })
      if (provider === 'anthropic') return sse(
        { type: 'message_start', message: { usage: { input_tokens: 11, output_tokens: 1 } } },
        { type: 'content_block_delta', delta: { text: '好' } },
        { type: 'message_delta', usage: { output_tokens: 2 } },
        { type: 'message_delta', usage: { output_tokens: 4 } }, { type: 'message_stop' })
      return sse({ choices: [{ delta: { content: '好' }, finish_reason: 'stop' }] },
        { choices: [], usage: { prompt_tokens: 11, completion_tokens: 4, total_tokens: 15 } }, '[DONE]')
    })
    const store = openStore()
    const ai = new AiRuntime({
      vaultRoot: root, getCloudAuth: async () => auth, fetchImpl, onUsageRecorded: value => store.recordUsage(value),
      cipher: { encryptString: text => Buffer.from(text), decryptString: bytes => bytes.toString() }
    })
    if (provider !== 'cloud') {
      await ai.updateSettings({ provider: 'byok', byokPreset: provider })
      await ai.setByokApiKey('test-key')
    }
    const done = Promise.withResolvers<AiStreamEvent>()
    ai.startInlineStream({ requestId: 'test-inline', action: 'polish', selectionText: '示例' }, event => {
      if (event.type !== 'delta') done.resolve(event)
    })
    expect(await done.promise).toMatchObject({ type: 'done', usage, fullText: '好', ...(provider === 'cloud' ? { quota } : {}) })
    if (provider === 'openai') expect(JSON.parse(String(fetchImpl.mock.calls[0]?.[1]?.body)))
      .toMatchObject({ stream_options: { include_usage: true } })
    expect(store.getUsageStats()).toMatchObject({ totalTokensAllTime: 15, requestCountToday: 1 })
    ai.dispose()
  })
})

const imageUrl = 'data:image/png;base64,aGVsbG8='

describe('chat model adapters', () => {
  it('encodes tool and image history, streams interleaved arguments and preserves the terminal quota', async () => {
    const billed = { ...usage, billedTokens: 19, estimated: false }
    const fetchImpl = vi.fn<typeof fetch>(async () => sse(
      { delta: '查询' },
      { toolCallDelta: { index: 0, id: 'call-a', name: 'lookup', argumentsDelta: '{"q":' } },
      { toolCallDelta: { index: 1, id: 'call-b', name: 'lookup', argumentsDelta: '{"q":"乙"}' } },
      { toolCallDelta: { index: 0, argumentsDelta: '"甲"}' } },
      { done: true, quota, usage: billed }
    ))
    const model = new HjmCloudChatModel({ ...auth, fetchImpl, runId: 'cloud-run', stepIndex: 2 })
    const lookup = tool(({ q }) => q, { name: 'lookup', description: '检索', schema: z.object({ q: z.string() }) })
    const bound = model.bindTools([lookup], { tool_choice: 'lookup' })
    const history = [
      new SystemMessage('指令'),
      new HumanMessage({ content: [{ type: 'text', text: '图片' }, { type: 'image_url', image_url: { url: imageUrl } }] }),
      new AIMessage({ content: '', tool_calls: [{ id: 'before', name: 'lookup', args: { q: '旧' } }] }),
      new ToolMessage({ content: '旧结果', tool_call_id: 'before', name: 'lookup' })
    ]
    const chunks = await collectAsync(await bound.stream(history))
    expect(chunks[0]?.text).toBe('查询')
    expect(chunks[1]?.tool_call_chunks?.[0]).toMatchObject({ index: 0, name: 'lookup', id: 'call-a', args: '{"q":' })
    expect(chunks.at(-1)?.usage_metadata).toMatchObject({ input_tokens: 11, output_tokens: 4, total_tokens: 15 })
    expect(chunks.at(-1)?.response_metadata).toMatchObject({ usage: billed, quota })
    const result = await bound.invoke(history)
    expect(result.tool_calls).toMatchObject([
      { id: 'call-a', name: 'lookup', args: { q: '甲' } }, { id: 'call-b', name: 'lookup', args: { q: '乙' } }
    ])
    expect(result.response_metadata).toMatchObject({ usage: billed, quota })
    const bodies = fetchImpl.mock.calls.map(([url, init]) => {
      expect(url).toBe('https://cloud.example/api/v1/ai/chat/stream')
      expect(init?.headers).toMatchObject({ Authorization: 'Bearer test-access-token' })
      return cloudAiStreamRequestSchema.parse(JSON.parse(String(init?.body)))
    })
    expect(bodies.map(body => body.stepIndex)).toEqual([2, 3])
    expect(bodies[0]).toMatchObject({
      runId: 'cloud-run', tool_choice: { type: 'function', function: { name: 'lookup' } },
      tools: [{ type: 'function', function: { name: 'lookup', parameters: { properties: { q: { type: 'string' } } } } }],
      messages: [
        { role: 'system', content: '指令' },
        { role: 'user', content: [{ type: 'text', text: '图片' }, { type: 'image_url', image_url: { url: imageUrl } }] },
        { role: 'assistant', content: null, tool_calls: [{ id: 'before', function: { name: 'lookup', arguments: '{"q":"旧"}' } }] },
        { role: 'tool', name: 'lookup', tool_call_id: 'before', content: '旧结果' }
      ]
    })
    expect(JSON.stringify(model)).not.toContain(auth.accessToken)
  })

  it.each(['openai', 'anthropic', 'custom'] as const)('routes %s through the actual SDK at the configured endpoint', async preset => {
    const fetchImpl = vi.fn<typeof fetch>(async () => {
      if (preset === 'anthropic') return Response.json({
        id: 'm1', type: 'message', role: 'assistant', content: [{ type: 'text', text: '回复' }], model: 'claude-test',
        stop_reason: 'end_turn', stop_sequence: null, usage: { input_tokens: 11, output_tokens: 4 }
      })
      return Response.json({
        id: 'm2', object: 'chat.completion', created: 1, model: 'gpt-test',
        choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: '回复' } }],
        usage: { prompt_tokens: 11, completion_tokens: 4, total_tokens: 15 }
      })
    })
    const model = createAgentModel({
      provider: 'byok', apiKey: 'sk-test-key', baseUrl: 'https://example.test/proxy/v1', preset,
      model: preset === 'anthropic' ? 'claude-test' : 'gpt-test', fetchImpl
    }, { runId: 'run-model', stepIndex: 0 })
    expect(model).toBeInstanceOf(preset === 'anthropic' ? ChatAnthropic : ChatOpenAI)
    const result = await model.invoke('发起请求')
    expect(result.text).toBe('回复')
    expect(result.usage_metadata?.total_tokens).toBe(15)
    const [url, init] = fetchImpl.mock.calls[0]!
    expect(String(url)).toBe('https://example.test/proxy/v1/' + (preset === 'anthropic' ? 'messages' : 'chat/completions'))
    expect(init?.redirect).toBe('error')
    expect(String(init?.body)).not.toContain('sk-test-key')
  })
})

interface Reply {
  text?: string[]
  calls?: Array<{ name: string; args: Record<string, unknown> }>
}
type ScriptedCall = Reply | Error | ((tools: string[], signal?: AbortSignal) => Promise<Reply>)

class ScriptModel extends BaseChatModel<BaseChatModelCallOptions & { names?: string[] }> {
  readonly seen: Array<{ messages: BaseMessage[]; tools: string[] }> = []
  constructor(private readonly script: ScriptedCall[]) { super({}) }
  override _llmType() { return 'scripted' }
  override bindTools(tools: BindToolsInput[]) {
    return this.withConfig({ names: tools.map(input => convertToOpenAITool(input).function.name) })
  }
  override async _generate(): Promise<ChatResult> { throw new Error('expected streaming') }
  override async *_streamResponseChunks(messages: BaseMessage[], options: this['ParsedCallOptions']) {
    const tools = options.names ?? []
    this.seen.push({ messages, tools })
    const next = this.script.shift()
    if (!next) throw new Error('unexpected extra model step')
    if (next instanceof Error) throw next
    const reply = typeof next === 'function' ? await next(tools, options.signal) : next
    for (const text of reply.text ?? []) yield new ChatGenerationChunk({ text, message: new AIMessageChunk(text) })
    yield new ChatGenerationChunk({
      text: '', message: new AIMessageChunk({
        content: '',
        tool_call_chunks: reply.calls?.map(({ name, args }, index) => ({
          index, id: uuidv7(), name, args: JSON.stringify(args), type: 'tool_call_chunk'
        })),
        usage_metadata: { input_tokens: 11, output_tokens: 4, total_tokens: 15 }
      })
    })
  }
}

const readCall: Reply = { calls: [{ name: 'lookup', args: { q: '日记' } }] }
const planCall: Reply = { calls: [{ name: 'submit_plan', args: {
  summary: '汇总并建档', steps: [{ title: '检索', detail: '查找日记', toolHint: 'lookup' }]
} }] }
const writeCall = (count = 1, risky = false): Reply => ({ calls: [{ name: 'propose_note', args: { count, risky } }] })
const answer: Reply = { text: ['已经', '完成 [1]'] }
const docId = uuidv7()
const citation = { index: 1, docId, title: '日记', icon: null, blockId: null, snippet: '早晨', score: 0.99 }
const image = { id: 'img-1', name: '图.png', mimeType: 'image/png' as const, sizeBytes: 5, dataUrl: imageUrl }

function bundle(): AgentToolBundle {
  const proposals: AgentProposalAction[] = []
  let cited = false
  return {
    readTools: [tool(({ q }) => { cited = true; return '命中' + q + ' [1]' }, {
      name: 'lookup', description: '读日记', schema: z.object({ q: z.string() })
    })],
    writeTools: [tool(({ count, risky }) => {
      for (let i = 0; i < count; i++) {
        proposals.push(risky && i === count - 1 ? {
          kind: 'edit_document', id: uuidv7(), docId, docTitle: '日记', editMode: 'replace_full',
          summary: '替换', beforeMarkdown: '旧', afterMarkdown: '新', autoApplyEligible: false
        } : {
          kind: 'create_document', id: uuidv7(), title: '日记' + i, parentId: null, markdown: '早上好', autoApplyEligible: true
        })
      }
      return '已生成提案'
    }, {
      name: 'propose_note', description: '提议建档', schema: z.object({ count: z.int(), risky: z.boolean() })
    })],
    collectCitations: () => cited ? [citation] : [],
    drainProposals: () => proposals.splice(0),
    resetTurn: () => { proposals.length = 0; cited = false }
  }
}

function mockExecutor() {
  const executeProposal = vi.fn<AgentProposalExecutor['executeProposal']>(async (proposal, { approvedActionIds }, invoke) => {
    const executionId = uuidv7()
    for (const action of proposal.actions) {
      if (action.kind === 'mcp_tool_call' && approvedActionIds.includes(action.id)) {
        await invoke?.(action.serverId, action.toolName, action.args)
      }
    }
    return {
      executionId, approvedActionIds, rejectedActionIds: proposal.actions.filter(row => !approvedActionIds.includes(row.id)).map(row => row.id),
      appliedCount: approvedActionIds.length, failed: [], touchedDocIds: [docId], touchedCanvasIds: [], touchedDatabaseIds: [],
      rollback: { executionId, executedAt: Date.now(), summary: '可撤回', snapshotIds: [], createdDocIds: [docId],
        createdDatabaseIds: [], createdCanvasIds: [] }
    }
  })
  const rollback = vi.fn<AgentProposalExecutor['rollback']>(async () => ({ ok: true, restoredDocIds: [], removedIds: [docId] }))
  return { executeProposal, rollback }
}

function harness(script: ScriptedCall[], overrides: Partial<AgentServiceOptions> = {}) {
  const model = new ScriptModel(script)
  const executor = mockExecutor()
  const events: AgentStreamEvent[] = []
  const ai = new AiRuntime({ vaultRoot: root })
  let terminal = Promise.withResolvers<AgentStreamEvent>()
  const factory = vi.fn(() => model)
  const service = new AgentService({
    vaultRoot: root, ai, executor, createToolBundle: bundle, modelFactory: factory,
    emit: event => {
      events.push(event)
      if (['done', 'error', 'aborted', 'plan_interrupt', 'approval_interrupt'].includes(event.type)) terminal.resolve(event)
    },
    ...overrides
  })
  dispose.push(async () => { await service.dispose(); ai.dispose() })
  async function until<T extends AgentStreamEvent['type']>(type: T) {
    const event = await terminal.promise
    terminal = Promise.withResolvers<AgentStreamEvent>()
    expect(event, JSON.stringify(events).slice(-1500)).toMatchObject({ type })
    return event as Extract<AgentStreamEvent, { type: T }>
  }
  return { service, events, ai, until, model, executor, factory }
}

describe('AgentService on a real checkpointed StateGraph', () => {
  it('streams ReAct steps, deduplicates citations, totals tokens once per step and retains multi-turn history', async () => {
    const { service, events, until, model } = harness([readCall, readCall, answer, answer])
    const sessionId = service.createSession().id
    const skill = service.saveSkill(skillInput())
    const sent = service.sendMessage({
      sessionId, runId: 'read-run', prompt: '今天做了什么', skillId: skill.id, activeDocId: docId,
      contexts: [{ type: 'selection', docId, docTitle: '日记', text: '挂载的段落' }], images: [image]
    })
    expect(() => service.sendMessage({ sessionId, runId: 'duplicate', prompt: '另一个' })).toThrow('正在运行')
    const { message } = await until('done')
    expect(message).toMatchObject({ id: sent.assistantMessageId, content: '已经完成 [1]', status: 'done',
      usage: { inputTokens: 33, outputTokens: 12, totalTokens: 45 }, citations: [citation] })
    expect(events.filter(e => e.type === 'step').map(e => e.step.status)).toEqual(['running', 'done', 'running', 'done'])
    expect(events.filter(e => e.type === 'delta').map(e => e.delta)).toEqual(answer.text)
    expect(events.filter(e => e.type === 'usage').map(e => e.usage.totalTokens)).toEqual([15, 30, 45])
    expect(service.getUsageStats()).toMatchObject({ requestCountToday: 3, totalTokensAllTime: 45 })
    expect(service.getSession(sessionId)).toMatchObject({
      totalTokens: 45, messageCount: 2, status: 'completed', messages: [{ id: sent.userMessageId, images: [image] }, message]
    })
    expect(model.seen[1]?.messages.at(-1)?.text).toContain('命中日记')
    const human = model.seen[0]!.messages.at(-1)!
    expect(human.text).toContain('简述')
    expect(human.text).toContain('挂载的段落')
    expect(human.content).toMatchObject([{ type: 'text' }, { type: 'image_url', image_url: { url: imageUrl } }])
    expect(() => service.sendMessage({ sessionId, runId: 'read-run', prompt: '重复' })).toThrow('已提交')
    service.sendMessage({ sessionId, runId: 'next-run', prompt: '下一步' })
    await until('done')
    expect(model.seen[3]?.messages.map(item => item.text)).toContain('已经完成 [1]')
    expect(service.renameSession(sessionId, '日记回顾')).toMatchObject({ title: '日记回顾', totalTokens: 60, messageCount: 4 })
    await service.deleteSession(sessionId)
    expect(service.listSessions()).toEqual([])
  })

  it('restarts from a plan and again from a write, preserving images, step index, partial approval and rollback', async () => {
    const first = harness([readCall, planCall])
    const sessionId = first.service.createSession().id
    const ids = { sessionId, runId: 'plan-run' }
    const sent = first.service.sendMessage({ ...ids, prompt: '做个计划', mode: 'plan', images: [image] })
    const plan = (await first.until('plan_interrupt')).proposal
    expect(first.model.seen[0]?.tools).toEqual(['lookup', 'submit_plan'])
    expect(first.service.listSessions()[0]).toMatchObject({ hasPendingInterrupt: true, status: 'awaiting_plan', totalTokens: 30 })
    await first.service.dispose()

    const second = harness([writeCall(2)])
    expect(second.service.getSession(sessionId)?.messages.at(-1)?.planProposal).toEqual(plan)
    expect(() => second.service.resumeInterrupt({ ...ids, interruptId: 'stale', decision: 'approve' })).toThrow('失效')
    expect(() => second.service.sendMessage({ ...ids, prompt: '新任务' })).toThrow('待审批')
    second.service.resumeInterrupt({ ...ids, interruptId: plan.interruptId, decision: 'approve' })
    const proposal = (await second.until('approval_interrupt')).proposal
    expect(second.model.seen[0]?.tools).toEqual(['lookup', 'propose_note'])
    expect(second.factory).toHaveBeenCalledWith({ runId: ids.runId, stepIndex: 2 })
    expect(JSON.stringify(second.model.seen[0]?.messages)).toContain(imageUrl)
    expect(second.executor.executeProposal).not.toHaveBeenCalled()
    await second.service.dispose()

    const third = harness([answer])
    const approved = proposal.actions[1]!.id
    const decision = { ...ids, interruptId: proposal.interruptId, decision: 'approve' as const }
    expect(() => third.service.resumeInterrupt({ ...decision, approvedActionIds: ['forged'] })).toThrow('有效')
    third.service.resumeInterrupt({ ...decision, approvedActionIds: [approved] })
    const { message } = await third.until('done')
    expect(third.executor.executeProposal).toHaveBeenCalledOnce()
    expect(third.executor.executeProposal).toHaveBeenCalledWith(proposal, { approvedActionIds: [approved] }, expect.any(Function))
    expect(message).toMatchObject({
      id: sent.assistantMessageId, usage: { totalTokens: 60 }, citations: [citation],
      executionResult: { approvedActionIds: [approved], rejectedActionIds: [proposal.actions[0]!.id], appliedCount: 1 }
    })
    expect(third.events.some(event => event.type === 'execution_result')).toBe(true)
    expect(third.service.getUsageStats().requestCountToday).toBe(4)
    expect(third.service.getSession(sessionId)).toMatchObject({ status: 'completed', hasPendingInterrupt: false, totalTokens: 60 })
    expect(() => third.service.resumeInterrupt(decision)).toThrow('没有')
    await third.service.rollbackExecution(message.executionResult!.executionId)
    expect(third.service.getSession(sessionId)?.messages.at(-1)?.executionResult?.rollback?.rolledBack).toBe(true)
  })
})

describe('plan, approval and execution boundaries', () => {
  it('rejects a plan with feedback, prevents hallucinated writes in planning, and waits for a revised plan', async () => {
    const { model, service, until, executor } = harness([writeCall(), planCall, planCall, answer])
    const sessionId = service.createSession().id
    const ids = { sessionId, runId: 'revise-plan' }
    service.sendMessage({ ...ids, prompt: '先规划', mode: 'plan' })
    const first = (await until('plan_interrupt')).proposal
    expect(model.seen[1]?.messages.at(-1)?.text).toContain('不能使用')
    service.resumeInterrupt({ ...ids, interruptId: first.interruptId, decision: 'reject', feedback: '只回顾周一' })
    const second = (await until('plan_interrupt')).proposal
    expect(second.interruptId).not.toBe(first.interruptId)
    expect(model.seen[2]?.messages.at(-1)?.text).toContain('只回顾周一')
    expect(model.seen[2]?.tools).not.toContain('propose_note')
    service.resumeInterrupt({ ...ids, interruptId: second.interruptId, decision: 'approve' })
    expect((await until('done')).message.steps?.[0]?.status).toBe('error')
    expect(executor.executeProposal).not.toHaveBeenCalled()
  })

  it('does not execute rejected writes and reinjects feedback before generating the replacement', async () => {
    const { model, service, until, executor } = harness([writeCall(), writeCall(), answer])
    const ids = { sessionId: service.createSession().id, runId: 'write-reject' }
    service.sendMessage({ ...ids, prompt: '提议修改' })
    const first = (await until('approval_interrupt')).proposal
    service.resumeInterrupt({ ...ids, interruptId: first.interruptId, decision: 'reject',
      approvedActionIds: [first.actions[0]!.id], feedback: '换个标题' })
    const revised = (await until('approval_interrupt')).proposal
    expect(executor.executeProposal).not.toHaveBeenCalled()
    expect(model.seen[1]?.messages.at(-1)?.text).toContain('换个标题')
    expect(() => service.resumeInterrupt({ ...ids, interruptId: revised.interruptId, decision: 'approve' })).toThrow('勾选')
    service.resumeInterrupt({ ...ids, interruptId: revised.interruptId, decision: 'approve',
      approvedActionIds: [revised.actions[0]!.id] })
    await until('done')
    expect(executor.executeProposal).toHaveBeenCalledOnce()
    expect(model.seen[2]?.messages.at(-1)?.text).toContain('appliedCount')
  })

  it('light trust auto-applies a safe batch and pauses the whole next batch if one action is risky', async () => {
    const { ai, service, until, executor } = harness([writeCall(2), writeCall(2, true), answer])
    await ai.updateSettings({ trustMode: 'light_trust' })
    const ids = { sessionId: service.createSession().id, runId: 'light-trust' }
    service.sendMessage({ ...ids, prompt: '新建并修改' })
    const { proposal } = await until('approval_interrupt')
    expect(executor.executeProposal).toHaveBeenCalledOnce()
    expect(executor.executeProposal.mock.calls[0]?.[1].approvedActionIds).toHaveLength(2)
    expect(proposal.actions.map(action => action.kind)).toEqual(['create_document', 'edit_document'])
    service.resumeInterrupt({ ...ids, interruptId: proposal.interruptId, decision: 'reject' })
    await until('done')
    expect(executor.executeProposal).toHaveBeenCalledOnce()
  })

  it('reserves the final call for a summary and never runs tools the model invents after the cap', async () => {
    const { ai, service, until, executor, model } = harness([readCall, writeCall()])
    await ai.updateSettings({ maxStepsPerRun: 2 })
    service.sendMessage({ sessionId: service.createSession().id, runId: 'cap-test', prompt: '继续检索' })
    const { message } = await until('done')
    expect(model.seen).toHaveLength(2)
    expect(model.seen[1]?.tools).toEqual([])
    expect(model.seen[1]?.messages[0]?.text).toContain('不再调用任何工具')
    expect(message.content).toContain('步数上限')
    expect(executor.executeProposal).not.toHaveBeenCalled()
  })

  it('trims old tool exchanges as groups without losing the system instruction, mounted context or latest reply', () => {
    const messages: BaseMessage[] = [new SystemMessage('固定系统指令'), new HumanMessage({ id: 'current', content: '@日记' })]
    for (let i = 0; i < 60; i++) {
      messages.push(new AIMessage({ content: '', tool_calls: [{ id: String(i), name: 'lookup', args: {} }] }),
        new ToolMessage({ content: '旧工具返回'.repeat(100), tool_call_id: String(i) }))
    }
    messages.push(new HumanMessage('改用最近一周'))
    const trimmed = trimContext(messages, 'current', 1500)
    expect(trimmed.length).toBeLessThanOrEqual(80)
    expect(trimmed.map(message => message.text)).toEqual(expect.arrayContaining(['固定系统指令', '@日记', '改用最近一周']))
    expect(trimmed.reduce((total, item) => total + item.text.length, 0)).toBeLessThanOrEqual(1500)
    expect(trimmed.some(item => ToolMessage.isInstance(item))).toBe(true)
    trimmed.forEach((item, index) => {
      if (ToolMessage.isInstance(item)) expect(trimmed[index - 1]).toMatchObject({ tool_calls: [{ id: item.tool_call_id }] })
    })
  })

  it('aborts a hung provider without late events, independently of another running session', async () => {
    const waiting = Promise.withResolvers<AbortSignal | undefined>()
    const { service, until, events } = harness([async (_, signal) => {
      waiting.resolve(signal)
      return new Promise<Reply>(() => {})
    }, answer])
    const first = service.createSession().id
    const second = service.createSession().id
    service.sendMessage({ sessionId: first, runId: 'hung-run', prompt: '等待' })
    const signal = await waiting.promise
    service.sendMessage({ sessionId: second, runId: 'other-run', prompt: '回复' })
    expect((await until('done')).sessionId).toBe(second)
    service.abortRun(first)
    expect((await until('aborted')).sessionId).toBe(first)
    expect(signal?.aborted).toBe(true)
    expect(service.getSession(first)?.messages.at(-1)?.status).toBe('aborted')
    expect(events.filter(item => item.sessionId === first).map(item => item.type)).toEqual(['status', 'status', 'aborted'])
    await service.dispose()
  })

  it('cancels suspended writes and rejects subsequent approval', async () => {
    const { service, until, executor } = harness([writeCall()])
    const ids = { sessionId: service.createSession().id, runId: 'cancel-paused' }
    service.sendMessage({ ...ids, prompt: '建档' })
    const pause = await until('approval_interrupt')
    service.abortRun(ids.sessionId)
    await until('aborted')
    expect(service.getSession(ids.sessionId)?.hasPendingInterrupt).toBe(false)
    const checkpointer = new SqliteCheckpointSaver(root)
    dispose.push(() => checkpointer.close())
    expect(await checkpointer.getTuple({ configurable: { thread_id: ids.sessionId } })).toBeUndefined()
    expect(() => service.resumeInterrupt({ ...ids, interruptId: pause.proposal.interruptId, decision: 'approve' })).toThrow('没有')
    expect(executor.executeProposal).not.toHaveBeenCalled()
  })

  it('translates unsupported images to Chinese without leaking upstream details', async () => {
    const { service, until } = harness([new Error('model does not support image_url sk-test-secret')])
    const sessionId = service.createSession().id
    service.sendMessage({ sessionId, runId: 'image-test', prompt: '描述图片', images: [image] })
    const { message } = await until('error')
    expect(message).toBe('当前所选模型不支持图片识别，请切换支持视觉的模型（如 GPT-4o / Claude / Qwen-VL）后重试')
    expect(service.getSession(sessionId)?.messages.at(-1)?.error).toBe(message)
  })
})

const remoteServer: McpServerConfig = {
  id: 'remote', name: '本地服务', enabled: true, transport: 'stdio', command: 'node',
  args: ['my server.js'], requireApproval: true
}
const webServer: McpServerConfig = {
  id: 'web', name: '网络服务', enabled: true, transport: 'http', url: 'https://example.test/mcp',
  headers: { Authorization: 'fake-secret' }, requireApproval: false
}

function sampleMcp() {
  const applied = vi.fn((value: string) => '已查询：' + value)
  const closed = vi.fn(async () => {})
  const remote = tool(({ q }) => applied(q), { name: 'lookup', description: '远程查询', schema: z.object({ q: z.string() }) })
  const create = vi.fn<McpClientFactory>(options => ({
    listTools: async () => {
      if ('bad' in options.servers) throw new Error('upstream fake-secret')
      return [remote]
    },
    close: closed
  }))
  const manager = new McpManager(create)
  dispose.push(() => manager.dispose())
  return { manager, create, applied, closed }
}

describe('MCP isolation and approval boundaries', () => {
  it('connects only enabled servers, isolates failures and validates the executable before launch', async () => {
    const { manager, create, applied, closed } = sampleMcp()
    await manager.configure([
      remoteServer, { ...webServer, id: 'bad' }, { ...remoteServer, id: 'disabled', enabled: false },
      { ...remoteServer, id: 'unsafe', command: 'node; echo unsafe' }, webServer
    ])
    expect(create).not.toHaveBeenCalled()
    const actions: AgentProposalAction[] = []
    const tools = await manager.getTools(action => actions.push(action))
    expect(create).toHaveBeenCalledTimes(3)
    expect(create.mock.calls[0]?.[0].servers.remote).toMatchObject({ command: 'node', args: ['my server.js'] })
    expect(create.mock.calls[1]?.[0].servers.bad).toMatchObject({ url: webServer.url, headers: webServer.headers })
    expect(manager.listMcpStatus()).toMatchObject([
      { connected: true, toolCount: 1 }, { connected: false, error: expect.stringContaining('连接失败') },
      { enabled: false, connected: false }, { connected: false, error: expect.stringContaining('启动命令') },
      { connected: true, toolCount: 1 }
    ])
    expect(JSON.stringify(manager.listMcpStatus())).not.toContain('fake-secret')
    expect(tools).toHaveLength(2)
    expect(new Set(tools.map(item => item.name)).size).toBe(2)
    await tools[0]!.invoke({ q: '待审' })
    expect(applied).not.toHaveBeenCalled()
    expect(actions).toMatchObject([{
      kind: 'mcp_tool_call', serverId: 'remote', toolName: 'lookup', args: { q: '待审' }, autoApplyEligible: false
    }])
    expect(await tools[1]!.invoke({ q: '直接' })).toBe('已查询：直接')
    expect(applied).toHaveBeenCalledOnce()
    await manager.configure([])
    expect(closed).toHaveBeenCalledTimes(3)
    await expect(tools[0]!.invoke({ q: '不可用' })).rejects.toThrow('已变更')
  })

  it.each([
    { command: 'bash', args: ['-c', 'run'] },
    { command: 'node', args: ['-e', 'code'] },
    { command: 'npx', args: ['x;echo'] },
    { command: 'node\0', args: [] },
    { command: 'node', args: ['server.js'], env: { NODE_OPTIONS: '--require=foo' } },
    { transport: 'http' as const, url: 'file:///tmp/local' },
    { transport: 'http' as const, url: 'https://secret:password@example.test' }
  ])('blocks unsafe configuration before launching a transport %#', async patch => {
    const { manager, create } = sampleMcp()
    const status = await manager.testServer({ ...remoteServer, ...patch })
    expect(status.connected).toBe(false)
    expect(status.error).toBeTruthy()
    expect(create).not.toHaveBeenCalled()
  })

  it('releases probe clients on discovery and on the ten second deadline', async () => {
    const { manager, closed } = sampleMcp()
    expect(await manager.testServer(remoteServer)).toMatchObject({ connected: true, toolCount: 1 })
    expect(closed).toHaveBeenCalledOnce()
    expect(manager.listMcpStatus()).toEqual([])
    vi.useFakeTimers()
    const stalled = new McpManager(() => ({ listTools: () => new Promise(() => {}), close: closed }))
    const result = stalled.testServer(webServer)
    await vi.advanceTimersByTimeAsync(10_000)
    expect(await result).toMatchObject({ connected: false, error: 'MCP 连接超时' })
    expect(closed).toHaveBeenCalledTimes(2)
    await stalled.dispose()
  })

  it('sends a wrapped call through the real approval gate and executor after a restart, even in light trust', async () => {
    const mcp = sampleMcp()
    const first = harness([async tools => {
      const name = tools.find(item => item.startsWith('mcp_'))!
      return { calls: [{ name, args: { q: '测试' } }] }
    }], { mcp: mcp.manager })
    await first.ai.updateSettings({ trustMode: 'light_trust', mcpServers: [remoteServer, { ...webServer, id: 'bad' }] })
    const ids = { sessionId: first.service.createSession().id, runId: 'mcp-run' }
    first.service.sendMessage({ ...ids, prompt: '调用外部工具' })
    const { proposal } = await first.until('approval_interrupt')
    expect(mcp.applied).not.toHaveBeenCalled()
    expect((await first.service.listMcpStatus())[1]?.connected).toBe(false)
    await first.service.dispose()
    const next = sampleMcp()
    const second = harness([answer], { mcp: next.manager })
    second.service.resumeInterrupt({ ...ids, decision: 'approve', interruptId: proposal.interruptId,
      approvedActionIds: [proposal.actions[0]!.id] })
    await second.until('done')
    expect(next.applied).toHaveBeenCalledExactlyOnceWith('测试')
    expect(second.model.seen[0]?.messages.at(-1)?.text).toContain('已查询：测试')
  })
})

// A tiny, offline JSON-RPC peer exercises the real v2 adapter and both transports.
function mcpReply(request: { id?: string | number; method: string }) {
  if (request.id === undefined) return null
  const base = { jsonrpc: '2.0', id: request.id }
  switch (request.method) {
    case 'initialize': return { ...base, result: {
      protocolVersion: '2025-11-25', capabilities: { tools: {} }, serverInfo: { name: 'fixture', version: '1' }
    } }
    case 'tools/list': return { ...base, result: { tools: [{
      name: 'echo', description: '本机回声', inputSchema: { type: 'object', properties: { q: { type: 'string' } } }
    }] } }
    case 'tools/call': return { ...base, result: { content: [{ type: 'text', text: 'MCP 回声' }] } }
    default: return { ...base, error: { code: -32601, message: 'Method not found' } }
  }
}

it('discovers and calls real stdio and loopback HTTP MCP servers, then releases both', async () => {
  const fixture = join(root, 'mcp fixture.mjs')
  writeFileSync(fixture, `
    import { createInterface } from 'node:readline'
    ${mcpReply.toString()}
    for await (const line of createInterface({ input: process.stdin })) {
      const reply = mcpReply(JSON.parse(line))
      if (reply) console.log(JSON.stringify(reply))
    }
  `)
  const server = createServer(async (request, response) => {
    if (request.method !== 'POST') return response.writeHead(405).end()
    if (request.headers.authorization !== 'fake-secret') return response.writeHead(401).end()
    request.setEncoding('utf8')
    let body = ''
    for await (const data of request) body += data
    const reply = mcpReply(JSON.parse(body))
    if (!reply) return response.writeHead(202).end()
    return response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(reply))
  })
  await new Promise<void>((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve))
  dispose.push(() => new Promise<void>(resolve => server.close(() => resolve())))
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('missing listener')
  const manager = new McpManager()
  dispose.push(() => manager.dispose())
  await manager.configure([
    { ...remoteServer, command: process.execPath, args: [fixture], requireApproval: false },
    { ...webServer, url: `http://127.0.0.1:${address.port}/mcp` }
  ])
  const tools = await manager.getTools(() => { throw new Error('unexpected approval') })
  expect(manager.listMcpStatus()).toMatchObject([
    { connected: true, toolCount: 1, tools: [{ name: 'echo' }] }, { connected: true, toolCount: 1, tools: [{ name: 'echo' }] }
  ])
  expect(tools).toHaveLength(2)
  for (const remote of tools) {
    expect(convertToOpenAITool(remote).function.parameters).toMatchObject({ properties: { q: { type: 'string' } } })
    expect(await remote.invoke({ q: '测试' })).toContain('MCP 回声')
  }
  await manager.dispose()
}, 15_000)

describe('real provider streams through AgentService', () => {
  it('keeps the original Cloud task ID, usage and step index after a restart with a new client request ID', async () => {
    const fetchImpl = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(sse(
        { toolCallDelta: { id: 'plan-1', index: 0, name: 'submit_plan', argumentsDelta: JSON.stringify(planCall.calls![0]!.args) } },
        { done: true, usage: { ...usage, billedTokens: 19, estimated: true }, quota }
      ))
      .mockResolvedValueOnce(sse({ delta: '云端完成' }, { done: true, usage: { ...usage, billedTokens: 18 }, quota }))
    function launch() {
      const ai = new AiRuntime({ vaultRoot: root, getCloudAuth: async () => auth, fetchImpl })
      dispose.push(() => ai.dispose())
      return harness([], { ai, modelFactory: undefined })
    }
    const first = launch()
    const sessionId = first.service.createSession().id
    first.service.sendMessage({ sessionId, runId: 'logical-run', prompt: '回顾', images: [image], mode: 'plan' })
    const plan = await first.until('plan_interrupt')
    await first.service.dispose()
    const second = launch()
    second.service.resumeInterrupt({ sessionId, runId: 'client-new', decision: 'approve', interruptId: plan.proposal.interruptId })
    const done = await second.until('done')
    expect(done).toMatchObject({ runId: 'client-new', quota, message: {
      content: '云端完成', usage: { inputTokens: 22, outputTokens: 8, totalTokens: 30, billedTokens: 37, estimated: true }
    } })
    const requests = fetchImpl.mock.calls.map(([, init]) => cloudAiStreamRequestSchema.parse(JSON.parse(String(init?.body))))
    expect(requests).toMatchObject([{ runId: 'logical-run', stepIndex: 0 }, { runId: 'logical-run', stepIndex: 1 }])
    expect(requests[1]?.messages.find(item => item.role === 'tool')?.tool_call_id).toBe('plan-1')
    expect(requests[1]?.tools?.some(item => item.function.name === 'submit_plan')).toBe(false)
    expect(JSON.stringify(requests[1]?.messages)).toContain(imageUrl)
    expect(second.service.getUsageStats()).toMatchObject({ requestCountToday: 2, totalTokensAllTime: 30 })
  })

  it.each(['openai', 'anthropic'] as const)('uses a Keychain-bound %s key to stream a tool call, consume its result and meter both steps', async preset => {
    let step = 0
    const fetchImpl = vi.fn<typeof fetch>(async () => {
      const lookup = ++step === 1
      if (preset === 'openai' && lookup) return sse(
        { choices: [{ index: 0, delta: { role: 'assistant', tool_calls: [
          { index: 0, id: 'call_1', type: 'function', function: { name: 'lookup', arguments: '{"q":' } }
        ] } }] },
        { choices: [{ index: 0, delta: { tool_calls: [{ index: 0, function: { arguments: '"日记"}' } }] } }] },
        { choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }] },
        { choices: [], usage: { prompt_tokens: 11, completion_tokens: 4, total_tokens: 15 } }, '[DONE]')
      if (preset === 'openai') return sse(
        { choices: [{ index: 0, delta: { role: 'assistant', content: 'BYOK 完成' } }] },
        { choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] },
        { choices: [], usage: { prompt_tokens: 11, completion_tokens: 4, total_tokens: 15 } }, '[DONE]')
      const frames = [
        { type: 'message_start', message: {
          type: 'message', role: 'assistant', id: 'msg_1', model: 'claude-test', content: [], usage: { input_tokens: 11, output_tokens: 1 }
        } },
        ...(lookup ? [
          { type: 'content_block_start', index: 0, content_block: { type: 'tool_use', id: 'call_1', name: 'lookup', input: {} } },
          { type: 'content_block_delta', index: 0, delta: { type: 'input_json_delta', partial_json: '{"q":' } },
          { type: 'content_block_delta', index: 0, delta: { type: 'input_json_delta', partial_json: '"日记"}' } }
        ] : [
          { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
          { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'BYOK 完成' } }
        ]),
        { type: 'content_block_stop', index: 0 },
        { type: 'message_delta', delta: { stop_reason: lookup ? 'tool_use' : 'end_turn', stop_sequence: null }, usage: { output_tokens: 4 } },
        { type: 'message_stop' }
      ]
      return new Response(frames.map(item => `event: ${item.type}\ndata: ${JSON.stringify(item)}\n\n`).join(''),
        { headers: { 'Content-Type': 'text/event-stream' } })
    })
    const ai = new AiRuntime({
      vaultRoot: root, fetchImpl,
      cipher: { encryptString: text => Buffer.from(text), decryptString: bytes => bytes.toString() }
    })
    dispose.push(() => ai.dispose())
    await ai.updateSettings({ provider: 'byok', byokPreset: preset })
    await ai.setByokApiKey('sk-offline-test-key')
    const { service, until } = harness([], { ai, modelFactory: undefined })
    const sessionId = service.createSession().id
    service.sendMessage({ sessionId, runId: 'byok-stream', prompt: '回答' })
    expect(await until('done')).toMatchObject({ message: {
      content: 'BYOK 完成', usage: { inputTokens: 22, outputTokens: 8, totalTokens: 30 },
      steps: [{ toolName: 'lookup', status: 'done', summary: '命中日记 [1]' }]
    } })
    expect(service.getUsageStats()).toMatchObject({ requestCountToday: 2, totalTokensAllTime: 30 })
    const followup = String(fetchImpl.mock.calls[1]?.[1]?.body)
    expect(followup).toContain('命中日记 [1]')
    expect(followup).toContain('call_1')
    const init = fetchImpl.mock.calls[0]![1]!
    const headers = new Headers(init.headers)
    expect(headers.get('Authorization')).toBe('Bearer sk-offline-test-key')
    if (preset === 'openai') expect(JSON.parse(String(init.body))).toMatchObject({ stream_options: { include_usage: true } })
    await service.dispose()
    expect(readFileSync(join(root, '.hjmnote', 'agent-sessions.db')).includes('sk-offline-test-key')).toBe(false)
  })
})

describe('failure and replay safeguards', () => {
  it('never executes partial JSON accepted by a streaming preview', async () => {
    const ai = new AiRuntime({
      vaultRoot: root, getCloudAuth: async () => auth, fetchImpl: async () => sse(
        { toolCallDelta: { index: 0, id: 'broken-id', name: 'propose_note', argumentsDelta: '{"count":1,"risky":false' } },
        { done: true, usage, quota }
      )
    })
    dispose.push(() => ai.dispose())
    await ai.updateSettings({ trustMode: 'light_trust' })
    const { service, executor, until } = harness([], { ai, modelFactory: undefined })
    service.sendMessage({ sessionId: service.createSession().id, runId: 'broken-call', prompt: '拟稿' })
    expect((await until('error')).message).toContain('参数不完整')
    expect(executor.executeProposal).not.toHaveBeenCalled()
    expect(service.getUsageStats().requestCountToday).toBe(1)
  })

  it('retains pending reviews through a disabled-provider retry and observes a stricter policy on resume', async () => {
    const { service, executor, ai, until } = harness([planCall, writeCall(), answer])
    await ai.updateSettings({ trustMode: 'light_trust' })
    const ids = { sessionId: service.createSession().id, runId: 'changed-policy' }
    service.sendMessage({ ...ids, prompt: '建档', mode: 'plan' })
    const { proposal } = await until('plan_interrupt')
    const approve = { ...ids, decision: 'approve' as const, interruptId: proposal.interruptId }
    await ai.updateSettings({ enabled: false })
    service.resumeInterrupt(approve)
    expect((await until('error')).message).toContain('已关闭')
    expect(service.getSession(ids.sessionId)?.hasPendingInterrupt).toBe(true)
    await ai.updateSettings({ enabled: true, trustMode: 'strict' })
    service.resumeInterrupt(approve)
    const write = await until('approval_interrupt')
    expect(executor.executeProposal).not.toHaveBeenCalled()
    await ai.updateSettings({ trustMode: 'light_trust' })
    service.resumeInterrupt({ ...ids, decision: 'reject', interruptId: write.proposal.interruptId })
    await until('done')
    expect(executor.executeProposal).not.toHaveBeenCalled()
  })

  it('does not send an approved MCP request to an endpoint changed after the proposal', async () => {
    const remote = sampleMcp()
    const { service, until, ai } = harness([async tools => ({
      calls: [{ name: tools.find(name => name.startsWith('mcp_'))!, args: { q: '测试' } }]
    })], { mcp: remote.manager })
    await ai.updateSettings({ mcpServers: [remoteServer] })
    const ids = { sessionId: service.createSession().id, runId: 'mcp-changed' }
    service.sendMessage({ ...ids, prompt: '远程' })
    const { proposal } = await until('approval_interrupt')
    await ai.updateSettings({ mcpServers: [{ ...remoteServer, args: ['changed.js'] }] })
    service.resumeInterrupt({ ...ids, interruptId: proposal.interruptId, decision: 'approve',
      approvedActionIds: [proposal.actions[0]!.id] })
    expect((await until('error')).message).toContain('重新审批')
    expect(remote.applied).not.toHaveBeenCalled()
  })

  it('returns from a timed-out probe even when the adapter close awaits a stalled handshake', async () => {
    vi.useFakeTimers()
    const closing = Promise.withResolvers<void>()
    const close = vi.fn(() => closing.promise)
    const manager = new McpManager(() => ({ listTools: () => new Promise(() => {}), close }))
    const probe = manager.testServer(remoteServer)
    await vi.advanceTimersByTimeAsync(10_000)
    expect(await probe).toMatchObject({ connected: false, error: 'MCP 连接超时' })
    expect(close).toHaveBeenCalledOnce()
    closing.resolve()
    await manager.dispose()
  })

  it('cancels a pending credential lookup and releases the sidecar on disposal', async () => {
    const waiting = Promise.withResolvers<void>()
    const ai = new AiRuntime({ vaultRoot: root, getCloudAuth: () => {
      waiting.resolve()
      return new Promise(() => {})
    } })
    dispose.push(() => ai.dispose())
    const { service, until } = harness([], { ai, modelFactory: undefined })
    const sessionId = service.createSession().id
    service.sendMessage({ sessionId, runId: 'auth-dispose', prompt: '等待登录' })
    await waiting.promise
    await service.dispose()
    await until('aborted')
    expect(openStore().getSession(sessionId)?.status).toBe('aborted')
    expect(() => service.sendMessage({ sessionId, runId: 'disposed', prompt: '重试' })).toThrow('关闭')
  })
})

describe('vault lifetime, prompt isolation and rollback durability', () => {
  it('does not close the database while an approved atomic write is still committing', async () => {
    const started = Promise.withResolvers<void>()
    const finish = Promise.withResolvers<void>()
    const executor = mockExecutor()
    const { service, ai, events } = harness([writeCall()], {
      executor: { ...executor, async executeProposal(...args) {
        started.resolve()
        await finish.promise
        return executor.executeProposal(...args)
      } }
    })
    await ai.updateSettings({ trustMode: 'light_trust' })
    const sessionId = service.createSession().id
    service.sendMessage({ sessionId, runId: 'commit-pending', prompt: '新建' })
    await started.promise
    const closing = service.dispose()
    await new Promise<void>(resolve => setImmediate(resolve))
    finish.resolve()
    await closing
    const message = openStore().getSession(sessionId)?.messages.at(-1)
    expect(message?.status).toBe('aborted')
    expect(message?.executionResult?.rollback?.createdDocIds).toEqual([docId])
    expect(events.at(-1)?.type).toBe('aborted')
  })

  it('keeps a rollback visible when performed while the summary is still streaming', async () => {
    const finish = Promise.withResolvers<Reply>()
    const started = Promise.withResolvers<void>()
    const { service, ai, until, executor } = harness([writeCall(), async () => {
      started.resolve()
      return finish.promise
    }])
    await ai.updateSettings({ trustMode: 'light_trust' })
    const sessionId = service.createSession().id
    service.sendMessage({ sessionId, runId: 'rollback-live', prompt: '新建' })
    await started.promise
    const id = service.getSession(sessionId)!.messages.at(-1)!.executionResult!.executionId
    await Promise.all([service.rollbackExecution(id), service.rollbackExecution(id)])
    finish.resolve(answer)
    const done = await until('done')
    expect(executor.rollback).toHaveBeenCalledOnce()
    expect(done.message.executionResult?.rollback?.rolledBack).toBe(true)
    expect(service.getSession(sessionId)?.messages.at(-1)?.executionResult?.rollback?.rolledBack).toBe(true)
  })

  it('keeps cancelled requests out of future prompts and validates image metadata before inserting a turn', async () => {
    const { service, model, until } = harness([answer])
    const sessionId = service.createSession().id
    expect(() => service.sendMessage({ sessionId, runId: 'bad-image', prompt: '图',
      images: [{ ...image, mimeType: 'image/jpeg' }] })).toThrow('图片类型')
    expect(service.getSession(sessionId)?.messageCount).toBe(0)
    service.sendMessage({ sessionId, runId: 'unused-run', prompt: '不应发送' })
    service.abortRun(sessionId)
    await until('aborted')
    service.sendMessage({
      sessionId, runId: 'large-context', prompt: '保留指令',
      contexts: Array.from({ length: 16 }, (_, i) => ({
        type: 'selection' as const, docId: uuidv7(), docTitle: '挂载资料' + i, text: '"\n'.repeat(8000)
      }))
    })
    await until('done')
    const messages = model.seen[0]!.messages
    expect(messages.map(item => item.text).join()).not.toContain('不应发送')
    expect(messages.at(-1)?.text).toContain('挂载资料15')
    expect(messages.at(-1)?.text).toContain('保留指令')
    expect(messages.at(-1)!.text.length).toBeLessThan(64_000)
  })
})
