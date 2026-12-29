import { mkdtempSync, rmSync } from 'node:fs'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { serve } from '@hono/node-server'
import type { CreateCloudServer } from '../../server/src/types.js'
import type { AgentStreamEvent } from '../../src/shared/contracts/agent'
import type { AdminOverviewStats, AdminUserRow } from '../../src/shared/contracts/sync'
import { uuidv7 } from '../../src/shared/ids'
import { createHandlers } from '../../src/main/ipc/registerHandlers'
import { VaultManager } from '../../src/main/vault/vaultManager'

const { createCloudServer } = await vi.importActual<{ createCloudServer: CreateCloudServer }>('../../server/src/app')

const cleanups: Array<() => Promise<void> | void> = []

afterEach(async () => {
  while (cleanups.length) {
    const fn = cleanups.pop()!
    await fn()
  }
})

function readRequestBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    req.on('data', chunk => chunks.push(Buffer.from(chunk)))
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
    req.on('error', reject)
  })
}

function writeSseFrame(res: ServerResponse, payload: unknown) {
  res.write(`data: ${JSON.stringify(payload)}\n\n`)
}

async function startMockUpstream(script: Array<{
  content?: string
  toolCalls?: Array<{ id: string; name: string; args: Record<string, unknown> }>
  promptTokens: number
  completionTokens: number
}>) {
  let callIndex = 0
  const seenRequests: Array<{ path?: string; model?: string; toolsCount: number; includeUsage: boolean }> = []
  const server = createServer(async (req, res) => {
    const raw = await readRequestBody(req)
    const body = JSON.parse(raw) as {
      model?: string
      tools?: unknown[]
      stream_options?: { include_usage?: boolean }
    }
    const responses = req.url === '/v1/responses'
    seenRequests.push({
      path: req.url,
      model: body.model,
      toolsCount: Array.isArray(body.tools) ? body.tools.length : 0,
      includeUsage: body.stream_options?.include_usage === true
    })
    const step = script[callIndex++] ?? {
      content: '已完成任务。',
      promptTokens: 120,
      completionTokens: 40
    }
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache'
    })
    if (step.toolCalls?.length) {
      step.toolCalls.forEach((tc, index) => {
        const serialized = JSON.stringify(tc.args)
        const mid = Math.max(1, Math.floor(serialized.length / 2))
        if (responses) {
          const itemId = 'fc_' + tc.id
          writeSseFrame(res, {
            type: 'response.output_item.added', output_index: index,
            item: { type: 'function_call', id: itemId, call_id: tc.id, name: tc.name, arguments: '' }
          })
          for (const delta of [serialized.slice(0, mid), serialized.slice(mid)]) {
            writeSseFrame(res, { type: 'response.function_call_arguments.delta', item_id: itemId, output_index: index, delta })
          }
          return
        }
        writeSseFrame(res, {
          choices: [{
            index: 0,
            delta: {
              role: 'assistant',
              tool_calls: [{ index, id: tc.id, type: 'function', function: { name: tc.name, arguments: serialized.slice(0, mid) } }]
            },
            finish_reason: null
          }]
        })
        writeSseFrame(res, {
          choices: [{
            index: 0,
            delta: {
              tool_calls: [{ index, function: { arguments: serialized.slice(mid) } }]
            },
            finish_reason: null
          }]
        })
      })
    } else {
      const text = step.content ?? ''
      const mid = Math.max(1, Math.floor(text.length / 2))
      for (const delta of [text.slice(0, mid), text.slice(mid)]) {
        if (delta) writeSseFrame(res, responses
          ? { type: 'response.output_text.delta', delta }
          : { choices: [{ index: 0, delta: { content: delta }, finish_reason: null }] })
      }
    }
    const total = step.promptTokens + step.completionTokens
    if (responses) {
      writeSseFrame(res, { type: 'response.completed', response: { usage: {
        input_tokens: step.promptTokens, output_tokens: step.completionTokens, total_tokens: total
      } } })
    } else {
      writeSseFrame(res, { choices: [{ index: 0, delta: {}, finish_reason: step.toolCalls?.length ? 'tool_calls' : 'stop' }] })
      writeSseFrame(res, { choices: [], usage: {
        prompt_tokens: step.promptTokens, completion_tokens: step.completionTokens, total_tokens: total
      } })
      res.write('data: [DONE]\n\n')
    }
    res.end()
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const port = (server.address() as AddressInfo).port
  cleanups.push(() => new Promise<void>(resolve => server.close(() => resolve())))
  return { url: `http://127.0.0.1:${port}/v1`, seenRequests }
}

function waitForEvent(
  events: AgentStreamEvent[],
  predicate: (event: AgentStreamEvent) => boolean,
  timeoutMs = 15_000
): Promise<AgentStreamEvent> {
  return new Promise((resolve, reject) => {
    const start = Date.now()
    const check = () => {
      const found = events.find(predicate)
      if (found) { resolve(found); return }
      if (Date.now() - start > timeoutMs) {
        reject(new Error(`Timed out waiting for agent event. Seen: ${events.map(e => e.type).join(', ')}`))
        return
      }
      setTimeout(check, 20)
    }
    check()
  })
}

describe('v1.4 6-track end-to-end integration (HJM·Cloud Token Ledger + LangGraph Agent + 16 Vault Tools + Rollback)', () => {
  it.each(['responses', 'chat'] as const)('runs a full Plan -> Approve -> Research -> Write Diff -> Snapshot Rollback loop over live HJM·Cloud (%s) with exact Token accounting', async apiMode => {
    const dir = mkdtempSync(join(tmpdir(), 'hjm-v14-e2e-'))
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }))

    // 1. Create a real vault with a seed document
    const vault = new VaultManager(join(dir, 'profile'), join(dir, 'vault'))
    vault.initialize()
    cleanups.push(() => vault.close())
    const seedDoc = vault.documents.create({
      title: '产品架构评审',
      plainText: '# 核心目标\n\n保持本地优先与零冲突架构。\n\n## 待确认\n\n需要补充 Token 计量方案。'
    })

    // 2. Start mock upstream OpenAI-compatible LLM driving real LangGraph tool calls
    const upstream = await startMockUpstream([
      // Step 1 (Plan research): search_vault + read_document
      {
        toolCalls: [
          { id: 'call_search_1', name: 'search_vault', args: { query: '产品架构评审' } },
          { id: 'call_read_1', name: 'read_document', args: { docId: seedDoc.id } }
        ],
        promptTokens: 600,
        completionTokens: 120
      },
      // Step 2 (Plan submission): submit_plan -> triggers plan_interrupt
      {
        toolCalls: [
          {
            id: 'call_plan_1',
            name: 'submit_plan',
            args: {
              summary: '补充架构文档并新建追踪记录',
              steps: [
                { title: '更新产品架构评审文档', detail: '在文档末尾追加 Token 计量落地方案', toolHint: 'propose_edit_document' },
                { title: '新建复盘归档文档', detail: '创建独立的 v1.4 调研纪要文档', toolHint: 'propose_create_document' }
              ]
            }
          }
        ],
        promptTokens: 900,
        completionTokens: 160
      },
      // Step 3 (Execute after plan approved): propose_edit_document + propose_create_document -> triggers approval_interrupt
      {
        toolCalls: [
          {
            id: 'call_edit_1',
            name: 'propose_edit_document',
            args: {
              docId: seedDoc.id,
              editMode: 'append_section',
              sectionHeading: '待确认',
              markdown: '已升级为真实输入/输出 Token 账本与加油包机制。',
              summary: '追加 Token 计量小节'
            }
          },
          {
            id: 'call_create_1',
            name: 'propose_create_document',
            args: {
              title: 'v1.4 架构联调纪要',
              markdown: '# 联调纪要\n\n详见 [[产品架构评审]]。',
              tags: ['架构']
            }
          }
        ],
        promptTokens: 1100,
        completionTokens: 220
      },
      // Step 4 (Final answer after write approval executed)
      {
        content: '已完成更新 [1]，并创建了《v1.4 架构联调纪要》。',
        promptTokens: 1200,
        completionTokens: 80
      }
    ])

    // 3. Boot real HJM·Cloud server with Token Metering v2
    const adminEmail = 'admin@sunwell.best'
    const cloud = createCloudServer({
      env: {
        NODE_ENV: 'test',
        DATA_DIR: join(dir, 'cloud-data'),
        ADMIN_DIST_DIR: join(dir, 'absent-admin'),
        JWT_SECRET: 'v14-integration-secret-key-minimum-32-chars!!',
        ADMIN_EMAILS: adminEmail,
        DEFAULT_REGISTRATION_MODE: 'open',
        AI_PROXY_ENABLED: 'true',
        AI_UPSTREAM_BASE_URL: upstream.url,
        AI_UPSTREAM_MODEL: 'deepseek-chat',
        AI_UPSTREAM_API_KEY: 'sk-upstream-test-secret',
        AI_DEFAULT_DAILY_TOKEN_QUOTA: '20000',
        AI_OUTPUT_TOKEN_WEIGHT: '2',
        AI_INPUT_PRICE_PER_MILLION_CNY: '2',
        AI_OUTPUT_PRICE_PER_MILLION_CNY: '8',
        AI_MAX_STEPS_PER_RUN: '12'
      }
    })
    cleanups.push(() => cloud.close())
    const cloudServer = await new Promise<ReturnType<typeof serve>>(resolveServer => {
      const s = serve({ fetch: cloud.app.fetch, port: 0, hostname: '127.0.0.1' }, () => resolveServer(s))
    })
    const cloudPort = (cloudServer.address() as AddressInfo).port
    const cloudUrl = `http://127.0.0.1:${cloudPort}`
    cleanups.push(() => new Promise<void>(resolve => cloudServer.close(() => resolve())))

    // 4. Register admin via HTTP
    const adminRegRes = await fetch(`${cloudUrl}/api/v1/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: adminEmail,
        password: 'AdminPassword123!',
        displayName: '站长',
        deviceName: 'Admin Browser',
        platform: 'web'
      })
    })
    expect(adminRegRes.status).toBe(200)
    const adminAuth = await adminRegRes.json() as { accessToken: string }
    if (apiMode === 'chat') {
      const settings = await fetch(`${cloudUrl}/api/v1/admin/config`, {
        method: 'PATCH',
        headers: { Authorization: `Bearer ${adminAuth.accessToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ aiProviders: [{ id: 'custom', apiMode }] })
      })
      expect(settings.status).toBe(200)
    }

    // 5. Wire real main-process IPC handlers (Sync + AiRuntime + AgentService + 16 Vault Tools + ProposalExecutor)
    const agentEvents: AgentStreamEvent[] = []
    let disposer: (() => void) | undefined
    const handlers = createHandlers(vault, async () => null, {
      autoStartSync: false,
      onAgentStreamEvent: event => agentEvents.push(event),
      registerDisposer: fn => { disposer = fn }
    })
    cleanups.push(() => disposer?.())

    // 6. Register desktop client user via sync:register and verify Token quota
    const syncState = await handlers['sync:register']({
      email: 'alice@sunwell.best',
      password: 'AlicePassword123!',
      displayName: 'Alice',
      serverUrl: cloudUrl
    })
    expect(syncState.user?.email).toBe('alice@sunwell.best')
    expect(syncState.user?.aiDailyTokenQuota).toBe(20_000)

    const initialQuota = await handlers['ai:getCloudQuota']()
    expect(initialQuota.enabled).toBe(true)
    expect(initialQuota.dailyTokenLimit).toBe(20_000)
    expect(initialQuota.usedTokensToday).toBe(0)
    expect(initialQuota.bonusTokens).toBe(0)

    // 7. Start a Plan-mode LangGraph Agent session
    const session = await handlers['agent:createSession']({ title: '架构联调测试', mode: 'plan' })
    const runId = 'run-' + uuidv7().replaceAll('-', '')
    await handlers['agent:sendMessage']({
      sessionId: session.id,
      runId,
      mode: 'plan',
      prompt: '请先调研产品架构评审文档，规划补充 Token 计量方案并新建联调纪要。',
      activeDocId: seedDoc.id
    })

    // 8. Wait for LangGraph plan_interrupt
    const planInterruptEvent = await waitForEvent(agentEvents, e => e.type === 'plan_interrupt')
    expect(planInterruptEvent.type).toBe('plan_interrupt')
    if (planInterruptEvent.type !== 'plan_interrupt') throw new Error('Expected plan_interrupt')
    expect(planInterruptEvent.proposal.steps).toHaveLength(2)

    // Approve the plan -> Agent executes write proposals and pauses at approval_interrupt
    await handlers['agent:resumeInterrupt']({
      sessionId: session.id,
      runId,
      interruptId: planInterruptEvent.proposal.interruptId,
      decision: 'approve'
    })

    const approvalEvent = await waitForEvent(agentEvents, e => e.type === 'approval_interrupt')
    expect(approvalEvent.type).toBe('approval_interrupt')
    if (approvalEvent.type !== 'approval_interrupt') throw new Error('Expected approval_interrupt')
    expect(approvalEvent.proposal.actions.map(a => a.kind)).toEqual(['edit_document', 'create_document'])
    const editAction = approvalEvent.proposal.actions[0]!
    expect(editAction.kind === 'edit_document' && editAction.afterMarkdown).toContain('已升级为真实输入/输出 Token 账本与加油包机制')

    // Approve both write actions
    await handlers['agent:resumeInterrupt']({
      sessionId: session.id,
      runId,
      interruptId: approvalEvent.proposal.interruptId,
      decision: 'approve',
      approvedActionIds: approvalEvent.proposal.actions.map(a => a.id)
    })

    const doneEvent = await waitForEvent(agentEvents, e => e.type === 'done')
    expect(doneEvent.type).toBe('done')
    if (doneEvent.type !== 'done') throw new Error('Expected done')
    expect(doneEvent.message.content).toContain('已完成更新')
    expect(doneEvent.message.citations?.some(c => c.docId === seedDoc.id)).toBe(true)

    const execEvent = agentEvents.find(e => e.type === 'execution_result')
    expect(execEvent?.type).toBe('execution_result')
    if (!execEvent || execEvent.type !== 'execution_result') throw new Error('Expected execution_result')
    expect(execEvent.result.appliedCount).toBe(2)
    expect(execEvent.result.rollback?.snapshotIds.length).toBe(1)

    // Verify vault mutations landed on disk & FTS5
    const editedDoc = vault.documents.get(seedDoc.id)
    expect(editedDoc?.plainText).toContain('已升级为真实输入/输出 Token 账本与加油包机制')
    const createdDoc = vault.documents.listTree(false).find(d => d.title === 'v1.4 架构联调纪要')
    expect(createdDoc).toBeTruthy()

    // 9. Verify live HJM·Cloud Token Ledger & Admin Analytics
    // Upstream tokens: input = 600 + 900 + 1100 + 1200 = 3800, output = 120 + 160 + 220 + 80 = 580
    // Billed tokens with outputWeight=2: 3800 + 580*2 = 4960
    expect(upstream.seenRequests).toHaveLength(4)
    const path = apiMode === 'chat' ? '/v1/chat/completions' : '/v1/responses'
    for (const request of upstream.seenRequests) {
      expect(request).toMatchObject({ path, includeUsage: apiMode === 'chat' })
    }

    const overviewRes = await fetch(`${cloudUrl}/api/v1/admin/overview`, {
      headers: { Authorization: `Bearer ${adminAuth.accessToken}` }
    })
    expect(overviewRes.status).toBe(200)
    const overview = await overviewRes.json() as AdminOverviewStats
    expect(overview.aiRequestsToday).toBe(1) // Same runId across 4 LLM calls counted once!
    expect(overview.aiInputTokensToday).toBe(3800)
    expect(overview.aiOutputTokensToday).toBe(580)
    expect(overview.aiBilledTokensToday).toBe(4960)
    expect(overview.aiEstimatedCostCnyToday).toBeGreaterThan(0)
    expect(overview.aiTopConsumers7d?.[0]?.email).toBe('alice@sunwell.best')

    // Admin grants +50,000 bonus tokens and client immediately reflects it
    const usersRes = await fetch(`${cloudUrl}/api/v1/admin/users`, {
      headers: { Authorization: `Bearer ${adminAuth.accessToken}` }
    })
    const { items } = await usersRes.json() as { items: AdminUserRow[] }
    const aliceRow = items.find(u => u.email === 'alice@sunwell.best')!
    expect(aliceRow.aiDailyTokensUsed).toBe(4960)

    const grantRes = await fetch(`${cloudUrl}/api/v1/admin/users/${aliceRow.id}`, {
      method: 'PATCH',
      headers: { Authorization: `Bearer ${adminAuth.accessToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ aiBonusTokensDelta: 50_000 })
    })
    expect(grantRes.status).toBe(200)

    const refreshedQuota = await handlers['ai:getCloudQuota']()
    expect(refreshedQuota.usedTokensToday).toBe(4960)
    expect(refreshedQuota.bonusTokens).toBe(50_000)

    // Local usage stats also recorded accurately
    const localStats = await handlers['agent:getUsageStats']()
    expect(localStats.inputTokensToday).toBe(3800)
    expect(localStats.outputTokensToday).toBe(580)
    expect(localStats.totalTokensToday).toBe(4380)

    // 10. One-click Rollback restores original document and removes created document
    const rollbackResult = await handlers['agent:rollbackExecution'](execEvent.result.executionId)
    expect(rollbackResult.ok).toBe(true)
    expect(rollbackResult.restoredDocIds).toContain(seedDoc.id)
    expect(rollbackResult.removedIds).toContain(createdDoc!.id)

    const restoredDoc = vault.documents.get(seedDoc.id)
    expect(restoredDoc?.plainText).not.toContain('已升级为真实输入/输出 Token 账本与加油包机制')
    expect(restoredDoc?.plainText).toContain('保持本地优先与零冲突架构')
    expect(vault.documents.listTree(false).find(d => d.id === createdDoc!.id)).toBeUndefined()
  }, 30_000)
})
