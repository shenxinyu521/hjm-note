import { serve } from '@hono/node-server'
import { mkdtempSync, rmSync } from 'node:fs'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { CreateCloudServer } from '../../server/src/types.js'
import { AiRuntime } from '../../src/main/features/ai/providers'
import { VaultAssistantService } from '../../src/main/features/ai/rag'
import { AssetService } from '../../src/main/features/editor/assetService'
import { createMemoryCipher, SyncEngine } from '../../src/main/features/sync'
import { VaultManager } from '../../src/main/vault/vaultManager'
import type { AiStreamEvent } from '../../src/shared/contracts/ai'
import type {
  AdminBackupResult, AdminOverviewStats, AdminUpdateUserInput, AdminUserRow, AuthSessionResponse, LoginRequest
} from '../../src/shared/contracts/sync'

interface AdminClientInstance {
  login(input: Pick<LoginRequest, 'email' | 'password'>): Promise<Pick<AuthSessionResponse, 'user' | 'device'>>
  getOverview(): Promise<AdminOverviewStats>
  getUsers(query?: { q?: string }): Promise<{ items: AdminUserRow[]; total: number }>
  updateUser(id: string, input: AdminUpdateUserInput): Promise<void>
  backup(): Promise<AdminBackupResult>
}
type AdminClientCtor = new (options?: { fetchImpl?: typeof fetch }) => AdminClientInstance

const { createCloudServer } = await vi.importActual<{ createCloudServer: CreateCloudServer }>('../../server/src/app')
const { AdminClient } = await vi.importActual<{ AdminClient: AdminClientCtor }>('../../server/admin-ui/src/api/adminClient')

const cleanups: Array<() => Promise<void> | void> = []

afterEach(async () => {
  while (cleanups.length) {
    const fn = cleanups.pop()!
    await fn()
  }
})

const tinyPng = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8/5+hHgAHggJ/PchI7wAAAABJRU5ErkJggg==',
  'base64'
)

function sseResponse(chunks: string[]) {
  const encoder = new TextEncoder()
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const delta of chunks) {
        controller.enqueue(encoder.encode(`data: ${JSON.stringify({ type: 'response.output_text.delta', delta })}\n\n`))
      }
      controller.enqueue(encoder.encode('data: {"type":"response.completed"}\n\n'))
      controller.close()
    }
  })
  return new Response(body, { status: 200, headers: { 'Content-Type': 'text/event-stream' } })
}

describe('v1.3 full 5-track live loopback integration (Server + Admin + Client Sync + AI Inline + Vault RAG)', () => {
  it('syncs documents, tags, PNG assets and conflicts across two Macs, streams grounded AI via cloud proxy, and governs via AdminClient', async () => {
    const root = mkdtempSync(join(tmpdir(), 'hjm-v13-int-'))
    cleanups.push(() => rmSync(root, { recursive: true, force: true }))

    const aiCalls: string[] = []
    const mockUpstreamFetch: typeof fetch = async (url, init) => {
      aiCalls.push(String(url))
      const parsed = JSON.parse(String(init?.body ?? '{}')) as { instructions?: string; input: Array<{ content?: string }> }
      const prompt = [parsed.instructions, ...parsed.input.map(m => m.content)].join('\n')
      if (prompt.includes('suggestedTags')) {
        return sseResponse([JSON.stringify({
          summary: '关于跨机云同步的架构笔记。',
          suggestedTags: [{ name: '云同步', reason: '核心主题' }],
          suggestedLinks: [],
          extractedTasks: ['部署 DMIT 1Panel 反代']
        })])
      }
      return sseResponse(['根据知识库记录，', '跨机同步采用 WireGuard 内网隧道与记录级增量协议 [1]。'])
    }

    const cloud = createCloudServer({
      fetchImpl: mockUpstreamFetch,
      env: {
        NODE_ENV: 'test',
        DATA_DIR: join(root, 'cloud-data'),
        JWT_SECRET: 'test-v13-integration-secret-at-least-32-chars!!',
        ADMIN_EMAILS: 'admin@sunwell.best',
        ADMIN_DIST_DIR: resolve('server/dist/admin'),
        AI_PROXY_ENABLED: 'true',
        AI_UPSTREAM_BASE_URL: 'https://mock-upstream.example/v1',
        AI_UPSTREAM_MODEL: 'deepseek-chat',
        AI_UPSTREAM_API_KEY: 'sk-mock-upstream-key-123456',
        AI_DEFAULT_DAILY_QUOTA: '15'
      }
    })
    cleanups.push(() => cloud.close())

    const httpServer = await new Promise<ReturnType<typeof serve>>(resolveServer => {
      const server = serve({ fetch: cloud.app.fetch, hostname: '127.0.0.1', port: 0 }, () => resolveServer(server))
    })
    cleanups.push(() => new Promise<void>(resolveClose => httpServer.close(() => resolveClose())))
    const port = (httpServer.address() as AddressInfo).port
    const baseUrl = `http://127.0.0.1:${port}`

    // Verify Track 2 built Admin SPA is served cleanly by Track 1 at /admin
    const adminHtml = await fetch(`${baseUrl}/admin`)
    expect(adminHtml.status).toBe(200)
    expect(await adminHtml.text()).toContain('HJM·Cloud')

    // Boot two completely independent fresh desktop vaults (different local vaultIds!)
    const macA = new VaultManager(join(root, 'profile-a'), join(root, 'vault-a'))
    macA.initialize()
    cleanups.push(() => macA.close())

    const macB = new VaultManager(join(root, 'profile-b'), join(root, 'vault-b'))
    macB.initialize()
    cleanups.push(() => macB.close())
    expect(macA.vaultId).not.toBe(macB.vaultId)

    const syncA = new SyncEngine(macA, { cipher: createMemoryCipher(), autoStart: false, deviceName: 'MacBook Pro A' })
    const syncB = new SyncEngine(macB, { cipher: createMemoryCipher(), autoStart: false, deviceName: 'Mac Studio B' })
    cleanups.push(() => { syncA.dispose(); syncB.dispose() })

    // 1. Open registration from Mac A & create doc with tag + PNG asset
    const regState = await syncA.register({
      email: 'alice@sunwell.best',
      password: 'Password123!',
      displayName: 'Alice',
      serverUrl: baseUrl
    })
    expect(regState.user?.email).toBe('alice@sunwell.best')

    const asset = new AssetService(macA).save({
      filename: 'topology.png',
      mimeType: 'image/png',
      base64Data: tinyPng.toString('base64')
    })
    const docA = macA.documents.create({
      title: 'DMIT 与落地机同步方案',
      plainText: `核心架构：使用 WireGuard 内网隧道与记录级增量同步。\n\n![拓扑](${asset.url})`,
      tagNames: ['云同步']
    })
    const pushedA = await syncA.syncNow()
    expect(pushedA.status).toBe('idle')
    expect(pushedA.conflictCount).toBe(0)

    // 2. Mac B logs into the same account & pulls — doc, tags, FTS5 search, and PNG asset all arrive
    await syncB.login({ email: 'alice@sunwell.best', password: 'Password123!', serverUrl: baseUrl })
    const pulledB = await syncB.syncNow()
    expect({ status: pulledB.status, lastError: pulledB.lastError }).toEqual({ status: 'idle', lastError: null })

    const docOnB = macB.documents.get(docA.id)
    expect(docOnB?.title).toBe('DMIT 与落地机同步方案')
    expect(docOnB?.tags.map(t => t.name)).toContain('云同步')
    expect(macB.search.queryUnified('WireGuard').some(hit => hit.id === docA.id)).toBe(true)
    const assetOnB = macB.db.get<{ sha256: string }>('SELECT sha256 FROM assets WHERE sha256 = ?', asset.sha256)
    expect(assetOnB?.sha256).toBe(asset.sha256)

    // 3. Concurrent offline edits on Mac A & Mac B trigger real server conflict -> resolve via keep_both
    macA.documents.update(docA.id, { plainText: 'Mac A 离线修改版本：新增限流说明。' })
    await syncA.syncNow()

    macB.documents.update(docA.id, { plainText: 'Mac B 离线修改版本：补充备份策略。' })
    const conflictedB = await syncB.syncNow()
    expect(conflictedB.status).toBe('conflict')
    expect(conflictedB.conflictCount).toBe(1)
    const conflicts = syncB.listConflicts()
    expect(conflicts).toHaveLength(1)
    const resolvedB = await syncB.resolveConflict(conflicts[0]!.id, 'keep_both')
    expect(resolvedB.conflictCount).toBe(0)
    expect(resolvedB.status).toBe('idle')
    const treeB = macB.documents.listTree()
    expect(treeB.some(d => d.title.includes('冲突副本'))).toBe(true)

    // 4. Track 4 AiRuntime + Track 5 VaultAssistantService streaming grounded citations through Track 1 AI Proxy!
    const aiEvents: AiStreamEvent[] = []
    const aiRuntime = new AiRuntime({
      vaultRoot: macA.vaultRoot,
      cipher: createMemoryCipher(),
      getCloudAuth: syncA.getCloudAuth,
      emit: event => aiEvents.push(event)
    })
    cleanups.push(() => aiRuntime.dispose())

    const assistant = new VaultAssistantService(macA.db, aiRuntime)
    cleanups.push(() => assistant.dispose())

    const quotaBefore = await aiRuntime.getCloudQuota()
    expect(quotaBefore).toMatchObject({ enabled: true, usedToday: 0, dailyLimit: 15, model: 'deepseek-chat' })

    const askAck = assistant.askVaultStream(
      { requestId: 'int_ask_1', question: 'WireGuard 同步方案是什么', scope: 'vault' },
      event => aiEvents.push(event)
    )
    expect(askAck.citations.length).toBeGreaterThan(0)
    await vi.waitFor(() => {
      expect(aiEvents.some(e => e.requestId === 'int_ask_1' && e.type === 'done')).toBe(true)
    })
    const doneEvent = aiEvents.find(e => e.requestId === 'int_ask_1' && e.type === 'done')
    expect(doneEvent && doneEvent.type === 'done' ? doneEvent.fullText : '').toContain('[1]')
    expect(doneEvent && doneEvent.type === 'done' ? doneEvent.quota?.usedToday : 0).toBe(1)
    expect(aiCalls).toEqual(['https://mock-upstream.example/v1/responses'])

    // 5. Track 2 AdminClient authenticates against Track 1 and governs users, config, and online backup
    const adminFetch: typeof fetch = (input, init) => {
      const url = typeof input === 'string' && input.startsWith('/') ? baseUrl + input : input
      return fetch(url, init)
    }
    const adminClient = new AdminClient({ fetchImpl: adminFetch })
    // Bootstrap admin account via open registration (email is in ADMIN_EMAILS allowlist)
    const adminReg = await fetch(`${baseUrl}/api/v1/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: 'admin@sunwell.best',
        password: 'AdminPassword123!',
        displayName: '站长',
        deviceName: 'Admin Browser',
        platform: 'web'
      })
    })
    expect(adminReg.status).toBe(200)

    const identity = await adminClient.login({ email: 'admin@sunwell.best', password: 'AdminPassword123!' })
    expect(identity.user.role).toBe('admin')

    const overview = await adminClient.getOverview()
    expect(overview.totalUsers).toBe(2)
    expect(overview.totalSyncedEntities).toBeGreaterThan(0)
    expect(overview.aiRequestsToday).toBe(1)

    const usersList = await adminClient.getUsers({ q: 'alice' })
    expect(usersList.items).toHaveLength(1)
    await adminClient.updateUser(usersList.items[0]!.id, {
      storageQuotaBytes: 2 * 1024 * 1024 * 1024,
      aiDailyQuota: 50
    })
    const refreshedAlice = (await adminClient.getUsers({ q: 'alice' })).items[0]!
    expect(refreshedAlice.storageQuotaBytes).toBe(2 * 1024 * 1024 * 1024)
    expect(refreshedAlice.aiDailyQuota).toBe(50)

    const backupRes = await adminClient.backup()
    expect(backupRes.filename).toMatch(/\.db$/)
    expect(backupRes.sizeBytes).toBeGreaterThan(0)
  })
})
