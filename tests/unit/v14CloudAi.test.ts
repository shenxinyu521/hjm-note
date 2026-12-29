import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import type { CloudOptions, CloudServer, CreateCloudServer } from '../../server/src/types.js'
import { streamCloudProxy } from '../../src/main/features/ai/providers/streamProviders'
import type {
  AiCloudQuota, AiTokenUsage, AiToolDefinition, CloudAiMessage, CloudAiStreamRequest
} from '../../src/shared/contracts/ai'
import type {
  AdminAuditEntry, AdminOverviewStats, AdminRuntimeConfig, AdminUpdateRuntimeConfigInput, AdminUpdateUserInput,
  AdminUserRow, AuthSessionResponse, CloudUserProfile, SyncPullResponse
} from '../../src/shared/contracts/sync'

// The root composite project excludes the separately compiled server implementation.
const { createCloudServer } = await vi.importActual<{ createCloudServer: CreateCloudServer }>('../../server/src/app')
const { estimateTokensFromText, estimateTokensFromMessages } = await vi.importActual<{
  estimateTokensFromText(text: string): number
  estimateTokensFromMessages(messages: CloudAiMessage[], tools?: AiToolDefinition[]): number
}>('../../server/src/ai/tokens')

const adminEmail = 'admin@example.com'
const authInput = (email: string) => ({ email, password: 'v14-password', deviceName: 'Mac', platform: 'darwin' })
const question: CloudAiMessage[] = [{ role: 'user', content: '你好' }]
const image = 'data:image/png;base64,AAAA'
const tools: AiToolDefinition[] = [{
  type: 'function', function: { name: 'search', description: '搜索', parameters: {
    type: 'object', properties: { term: { type: 'string' } }, required: ['term']
  } }
}]
const frame = (value: object) => 'data: ' + JSON.stringify(value) + '\r\n\r\n'
const delta = (content: string) => frame({ choices: [{ delta: { content } }] })
const responseText = (delta: string) => frame({ type: 'response.output_text.delta', delta })
const responseCompleted = (usage?: object) => frame({ type: 'response.completed', response: { usage } })
const done = 'data: [DONE]\r\n\r\n'
const fragmentedResponse = (payload: string) => new Response(new ReadableStream<Uint8Array>({
  start(controller) {
    for (const byte of Buffer.from(payload)) controller.enqueue(Uint8Array.of(byte))
    controller.close()
  }
}))
const completion = (inputTokens = 4, outputTokens = 2) => new Response(responseText('回答') +
  responseCompleted({ input_tokens: inputTokens, output_tokens: outputTokens, total_tokens: inputTokens + outputTokens }))
const chatCompletion = (inputTokens = 4, outputTokens = 2) => new Response(delta('回答') +
  frame({ choices: [{ delta: {}, finish_reason: 'stop' }] }) +
  frame({ choices: [], usage: {
    prompt_tokens: inputTokens, completion_tokens: outputTokens, total_tokens: inputTokens + outputTokens
  } }) + done)

let cloud: CloudServer
let dir: string
let time: number

beforeEach(() => {
  dir = mkdtempSync(join(process.cwd(), '.v14-cloud-'))
  time = Date.parse('2026-12-28T15:59:30Z')
})
afterEach(() => {
  cloud?.close()
  rmSync(dir, { recursive: true, force: true })
})

function start(options: CloudOptions = {}) {
  cloud?.close()
  cloud = createCloudServer({
    now: () => time, fetchImpl: async () => completion(), ...options,
    env: {
      DATA_DIR: dir, JWT_SECRET: 'test-only-secret-v14-cloud-metering', ADMIN_EMAILS: adminEmail,
      AI_PROXY_ENABLED: 'true', AI_UPSTREAM_MODEL: 'cloud-model', AI_UPSTREAM_API_KEY: 'private-key',
      AI_UPSTREAM_BASE_URL: 'https://upstream.example/v1/', ...options.env
    }
  })
  return cloud.db
}

async function request(path: string, auth?: AuthSessionResponse, body?: unknown,
  method = body === undefined ? 'GET' : 'POST', accept = path === '/ai/chat/stream' ? 'text/event-stream' : 'application/json') {
  return cloud.app.request('/api/v1' + path, {
    method, body: JSON.stringify(body), headers: {
      ...(auth && { Authorization: 'Bearer ' + auth.accessToken }),
      ...(body !== undefined && { 'Content-Type': 'application/json' }),
      ...(accept && { Accept: accept })
    }
  })
}

async function read<T>(response: Promise<Response>, status = 200): Promise<T> {
  const res = await response
  expect(res.status).toBe(status)
  return await res.json() as T
}

const register = (email = adminEmail) => read<AuthSessionResponse>(request('/auth/register', undefined, authInput(email)))
const quota = (user: AuthSessionResponse) => read<AiCloudQuota>(request('/ai/quota', user))
const overview = (admin: AuthSessionResponse) => read<AdminOverviewStats>(request('/admin/overview', admin))
const edit = (admin: AuthSessionResponse, user: AuthSessionResponse, patch: AdminUpdateUserInput) =>
  read<AdminUserRow>(request('/admin/users/' + user.user.id, admin, patch, 'PATCH'))
const configure = (admin: AuthSessionResponse, patch: AdminUpdateRuntimeConfigInput) =>
  read<AdminRuntimeConfig>(request('/admin/config', admin, patch, 'PATCH'))
const chat = (user: AuthSessionResponse, options: Partial<CloudAiStreamRequest> = {}) =>
  request('/ai/chat/stream', user, { messages: question, ...options })

async function registerChatRelay() {
  const admin = await register()
  await configure(admin, { aiProviders: [{ id: 'custom', apiMode: 'chat' }] })
  return admin
}

async function frames(response: Response | Promise<Response>): Promise<unknown[]> {
  const res = await response
  expect(res.status).toBe(200)
  expect(res.headers.get('content-type')).toContain('text/event-stream')
  return (await res.text()).trim().split('\n\n').map(line => JSON.parse(line.slice(6)) as unknown)
}

function diagnostic(call: unknown[] | undefined, source: 'upstream' | 'stream'): unknown {
  expect(call?.[0]).toBe('[cloud-ai] ' + source + ' error')
  expect(call?.[1]).toMatch(/^\{[^\r\n]*\}$/)
  return JSON.parse(String(call?.[1])) as unknown
}

async function generate(user: AuthSessionResponse, options: Partial<CloudAiStreamRequest> = {}) {
  const last = (await frames(chat(user, options))).at(-1)
  expect(last).toMatchObject({ done: true, usage: expect.anything(), quota: expect.anything() })
  return last as { usage: AiTokenUsage; quota: AiCloudQuota; finishReason?: string }
}

describe('cloud.db v2 migration and configuration', () => {
  it('defaults missing protocols to Responses, persists custom Chat across restarts and locks official providers', async () => {
    const fetchImpl = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(completion()).mockResolvedValueOnce(chatCompletion()).mockResolvedValueOnce(completion())
    const db = start({ fetchImpl })
    const user = await register()
    const settings = () => read<AdminRuntimeConfig>(request('/admin/config', user))
    const modes = (config: AdminRuntimeConfig) => config.aiProviders?.map(p => [p.id, p.apiMode])
    const defaults = [['deepseek', 'responses'], ['openai', 'responses'], ['custom', 'responses']]
    expect(modes(await settings())).toEqual(defaults)
    db.exec(`UPDATE runtime_config SET ai_providers_json = json_remove(
      json_set(ai_providers_json, '$[0].apiMode', 'chat', '$[1].apiMode', 'chat'), '$[2].apiMode')`)
    expect(modes(await settings())).toEqual(defaults)
    await generate(user)
    expect(fetchImpl.mock.calls[0]?.[0]).toBe('https://upstream.example/v1/responses')
    expect(JSON.parse(String(fetchImpl.mock.calls[0]?.[1]?.body))).toMatchObject({ store: false })
    expect((await request('/admin/config', user, { aiProviders: [{ id: 'custom', apiMode: 'invalid' }] }, 'PATCH')).status).toBe(400)
    const saved = await configure(user, {
      aiProviders: [{ id: 'deepseek', apiMode: 'chat' }, { id: 'openai', apiMode: 'chat' }, { id: 'custom', apiMode: 'chat' }]
    })
    expect(modes(saved)).toEqual([['deepseek', 'responses'], ['openai', 'responses'], ['custom', 'chat']])
    await configure(user, { aiProviders: [{ id: 'custom', label: '兼容渠道' }] })
    start({ fetchImpl })
    expect(modes(await settings())).toEqual(modes(saved))
    await generate(user)
    expect(fetchImpl.mock.calls[1]?.[0]).toBe('https://upstream.example/v1/chat/completions')
    expect(new Headers(fetchImpl.mock.calls[1]?.[1]?.headers).get('authorization')).toBe('Bearer private-key')
    expect(modes(await configure(user, { aiProviders: [{ id: 'custom', apiMode: 'responses' }] }))).toEqual(defaults)
    await generate(user)
    expect(fetchImpl.mock.calls[2]?.[0]).toBe('https://upstream.example/v1/responses')
  })

  it('initializes and backfills the catalog using the stored currency without repricing saved models', async () => {
    const db = start({ env: {
      AI_BILLING_CURRENCY: 'USD', AI_UPSTREAM_BASE_URL: 'https://api.deepseek.com/v1', AI_UPSTREAM_MODEL: 'deepseek-flash'
    } })
    const user = await register()
    const settings = () => read<AdminRuntimeConfig>(request('/admin/config', user))
    const initial = await settings()
    expect(initial).toMatchObject({
      aiBillingCurrency: 'USD', aiInputPricePerMillionCny: 0.3, aiCacheHitPricePerMillion: 0.006, aiOutputPricePerMillionCny: 1.2
    })
    expect(initial.aiModels?.map(m => [m.id, m.inputPricePerMillion, m.cacheHitPricePerMillion, m.outputPricePerMillion])).toEqual([
      ['deepseek-flash', 0.3, 0.006, 1.2], ['deepseek-v4-pro', 1.32, 0.044, 3.96],
      ['gpt-6-luna', 0.1, 0.01, 0.5], ['gpt-6.1-terra', 1, 0.05, 5], ['gpt-6.2-sol', 2, 0.1, 10], ['gpt-6.3-astra', 8, 0.4, 40]
    ])
    db.exec("UPDATE runtime_config SET ai_models_json = '[]'")
    start({ env: { AI_BILLING_CURRENCY: 'CNY' } })
    expect((await settings()).aiModels).toEqual(initial.aiModels)
    await configure(user, { aiModels: initial.aiModels?.map(m => m.id === 'gpt-6.3-astra' ? { ...m, outputPricePerMillion: 37 } : m) })
    start()
    expect((await settings()).aiModels?.find(m => m.id === 'gpt-6.3-astra')?.outputPricePerMillion).toBe(37)
  })

  it('upgrades populated v1 tables, preserves accounts, secrets, counts and sync data, and restarts idempotently', async () => {
    const db = start()
    const admin = await register()
    await read(request('/sync/push', admin, { vaultId: 'vault', clientCursor: 0, mutations: [{
      entityType: 'document', entityId: 'paper', baseRevision: 0, clientRevision: 1,
      updatedAt: time, deletedAt: null, payload: { title: '存量数据' }
    }] }))
    db.prepare(`INSERT INTO ai_usage_daily (user_id, day_key, request_count, created_at, updated_at)
      VALUES (?, '2026-12-28', 3, ?, ?)`).run(admin.user.id, time, time)
    const savedKey = db.prepare('SELECT ai_key_encrypted FROM runtime_config').get()
    // Restore the exact pre-metering table shapes on this disposable populated database.
    db.exec(`DROP TABLE ai_usage_ledger;
      ALTER TABLE users DROP COLUMN ai_daily_token_quota;
      ALTER TABLE users DROP COLUMN ai_bonus_tokens;
      ALTER TABLE users DROP COLUMN ai_unlimited;
      ALTER TABLE users DROP COLUMN ai_credit_balance_micros;
      ALTER TABLE users DROP COLUMN ai_credit_spent_micros;
      ALTER TABLE runtime_config DROP COLUMN ai_default_daily_token_quota;
      ALTER TABLE runtime_config DROP COLUMN ai_output_token_weight;
      ALTER TABLE runtime_config DROP COLUMN ai_input_price_per_million_cny;
      ALTER TABLE runtime_config DROP COLUMN ai_cache_hit_price_per_million;
      ALTER TABLE runtime_config DROP COLUMN ai_output_price_per_million_cny;
      ALTER TABLE runtime_config DROP COLUMN ai_max_steps_per_run;
      ALTER TABLE runtime_config DROP COLUMN ai_billing_currency;
      ALTER TABLE runtime_config DROP COLUMN ai_default_credit_balance_micros;
      ALTER TABLE runtime_config DROP COLUMN ai_providers_json;
      ALTER TABLE runtime_config DROP COLUMN ai_models_json;
      ALTER TABLE ai_usage_daily DROP COLUMN input_tokens;
      ALTER TABLE ai_usage_daily DROP COLUMN cached_input_tokens;
      ALTER TABLE ai_usage_daily DROP COLUMN output_tokens;
      ALTER TABLE ai_usage_daily DROP COLUMN billed_tokens;
      ALTER TABLE ai_usage_daily DROP COLUMN bonus_tokens_spent;
      ALTER TABLE ai_usage_daily DROP COLUMN estimated_cost_cny;
      PRAGMA user_version = 1;`)
    const migrated = start({ env: { AI_UPSTREAM_API_KEY: 'new-key', AI_DEFAULT_DAILY_TOKEN_QUOTA: '120000', AI_DEFAULT_CREDIT_BALANCE: '8' } })
    expect(migrated.prepare('PRAGMA user_version').get()?.user_version).toBe(5)
    expect(migrated.prepare('SELECT ai_key_encrypted FROM runtime_config').get()).toEqual(savedKey)
    expect(await quota(admin)).toMatchObject({
      usedToday: 3, dailyTokenLimit: 100000, bonusTokens: 0, unlimited: false, usedTokensToday: 0,
      inputTokensToday: 0, cachedInputTokensToday: 0, outputTokensToday: 0, estimatedCostCnyToday: 0,
      currency: 'CNY', creditBalance: 8, creditSpentToday: 0, creditSpentTotal: 0
    })
    const registered = (await register('new@example.com')).user
    expect(registered.aiDailyTokenQuota).toBe(120000)
    expect(registered.aiCreditBalance).toBe(8)
    expect(await read<SyncPullResponse>(request('/sync/pull?vaultId=vault', admin)))
      .toMatchObject({ cursor: 1, changes: [{ entityId: 'paper', payload: { title: '存量数据' } }] })
    await edit(admin, admin, { aiDailyTokenQuota: 5, aiBonusTokens: 4 })
    await configure(admin, { aiOutputTokenWeight: 1.5 })
    await generate(admin)
    const ledger = migrated.prepare('SELECT * FROM ai_usage_ledger').all()
    expect(ledger).toMatchObject([{ run_id: null, billed_tokens: 7, bonus_tokens_spent: 2, cached_input_tokens: 0 }])
    // A partially upgraded schema may already have some columns and one index.
    migrated.exec('ALTER TABLE users DROP COLUMN ai_unlimited; ALTER TABLE users DROP COLUMN ai_credit_balance_micros; DROP INDEX ai_ledger_by_run; PRAGMA user_version = 1')
    start()
    const again = start()
    expect(again.prepare('PRAGMA integrity_check').get()?.integrity_check).toBe('ok')
    expect(again.prepare('PRAGMA foreign_key_check').all()).toEqual([])
    expect(again.prepare('PRAGMA user_version').get()?.user_version).toBe(5)
    expect(again.prepare('PRAGMA index_list(ai_usage_ledger)').all().map(row => row.name))
      .toEqual(expect.arrayContaining(['ai_ledger_by_user_day', 'ai_ledger_by_run']))
    expect(again.prepare('SELECT * FROM ai_usage_ledger').all()).toEqual(ledger)
    expect(await quota(admin)).toMatchObject({
      usedToday: 4, usedTokensToday: 7, dailyTokenLimit: 5, bonusTokens: 2, unlimited: false, outputTokenWeight: 1.5
    })
    expect(() => again.exec('UPDATE users SET ai_unlimited = 2')).toThrow()
    expect(() => again.exec('UPDATE users SET ai_bonus_tokens = -1')).toThrow()
    expect(() => again.exec('UPDATE users SET ai_credit_balance_micros = -1')).toThrow()
    expect(() => again.exec('UPDATE ai_usage_daily SET input_tokens = -1')).toThrow()
    expect(() => again.exec('UPDATE ai_usage_daily SET cached_input_tokens = -1')).toThrow()
    again.exec('PRAGMA user_version = 6')
    expect(() => start()).toThrow(/不兼容/)
  })

  it('uses shared defaults and validates environment settings and live updates', async () => {
    for (const env of [
      { AI_DEFAULT_DAILY_TOKEN_QUOTA: '-1' }, { AI_OUTPUT_TOKEN_WEIGHT: '0' }, { AI_MAX_STEPS_PER_RUN: '31' },
      { AI_INPUT_PRICE_PER_MILLION_CNY: 'invalid' }, { AI_OUTPUT_PRICE_PER_MILLION_CNY: '-0.1' },
      { AI_CACHE_HIT_PRICE_PER_MILLION: '-0.1' }, { AI_DEFAULT_CREDIT_BALANCE: '-1' }, { AI_BILLING_CURRENCY: 'EUR' }
    ]) expect(() => start({ env })).toThrow()
    start()
    expect(await read(request('/health'))).toEqual({
      ok: true, version: '1.4.0', registrationMode: 'open', aiProxyEnabled: true
    })
    expect(await (await cloud.app.request('/api/v1/health')).json()).toMatchObject({ version: '1.4.0' })
    const admin = await register()
    expect(await read(request('/admin/config', admin))).toMatchObject({
      aiBillingCurrency: 'CNY', aiDefaultCreditBalance: 5,
      aiDefaultDailyTokenQuota: 100000, aiOutputTokenWeight: 1, aiInputPricePerMillionCny: 2,
      aiCacheHitPricePerMillion: 0.04, aiOutputPricePerMillionCny: 8, aiMaxStepsPerRun: 12
    })
    expect(await quota(admin)).toMatchObject({
      enabled: true, model: 'cloud-model', defaultModel: 'cloud-model',
      currency: 'CNY', creditBalance: 5, creditSpentToday: 0, creditSpentTotal: 0,
      dailyLimit: 15, usedToday: 0, dailyTokenLimit: 100000,
      usedTokensToday: 0, inputTokensToday: 0, cachedInputTokensToday: 0, outputTokensToday: 0, bonusTokens: 0,
      unlimited: false, outputTokenWeight: 1, maxStepsPerRun: 12, estimatedCostCnyToday: 0
    })
    const patch = {
      aiBillingCurrency: 'USD' as const, aiDefaultCreditBalance: 10,
      aiDefaultDailyTokenQuota: 500, aiOutputTokenWeight: 2.5, aiInputPricePerMillionCny: 0,
      aiCacheHitPricePerMillion: 0.15, aiOutputPricePerMillionCny: 6.25, aiMaxStepsPerRun: 5
    }
    expect(await configure(admin, { ...patch, aiUpstreamApiKey: 'changed-secret' })).toMatchObject(patch)
    expect((await request('/admin/config', admin, { aiMaxStepsPerRun: 0 }, 'PATCH')).status).toBe(400)
    start()
    const settings = await read<AdminRuntimeConfig>(request('/admin/config', admin))
    expect(settings).toMatchObject(patch)
    expect(settings).not.toHaveProperty('aiUpstreamApiKey')
    expect((await quota(admin)).dailyTokenLimit).toBe(100000)
    const user = await register('new@example.com')
    expect(user.user).toMatchObject({
      aiBillingCurrency: 'USD', aiCreditBalance: 10, aiCreditSpentTotal: 0,
      aiDailyTokenQuota: 500, aiBonusTokens: 0, aiUnlimited: false, aiDailyTokensUsed: 0
    })
    const logs = await read<AdminAuditEntry[]>(request('/admin/audit', admin))
    expect(logs).toHaveLength(1)
    expect(logs[0]?.action).toBe('config.update')
    for (const key of Object.keys(patch)) expect(logs[0]?.detail).toContain(key)
    expect(JSON.stringify(logs)).not.toContain('changed-secret')
  })
})

describe('Responses API', () => {
  it.each([
    ['https://relay.example/v1', 'vendor/DeepSeek-V4-Pro', 'max', 'max'],
    ['https://deepseek.relay.example/v1', 'private-alias', 'medium', 'high']
  ] as const)('recognizes DeepSeek through a custom relay by URL or model (%s, %s)', async (baseUrl, model, reasoningEffort, effort) => {
    const fetchImpl = vi.fn<typeof fetch>(async () => new Response(
      frame({ type: 'response.reasoning_text.delta', delta: '继续检索' }) + responseText('回答') + responseCompleted()
    ))
    start({ fetchImpl, env: { AI_UPSTREAM_BASE_URL: baseUrl, AI_UPSTREAM_MODEL: model } })
    const user = await register()
    const events = await frames(chat(user, { reasoningEffort, model, temperature: 0.6, messages: [
      { role: 'user', content: '查找' },
      { role: 'assistant', content: '已找到', reasoning_content: '已有推理' },
      { role: 'user', content: '继续' }
    ] }))
    expect(events.slice(0, 2)).toEqual([{ reasoningDelta: '继续检索' }, { delta: '回答' }])
    expect(fetchImpl.mock.calls[0]?.[0]).toBe(baseUrl + '/responses')
    expect(JSON.parse(String(fetchImpl.mock.calls[0]?.[1]?.body))).toEqual({
      model, stream: true, max_output_tokens: 16_384, reasoning: { effort },
      input: [
        { type: 'message', role: 'user', content: '查找' },
        { type: 'reasoning', content: [{ type: 'reasoning_text', text: '已有推理' }] },
        { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: '已找到' }] },
        { type: 'message', role: 'user', content: '继续' }
      ]
    })
  })

  it('streams gpt-6.3-astra reasoning and interleaved tools with dense indexes and settles all three USD rates', async () => {
    const model = 'gpt-6.3-astra'
    const payload = ': ping\r\n\r\n' + frame({ type: 'response.created' }) +
      frame({ type: 'response.in_progress' }) +
      frame({ type: 'response.output_item.added', output_index: 0, item: { type: 'reasoning' } }) +
      frame({ type: 'response.reasoning_summary_text.delta', delta: '先搜索' }) +
      frame({ type: 'response.output_item.added', output_index: 1, item: { type: 'message' } }) +
      frame({ type: 'response.content_part.added' }) +
      'event: response.output_text.delta\r\n' + responseText('查询🌙') +
      frame({ type: 'response.output_text.done', text: '查询🌙' }) +
      frame({ type: 'response.output_item.added', output_index: 2, item: {
        type: 'function_call', id: 'fc-1', call_id: 'call-1', name: 'search', arguments: '{"term":'
      } }) +
      frame({ type: 'response.output_item.added', output_index: 4, item: {
        type: 'function_call', id: 'fc-2', call_id: 'call-2', name: 'search', arguments: ''
      } }) +
      frame({ type: 'response.function_call_arguments.delta', output_index: 4, delta: '{"term":"乙"}' }) +
      frame({ type: 'response.function_call_arguments.delta', item_id: 'fc-1', delta: '"甲"}' }) +
      frame({ type: 'response.function_call_arguments.done', item_id: 'fc-1', arguments: '{"term":"甲"}' }) +
      frame({ type: 'response.output_item.done', item: { type: 'function_call', id: 'fc-2' } }) +
      responseCompleted({
        input_tokens: 10_000, input_tokens_details: { cached_tokens: 6_000 }, output_tokens: 2_000, total_tokens: 12_000
      })
    const fetchImpl = vi.fn<typeof fetch>(async () => fragmentedResponse(payload))
    const db = start({ fetchImpl, env: {
      AI_UPSTREAM_BASE_URL: 'https://api.openai.com/v1///', AI_UPSTREAM_MODEL: model,
      AI_BILLING_CURRENCY: 'USD'
    } })
    const user = await register()
    const events = await frames(chat(user, {
      model, tools, tool_choice: 'auto', reasoningEffort: 'high', temperature: 0.4, runId: 'astra-run', stepIndex: 0
    }))
    const [url, init] = fetchImpl.mock.calls[0]!
    expect(url).toBe('https://api.openai.com/v1/responses')
    expect(JSON.parse(String(init?.body))).toEqual({
      model, stream: true, store: false, max_output_tokens: 16_384, reasoning: { effort: 'high' },
      input: [{ type: 'message', role: 'user', content: '你好' }],
      tools: [{ type: 'function', name: 'search', description: '搜索', parameters: tools[0]!.function.parameters }],
      tool_choice: 'auto'
    })
    // (4,000 uncached × 8 + 6,000 cached × 0.4 + 2,000 output × 40) / 1,000,000
    const current = await quota(user)
    expect(current).toMatchObject({
      currency: 'USD', creditBalance: 4.8856, creditSpentToday: 0.1144, creditSpentTotal: 0.1144,
      cachedInputTokensToday: 6_000, usedTokensToday: 12_000, usedToday: 1
    })
    expect(events).toEqual([
      { reasoningDelta: '先搜索' }, { delta: '查询🌙' },
      { toolCallDelta: { index: 0, id: 'call-1', name: 'search', argumentsDelta: '{"term":' } },
      { toolCallDelta: { index: 1, id: 'call-2', name: 'search' } },
      { toolCallDelta: { index: 1, argumentsDelta: '{"term":"乙"}' } },
      { toolCallDelta: { index: 0, argumentsDelta: '"甲"}' } },
      { done: true, finishReason: 'tool_calls', quota: current, usage: {
        inputTokens: 10_000, cachedInputTokens: 6_000, outputTokens: 2_000, totalTokens: 12_000,
        billedTokens: 12_000, cost: 0.1144, currency: 'USD', estimated: false
      } }
    ])
    expect(db.prepare('SELECT * FROM ai_usage_ledger').all()).toMatchObject([{
      model, run_id: 'astra-run', cached_input_tokens: 6_000, estimated_cost_cny: 0.1144, estimated: 0
    }])
  })

  it('converts gpt-6-luna multimodal history, assistant text, tool calls and results in order', async () => {
    const model = 'gpt-6-luna'
    const fetchImpl = vi.fn<typeof fetch>(async () => new Response(responseText('结果') + responseCompleted() + done))
    start({ fetchImpl, env: { AI_UPSTREAM_BASE_URL: 'https://api.openai.com/v1', AI_UPSTREAM_MODEL: model } })
    const user = await register()
    const result = await generate(user, {
      model, tools, tool_choice: { type: 'function', function: { name: 'search' } },
      reasoningEffort: 'high', temperature: 0.5, messages: [
        { role: 'system', content: '查找资料' },
        { role: 'user', content: [{ type: 'text', text: '图' }, { type: 'image_url', image_url: { url: image, detail: 'high' } }] },
        { role: 'system', content: '注明出处' },
        { role: 'assistant', content: '检索中', reasoning_content: 'private', tool_calls: [
          { id: 'a', type: 'function', function: { name: 'search', arguments: '{"term":"甲"}' } },
          { id: 'b', type: 'function', function: { name: 'search', arguments: '{"term":"乙"}' } }
        ] },
        { role: 'tool', tool_call_id: 'a', name: 'search', content: '甲结果' },
        { role: 'tool', tool_call_id: 'b', content: '乙结果' },
        { role: 'assistant', content: null, tool_calls: [
          { id: 'c', type: 'function', function: { name: 'search', arguments: '{}' } }
        ] },
        { role: 'tool', tool_call_id: 'c', content: '补充' },
        { role: 'user', content: '总结' }
      ]
    })
    expect(result).toMatchObject({ finishReason: 'stop', usage: { estimated: true } })
    expect(fetchImpl.mock.calls[0]?.[0]).toBe('https://api.openai.com/v1/responses')
    expect(JSON.parse(String(fetchImpl.mock.calls[0]?.[1]?.body))).toEqual({
      model, stream: true, store: false, max_output_tokens: 16_384, reasoning: { effort: 'high' },
      instructions: '查找资料\n\n注明出处',
      input: [
        { type: 'message', role: 'user', content: [{ type: 'input_text', text: '图' }, { type: 'input_image', image_url: image }] },
        { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: '检索中' }] },
        { type: 'function_call', call_id: 'a', name: 'search', arguments: '{"term":"甲"}' },
        { type: 'function_call', call_id: 'b', name: 'search', arguments: '{"term":"乙"}' },
        { type: 'function_call_output', call_id: 'a', output: '甲结果' },
        { type: 'function_call_output', call_id: 'b', output: '乙结果' },
        { type: 'function_call', call_id: 'c', name: 'search', arguments: '{}' },
        { type: 'function_call_output', call_id: 'c', output: '补充' },
        { type: 'message', role: 'user', content: '总结' }
      ],
      tools: [{ type: 'function', name: 'search', description: '搜索', parameters: tools[0]!.function.parameters }],
      tool_choice: { type: 'function', name: 'search' }
    })
  })

  it('respects reasoning capabilities, tool choices and explicit budgets across Responses providers', async () => {
    const fetchImpl = vi.fn<typeof fetch>(async () => new Response(responseText('结果') + responseCompleted()))
    start({ fetchImpl })
    const admin = await register()
    const endpoints = { openai: 'https://relay.example/v1', custom: 'https://API.OPENAI.COM/v1' }
    const cases = [
      ['openai', 'alias', undefined, 'none', { temperature: 0.5 }],
      ['custom', 'alias-low', 'low', 'required', { reasoning: { effort: 'low' } }],
      ['openai', 'alias-disabled', 'high', 'auto', { temperature: 0.5 }],
      ['openai', 'alias-limited', 'none', 'auto', { temperature: 0.5 }],
      ['openai', 'alias-none', 'none', 'auto', { temperature: 0.5, reasoning: { effort: 'none' } }],
      ['openai', 'gpt-6-luna', 'none', 'auto', { reasoning: { effort: 'none' } }],
      ['openai', 'gpt-6.3-astra', 'none', 'auto', {}],
      ['openai', 'GPT-6.2-sol', 'none', 'auto', {}],
      ['custom', 'gpt-5-mini', undefined, 'auto', {}],
      ['openai', 'o1', 'none', 'auto', {}],
      ['custom', 'O3-mini', 'max', 'auto', { reasoning: { effort: 'high' } }],
      ['openai', 'o4.preview', undefined, 'auto', {}]
    ] as const
    await configure(admin, {
      aiProviders: [
        { id: 'openai', enabled: true, baseUrl: endpoints.openai, apiKey: 'private-key' },
        { id: 'custom', enabled: true, baseUrl: endpoints.custom, apiKey: 'private-key' }
      ],
      aiModels: cases.map(([provider, id]) => ({
        id, label: id, provider, enabled: true,
        inputPricePerMillion: 1, cacheHitPricePerMillion: 0, outputPricePerMillion: 1,
        supportsReasoning: id !== 'alias-disabled', reasoningLevels: id === 'alias-limited' ? ['high'] : ['none', 'high']
      }))
    })
    for (const [provider, model, reasoningEffort, tool_choice, expected] of cases) {
      await generate(admin, {
        model, reasoningEffort, maxTokens: 512, temperature: 0.5, tool_choice,
        tools: [{ type: 'function', function: { name: 'list', description: '', parameters: {} } }]
      })
      const [url, init] = fetchImpl.mock.calls.at(-1)!
      expect(url).toBe(endpoints[provider] + '/responses')
      expect(JSON.parse(String(init?.body)), model).toEqual({
        model, stream: true, store: false, max_output_tokens: 512, input: [{ type: 'message', role: 'user', content: '你好' }],
        tools: [{ type: 'function', name: 'list', parameters: {} }], tool_choice, ...expected
      })
    }
  })

  it('recovers missing tool headers, prioritizes item IDs, and treats an incomplete tool turn as length', async () => {
    const fetchImpl = vi.fn<typeof fetch>(async () => new Response(
      responseText('') + frame({ type: 'response.reasoning_summary_text.delta', delta: '' }) +
      frame({ type: 'response.function_call_arguments.delta', output_index: 1, delta: '' }) +
      frame({ type: 'response.output_item.added', output_index: 0, item: { type: 'function_call', id: 'fc', name: 'search' } }) +
      frame({ type: 'response.function_call_arguments.delta', item_id: 'other', output_index: 5, delta: '{' }) +
      frame({ type: 'response.function_call_arguments.delta', item_id: 'fc', output_index: 5, delta: '{}' }) +
      frame({ type: 'response.function_call_arguments.delta', output_index: 5, delta: '}' }) +
      frame({ type: 'response.incomplete', response: { usage: { input_tokens: 12, output_tokens: 64 } } }).trim()
    ))
    start({ fetchImpl, env: { AI_UPSTREAM_BASE_URL: 'https://api.openai.com/v1' } })
    expect(await frames(chat(await register(), { tools, maxTokens: 64 }))).toEqual([
      { toolCallDelta: { index: 0, id: 'fc', name: 'search' } },
      { toolCallDelta: { index: 1, argumentsDelta: '{' } },
      { toolCallDelta: { index: 0, argumentsDelta: '{}' } },
      { toolCallDelta: { index: 1, argumentsDelta: '}' } },
      expect.objectContaining({ done: true, finishReason: 'length', usage: expect.objectContaining({
        inputTokens: 12, outputTokens: 64, estimated: false
      }) })
    ])
  })

  it('meters usage without visible text and discards unsafe counters independently', async () => {
    const fetchImpl = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(frame({ type: 'response.incomplete', response: { usage: {
        input_tokens: 32, input_tokens_details: { cached_tokens: 8 }, output_tokens: 0, total_tokens: 32
      } } })))
      .mockResolvedValueOnce(new Response(responseText('回答') + responseCompleted({
        input_tokens: 21, input_tokens_details: { cached_tokens: -1 }, output_tokens: 2 ** 32, total_tokens: 1.5
      })))
    start({ fetchImpl, env: { AI_UPSTREAM_BASE_URL: 'https://api.openai.com/v1' } })
    const user = await register()
    expect(await generate(user)).toMatchObject({
      finishReason: 'length', usage: { inputTokens: 32, cachedInputTokens: 8, outputTokens: 0, totalTokens: 32, estimated: false }
    })
    expect(await generate(user)).toMatchObject({
      finishReason: 'stop', usage: { inputTokens: 21, cachedInputTokens: 0, outputTokens: 3, totalTokens: 24, estimated: true }
    })
  })

  it('refunds failed Responses, redacts errors and bills partial text only once on premature EOF', async () => {
    using log = vi.spyOn(console, 'error').mockImplementation(() => {})
    const fetchImpl = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(frame({ type: 'response.failed', response: { error: { message: 'private-key' } } }) + done))
      .mockResolvedValueOnce(new Response(frame({ type: 'error', message: 'private-key' }) + done))
      .mockResolvedValueOnce(new Response(responseText('回答')))
    const db = start({ fetchImpl, env: { AI_UPSTREAM_BASE_URL: 'https://api.openai.com/v1' } })
    const user = await register()
    const failure = { error: 'AI 响应中断，请稍后重试' }
    expect(await frames(chat(user))).toEqual([failure])
    expect(await frames(chat(user))).toEqual([failure])
    expect(await quota(user)).toMatchObject({ usedToday: 0, creditSpentTotal: 0 })
    expect(await frames(chat(user))).toEqual([{ delta: '回答' }, failure])
    expect(db.prepare('SELECT estimated, output_tokens FROM ai_usage_ledger').all()).toEqual([{ estimated: 1, output_tokens: 3 }])
    expect(log).toHaveBeenCalledTimes(3)
    for (const call of log.mock.calls) {
      expect(diagnostic(call, 'stream')).toEqual({ provider: 'openai', model: 'cloud-model', httpStatus: 200, type: 'stream_error' })
    }
  })
})

describe('Custom relay Chat Completions and metering', () => {
  it('opts a relay into Chat Completions for gpt-6.3-astra and meters a null-choices usage trailer', async () => {
    const model = 'gpt-6.3-astra'
    const fetchImpl = vi.fn<typeof fetch>(async () => new Response(delta('回答') +
      frame({ choices: null, usage: { prompt_tokens: 13, completion_tokens: 51 } }) + done))
    start({ fetchImpl, env: { AI_UPSTREAM_BASE_URL: 'https://relay.example/v1', AI_UPSTREAM_MODEL: model } })
    const user = await registerChatRelay()
    const result = await generate(user, { model, tools, reasoningEffort: 'high', temperature: 0.4 })
    expect(fetchImpl.mock.calls[0]?.[0]).toBe('https://relay.example/v1/chat/completions')
    expect(JSON.parse(String(fetchImpl.mock.calls[0]?.[1]?.body))).toEqual({
      model, messages: question, tools, stream: true, stream_options: { include_usage: true },
      max_completion_tokens: 16_384, reasoning_effort: 'high'
    })
    expect(result.usage).toMatchObject({ inputTokens: 13, outputTokens: 51, billedTokens: 64, estimated: false })
  })

  it('respects model boundaries, forced reasoning and explicit token budgets on a relay', async () => {
    const fetchImpl = vi.fn<typeof fetch>(async () => chatCompletion())
    start({ fetchImpl })
    const admin = await register()
    const cases = [
      ['custom', 'gpt-6.3-astra', 'none', { max_completion_tokens: 512 }],
      ['custom', 'GPT-6.2', 'none', { max_completion_tokens: 512 }],
      ['custom', 'gpt-6.1-terra', 'none', { max_completion_tokens: 512, reasoning_effort: 'none' }],
      ['custom', 'gpt-5_mini', undefined, { max_completion_tokens: 512 }],
      ['custom', 'o1', 'none', { max_completion_tokens: 512 }],
      ['custom', 'O3-mini', 'max', { max_completion_tokens: 512, reasoning_effort: 'high' }],
      ['custom', 'o4.preview', undefined, { max_completion_tokens: 512 }],
      ['custom', 'gpt-60', 'none', { max_tokens: 512, temperature: 0.5 }],
      ['custom', 'o10', undefined, { max_tokens: 512, temperature: 0.5 }],
      ['custom', 'deepseek-flash', 'medium', { max_tokens: 512, thinking: { type: 'enabled' }, reasoning_effort: 'high' }]
    ] as const
    await configure(admin, {
      aiProviders: [{ id: 'custom', apiMode: 'chat' }],
      aiModels: cases.map(([provider, id]) => ({
        id, label: id, provider, enabled: true,
        inputPricePerMillion: 1, cacheHitPricePerMillion: 0, outputPricePerMillion: 1,
        reasoningLevels: id === 'gpt-60' ? ['high'] : ['none', 'high']
      }))
    })
    for (const [, model, reasoningEffort, expected] of cases) {
      await generate(admin, { model, reasoningEffort, maxTokens: 512, temperature: 0.5 })
      expect(JSON.parse(String(fetchImpl.mock.calls.at(-1)?.[1]?.body)), model).toEqual({
        model, messages: question, stream: true, stream_options: { include_usage: true }, ...expected
      })
    }
  })

  it('forwards multimodal history and tool choices, streams interleaved calls, and charges the trailing usage frame', async () => {
    const payload = ': ping\r\n\r\n' + frame({ choices: [{ delta: { role: 'assistant' } }], usage: null }) +
      delta('查询🌙') + frame({ choices: [{ delta: { content: null, tool_calls: [
        { index: 0, id: 'call-1', type: 'function', function: { name: 'search', arguments: '{"term":' } },
        { index: 1, id: 'call-2', type: 'function', function: { name: 'search', arguments: '' } }
      ] } }] }) + frame({ choices: [{ delta: { tool_calls: [
        { index: 1, function: { arguments: '{"term":"乙"}' } }, { index: 0, function: { arguments: '"甲"}' } }
      ] }, finish_reason: 'tool_calls' }] }) +
      frame({ choices: [], usage: { prompt_tokens: 1001, completion_tokens: 101, total_tokens: 1102 } }) + done
    const fetchImpl = vi.fn<typeof fetch>(async () => fragmentedResponse(payload))
    const db = start({ fetchImpl, env: {
      AI_DEFAULT_DAILY_TOKEN_QUOTA: '2000', AI_OUTPUT_TOKEN_WEIGHT: '2.5', AI_MAX_STEPS_PER_RUN: '4',
      AI_INPUT_PRICE_PER_MILLION_CNY: '2.25', AI_OUTPUT_PRICE_PER_MILLION_CNY: '8.5'
    } })
    const user = await registerChatRelay()
    const messages: CloudAiMessage[] = [
      { role: 'system', content: '使用工具' },
      { role: 'user', content: [{ type: 'text', text: '图' }, { type: 'image_url', image_url: { url: image, detail: 'high' } }] },
      { role: 'assistant', content: null, tool_calls: [{ id: 'prior', type: 'function', function: { name: 'search', arguments: '{}' } }] },
      { role: 'tool', name: 'search', tool_call_id: 'prior', content: 'result' }
    ]
    const toolChoice = { type: 'function' as const, function: { name: 'search' } }
    const input = { messages, tools, tool_choice: toolChoice, runId: 'test-run', stepIndex: 1, temperature: 0.3 }
    const events = await frames(request('/ai/chat/stream', user, input, 'POST', ''))
    const [url, init] = fetchImpl.mock.calls[0]!
    expect(url).toBe('https://upstream.example/v1/chat/completions')
    expect(new Headers(init?.headers).get('authorization')).toBe('Bearer private-key')
    expect(JSON.parse(String(init?.body))).toEqual({
      model: 'cloud-model', messages, tools, tool_choice: toolChoice, temperature: 0.3, stream: true,
      max_tokens: 4096, stream_options: { include_usage: true }
    })
    const current = await quota(user)
    expect(current).toMatchObject({
      dailyTokenLimit: 2000, outputTokenWeight: 2.5, maxStepsPerRun: 4, usedToday: 1,
      inputTokensToday: 1001, outputTokensToday: 101, usedTokensToday: 1254, estimatedCostCnyToday: 0.003111
    })
    expect(events).toEqual([
      { delta: '查询🌙' },
      { toolCallDelta: { index: 0, id: 'call-1', name: 'search', argumentsDelta: '{"term":' } },
      { toolCallDelta: { index: 1, id: 'call-2', name: 'search', argumentsDelta: '' } },
      { toolCallDelta: { index: 1, argumentsDelta: '{"term":"乙"}' } },
      { toolCallDelta: { index: 0, argumentsDelta: '"甲"}' } },
      { done: true, finishReason: 'tool_calls', quota: current,
        usage: {
          inputTokens: 1001, cachedInputTokens: 0, outputTokens: 101, totalTokens: 1102,
          billedTokens: 1254, cost: 0.003111, currency: 'CNY', estimated: false
        } }
    ])
    const row = db.prepare('SELECT * FROM ai_usage_ledger').get()!
    z.uuidv7().parse(row.id)
    expect(row).toMatchObject({
      user_id: user.user.id, day_key: '2026-12-28', run_id: 'test-run', step_index: 1,
      model: 'cloud-model', input_tokens: 1001, output_tokens: 101, billed_tokens: 1254,
      bonus_tokens_spent: 0, estimated_cost_cny: 0.003111, estimated: 0,
      created_at: time, updated_at: time, deleted_at: null, revision: 1
    })
    expect(JSON.stringify(row)).not.toContain('查询')
  })

  it('accounts for CJK, ASCII, tools, and fixed-cost images without rounding each output fragment', async () => {
    expect(estimateTokensFromText('')).toBe(0)
    expect(estimateTokensFromText('中国カナ한글')).toBe(9)
    expect(estimateTokensFromText('a'.repeat(100))).toBe(28)
    expect(estimateTokensFromText('中文abcd')).toBe(5)
    const messages: CloudAiMessage[] = [{ role: 'user', content: [
      { type: 'text', text: '你好' }, { type: 'image_url', image_url: { url: image } }
    ] }]
    expect(estimateTokensFromMessages(messages)).toBe(771)
    const expected = estimateTokensFromMessages(messages, tools)
    expect(expected).toBeGreaterThan(771)
    const toolOutput = (args: string, name?: string) =>
      frame({ choices: [{ delta: { tool_calls: [{ index: 0, function: { name, arguments: args } }] } }] })
    const fetchImpl = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(delta('中') + delta('文') + [...'abcd'].map(delta).join('') + done))
      .mockResolvedValueOnce(new Response(toolOutput('{"term":', 'search') + toolOutput('"中"}') +
        frame({ choices: [{ delta: {}, finish_reason: 'tool_calls' }] }).trim()))
    const db = start({ fetchImpl })
    const user = await registerChatRelay()
    const text = await generate(user, { messages, tools, tool_choice: 'auto', maxTokens: 300 })
    expect(text.usage).toEqual({
      inputTokens: expected, cachedInputTokens: 0, outputTokens: 5, totalTokens: expected + 5,
      billedTokens: expected + 5, cost: Number(((expected * 2 + 5 * 8) / 1_000_000).toFixed(6)),
      currency: 'CNY', estimated: true
    })
    expect(JSON.parse(String(fetchImpl.mock.calls[0]![1]?.body))).toMatchObject({ max_tokens: 300, tool_choice: 'auto' })
    const tool = await generate(user, { tools, runId: 'call-only' })
    expect(tool).toMatchObject({
      finishReason: 'tool_calls', usage: { outputTokens: estimateTokensFromText('search{"term":"中"}'), estimated: true }
    })
    expect(db.prepare('SELECT estimated FROM ai_usage_ledger').all()).toEqual([{ estimated: 1 }, { estimated: 1 }])
  })

  it('uses reported zeros and alternate usage names, estimates only missing counts, and bills at least one', async () => {
    const fetchImpl = vi.fn<typeof fetch>()
    for (const usage of [
      { input_tokens: 0, output_tokens: 0 }, { prompt_tokens: 25 }, { completion_tokens: 17 },
      { prompt_tokens: -1, completion_tokens: Number.MAX_SAFE_INTEGER }
    ]) {
      fetchImpl.mockResolvedValueOnce(new Response(delta('回答') + frame({ choices: [], usage }) + done))
    }
    start({ fetchImpl })
    const user = await registerChatRelay()
    expect((await generate(user)).usage).toEqual({
      inputTokens: 0, cachedInputTokens: 0, outputTokens: 0, totalTokens: 0,
      billedTokens: 1, cost: 0, currency: 'CNY', estimated: false
    })
    expect((await generate(user)).usage).toEqual({
      inputTokens: 25, cachedInputTokens: 0, outputTokens: 3, totalTokens: 28,
      billedTokens: 28, cost: 0.000074, currency: 'CNY', estimated: true
    })
    expect((await generate(user)).usage).toEqual({
      inputTokens: 3, cachedInputTokens: 0, outputTokens: 17, totalTokens: 20,
      billedTokens: 20, cost: 0.000142, currency: 'CNY', estimated: true
    })
    expect((await generate(user)).usage).toEqual({
      inputTokens: 3, cachedInputTokens: 0, outputTokens: 3, totalTokens: 6,
      billedTokens: 6, cost: 0.00003, currency: 'CNY', estimated: true
    })
    expect(JSON.parse(String(fetchImpl.mock.calls[0]![1]?.body))).toMatchObject({ stream_options: { include_usage: true } })
  })

  it('keeps the legacy plain JSON response small while sharing the same token balance with current clients', async () => {
    const db = start({ env: {
      AI_DEFAULT_DAILY_TOKEN_QUOTA: '6',
      AI_INPUT_PRICE_PER_MILLION_CNY: '0', AI_CACHE_HIT_PRICE_PER_MILLION: '0', AI_OUTPUT_PRICE_PER_MILLION_CNY: '0'
    } })
    const user = await register()
    const oldRequest = () => request('/ai/chat/stream', user, { messages: question }, 'POST', '')
    expect(await frames(oldRequest())).toEqual([
      { delta: '回答' },
      { done: true, quota: { enabled: true, usedToday: 1, dailyLimit: 15, model: 'cloud-model' } }
    ])
    expect(await quota(user)).toMatchObject({ usedToday: 1, usedTokensToday: 6, dailyTokenLimit: 6 })
    expect((await chat(user, { runId: 'modern' })).status).toBe(429)
    expect(db.prepare('SELECT billed_tokens FROM ai_usage_ledger').all()).toEqual([{ billed_tokens: 6 }])
  })

  it('uses an explicit usage tail even without visible text, and merges partial provider counts across frames', async () => {
    const fetchImpl = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(frame({ choices: [{ delta: {}, finish_reason: 'length' }] }) +
        frame({ choices: [], usage: { prompt_tokens: 90, completion_tokens: 10 } }) + done))
      .mockResolvedValueOnce(new Response(frame({ choices: [{ delta: { content: '你好' } }], usage: { input_tokens: 20 } }) +
        frame({ choices: [], usage: { output_tokens: 30, total_tokens: 50 } })))
    start({ fetchImpl })
    const user = await registerChatRelay()
    expect(await generate(user)).toMatchObject({
      finishReason: 'length', usage: { inputTokens: 90, outputTokens: 10, billedTokens: 100, estimated: false }
    })
    expect(await generate(user)).toMatchObject({
      usage: { inputTokens: 20, outputTokens: 30, billedTokens: 50, estimated: false },
      quota: { usedTokensToday: 150, usedToday: 2 }
    })
  })

  it('accepts large valid images while enforcing both individual and aggregate body limits before admission', async () => {
    const fetchImpl = vi.fn<typeof fetch>(async () => completion())
    start({ fetchImpl })
    const user = await register()
    const multimodal = (...urls: string[]) => chat(user, { messages: [{
      role: 'user', content: urls.map(url => ({ type: 'image_url', image_url: { url } }))
    }] })
    const large = image + 'A'.repeat(4_300_000)
    expect((await frames(multimodal(large, large))).at(-1)).toMatchObject({ done: true })
    expect((await multimodal(large, large, large)).status).toBe(413)
    expect((await multimodal(image + 'A'.repeat(6_000_000))).status).toBe(400)
    expect((await multimodal('https://example.com/image.jpg')).status).toBe(400)
    expect((await chat(user, { runId: 'invalid.id' })).status).toBe(400)
    expect(fetchImpl).toHaveBeenCalledTimes(1)
    expect((await quota(user)).usedToday).toBe(1)
  })
})

describe('Atomic quota and run accounting', () => {
  it('bills 3-part KV cache hits, deducts currency balances atomically, blocks exhausted users, and supports recharge', async () => {
    const fetchImpl = vi.fn<typeof fetch>()
      // OpenAI prompt_tokens_details.cached_tokens format
      .mockResolvedValueOnce(new Response(delta('答1') + frame({ choices: [], usage: {
        prompt_tokens: 10_000, completion_tokens: 2_000, total_tokens: 12_000,
        prompt_tokens_details: { cached_tokens: 6_000 }
      } }) + done))
      // DeepSeek native prompt_cache_hit_tokens format
      .mockResolvedValueOnce(new Response(delta('答2') + frame({ choices: [], usage: {
        prompt_tokens: 10_000, completion_tokens: 2_000, total_tokens: 12_000,
        prompt_cache_hit_tokens: 8_000
      } }) + done))
      // Unlimited call still tracks spend & cache hits without deducting creditBalance
      .mockResolvedValueOnce(new Response(delta('答3') + frame({ choices: [], usage: {
        prompt_tokens: 10_000, completion_tokens: 2_000, total_tokens: 12_000,
        cache_read_input_tokens: 12_000
      } }) + done))
    const db = start({ fetchImpl })
    const admin = await registerChatRelay()
    const user = await register('cache@example.com')
    // Default CNY prices: input 2, cache-hit 0.04, output 8 -> (4K*2 + 6K*0.04 + 2K*8)/1e6 = 0.02424
    const first = await generate(user)
    expect(first.usage).toEqual({
      inputTokens: 10_000, cachedInputTokens: 6_000, outputTokens: 2_000, totalTokens: 12_000,
      billedTokens: 12_000, cost: 0.02424, currency: 'CNY', estimated: false
    })
    expect(first.quota).toMatchObject({
      currency: 'CNY', creditBalance: 4.97576, creditSpentToday: 0.02424, creditSpentTotal: 0.02424,
      cachedInputTokensToday: 6_000
    })
    // Switch to USD and set balance to $0.01; next call costs (2K*2 + 8K*0.04 + 2K*8)/1e6 = $0.02032 -> clamps balance to 0
    await configure(admin, { aiBillingCurrency: 'USD' })
    await edit(admin, user, { aiCreditBalance: 0.01 })
    const second = await generate(user)
    expect(second.usage).toMatchObject({ cachedInputTokens: 8_000, cost: 0.02032, currency: 'USD' })
    expect(second.quota).toMatchObject({
      currency: 'USD', creditBalance: 0, creditSpentToday: 0.04456, creditSpentTotal: 0.04456,
      cachedInputTokensToday: 14_000
    })
    expect(await read(chat(user), 429)).toMatchObject({ error: '云端 AI 余额不足，请联系管理员充值或切换自带 API Key' })
    // Recharge +$5 and enable unlimited -> third call caches clamped to inputTokens (10K): (0*2 + 10K*0.04 + 2K*8)/1e6 = $0.0164
    expect(await edit(admin, user, { aiCreditBalanceDelta: 5, aiUnlimited: true })).toMatchObject({
      aiBillingCurrency: 'USD', aiCreditBalance: 5, aiUnlimited: true
    })
    const third = await generate(user)
    expect(third.usage).toMatchObject({ cachedInputTokens: 10_000, cost: 0.0164, currency: 'USD' })
    expect(third.quota).toMatchObject({ creditBalance: 5, creditSpentTotal: 0.06096, cachedInputTokensToday: 24_000 })
    expect(db.prepare('SELECT cached_input_tokens, estimated_cost_cny FROM ai_usage_ledger ORDER BY rowid').all()).toEqual([
      { cached_input_tokens: 6_000, estimated_cost_cny: 0.02424 },
      { cached_input_tokens: 8_000, estimated_cost_cny: 0.02032 },
      { cached_input_tokens: 10_000, estimated_cost_cny: 0.0164 }
    ])
    const logs = await read<AdminAuditEntry[]>(request('/admin/audit', admin))
    expect(logs.map(log => log.detail).join('\n')).toContain('+$5.00')
  })

  it('routes multi-provider curated models with per-model pricing, DeepSeek off-peak discount, and reasoning effort + trace', async () => {
    const fetchImpl = vi.fn<typeof fetch>()
      // 1. DeepSeek Flash (peak hour) with reasoningEffort: 'high' + reasoning_text stream
      .mockResolvedValueOnce(new Response(
        frame({ type: 'response.reasoning_text.delta', delta: '先分析知识库结构' }) +
        responseText('Flash 结论') +
        responseCompleted({ input_tokens: 10_000, output_tokens: 2_000, input_tokens_details: { cached_tokens: 5_000 } })
      ))
      // 2. DeepSeek V4 Pro (off-peak 50% discount) with reasoningEffort: 'none'
      .mockResolvedValueOnce(new Response(
        responseText('Pro 结论') +
        responseCompleted({ input_tokens: 10_000, output_tokens: 2_000, input_tokens_details: { cached_tokens: 5_000 } })
      ))
      // 3. OpenAI GPT-6.1 Terra (no off-peak discount) with reasoningEffort: 'medium'
      .mockResolvedValueOnce(new Response(
        responseText('OpenAI 结论') +
        responseCompleted({ input_tokens: 10_000, output_tokens: 2_000, input_tokens_details: { cached_tokens: 5_000 } })
      ))
    // Monday 2026-12-28 11:59 Beijing time (03:59 UTC) -> DeepSeek PEAK hour
    time = Date.parse('2026-12-28T03:59:00Z')
    start({ fetchImpl })
    const admin = await register()
    const user = await register('multi@example.com')
    await configure(admin, {
      aiProviders: [
        { id: 'deepseek', enabled: true, apiMode: 'chat', baseUrl: 'https://api.deepseek.com/v1', apiKey: 'sk-ds-live' },
        { id: 'openai', enabled: true, apiMode: 'chat', baseUrl: 'https://api.openai.com/v1', apiKey: 'sk-oai-live' },
        { id: 'custom', enabled: false, baseUrl: '' }
      ],
      aiModels: [
        {
          id: 'deepseek-flash', label: 'DeepSeek Flash', provider: 'deepseek', enabled: true, isDefault: true,
          inputPricePerMillion: 2, cacheHitPricePerMillion: 0.04, outputPricePerMillion: 8,
          offPeakDiscount: true, supportsReasoning: true, reasoningLevels: ['none', 'low', 'high', 'max'], defaultReasoningEffort: 'low'
        },
        {
          id: 'deepseek-v4-pro', label: 'DeepSeek V4 Pro', provider: 'deepseek', enabled: true,
          inputPricePerMillion: 9, cacheHitPricePerMillion: 0.3, outputPricePerMillion: 27,
          offPeakDiscount: true, supportsReasoning: true, reasoningLevels: ['none', 'low', 'high', 'max'], defaultReasoningEffort: 'high'
        },
        {
          id: 'gpt-6.1-terra', label: 'GPT-6.1 Terra', provider: 'openai', enabled: true,
          inputPricePerMillion: 7.2, cacheHitPricePerMillion: 0.36, outputPricePerMillion: 36,
          offPeakDiscount: false, supportsReasoning: true, reasoningLevels: ['none', 'low', 'medium', 'high'], defaultReasoningEffort: 'medium'
        },
        {
          id: 'disabled-model', label: 'Disabled', provider: 'openai', enabled: false,
          inputPricePerMillion: 1, cacheHitPricePerMillion: 0.1, outputPricePerMillion: 2
        }
      ]
    })
    const q = await quota(user)
    expect(q.models?.map(m => m.id)).toEqual(['deepseek-flash', 'deepseek-v4-pro', 'gpt-6.1-terra'])
    // Reject disabled/unlisted model before spending quota
    expect((await chat(user, { model: 'disabled-model' })).status).toBe(400)
    expect((await chat(user, { model: 'unlisted-expensive-model' })).status).toBe(400)

    // 1. DeepSeek Flash (peak): (5K*2 + 5K*0.04 + 2K*8)/1e6 = 0.0262; streams reasoningDelta + omits temperature
    const dsFrames = await frames(chat(user, {
      model: 'deepseek-flash', reasoningEffort: 'high', temperature: 0.7,
      messages: [
        { role: 'user', content: '查文档' },
        { role: 'assistant', content: null, reasoning_content: '上一步思考', tool_calls: [{ id: 'c1', type: 'function', function: { name: 'search', arguments: '{}' } }] },
        { role: 'tool', tool_call_id: 'c1', name: 'search', content: 'ok' }
      ]
    }))
    expect(dsFrames[0]).toEqual({ reasoningDelta: '先分析知识库结构' })
    expect(dsFrames.at(-1)).toMatchObject({ done: true, usage: { cost: 0.0262 } })
    expect(fetchImpl.mock.calls[0]?.[0]).toBe('https://api.deepseek.com/v1/responses')
    expect(new Headers(fetchImpl.mock.calls[0]?.[1]?.headers).get('authorization')).toBe('Bearer sk-ds-live')
    const dsBody = JSON.parse(String(fetchImpl.mock.calls[0]?.[1]?.body))
    expect(dsBody).toEqual({
      model: 'deepseek-flash', stream: true, max_output_tokens: 16_384, reasoning: { effort: 'high' },
      input: [
        { type: 'message', role: 'user', content: '查文档' },
        { type: 'reasoning', content: [{ type: 'reasoning_text', text: '上一步思考' }] },
        { type: 'function_call', call_id: 'c1', name: 'search', arguments: '{}' },
        { type: 'function_call_output', call_id: 'c1', output: 'ok' }
      ]
    })

    // 2. Move clock 2 minutes to 12:01 Beijing time (04:01 UTC) -> DeepSeek OFF-PEAK (50% off!)
    // Pro full: (5K*9 + 5K*0.3 + 2K*27)/1e6 = 0.1005 -> 50% off = 0.05025
    time = Date.parse('2026-12-28T04:01:00Z')
    const proRes = await generate(user, { model: 'deepseek-v4-pro', reasoningEffort: 'none', temperature: 0.5 })
    expect(proRes.usage.cost).toBe(0.05025)
    const proBody = JSON.parse(String(fetchImpl.mock.calls[1]?.[1]?.body))
    expect(fetchImpl.mock.calls[1]?.[0]).toBe('https://api.deepseek.com/v1/responses')
    expect(proBody.reasoning).toEqual({ effort: 'none' })
    expect(proBody).not.toHaveProperty('store')
    expect(proBody.temperature).toBe(0.5)

    // 3. OpenAI GPT-6.1 Terra (off-peak flag false -> full price: (5K*7.2 + 5K*0.36 + 2K*36)/1e6 = 0.1098)
    const oaiRes = await generate(user, { model: 'gpt-6.1-terra', reasoningEffort: 'medium', temperature: 0.4 })
    expect(oaiRes.usage.cost).toBe(0.1098)
    expect(fetchImpl.mock.calls[2]?.[0]).toBe('https://api.openai.com/v1/responses')
    expect(new Headers(fetchImpl.mock.calls[2]?.[1]?.headers).get('authorization')).toBe('Bearer sk-oai-live')
    const oaiBody = JSON.parse(String(fetchImpl.mock.calls[2]?.[1]?.body))
    expect(oaiBody).toEqual({
      model: 'gpt-6.1-terra', stream: true, store: false, max_output_tokens: 16_384,
      input: [{ type: 'message', role: 'user', content: '你好' }], reasoning: { effort: 'medium' }
    })
  })

  it('spends the daily allowance before bonus in unpriced token mode, clamps overflow, and meters unlimited calls without touching bonus', async () => {
    const fetchImpl = vi.fn<typeof fetch>(async () => completion())
    const db = start({ fetchImpl, env: {
      AI_INPUT_PRICE_PER_MILLION_CNY: '0', AI_CACHE_HIT_PRICE_PER_MILLION: '0', AI_OUTPUT_PRICE_PER_MILLION_CNY: '0'
    } })
    const admin = await register()
    const user = await register('reader@example.com')
    await edit(admin, user, { aiDailyTokenQuota: 8, aiBonusTokens: 7 })
    for (const [i, balance] of [7, 3, 0].entries()) {
      expect((await generate(user)).quota).toMatchObject({
        usedToday: i + 1, usedTokensToday: 6 * (i + 1), bonusTokens: balance
      })
    }
    expect(await read(chat(user), 429)).toMatchObject({ error: '今日云端 Token 额度已用完，可明天继续、联系管理员增加额度包或切换自带 API Key' })
    expect(db.prepare('SELECT bonus_tokens_spent FROM ai_usage_ledger ORDER BY rowid').all())
      .toEqual([0, 4, 3].map(bonus_tokens_spent => ({ bonus_tokens_spent })))
    await edit(admin, user, { aiDailyQuota: 0, aiDailyTokenQuota: 0, aiBonusTokensDelta: 10 })
    expect((await chat(user)).status).toBe(429)
    await edit(admin, user, { aiUnlimited: true })
    expect((await generate(user)).quota).toMatchObject({
      unlimited: true, usedToday: 4, usedTokensToday: 24, inputTokensToday: 16,
      outputTokensToday: 8, estimatedCostCnyToday: 0, bonusTokens: 10
    })
    expect(db.prepare('SELECT * FROM ai_usage_daily').get()).toMatchObject({
      request_count: 4, input_tokens: 16, output_tokens: 8, billed_tokens: 24, bonus_tokens_spent: 7,
      estimated_cost_cny: 0
    })
    const expected: Partial<CloudUserProfile> = {
      aiDailyQuota: 0, aiDailyUsed: 4, aiDailyTokenQuota: 0, aiDailyTokensUsed: 24, aiBonusTokens: 10, aiUnlimited: true
    }
    expect(await read(request('/auth/me', user))).toMatchObject({ user: expected })
    expect(await read(request('/auth/login', undefined, authInput(user.user.email)))).toMatchObject({ user: expected })
    expect(fetchImpl).toHaveBeenCalledTimes(4)
  })

  it('counts a run once, never trusts a replayed stepIndex, and enforces the cap across restarts even for unlimited users', async () => {
    const db = start({ env: { AI_DEFAULT_DAILY_QUOTA: '1', AI_MAX_STEPS_PER_RUN: '2' } })
    const admin = await register()
    const other = await register('other@example.com')
    const runId = 'same-run'
    await generate(admin, { runId, stepIndex: 0 })
    // Legacy v1.3 request enforces dailyLimit, while same runId continues within maxStepsPerRun
    expect((await request('/ai/chat/stream', admin, { messages: question }, 'POST', '')).status).toBe(429)
    expect((await generate(admin, { runId, stepIndex: 1 })).quota).toMatchObject({ usedToday: 1, usedTokensToday: 12 })
    await generate(other, { runId, stepIndex: 0 })
    expect(db.prepare('SELECT step_index FROM ai_usage_ledger WHERE user_id = ? ORDER BY rowid').all(admin.user.id))
      .toEqual([{ step_index: 0 }, { step_index: 1 }])
    await edit(admin, admin, { aiUnlimited: true })
    start()
    expect(await read(chat(admin, { runId, stepIndex: 0 }), 429))
      .toMatchObject({ error: '单次 Agent 任务已达到最大步数上限' })
    expect((await quota(other)).usedToday).toBe(1)
    expect((await generate(admin, { runId: 'different' })).quota.usedToday).toBe(2)
  })

  it('keeps a single in-flight run count, settles parallel calls against current balances and snapshots pricing', async () => {
    const first = Promise.withResolvers<Response>()
    const second = Promise.withResolvers<Response>()
    const entered = Promise.withResolvers<void>()
    const both = Promise.withResolvers<void>()
    const fetchImpl = vi.fn<typeof fetch>()
      .mockImplementationOnce(async () => { entered.resolve(); return first.promise })
      .mockImplementationOnce(async () => { both.resolve(); return second.promise })
    const db = start({ fetchImpl, env: { AI_DEFAULT_DAILY_QUOTA: '1', AI_MAX_STEPS_PER_RUN: '2' } })
    const admin = await register()
    await edit(admin, admin, { aiDailyTokenQuota: 4, aiBonusTokens: 3 })
    const runId = 'concurrent'
    const a = chat(admin, { runId, stepIndex: 0 })
    await entered.promise
    const b = chat(admin, { runId, stepIndex: 1 })
    await both.promise
    expect((await chat(admin, { runId, stepIndex: 2 })).status).toBe(429)
    expect(await quota(admin)).toMatchObject({ usedToday: 1, usedTokensToday: 0, bonusTokens: 3 })
    await edit(admin, admin, { aiBonusTokensDelta: 5 })
    await configure(admin, { aiOutputTokenWeight: 5, aiInputPricePerMillionCny: 27, aiUpstreamModel: 'another-model' })
    second.resolve(completion())
    expect((await frames(b)).at(-1)).toMatchObject({ quota: { bonusTokens: 6 } })
    first.resolve(completion())
    expect((await frames(a)).at(-1)).toMatchObject({ quota: { usedTokensToday: 12, bonusTokens: 0 } })
    expect(db.prepare('SELECT * FROM ai_usage_daily').get()).toMatchObject({
      billed_tokens: 12, request_count: 1, bonus_tokens_spent: 8, estimated_cost_cny: 0.000048
    })
    expect(db.prepare('SELECT model, step_index, bonus_tokens_spent FROM ai_usage_ledger ORDER BY rowid').all())
      .toEqual([{ model: 'cloud-model', step_index: 1, bonus_tokens_spent: 2 },
        { model: 'cloud-model', step_index: 0, bonus_tokens_spent: 6 }])
    expect(fetchImpl).toHaveBeenCalledTimes(2)
  })

  it('keeps pending and settled daily charges on the UTC+8 day of admission', async () => {
    const pending = Promise.withResolvers<Response>()
    const entered = Promise.withResolvers<void>()
    const fetchImpl = vi.fn<typeof fetch>(async () => completion(1, 0))
      .mockImplementationOnce(async () => { entered.resolve(); return pending.promise })
    const db = start({ fetchImpl, env: { AI_DEFAULT_DAILY_TOKEN_QUOTA: '1' } })
    const user = await register()
    const late = chat(user)
    await entered.promise
    time += 30_000
    const next = await chat(user)
    pending.resolve(completion(1, 0))
    await frames(late)
    expect((await frames(next)).at(-1)).toMatchObject({ quota: { usedToday: 1, usedTokensToday: 1 } })
    expect(db.prepare('SELECT day_key, billed_tokens FROM ai_usage_daily ORDER BY day_key').all()).toEqual([
      { day_key: '2026-12-28', billed_tokens: 1 }, { day_key: '2026-12-29', billed_tokens: 1 }
    ])
  })

  it('holds the last available credit during a pending request and rolls back all settlement writes on a ledger error', async () => {
    const pending = Promise.withResolvers<Response>()
    const entered = Promise.withResolvers<void>()
    const fetchImpl = vi.fn<typeof fetch>(async () => completion())
      .mockImplementationOnce(async () => { entered.resolve(); return pending.promise })
    const db = start({ fetchImpl })
    const admin = await register()
    await edit(admin, admin, { aiCreditBalance: 0.000001 })
    const first = chat(admin)
    await entered.promise
    expect((await chat(admin)).status).toBe(429)
    db.exec(`CREATE TEMP TRIGGER fail_ledger BEFORE INSERT ON ai_usage_ledger
      BEGIN SELECT RAISE(ABORT, 'rollback test'); END;`)
    pending.resolve(completion())
    expect((await frames(first)).at(-1)).toMatchObject({ error: expect.stringContaining('中断') })
    expect(await quota(admin)).toMatchObject({
      usedToday: 0, creditBalance: 0.000001, usedTokensToday: 0, inputTokensToday: 0, outputTokensToday: 0, estimatedCostCnyToday: 0
    })
    expect(db.prepare('SELECT * FROM ai_usage_ledger').all()).toHaveLength(0)
    db.exec('DROP TRIGGER fail_ledger')
    expect((await generate(admin)).quota).toMatchObject({ usedToday: 1, usedTokensToday: 6, creditBalance: 0 })
  })
})

describe('Stream failure and cancellation', () => {
  it('classifies upstream failures as safe 502s, logs only allowed fields and refunds every hold', async () => {
    using log = vi.spyOn(console, 'error').mockImplementation(() => {})
    const fetchImpl = vi.fn<typeof fetch>()
    const db = start({ fetchImpl, env: { AI_DEFAULT_CREDIT_BALANCE: '0.000001' } })
    const user = await register()
    const before = await quota(user)
    const prompt = 'private_prompt_text'
    const secret = 'sk-upstream-secret'
    const checkFailure = async (expected: string) => {
      const messages: CloudAiMessage[] = [{ role: 'user', content: prompt }]
      const response = await chat(user, { messages })
      expect(response.status).toBe(502)
      expect(await response.clone().json()).toEqual({ error: expected, message: expected })
      // Verify the desktop allowlist against the actual proxy response.
      const stream = streamCloudProxy({
        serverUrl: 'https://cloud.example', accessToken: user.accessToken, messages, fetchImpl: async () => response
      })
      await expect(stream.next()).rejects.toMatchObject({ message: expected })
      expect(await quota(user)).toEqual(before)
    }
    const cases = [
      [400, { code: 'unsupported_parameter', type: 'invalid_request_error', param: 'max_tokens' },
        'AI 上游不支持当前模型参数（400），请调整推理等级或检查模型配置'],
      ...['reasoning', 'max_output_tokens', 'input', 'instructions'].map(param =>
        [400, { code: 'unsupported_parameter', param }, 'AI 上游不支持当前模型参数（400），请调整推理等级或检查模型配置'] as const),
      [400, { code: 'model_not_found' }, 'AI 上游未找到该模型（400），请检查模型 ID 是否正确'],
      [400, { message: 'Maximum context length exceeded' }, '发送内容超过模型上下文上限（400），请缩短对话后重试'],
      [422, { message: 'Unsupported value for temperature' },
        'AI 上游不支持当前模型参数（400），请调整推理等级或检查模型配置'],
      [400, {}, 'AI 上游拒绝了本次请求（400），请检查模型 ID 与接口兼容性'],
      [401, {}, 'AI 上游密钥无效或无权访问该模型（401），请在管理后台检查 API Key'],
      [403, {}, 'AI 上游密钥无效或无权访问该模型（401），请在管理后台检查 API Key'],
      [404, {}, 'AI 上游未找到该模型或接口路径（404），请检查模型 ID 与 API 地址'],
      [429, {}, 'AI 上游限流或上游账户额度不足（429），请稍后重试或检查上游余额'],
      [503, {}, 'AI 上游服务暂时异常，请稍后重试']
    ] as const
    for (const [status, fields, expected] of cases) {
      const error = {
        code: secret, type: prompt, param: 'private-key', ...fields,
        message: ('message' in fields ? fields.message : '') + ' Authorization: Bearer ' + secret + ' ' + prompt
      }
      fetchImpl.mockResolvedValueOnce(Response.json({ error }, { status }))
      await checkFailure(expected)
      expect(diagnostic(log.mock.calls.at(-1), 'upstream')).toEqual({
        provider: 'custom', model: 'cloud-model', httpStatus: status,
        code: 'code' in fields ? fields.code : null, type: 'type' in fields ? fields.type : null,
        param: 'param' in fields ? fields.param : null
      })
    }
    fetchImpl.mockRejectedValueOnce(new DOMException(secret, 'TimeoutError'))
    await checkFailure('无法连接 AI 上游服务，请检查服务器网络与 API 地址')
    expect(log).toHaveBeenCalledTimes(cases.length + 1)
    expect(diagnostic(log.mock.calls.at(-1), 'upstream')).toMatchObject({
      httpStatus: null, type: 'timeout'
    })
    expect(JSON.stringify(log.mock.calls)).not.toMatch(/private-key|sk-upstream-secret|private_prompt_text|Authorization|Bearer/)
    expect(db.prepare('SELECT * FROM ai_usage_ledger').all()).toEqual([])
  })

  it('releases the last credit before reading a stalled error body and preserves a successful retry', async () => {
    using log = vi.spyOn(console, 'error').mockImplementation(() => {})
    const reading = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    const body = new ReadableStream<Uint8Array>({
      async pull() {
        reading.resolve()
        await release.promise
        throw new Error('private-key')
      }
    }, { highWaterMark: 0 })
    const fetchImpl = vi.fn<typeof fetch>(async () => completion())
      .mockResolvedValueOnce(new Response(body, { status: 429 }))
    start({ fetchImpl, env: { AI_DEFAULT_CREDIT_BALANCE: '0.000001' } })
    const user = await register()
    const failed = chat(user)
    await reading.promise
    expect(await quota(user)).toMatchObject({ usedToday: 0, creditBalance: 0.000001 })
    const retry = await generate(user)
    release.resolve()
    expect(await read(failed, 502)).toMatchObject({ error: expect.stringContaining('AI 上游限流') })
    expect(await quota(user)).toEqual(retry.quota)
    expect(body.locked).toBe(false)
    expect(JSON.stringify(log.mock.calls)).not.toContain('private-key')
  })

  it('reads fragmented error JSON up to 4096 bytes and cancels the remainder', async () => {
    using log = vi.spyOn(console, 'error').mockImplementation(() => {})
    const cancel = vi.fn()
    const json = JSON.stringify({ error: { message: '参数 max_tokens 无效' } })
    const fetchImpl = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(new ReadableStream<Uint8Array>({
        start(controller) {
          for (const byte of Buffer.from(json)) controller.enqueue(Uint8Array.of(byte))
          controller.close()
        }
      }), { status: 400 }))
      .mockResolvedValueOnce(new Response(new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(Buffer.alloc(4095, 32))
          controller.enqueue(Buffer.from(json))
        }, cancel
      }), { status: 400 }))
    start({ fetchImpl })
    const user = await register()
    expect(await read(chat(user), 502)).toMatchObject({ error: expect.stringContaining('不支持当前模型参数') })
    expect(await read(chat(user), 502)).toMatchObject({ error: expect.stringContaining('拒绝了本次请求') })
    expect(cancel).toHaveBeenCalledOnce()
    expect(log).toHaveBeenCalledTimes(2)
    expect((await quota(user)).usedToday).toBe(0)
  })

  it('refunds connection failures, empty streams and malformed frames without leaking secrets or erasing prior steps', async () => {
    using log = vi.spyOn(console, 'error').mockImplementation(() => {})
    const fetchImpl = vi.fn<typeof fetch>(async () => chatCompletion())
      .mockRejectedValueOnce(new Error('private-key'))
      .mockResolvedValueOnce(new Response('private-key', { status: 401 }))
      .mockResolvedValueOnce(new Response(null))
      .mockResolvedValueOnce(new Response(': heartbeat\n\n' + done))
      .mockResolvedValueOnce(new Response(frame({ choices: [{ delta: { role: 'assistant' } }] }) + 'data: {private-key\n\n'))
      .mockResolvedValueOnce(new Response(frame({ error: { message: 'private-key' } })))
    const db = start({ fetchImpl, env: { AI_DEFAULT_DAILY_QUOTA: '1', AI_MAX_STEPS_PER_RUN: '2' } })
    const user = await registerChatRelay()
    const run = { runId: 'retry' }
    for (let i = 0; i < 3; i++) {
      expect(await read(chat(user, run), 502)).toMatchObject({ error: expect.not.stringContaining('private-key') })
    }
    for (let i = 0; i < 3; i++) {
      expect(await frames(chat(user, run))).toEqual([{ error: 'AI 响应中断，请稍后重试' }])
    }
    expect(log.mock.calls.filter(([tag]) => tag === '[cloud-ai] stream error')).toHaveLength(3)
    expect(diagnostic(log.mock.calls.at(-2), 'stream')).toEqual({
      provider: 'custom', model: 'cloud-model', httpStatus: 200, type: 'invalid_json'
    })
    expect(JSON.stringify(log.mock.calls)).not.toContain('private-key')
    expect(db.prepare('SELECT * FROM ai_usage_ledger').all()).toEqual([])
    expect(await quota(user)).toMatchObject({ usedToday: 0, usedTokensToday: 0 })
    await generate(user, run)
    fetchImpl.mockRejectedValueOnce(new Error('connection lost'))
    expect(await read(chat(user, run), 502)).toMatchObject({ error: '无法连接 AI 上游服务，请检查服务器网络与 API 地址' })
    expect(await quota(user)).toMatchObject({ usedToday: 1, usedTokensToday: 6 })
    await generate(user, run)
    expect(db.prepare('SELECT * FROM ai_usage_ledger').all()).toHaveLength(2)
  })

  it('refunds a shared reservation only when every overlapping step failed', async () => {
    const first = Promise.withResolvers<Response>()
    const entered = Promise.withResolvers<void>()
    const second = Promise.withResolvers<Response>()
    const both = Promise.withResolvers<void>()
    const fetchImpl = vi.fn<typeof fetch>()
      .mockImplementationOnce(async () => { entered.resolve(); return first.promise })
      .mockImplementationOnce(async () => { both.resolve(); return second.promise })
    start({ fetchImpl, env: { AI_DEFAULT_DAILY_QUOTA: '1' } })
    const user = await register()
    const a = chat(user, { runId: 'pending', stepIndex: 0 })
    await entered.promise
    const b = chat(user, { runId: 'pending', stepIndex: 1 })
    await both.promise
    first.reject(new Error('connection lost'))
    expect((await a).status).toBe(502)
    expect((await quota(user)).usedToday).toBe(1)
    second.resolve(new Response(done))
    expect(await frames(b)).toEqual([{ error: 'AI 响应中断，请稍后重试' }])
    expect((await quota(user)).usedToday).toBe(0)
  })

  it('meters partial tool output once on interruption and cancels an idle upstream on reader disconnect', async () => {
    const call = frame({ choices: [{ delta: { tool_calls: [{ index: 0, id: 'call', function: { name: 'search' } }] } }] })
    const cancelled = Promise.withResolvers<void>()
    const fetchImpl = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(call + frame({ error: 'private-key' })))
      .mockResolvedValueOnce(new Response(new ReadableStream<Uint8Array>({
        start(controller) { controller.enqueue(Buffer.from(delta('回答'))) },
        cancel() { cancelled.resolve() }
      })))
    const db = start({ fetchImpl })
    const user = await registerChatRelay()
    expect(await frames(chat(user, { tools }))).toEqual([
      { toolCallDelta: { index: 0, id: 'call', name: 'search' } }, { error: 'AI 响应中断，请稍后重试' }
    ])
    const reader = (await chat(user)).body!.getReader()
    expect(new TextDecoder().decode((await reader.read()).value)).toContain('回答')
    await reader.cancel()
    await cancelled.promise
    await new Promise<void>(resolve => setImmediate(resolve))
    expect(db.prepare('SELECT estimated, output_tokens FROM ai_usage_ledger ORDER BY rowid').all())
      .toEqual([{ estimated: 1, output_tokens: 2 }, { estimated: 1, output_tokens: 3 }])
    expect((await quota(user)).usedToday).toBe(2)
  })
})

describe('Admin governance and reporting', () => {
  it('applies absolute and relative top-ups atomically, clamps deductions and audits the resulting balance', async () => {
    start()
    const admin = await register()
    const user = await register('reader@example.com')
    const patch = (body: AdminUpdateUserInput) => edit(admin, user, body)
    expect(await patch({ aiDailyTokenQuota: 12, aiBonusTokens: 100, aiUnlimited: true })).toMatchObject({
      aiDailyTokenQuota: 12, aiBonusTokens: 100, aiUnlimited: true, aiDailyTokensUsed: 0, aiEstimatedCostCny7d: 0
    })
    await Promise.all([patch({ aiBonusTokensDelta: 25 }), patch({ aiBonusTokensDelta: 10 })])
    expect((await quota(user)).bonusTokens).toBe(135)
    expect(await patch({ aiBonusTokensDelta: -150, aiUnlimited: false })).toMatchObject({ aiBonusTokens: 0, aiUnlimited: false })
    expect(await patch({ aiBonusTokens: 20, aiBonusTokensDelta: -5 })).toMatchObject({ aiBonusTokens: 15 })
    expect((await request('/admin/users/' + user.user.id, admin, { aiBonusTokens: -1 }, 'PATCH')).status).toBe(400)
    const logs = await read<AdminAuditEntry[]>(request('/admin/audit', admin))
    expect(logs).toHaveLength(5)
    expect(logs.every(log => log.action === 'user.update' && log.targetId === user.user.id && log.actorEmail === adminEmail)).toBe(true)
    const detail = logs.map(log => log.detail).join('\n')
    for (const phrase of ['每日 Token 额度设为 12', '加油包设为 100', '+25', '+10', '-150', '余额 0', '开启 AI 无上限', '关闭 AI 无上限']) {
      expect(detail).toContain(phrase)
    }
  })

  it('uses UTC+8 calendar days for profiles, run continuations, overview, and seven-day per-user costs', async () => {
    const db = start()
    const admin = await register()
    const user = await register('reader@example.com')
    expect(await overview(admin)).toMatchObject({
      aiRequestsToday: 0, aiBilledTokens7d: 0, aiEstimatedCostCny7d: 0, aiTopConsumers7d: []
    })
    await generate(user, { runId: 'midnight' })
    time += 30_000
    expect(await quota(user)).toMatchObject({ usedToday: 0, usedTokensToday: 0, estimatedCostCnyToday: 0 })
    await generate(user, { runId: 'midnight', stepIndex: 1 })
    await generate(user)
    await generate(admin)
    const insert = db.prepare(`INSERT INTO ai_usage_daily (day_key, user_id, request_count,
      input_tokens, output_tokens, billed_tokens, estimated_cost_cny, created_at, updated_at)
      VALUES (?, ?, 3, 10, 5, 20, 0.0001, ?, ?)`)
    for (const day of ['2026-12-22', '2026-12-23', '2026-12-30']) insert.run(day, user.user.id, time, time)
    const expected = {
      aiDailyTokenQuota: 100000, aiDailyUsed: 1, aiDailyTokensUsed: 12, aiInputTokensToday: 8,
      aiOutputTokensToday: 4, aiBonusTokens: 0, aiUnlimited: false, aiEstimatedCostCny7d: 0.000172
    }
    const updated = await edit(admin, user, { displayName: '读者' })
    expect(updated).toMatchObject(expected)
    expect(await read(request('/admin/users?q=reader', admin))).toEqual({ total: 1, items: [updated] })
    const stats = await overview(admin)
    expect(stats).toMatchObject({
      aiRequestsToday: 2, aiRequests7d: 6,
      aiInputTokensToday: 12, aiOutputTokensToday: 6, aiBilledTokensToday: 18, aiEstimatedCostCnyToday: 0.000072,
      aiInputTokens7d: 26, aiOutputTokens7d: 13, aiBilledTokens7d: 44, aiEstimatedCostCny7d: 0.000196
    })
    expect(stats.aiTopConsumers7d).toEqual([
      { userId: user.user.id, email: user.user.email, displayName: '读者', inputTokens: 22, cachedInputTokens: 0, outputTokens: 11,
        billedTokens: 38, estimatedCostCny: 0.000172, requestCount: 5 },
      { userId: admin.user.id, email: adminEmail, displayName: 'admin', inputTokens: 4, cachedInputTokens: 0, outputTokens: 2,
        billedTokens: 6, estimatedCostCny: 0.000024, requestCount: 1 }
    ])
  })

  it('fetches live models from upstream via /admin/ai/models using saved or draft credentials without leaking secrets', async () => {
    const fetchImpl = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({
        data: [{ id: 'deepseek-pro' }, { id: 'deepseek-flash' }, { id: 'deepseek-flash' }]
      }))
      .mockResolvedValueOnce(Response.json({ data: [{ id: 'gpt-5-mini' }] }))
      .mockResolvedValueOnce(new Response('invalid sk-secret-leak', { status: 401 }))
    start({ fetchImpl })
    const admin = await register()
    const member = await register('member@example.com')
    expect((await request('/admin/ai/models', member, {})).status).toBe(403)
    const saved = await read<{ models: string[] }>(request('/admin/ai/models', admin, {}))
    expect(saved).toEqual({ models: ['deepseek-flash', 'deepseek-pro'] })
    expect(fetchImpl.mock.calls[0]?.[0]).toBe('https://upstream.example/v1/models')
    expect(new Headers(fetchImpl.mock.calls[0]?.[1]?.headers).get('authorization')).toBe('Bearer private-key')
    const draft = await read<{ models: string[] }>(request('/admin/ai/models', admin, {
      aiUpstreamBaseUrl: 'https://api.openai.com/v1/', aiUpstreamApiKey: 'sk-draft-key'
    }))
    expect(draft).toEqual({ models: ['gpt-5-mini'] })
    expect(fetchImpl.mock.calls[1]?.[0]).toBe('https://api.openai.com/v1/models')
    expect(new Headers(fetchImpl.mock.calls[1]?.[1]?.headers).get('authorization')).toBe('Bearer sk-draft-key')
    const failed = await read<{ error: string }>(request('/admin/ai/models', admin, {}), 502)
    expect(failed.error).not.toContain('sk-secret-leak')
    expect(failed.error).not.toContain('private-key')
    expect((await request('/admin/ai/models', admin, { aiUpstreamBaseUrl: 'ftp://bad.example' })).status).toBe(400)
  })

  it('ranks at most eight consumers by billed tokens, excluding empty reservations', async () => {
    const db = start()
    const admin = await register()
    for (let n = 0; n <= 10; n++) {
      const user = db.prepare(`INSERT INTO users (email, password_hash, display_name, role,
        storage_quota_bytes, ai_daily_quota, created_at, updated_at)
        VALUES (?, 'disabled', ?, 'user', 0, 0, ?, ?) RETURNING id`).get(`user${n}@example.com`, String(n), time, time)!
      db.prepare(`INSERT INTO ai_usage_daily (user_id, day_key, request_count, billed_tokens, created_at, updated_at)
        VALUES (?, '2026-12-28', 0, ?, ?, ?)`).run(String(user.id), n, time, time)
    }
    const result = await overview(admin)
    expect(result.aiBilledTokens7d).toBe(55)
    expect(result.aiTopConsumers7d?.map(entry => entry.billedTokens)).toEqual([10, 9, 8, 7, 6, 5, 4, 3])
  })
})
