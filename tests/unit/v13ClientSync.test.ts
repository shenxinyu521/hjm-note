import { createHash } from 'node:crypto'
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { build } from 'vite'
import { CanvasRepo } from '../../src/main/features/canvas'
import { DatabaseRepo } from '../../src/main/features/database'
import { AssetService, resolveAssetFilePath, saveRichContent } from '../../src/main/features/editor'
import { getBacklinks } from '../../src/main/features/knowledge/linkRepo'
import {
  createMemoryCipher, createSyncHandlers, EntityApplier, EntityCollector, SyncEngine, SyncMetaStore,
  type PullSummary, type SyncEngineOptions
} from '../../src/main/features/sync'
import { VaultManager } from '../../src/main/vault/vaultManager'
import {
  assetCheckRequestSchema, conflictResolutionStrategies, DEFAULT_CLOUD_SERVER_URL, loginRequestSchema,
  refreshRequestSchema, registerRequestSchema, sha256HexSchema, syncEntityTypes, syncPullQuerySchema,
  syncPushRequestSchema, type AuthSessionResponse, type CloudDevice, type CloudUserProfile, type SyncMutation,
  type SyncPullResponse, type SyncPushRequest, type SyncPushResponse, type SyncRemoteChange
} from '../../src/shared/contracts/sync'
import { uuidv7 } from '../../src/shared/ids'

const credentials = { email: 'sync@example.test', password: 'test-only-pass' }
const digest = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex')
const unauthorized = () => Response.json({ message: '登录已失效' }, { status: 401 })

/** Same HTTP and Zod boundary as a deployed server. No Electron or external network. */
class FakeCloudBackend {
  time = Date.now()
  user: CloudUserProfile = {
    id: uuidv7(), email: credentials.email, displayName: '初夏', role: 'user', status: 'active',
    storageUsedBytes: 0, storageQuotaBytes: 524288000, aiDailyUsed: 3, aiDailyQuota: 15, createdAt: this.time
  }
  sessions = new Map<string, AuthSessionResponse>()
  online = true
  requests: string[] = []
  pushes: SyncPushRequest[] = []
  entities = new Map<string, SyncRemoteChange>()
  assets = new Map<string, Uint8Array>()
  cursor = 0
  refreshes = 0
  pageSize = 500
  corrupt = false
  beforePull?: () => void
  afterPush?: () => void
  invalidAccess = false
  vaultId = ''

  private issue(device: CloudDevice) {
    const auth = {
      user: this.user, device, accessToken: 'access-' + uuidv7(), refreshToken: 'refresh-' + uuidv7(),
      expiresAt: this.time + 900_000
    }
    this.sessions.set(device.id, auth)
    return Response.json(auth)
  }

  private push(input: SyncPushRequest) {
    this.pushes.push(input)
    const result: SyncPushResponse = { cursor: this.cursor, applied: [], conflicts: [] }
    for (const m of input.mutations) {
      const { entityType, entityId, clientRevision, baseRevision, updatedAt, deletedAt, payload } = m
      const key = entityType + ':' + entityId
      const remote = this.entities.get(key)
      const replay = remote && JSON.stringify(remote.payload) === JSON.stringify(payload)
      if (remote && !replay && remote.revision !== baseRevision) {
        result.conflicts.push({
          entityType, entityId, title: String(payload.title ?? payload.name ?? '内容'), baseRevision,
          localRevision: clientRevision, remoteRevision: remote.revision, localUpdatedAt: updatedAt,
          remoteUpdatedAt: remote.updatedAt, localPayload: payload, remotePayload: remote.payload
        })
        continue
      }
      const accepted = replay ? remote : {
        entityType, entityId, revision: remote ? remote.revision + 1 : Math.max(1, clientRevision),
        syncSeq: ++this.cursor, updatedAt, deletedAt, payload
      }
      this.entities.set(key, accepted)
      result.applied.push({ entityType, entityId, revision: accepted.revision, syncSeq: accepted.syncSeq })
    }
    result.cursor = this.cursor
    this.afterPush?.()
    return Response.json(result)
  }

  readonly fetch: typeof fetch = async (input, init) => {
    const request = new Request(input, init)
    const url = new URL(request.url)
    const path = url.pathname.replace(/^\/api\/v1/, '')
    const route = request.method + ' ' + path
    this.requests.push(route)
    if (!this.online) throw new TypeError('offline')
    if (route === 'POST /auth/register' || route === 'POST /auth/login') {
      const schema = path.endsWith('register') ? registerRequestSchema : loginRequestSchema
      const data = schema.parse(await request.json())
      if (data.email !== this.user.email || data.password !== credentials.password) return unauthorized()
      return this.issue({ id: uuidv7(), name: data.deviceName, platform: data.platform,
        lastSeenAt: this.time, createdAt: this.time })
    }
    const devices = [...this.sessions.values()]
    if (route === 'POST /auth/refresh') {
      const { refreshToken } = refreshRequestSchema.parse(await request.json())
      const auth = devices.find(item => item.refreshToken === refreshToken)
      if (!auth) return unauthorized()
      this.refreshes++
      this.invalidAccess = false
      return this.issue(auth.device)
    }
    const auth = devices.find(item => request.headers.get('authorization') === 'Bearer ' + item.accessToken)
    if (!auth || this.invalidAccess || auth.expiresAt < this.time) return unauthorized()
    if (route === 'GET /auth/me') return Response.json({ user: this.user, device: auth.device })
    if (route === 'GET /devices') return Response.json({ devices: devices.map(item => item.device) })
    if (route === 'POST /auth/logout' || route.startsWith('DELETE /devices/')) {
      this.sessions.delete(request.method === 'DELETE' ? path.split('/').at(-1)! : auth.device.id)
      return Response.json({ ok: true })
    }
    if (route === 'POST /sync/push') {
      const data = syncPushRequestSchema.parse(await request.json())
      if (data.vaultId === this.vaultId) return this.push(data)
    }
    if (route === 'GET /sync/pull') {
      const { vaultId, since, limit } = syncPullQuerySchema.parse({
        vaultId: url.searchParams.get('vaultId'), since: Number(url.searchParams.get('since')),
        limit: Number(url.searchParams.get('limit'))
      })
      this.beforePull?.()
      const all = [...this.entities.values()].filter(row => row.syncSeq > since && vaultId === this.vaultId)
        .sort((a, b) => a.syncSeq - b.syncSeq)
      const changes = all.slice(0, Math.min(limit, this.pageSize))
      return Response.json({ changes, cursor: changes.at(-1)?.syncSeq ?? since,
        hasMore: all.length > changes.length } satisfies SyncPullResponse)
    }
    if (route === 'POST /assets/check') {
      const { hashes } = assetCheckRequestSchema.parse(await request.json())
      return Response.json({
        existing: hashes.filter(hash => this.assets.has(hash)), missing: hashes.filter(hash => !this.assets.has(hash))
      })
    }
    if (path.startsWith('/assets/')) {
      const hash = sha256HexSchema.parse(path.slice(8))
      if (request.method === 'PUT') {
        const bytes = new Uint8Array(await request.arrayBuffer())
        if (digest(bytes) !== hash) return Response.json({}, { status: 400 })
        if (!this.assets.has(hash)) this.user.storageUsedBytes += bytes.length
        this.assets.set(hash, bytes)
        return Response.json({ ok: true })
      }
      const bytes = this.assets.get(hash)
      if (bytes) return new Response(this.corrupt ? 'corrupt' : new Uint8Array(bytes), {
        headers: { 'Content-Type': 'image/png' }
      })
    }
    return Response.json({ message: '未实现的路由 ' + route }, { status: 404 })
  }
}

let root: string
let a: VaultManager, b: VaultManager
let macA: SyncEngine, macB: SyncEngine
let cloud: FakeCloudBackend
let pulls: PullSummary[]
const engines: SyncEngine[] = []
const cipher = createMemoryCipher()

function openEngine(vault: VaultManager, options: SyncEngineOptions = {}) {
  const engine = new SyncEngine(vault, {
    fetchImpl: cloud.fetch, deviceName: vault === a ? 'Mac A' : 'Mac B', platform: 'darwin',
    now: () => cloud.time, cipher, autoStart: false, ...options
  })
  engines.push(engine)
  return engine
}

beforeEach(() => {
  cloud = new FakeCloudBackend()
  root = mkdtempSync(join(tmpdir(), 'hjm-sync-'))
  const left = join(root, 'Mac A')
  const right = join(root, 'Mac B')
  a = new VaultManager(join(root, 'profileA'), left)
  b = new VaultManager(join(root, 'profileB'), right)
  // Provision the same logical vault UUID on two distinct filesystems before
  // either machine signs in. All later propagation must go through HTTP.
  a.initialize()
  a.close()
  cpSync(left, right, { recursive: true })
  a.initialize()
  b.initialize()
  cloud.vaultId = cloud.user.id
  pulls = []
  macA = openEngine(a)
  macB = openEngine(b, { onVaultPulled: summary => pulls.push(summary) })
})

afterEach(() => {
  vi.useRealTimers()
  for (const engine of engines.splice(0)) engine.dispose()
  a.close()
  b.close()
  rmSync(root, { recursive: true, force: true })
})

async function connect() {
  await macA.register(credentials)
  await macB.login(credentials)
  expect(await macA.syncNow()).toMatchObject({ status: 'idle', pendingCount: 0 })
  expect(await macB.syncNow()).toMatchObject({ status: 'idle', pendingCount: 0 })
}

const image = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64')
function attach(vault: VaultManager) {
  return new AssetService(vault).save({ filename: '山岚.png', mimeType: 'image/png', base64Data: image.toString('base64') })
}

function remote(m: SyncMutation, revision = m.clientRevision): SyncRemoteChange {
  return {
    entityId: m.entityId, entityType: m.entityType, syncSeq: revision, revision, updatedAt: m.updatedAt,
    deletedAt: m.deletedAt, payload: m.payload
  }
}

describe('HJM·Cloud account and transport', () => {
  it('keeps tokens out of IPC and WAL, survives a restart, rotates once and revokes devices', async () => {
    const api = createSyncHandlers(() => macA)
    expect((await api['sync:getState']()).serverUrl).toBe(DEFAULT_CLOUD_SERVER_URL)
    await expect(api['sync:setServerUrl']('http://public.example')).rejects.toThrow()
    expect((await api['sync:setServerUrl']('http://localhost:18780/')).serverUrl).toBe('http://localhost:18780')
    const state = await api['sync:register']({ ...credentials, displayName: '初夏', inviteCode: 'test-2026' })
    await expect(api['sync:setServerUrl']('https://example.org')).rejects.toThrow()
    const session = cloud.sessions.get(state.device!.id)!
    const file = join(a.vaultRoot, '.hjmnote', 'cloud-session.enc')
    expect(statSync(file).mode & 0o777).toBe(0o600)
    const meta = join(a.vaultRoot, '.hjmnote', 'sync-meta.db')
    expect(statSync(meta).mode & 0o777).toBe(0o600)
    const inspection = new DatabaseSync(meta, { readOnly: true })
    expect(inspection.prepare('PRAGMA journal_mode').get()?.journal_mode).toBe('wal')
    inspection.close()
    for (const secret of [credentials.password, session.accessToken, session.refreshToken]) {
      expect(JSON.stringify(state)).not.toContain(secret)
      for (const name of [file, meta, meta + '-wal']) expect(readFileSync(name).includes(secret)).toBe(false)
    }
    macA.dispose()
    macA = openEngine(a)
    expect(await macA.getCloudAuth()).toEqual({ serverUrl: state.serverUrl, accessToken: session.accessToken })
    cloud.time = session.expiresAt - 60_000
    const tokens = await Promise.all([macA.getValidAccessToken(), macA.getValidAccessToken(), macA.getCloudAuth()])
    expect(tokens[0]).toBe(tokens[1])
    expect(tokens[2]?.accessToken).not.toBe(session.accessToken)
    expect(cloud.refreshes).toBe(1)
    cloud.invalidAccess = true
    expect(await api['sync:listDevices']()).toMatchObject([{ name: 'Mac A', isCurrent: true }])
    expect(cloud.refreshes).toBe(2)
    await macB.login({ ...credentials, serverUrl: state.serverUrl })
    const other = (await macA.listDevices()).find(device => !device.isCurrent)!
    expect(other.name).toBe('Mac B')
    expect(await api['sync:revokeDevice'](other.id)).toEqual({ ok: true })
    expect((await macB.syncNow()).status).toBe('logged_out')
    expect(await api['sync:logout']()).toMatchObject({ user: null, device: null, status: 'logged_out' })
    expect(await macA.getCloudAuth()).toBeNull()
    expect(existsSync(file)).toBe(false)
    expect(cloud.sessions.size).toBe(0)
  })

  it('clears a revoked session immediately when opening the device list before the next poll', async () => {
    await connect()
    await macA.revokeDevice(macB.getState().device!.id)
    await expect(macB.listDevices()).rejects.toThrow('登录已失效')
    expect(macB.getState()).toMatchObject({ status: 'logged_out', user: null, device: null })
    expect(existsSync(join(b.vaultRoot, '.hjmnote', 'cloud-session.enc'))).toBe(false)
    expect(await macB.getCloudAuth()).toBeNull()
  })

  it('does no background work while signed out and clears credentials even during an outage', async () => {
    macA.start()
    a.documents.create({ title: '仅在本机' })
    macA.notifyLocalChange()
    expect((await macA.syncNow()).status).toBe('logged_out')
    expect(cloud.requests).toEqual([])
    await expect(macA.login({ ...credentials, password: 'wrong' })).rejects.toThrow()
    await macA.login(credentials)
    cloud.online = false
    expect((await macA.logout()).status).toBe('logged_out')
    expect(await macA.getValidAccessToken()).toBeNull()
  })
})

describe('incremental replication in two local SQLite vaults', () => {
  it('orders all ten entity types across pages, remaps assets, rebuilds blocks, links and both indexes without echoes', async () => {
    await connect()
    const start = cloud.pushes.length
    const parent = a.documents.create({ title: '目录', kind: 'folder' })
    const target = a.documents.create({ title: '潮汐图谱', parentId: parent.id, plainText: '参考资料' })
    const asset = attach(a)
    const doc = a.documents.create({
      title: '山岚手记', parentId: parent.id, tagNames: ['城市漫步', '摄影'], cover: 'asset:' + asset.id + '@62'
    })
    const blockId = uuidv7()
    saveRichContent(a, { docId: doc.id, plainText: '跨海观测 Lighthouse\n潮汐图谱\n山岚', content: {
      type: 'doc', content: [
        { type: 'paragraph', attrs: { blockId }, content: [{ type: 'text', text: '跨海观测 Lighthouse' }] },
        { type: 'paragraph', attrs: { blockId: uuidv7() }, content: [
          { type: 'wikiLink', attrs: { targetDocId: target.id, targetTitle: target.title } }
        ] },
        { type: 'imageBlock', attrs: { blockId: uuidv7(), src: asset.url, alt: '山岚' } }
      ]
    } })
    const databases = new DatabaseRepo(a)
    const table = databases.create({ title: '观测记录', docId: doc.id })
    const field = databases.addProperty(table.database.id, { name: '海拔', type: 'number' })
    const row = databases.createRow(table.database.id, { title: '北坡', values: { [field.id]: 368 } })
    const board = new CanvasRepo(a)
    const { canvas } = board.create({ title: '路线草图', parentId: parent.id })
    const node = { id: uuidv7(), canvasId: canvas.id, kind: 'image' as const, refDocId: null, refBlockId: null,
      zIndex: 0, updatedAt: Date.now(), x: 20, y: 10, width: 200, height: 140, data: { assetId: asset.id } }
    const second = { ...node, id: uuidv7(), kind: 'sticky' as const, x: 290, data: { text: '拍摄点' } }
    board.saveGraph({
      canvasId: canvas.id, nodes: [node, second], edges: [{
        id: uuidv7(), canvasId: canvas.id, sourceNodeId: node.id, targetNodeId: second.id,
        label: '向北', style: { dashed: true }, updatedAt: Date.now()
      }]
    })
    a.updateSettings({ theme: 'deep-obsidian' })
    expect(await macA.syncNow()).toMatchObject({ status: 'idle', pendingCount: 0 })
    const sent = cloud.pushes[start]!.mutations
    expect(new Set(sent.map(item => item.entityType))).toEqual(new Set(syncEntityTypes))
    expect(sent[0]?.entityType).toBe('tag')
    expect(sent.at(-1)?.entityType).toBe('vault_settings')
    expect(sent.findIndex(m => m.entityId === parent.id)).toBeLessThan(sent.findIndex(m => m.entityId === doc.id))
    const wire = sent.find(m => m.entityId === doc.id)!.payload
    expect(wire.content_json).toContain('hjm-asset://' + asset.sha256)
    expect(wire).not.toHaveProperty('search_rowid')
    expect(wire.tagIds).toHaveLength(2)
    expect(cloud.requests.filter(path => path.startsWith('PUT /assets/'))).toHaveLength(1)
    // Move the parent to the very last pull page. Also exercise a different
    // local search_rowid allocation and an edit skipped by a push-only cursor.
    a.documents.update(parent.id, { title: '新目录' })
    await macA.syncNow()
    const localB = b.documents.create({ title: '本机独有' })
    cloud.pageSize = 2
    expect(await macB.syncNow()).toMatchObject({ status: 'idle', pendingCount: 0 })
    expect(pulls.at(-1)?.changedDocIds).toEqual(expect.arrayContaining([doc.id, target.id, row.docId]))
    expect(b.documents.get(parent.id)?.title).toBe('新目录')
    expect(b.documents.get(localB.id)?.title).toBe('本机独有')
    const copy = b.documents.get(doc.id)!
    expect(copy.blocks[0]).toMatchObject({ id: blockId, plainText: '跨海观测 Lighthouse' })
    expect(copy.tags.map(tag => tag.name).sort()).toEqual(['城市漫步', '摄影'])
    expect(b.search.query('跨海观测').map(item => item.id)).toContain(doc.id)
    for (const index of ['documents_fts_trigram', 'documents_fts_unicode']) {
      expect(b.db.get(`SELECT doc_id FROM ${index} WHERE ${index} MATCH ?`, 'Lighthouse')).toMatchObject({ doc_id: doc.id })
    }
    expect(getBacklinks(b.db, target.id).backlinks[0]?.sourceDocId).toBe(doc.id)
    const downloaded = new AssetService(b).list().find(item => item.sha256 === asset.sha256)!
    expect(readFileSync(resolveAssetFilePath(b, downloaded.id)!.filePath)).toEqual(image)
    expect(copy.content.content[2]?.attrs?.src).toBe(downloaded.url)
    expect(copy.cover).toBe('asset:' + downloaded.id + '@62')
    expect(new DatabaseRepo(b).get(table.database.id)?.rows[0]).toMatchObject({ id: row.id, values: { [field.id]: 368 } })
    const graph = new CanvasRepo(b).get(canvas.id)!
    expect(graph.nodes[0]?.data.assetId).toBe(downloaded.id)
    expect(graph.edges[0]?.label).toBe('向北')
    expect(b.getSettings().theme).toBe('deep-obsidian')
    expect(b.db.all('PRAGMA foreign_key_check')).toEqual([])
    expect(b.db.get("SELECT 1 FROM sqlite_schema WHERE name LIKE 'sync_%'")).toBeUndefined()
    const count = cloud.pushes.length
    await macA.syncNow()
    await macB.syncNow()
    await macA.syncNow()
    expect(cloud.pushes).toHaveLength(count)
    expect(cloud.requests.filter(path => path.startsWith('GET /assets/'))).toHaveLength(1)
    expect(a.documents.get(localB.id)).not.toBeNull()
  })

  it('repairs earlier rich references when their target arrives later, is trashed, and is restored', async () => {
    await connect()
    const target = uuidv7()
    const ref = uuidv7()
    const source = a.documents.create({ title: '未到达的引用' })
    saveRichContent(a, { docId: source.id, plainText: '远处的灯塔', content: { type: 'doc', content: [
      { type: 'embed_doc', attrs: { blockId: uuidv7(), docId: target, title: '远处的灯塔' } },
      { type: 'paragraph', attrs: { blockId: uuidv7() }, content: [
        { type: 'block_reference', attrs: { targetBlockId: ref } }
      ] }
    ] } })
    const replicate = async () => {
      await macA.syncNow()
      expect((await macB.syncNow()).status).toBe('idle')
      return getBacklinks(b.db, target).backlinks.map(row => row.kind).sort()
    }
    expect(await replicate()).toEqual([])
    a.documents.create({ id: target, title: '远处的灯塔' })
    saveRichContent(a, { docId: target, plainText: '航标', content: { type: 'doc', content: [
      { type: 'paragraph', attrs: { blockId: ref }, content: [{ type: 'text', text: '航标' }] }
    ] } })
    expect(await replicate()).toEqual(['block_ref', 'embed_doc'])
    a.documents.softDelete(target)
    expect(await replicate()).toEqual([])
    a.documents.restore(target)
    expect(await replicate()).toEqual(['block_ref', 'embed_doc'])
    expect(b.db.all('PRAGMA foreign_key_check')).toEqual([])
  })

  it('repairs missing local image bytes at an unchanged cursor without creating an echo', async () => {
    await connect()
    const photo = attach(a)
    const doc = a.documents.create({ title: '封面恢复', cover: 'asset:' + photo.id + '@40' })
    await macA.syncNow()
    await macB.syncNow()
    const asset = new AssetService(b).list()[0]!
    const localPath = resolveAssetFilePath(b, asset.id)!.filePath
    rmSync(localPath)
    const before = cloud.pushes.length
    pulls.length = 0
    expect((await macB.syncNow()).status).toBe('idle')
    expect(readFileSync(localPath)).toEqual(image)
    expect(pulls.at(-1)?.changedDocIds).toContain(doc.id)
    expect(cloud.pushes).toHaveLength(before)
  })

  it('checks all confirmed files on startup and manual sync, not on every background edit', async () => {
    await connect()
    const photo = attach(a)
    a.documents.create({ title: '图片', cover: photo.url })
    await macA.syncNow()
    await macB.syncNow()
    const file = resolveAssetFilePath(b, new AssetService(b).list()[0]!.id)!.filePath
    macB.dispose()
    rmSync(file)
    vi.useFakeTimers()
    macB = openEngine(b, { autoStart: true, debounceMs: 50 })
    await vi.advanceTimersByTimeAsync(50)
    expect(readFileSync(file)).toEqual(image)
    rmSync(file)
    const other = b.documents.create({ title: '纯文本编辑' })
    macB.notifyLocalChange()
    await vi.advanceTimersByTimeAsync(50)
    expect(cloud.entities.has('document:' + other.id)).toBe(true)
    expect(existsSync(file)).toBe(false)
    await macB.syncNow()
    expect(readFileSync(file)).toEqual(image)
  })

  it('refuses corrupted blobs, retries the old cursor and fixes references to already deduplicated local blobs', async () => {
    await connect()
    const photo = attach(a)
    const doc = a.documents.create({ title: '只有封面', cover: 'hjm-asset://' + photo.id })
    await macA.syncNow()
    cloud.corrupt = true
    expect((await macB.syncNow()).status).toBe('error')
    expect(b.documents.get(doc.id)).toBeNull()
    expect(new AssetService(b).list()).toHaveLength(0)
    cloud.corrupt = false
    const existing = attach(b)
    expect((await macB.syncNow()).status).toBe('idle')
    expect(b.documents.get(doc.id)?.cover).toBe(existing.url)
    expect(cloud.requests.filter(path => path.startsWith('PUT /assets/'))).toHaveLength(1)
    expect(cloud.requests.filter(path => path.startsWith('GET /assets/'))).toHaveLength(1)
  })

  it('detects tag-only changes, tombstones and restores without changing the local FTS key', async () => {
    await connect()
    const doc = a.documents.create({ title: '森林边界', tagNames: ['林线', '北方'], plainText: '高山植物' })
    await macA.syncNow()
    await macB.syncNow()
    const key = () => b.db.get('SELECT search_rowid FROM documents WHERE id=?', doc.id)
    const before = key()
    a.documents.mergeTags(doc.tags[0]!.id, doc.tags[1]!.id)
    expect(a.documents.get(doc.id)?.revision).toBe(doc.revision)
    await macA.syncNow()
    const joinChange = cloud.pushes.at(-1)!.mutations.find(item => item.entityId === doc.id)!
    expect(joinChange.clientRevision).toBeGreaterThan(joinChange.baseRevision)
    await macB.syncNow()
    expect(b.documents.get(doc.id)?.tags).toHaveLength(1)
    expect(b.documents.listTags(true).some(tag => tag.id === doc.tags[0]!.id)).toBe(false)
    const revived = a.documents.create({ title: '重用标签名', tagNames: [doc.tags[0]!.name] })
    await macA.syncNow()
    expect((await macB.syncNow()).status).toBe('idle')
    expect(b.documents.get(revived.id)?.tags[0]?.id).toBe(revived.tags[0]?.id)
    a.documents.deleteTag(revived.tags[0]!.id)
    const replacement = a.documents.create({ title: '同一批次重新创建', tagNames: [doc.tags[0]!.name] })
    await macA.syncNow()
    expect((await macB.syncNow()).status).toBe('idle')
    expect(b.documents.get(replacement.id)?.tags[0]?.id).toBe(replacement.tags[0]?.id)
    const afterDelete = cloud.pushes.length
    await macB.syncNow()
    await macA.syncNow()
    expect(cloud.pushes).toHaveLength(afterDelete)
    a.documents.softDelete(doc.id)
    await macA.syncNow()
    await macB.syncNow()
    expect(b.documents.get(doc.id)?.deletedAt).toBeTruthy()
    expect(b.search.query('高山植物')).toEqual([])
    a.documents.restore(doc.id)
    await macA.syncNow()
    await macB.syncNow()
    expect(b.search.query('高山植物')[0]?.id).toBe(doc.id)
    expect(key()).toEqual(before)
  })

  it('rolls back a malformed batch, the FTS mirrors, entity states and cursor together', () => {
    const meta = new SyncMetaStore(b.vaultRoot, b.vaultId)
    try {
      const parent = a.documents.create({ title: '回滚的页面' })
      const child = a.documents.create({ parentId: parent.id, title: '循环依赖' })
      const collector = new EntityCollector(a, meta)
      const first = remote(collector.read('document', parent.id)!)
      const second = remote(collector.read('document', child.id)!)
      const valid = second.payload.content_json
      second.payload.content_json = 'not JSON'
      const applier = new EntityApplier(b, meta)
      expect(() => applier.apply([second, first], { cursor: 12 })).toThrow()
      expect(meta.checkpoint.cursor).toBe(0)
      expect(meta.states().size).toBe(0)
      expect(b.documents.get(parent.id)).toBeNull()
      expect(b.db.get('SELECT * FROM documents_fts_unicode WHERE doc_id=?', parent.id)).toBeUndefined()
      second.payload.content_json = valid
      first.payload.parent_id = child.id
      expect(() => applier.apply([first, second])).toThrow('循环')
      first.payload.parent_id = null
      expect(applier.apply([second, first], { cursor: 12 }).changedDocIds).toEqual([parent.id, child.id])
      expect(meta.checkpoint.cursor).toBe(12)
    } finally { meta.close() }
  })

  it('preserves edits made during push and pull and never acknowledges an unsent revision', async () => {
    await connect()
    const doc = a.documents.create({ title: '延迟写入', plainText: '版本一' })
    cloud.afterPush = () => {
      cloud.afterPush = undefined
      a.documents.update(doc.id, { plainText: '版本二' })
      a.documents.update(doc.id, { plainText: '版本三' })
    }
    const syncing = macA.syncNow()
    expect(macA.syncNow()).toBe(syncing)
    expect((await syncing).pendingCount).toBe(1)
    expect(a.documents.get(doc.id)?.plainText).toBe('版本三')
    await macA.syncNow()
    await macB.syncNow()
    expect(b.documents.get(doc.id)?.plainText).toBe('版本三')
    const before = cloud.pushes.length
    await macA.syncNow()
    expect(cloud.pushes).toHaveLength(before)
    a.documents.update(doc.id, { plainText: '云端在编辑' })
    await macA.syncNow()
    cloud.beforePull = () => { b.documents.update(doc.id, { plainText: '本地在编辑' }) }
    expect((await macB.syncNow()).status).toBe('conflict')
    cloud.beforePull = undefined
    expect(b.documents.get(doc.id)?.plainText).toBe('本地在编辑')
    const conflict = macB.listConflicts()[0]!
    b.documents.update(doc.id, { plainText: '尚未预览的内容' })
    await expect(macB.resolveConflict(conflict.id, 'use_remote')).rejects.toThrow('重新比对')
    expect(macB.listConflicts()[0]?.localPreviewText).toContain('尚未预览的内容')
  })
})

describe('durable conflicts and retry scheduler', () => {
  it.each(conflictResolutionStrategies)('converges after offline edits via %s, including a restart', async strategy => {
    await connect()
    const doc = a.documents.create({ title: '海岸计划', plainText: '最初的版本', tagNames: ['计划'] })
    await macA.syncNow()
    await macB.syncNow()
    cloud.online = false
    a.documents.update(doc.id, { plainText: '共享段落\n云端版本' })
    b.documents.update(doc.id, { plainText: '共享段落\n本机版本' })
    expect((await macB.syncNow()).status).toBe('offline')
    cloud.online = true
    await macA.syncNow()
    expect(await macB.syncNow()).toMatchObject({ status: 'conflict', conflictCount: 1 })
    const conflict = macB.listConflicts()[0]!
    expect(conflict.remotePreviewText).toContain('云端版本')
    expect(conflict.localPreviewText).toContain('本机版本')
    expect(b.documents.get(doc.id)?.plainText).toContain('本机版本')
    macB.dispose()
    macB = openEngine(b)
    expect(macB.listConflicts()[0]).toEqual(conflict)
    const pushes = cloud.pushes.length
    await macB.syncNow()
    expect(cloud.pushes).toHaveLength(pushes)
    const resolved = await createSyncHandlers(macB)['sync:resolveConflict'](conflict.id, strategy)
    expect(resolved).toMatchObject({ status: 'idle', conflictCount: 0, pendingCount: 0 })
    if (strategy === 'keep_local') {
      const sent = cloud.pushes.at(-1)!.mutations.find(item => item.entityId === doc.id)!
      expect(sent.baseRevision).toBe(conflict.remoteRevision)
      expect(sent.clientRevision).toBeGreaterThan(conflict.localRevision)
    }
    if (strategy === 'use_remote') expect(cloud.pushes).toHaveLength(pushes)
    await macA.syncNow()
    for (const vault of [a, b]) {
      const original = vault.documents.get(doc.id)!
      expect(original.plainText).toContain(strategy === 'keep_local' ? '本机版本' : '云端版本')
      const copies = vault.documents.listTree().filter(item => /^海岸计划（冲突副本 \d{4}-\d\d-\d\d \d\d:\d\d）$/.test(item.title))
      expect(copies.length).toBe(strategy === 'keep_both' ? 1 : 0)
      if (strategy === 'keep_both') {
        const copy = vault.documents.get(copies[0]!.id)!
        expect(copy.id).not.toBe(doc.id)
        expect(copy.id[14]).toBe('7')
        expect(copy.plainText).toContain('本机版本')
        expect(copy.tags[0]?.name).toBe('计划')
        expect(copy.blocks[0]?.id).not.toBe(original.blocks[0]?.id)
        expect(vault.search.query('本机版本')[0]?.id).toBe(copy.id)
      }
    }
    const end = cloud.pushes.length
    await macB.syncNow()
    await macA.syncNow()
    expect(cloud.pushes).toHaveLength(end)
  })

  it('debounces edits, backs off offline, then automatically flushes and polls without blocking local writes', async () => {
    await connect()
    vi.useFakeTimers()
    macA.dispose()
    const states: string[] = []
    macA = openEngine(a, {
      autoStart: true, retryBaseMs: 100, retryMaxMs: 400, debounceMs: 50, pullIntervalMs: 500,
      onStateChange: state => states.push(state.status)
    })
    const count = cloud.requests.length
    cloud.online = false
    const local = a.documents.create({ title: '离线稿件' })
    macA.notifyLocalChange()
    await vi.advanceTimersByTimeAsync(40)
    macA.notifyLocalChange()
    await vi.advanceTimersByTimeAsync(45)
    expect(cloud.requests).toHaveLength(count)
    await vi.advanceTimersByTimeAsync(5)
    expect(macA.getState().status).toBe('offline')
    a.documents.update(local.id, { plainText: '恢复后的最后一稿' })
    expect(a.search.query('最后一稿')[0]?.id).toBe(local.id)
    await vi.advanceTimersByTimeAsync(100)
    expect(cloud.requests).toHaveLength(count + 2)
    cloud.online = true
    await vi.advanceTimersByTimeAsync(199)
    expect(cloud.requests).toHaveLength(count + 2)
    await vi.advanceTimersByTimeAsync(1)
    expect(macA.getState()).toMatchObject({ status: 'idle', pendingCount: 0 })
    await macB.syncNow()
    expect(b.documents.get(local.id)?.plainText).toBe('恢复后的最后一稿')
    b.documents.update(local.id, { title: '已审阅' })
    await macB.syncNow()
    await vi.advanceTimersByTimeAsync(500)
    expect(a.documents.get(local.id)?.title).toBe('已审阅')
    expect(states).toEqual(expect.arrayContaining(['syncing', 'offline', 'idle']))
    macA.stop()
  })
})

describe('batch and account boundaries', () => {
  it('preserves both notes and their distinct IDs when two devices create the same daily key and tag name', async () => {
    await connect()
    const common = { kind: 'daily' as const, dailyKey: '2042-03-20', title: '春分', tagNames: ['两地同时创建'] }
    const left = a.documents.create({ ...common, plainText: '海边的春分' })
    const right = b.documents.create({ ...common, plainText: '山间的春分' })
    expect((await macA.syncNow()).status).toBe('idle')
    expect((await macB.syncNow()).status).toBe('idle')
    expect((await macA.syncNow()).status).toBe('idle')
    for (const vault of [a, b]) {
      const first = vault.documents.get(left.id)!
      const second = vault.documents.get(right.id)!
      expect(first.plainText).toBe('海边的春分')
      expect(second.plainText).toBe('山间的春分')
      expect(first.tags[0]?.id).toBe(left.tags[0]?.id)
      expect(second.tags[0]?.id).toBe(right.tags[0]?.id)
      expect(first.tags[0]?.name).not.toBe(second.tags[0]?.name)
      expect([first.dailyKey, second.dailyKey].filter(Boolean)).toEqual([common.dailyKey])
    }
    expect(a.documents.get(left.id)?.kind).toBe(b.documents.get(left.id)?.kind)
    expect(a.documents.get(right.id)?.tags).toEqual(b.documents.get(right.id)?.tags)
    const count = cloud.pushes.length
    await macA.syncNow()
    await macB.syncNow()
    expect(cloud.pushes).toHaveLength(count)
  })

  it('does not rescan an idle vault, and notices external writes and edits inside a pull notification', async () => {
    await connect()
    macB.dispose()
    macB = openEngine(b, { onVaultPulled: ({ changedDocIds }) => {
      if (!changedDocIds.length) return
      b.documents.update(changedDocIds[0]!, { plainText: '通知期间继续编辑' })
      macB.notifyLocalChange()
    } })
    await macB.syncNow()
    const collect = vi.spyOn(EntityCollector.prototype, 'collect')
    try {
      await macB.syncNow()
      expect(collect).not.toHaveBeenCalled()
      const doc = a.documents.create({ title: '刚刚同步的文档' })
      await macA.syncNow()
      expect((await macB.syncNow()).pendingCount).toBe(1)
      await macB.syncNow()
      await macA.syncNow()
      expect(a.documents.get(doc.id)?.plainText).toBe('通知期间继续编辑')
      const external = new DatabaseSync(join(b.vaultRoot, '.hjmnote', 'vault.db'))
      try {
        external.prepare('UPDATE documents SET is_pinned=1, revision=revision+1 WHERE id=?').run(doc.id)
      } finally { external.close() }
      await macB.syncNow()
      await macA.syncNow()
      expect(a.documents.get(doc.id)?.isPinned).toBe(true)
    } finally { collect.mockRestore() }
  })

  it('keeps pulling on schedule while edit notifications continue to reset the debounce', async () => {
    await connect()
    vi.useFakeTimers()
    macA.dispose()
    macA = openEngine(a, { autoStart: true, debounceMs: 100, pullIntervalMs: 300 })
    const other = b.documents.create({ title: '远端来稿' })
    await macB.syncNow()
    for (let i = 0; i < 6; i++) {
      macA.notifyLocalChange()
      await vi.advanceTimersByTimeAsync(50)
    }
    expect(a.documents.get(other.id)?.title).toBe('远端来稿')
    macA.stop()
  })

  it('splits more than 500 mutations and 200 hashes, then skips already confirmed assets', async () => {
    await connect()
    const before = cloud.pushes.length
    const docs = a.db.transaction(() => Array.from({ length: 503 }, (_, i) =>
      a.documents.create({ title: '批量采集 ' + i }).id))
    // Existing online blobs require only the two bounded checks, no filesystem reads.
    a.db.transaction(() => {
      for (let i = 0; i < 201; i++) {
        const data = Buffer.from('test attachment ' + i)
        const hash = digest(data)
        cloud.assets.set(hash, data)
        a.db.run(`INSERT INTO assets(id,sha256,filename,mime_type,size_bytes,rel_path,created_at,updated_at)
          VALUES(?,?,'test.txt','text/plain',?,?,?,?)`, uuidv7(), hash, data.length,
        'assets/' + hash.slice(0, 2) + '/' + hash + '.txt', cloud.time, cloud.time)
      }
    })
    expect((await macA.syncNow()).status).toBe('idle')
    expect(cloud.pushes.slice(before).map(batch => batch.mutations.length)).toEqual([500, 3])
    expect((await macB.syncNow()).status).toBe('idle')
    expect(b.documents.get(docs.at(-1)!)?.title).toBe('批量采集 502')
    await macA.syncNow()
    await macB.syncNow()
    expect(cloud.requests.filter(route => route === 'POST /assets/check')).toHaveLength(2)
    expect(cloud.requests.filter(route => route.startsWith('PUT /assets/'))).toHaveLength(0)
    expect(cloud.pushes).toHaveLength(before + 2)
  })

  it('resumes a checkpoint only under the same server and account and never redirects a stored bearer', async () => {
    await connect()
    const count = cloud.pushes.length
    await macA.logout()
    await macA.login(credentials)
    await macA.syncNow()
    expect(cloud.pushes).toHaveLength(count)
    await macA.logout()
    await macA.login({ ...credentials, serverUrl: 'https://independent.example.test' })
    await macA.syncNow()
    expect(cloud.pushes.at(-1)?.clientCursor).toBe(0)
    expect(cloud.pushes.at(-1)?.mutations.every(item => item.baseRevision === 0)).toBe(true)
    expect(cloud.pushes).toHaveLength(count + 1)
    await macA.logout()
    cloud.user = { ...cloud.user, id: uuidv7() }
    cloud.vaultId = cloud.user.id
    await macA.login(credentials)
    await macA.syncNow()
    expect(cloud.pushes).toHaveLength(count + 2)
    macA.dispose()
    const meta = new DatabaseSync(join(a.vaultRoot, '.hjmnote', 'sync-meta.db'))
    meta.exec("UPDATE account SET server_url='https://other.example.test'")
    meta.close()
    macA = openEngine(a)
    const requests = cloud.requests.length
    expect((await macA.syncNow()).status).toBe('logged_out')
    expect(cloud.requests).toHaveLength(requests)
  })

  it('does not use or delete a session installed by another engine in the same vault', async () => {
    await macA.login(credentials)
    const replacement = openEngine(a)
    await replacement.logout()
    await replacement.login({ ...credentials, serverUrl: 'https://new.example.test' })
    const active = await replacement.getCloudAuth()
    const requests = cloud.requests.length
    expect((await macA.syncNow()).status).toBe('logged_out')
    expect(cloud.requests).toHaveLength(requests)
    expect(await replacement.getCloudAuth()).toEqual(active)
    expect((await replacement.syncNow()).status).toBe('idle')
  })

  it('does not let late network responses write to a switched vault', async () => {
    await connect()
    const remoteDoc = b.documents.create({ title: '只属于原知识库' })
    await macB.syncNow()
    const activeRoot = a.vaultRoot
    cloud.beforePull = () => { a.createVault(join(root, 'new vault'), '新知识库') }
    await macA.syncNow()
    expect(a.vaultRoot).not.toBe(activeRoot)
    expect(a.documents.get(remoteDoc.id)).toBeNull()
    expect(existsSync(join(a.vaultRoot, '.hjmnote', 'cloud-session.enc'))).toBe(false)
    await expect(macA.getValidAccessToken()).rejects.toThrow('知识库已切换')
  })

  it('compares tag and layout edits when the plain text is identical', async () => {
    await connect()
    const page = a.documents.create({ title: '版本细节', plainText: '正文相同' })
    await macA.syncNow()
    await macB.syncNow()
    a.documents.update(page.id, { tagNames: ['松针'], fontFamily: 'serif' })
    b.documents.update(page.id, { tagNames: ['露水'], fullWidth: true })
    await macA.syncNow()
    expect((await macB.syncNow()).conflictCount).toBe(1)
    const conflict = macB.listConflicts()[0]!
    expect(conflict.localPreviewText).toContain('露水')
    expect(conflict.remotePreviewText).toContain('松针')
    expect(conflict.localPreviewText).toContain('全宽')
    await macB.resolveConflict(conflict.id, 'use_remote')
    expect(b.documents.get(page.id)?.tags[0]?.name).toBe('松针')
  })

  it('protects database and canvas edits as independent conflicts', async () => {
    await connect()
    const table = new DatabaseRepo(a).create({ title: '项目列表' }).database
    const board = new CanvasRepo(a).create({ title: '头脑风暴' }).canvas
    await macA.syncNow()
    await macB.syncNow()
    new DatabaseRepo(a).update(table.id, { title: '云端项目' })
    new DatabaseRepo(b).update(table.id, { title: '本机项目' })
    new CanvasRepo(a).update(board.id, { title: '云端草图' })
    new CanvasRepo(b).update(board.id, { title: '本机草图' })
    await macA.syncNow()
    expect((await macB.syncNow()).conflictCount).toBe(2)
    const conflicts = macB.listConflicts()
    const database = conflicts.find(item => item.entityType === 'database')!
    const canvas = conflicts.find(item => item.entityType === 'canvas')!
    expect(database.remotePreviewText).toContain('云端项目')
    expect(canvas.localPreviewText).toContain('本机草图')
    expect((await macB.resolveConflict(database.id, 'keep_local')).conflictCount).toBe(1)
    expect((await macB.resolveConflict(canvas.id, 'use_remote')).conflictCount).toBe(0)
    await macA.syncNow()
    for (const vault of [a, b]) {
      expect(new DatabaseRepo(vault).get(table.id)?.database.title).toBe('本机项目')
      expect(new CanvasRepo(vault).get(board.id)?.canvas.title).toBe('云端草图')
    }
  })

  it('keeps a rich local copy with independent block identities and working assets after remote trash', async () => {
    await connect()
    const source = a.documents.create({ title: '版画集' })
    await macA.syncNow()
    await macB.syncNow()
    const asset = attach(b)
    const imageId = uuidv7()
    saveRichContent(b, { docId: source.id, plainText: '风景', content: { type: 'doc', content: [
      { type: 'imageBlock', attrs: { blockId: imageId, src: asset.url, alt: '风景' } }
    ] } })
    a.documents.softDelete(source.id)
    await macA.syncNow()
    await macB.syncNow()
    const conflict = macB.listConflicts()[0]!
    expect(conflict.remotePreviewText).toContain('回收站')
    expect((await macB.resolveConflict(conflict.id, 'keep_both')).status).toBe('idle')
    await macA.syncNow()
    for (const vault of [a, b]) {
      expect(vault.documents.get(source.id)?.deletedAt).not.toBeNull()
      const copy = vault.documents.get(vault.documents.listTree().find(doc => doc.title.startsWith('版画集（冲突副本'))!.id)!
      expect(copy.blocks[0]?.id).not.toBe(imageId)
      expect(copy.content.content[0]?.attrs?.blockId).toBe(copy.blocks[0]?.id)
      expect(copy.content.content[0]?.attrs?.src).toBe(new AssetService(vault).list()[0]!.url)
    }
  })
})

it('bundles the isolated renderer entry and themed CSS without main-process imports', async () => {
  const built = await build({
    configFile: false, logLevel: 'silent',
    build: {
      write: false, lib: { entry: resolve('src/renderer/features/sync/index.ts'), formats: ['es'] },
      rolldownOptions: { external: [/^[^./\0]/] }
    }
  })
  const files = (Array.isArray(built) ? built : [built]).flatMap(result => 'output' in result ? result.output : [])
  const entry = files.find(item => item.type === 'chunk' && item.isEntry)
  if (entry?.type !== 'chunk') throw new Error('同步组件入口打包失败')
  expect(entry.exports).toEqual(expect.arrayContaining([
    'SyncStatusPill', 'SyncCommands', 'SyncAccountModal', 'ConflictResolverModal', 'diffLines'
  ]))
  expect(entry.imports.some(name => /^(?:electron|fs|path|node:)/.test(name))).toBe(false)
  expect(entry.moduleIds.some(name => /src[\\/]main[\\/]/.test(name))).toBe(false)
  expect(files.some(item => item.type === 'asset' && item.fileName.endsWith('.css')
    && String(item.source).includes('prefers-reduced-motion'))).toBe(true)
})

// The node composite project excludes renderer files. Load the pure algorithm
// through Vitest, keeping both TypeScript projects isolated.
const { diffLines } = await vi.importActual<{
  diffLines(local: string, remote: string): {
    kind: 'equal' | 'insert' | 'delete' | 'replace'
    local: string | null; remote: string | null; localLine: number | null; remoteLine: number | null
  }[]
}>('../../src/renderer/features/sync/diffLines')

describe('line LCS for aligned Chinese conflict panes', () => {
  it('distinguishes empty lines, a trailing newline and empty inputs', () => {
    expect(diffLines('', '')).toEqual([])
    expect(diffLines('', '新增')).toEqual([{ kind: 'insert', local: null, remote: '新增', localLine: null, remoteLine: 1 }])
    expect(diffLines('删除', '')[0]?.kind).toBe('delete')
    expect(diffLines('甲\r\n\r\n乙', '甲\n\n乙\n').map(row => row.kind)).toEqual(['equal', 'equal', 'equal', 'insert'])
  })

  it('matches a reference LCS and reconstructs both inputs for every short binary sequence', () => {
    const sequences: string[][] = [[]]
    for (let i = 0; i < 4; i++) {
      for (const seq of sequences.filter(item => item.length === i)) sequences.push([...seq, '甲'], [...seq, '乙'])
    }
    for (const left of sequences) for (const right of sequences) {
      const best = (i: number, j: number): number => !i || !j ? 0 : left[i - 1] === right[j - 1]
        ? 1 + best(i - 1, j - 1) : Math.max(best(i - 1, j), best(i, j - 1))
      const rows = diffLines(left.join('\n'), right.join('\n'))
      expect(rows.filter(row => row.kind === 'equal')).toHaveLength(best(left.length, right.length))
      expect(rows.flatMap(row => row.local ?? [])).toEqual(left)
      expect(rows.flatMap(row => row.remote ?? [])).toEqual(right)
    }
  })

  it('keeps line numbers aligned through insertions, deletions, replacements and repeated lines', () => {
    const rows = diffLines('第一行\n本机\n共同\n旧\n结尾', '新增\n第一行\n云端\n共同\n结尾')
    expect(rows.map(row => row.kind)).toEqual(['insert', 'equal', 'replace', 'equal', 'delete', 'equal'])
    expect(rows[2]).toMatchObject({ localLine: 2, remoteLine: 3, local: '本机', remote: '云端' })
    const repeated = diffLines('甲\n乙\n甲\n丙', '乙\n甲\n丙\n丙')
    expect(repeated.filter(row => row.kind === 'equal')).toHaveLength(3)
    const text = '等行\n'.repeat(10_000)
    expect(diffLines(text + '🌊', text + '⛰️').at(-1)?.kind).toBe('replace')
    const distant = diffLines('开头\n' + text + '过去', '第一行\n' + text + '未来')
    expect(distant.filter(row => row.kind === 'equal')).toHaveLength(10_000)
    expect(distant.filter(row => row.kind === 'replace')).toHaveLength(2)
    const middle = '中间\n'.repeat(1010)
    const crossed = diffLines('乙\n' + middle + '甲', '甲\n' + middle + '乙')
    expect(crossed.filter(row => row.kind === 'equal')).toHaveLength(1010)
  })
})
