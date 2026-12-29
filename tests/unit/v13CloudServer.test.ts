import { createHash, createHmac } from 'node:crypto'
import { once } from 'node:events'
import {
  cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { serve } from '@hono/node-server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import type { CloudOptions, CloudServer, CreateCloudServer } from '../../server/src/types.js'
import type { AiCloudQuota } from '../../src/shared/contracts/ai'
import {
  syncEntityTypes, type AdminAuditEntry, type AdminBackupResult, type AdminInviteCode,
  type AdminOverviewStats, type AdminRuntimeConfig, type AdminUserRow, type AuthSessionResponse,
  type CloudDevice, type SyncMutation, type SyncPullResponse, type SyncPushResponse
} from '../../src/shared/contracts/sync'

// The root composite TS project intentionally excludes the standalone server build.
const { createCloudServer } = await vi.importActual<{ createCloudServer: CreateCloudServer }>('../../server/src/app')
const prefix = '/api/v1'
const secret = 'v13-cloud-test-only-key-32-characters-long'
const adminEmail = 'admin@example.com'
const email = 'paper@example.com'
const password = 'passphrase-你好-2026'
const login = (account = email, deviceName = 'Mac A') => ({ email: account, password, deviceName, platform: 'darwin' })
const message = { messages: [{ role: 'user', content: '简要说明' }] }
const sha = (data: string | Buffer) => createHash('sha256').update(data).digest('hex')
const blob = (hash: string) => join(dir, 'blobs', hash.slice(0, 2), hash)
let cloud: CloudServer
let dir: string
let time: number

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'hjm-v13-cloud-'))
  time = Date.parse('2026-12-28T15:59:30Z')
})
afterEach(() => {
  cloud?.close()
  rmSync(dir, { recursive: true, force: true })
})

function start(options: CloudOptions = {}) {
  cloud?.close()
  cloud = createCloudServer({
    ...options, now: () => time,
    env: { NODE_ENV: 'test', DATA_DIR: dir, JWT_SECRET: secret, ADMIN_EMAILS: adminEmail, ...options.env }
  })
  return cloud
}

type Auth = AuthSessionResponse | string | undefined
async function request(path: string, auth?: Auth, body?: unknown, method = body === undefined ? 'GET' : 'POST',
  headers: Record<string, string> = {}): Promise<Response> {
  const token = typeof auth === 'string' ? auth : auth?.accessToken
  const binary = Buffer.isBuffer(body)
  return cloud.app.request(prefix + path, {
    method,
    headers: {
      'Content-Type': binary ? 'application/octet-stream' : 'application/json',
      ...(token ? { Authorization: 'Bearer ' + token } : {}), ...headers
    },
    body: binary ? new Uint8Array(body) : JSON.stringify(body)
  })
}

async function read<T>(response: Promise<Response> | Response, status = 200): Promise<T> {
  const res = await response
  const data: unknown = await res.json()
  expect(res.status, JSON.stringify(data).slice(0, 300)).toBe(status)
  return data as T
}
const register = (account = email, extra = {}) =>
  read<AuthSessionResponse>(request('/auth/register', undefined, { ...login(account), ...extra }))
const signIn = (account = email, name = 'Mac B') => read<AuthSessionResponse>(request('/auth/login', undefined, login(account, name)))
const refresh = (refreshToken: string) => request('/auth/refresh', undefined, { refreshToken })
const change = (auth: Auth, patch: unknown) => read<AdminRuntimeConfig>(request('/admin/config', auth, patch, 'PATCH'))
const edit = (auth: Auth, id: string, patch: unknown) =>
  read<AdminUserRow>(request('/admin/users/' + id, auth, patch, 'PATCH'))
const upload = (auth: Auth, data: Buffer, hash = sha(data)) => request('/assets/' + hash, auth, data, 'PUT',
  { 'X-Filename': encodeURIComponent('摘要.txt'), 'Content-Type': 'text/plain' })
function streamingPut(headers: Record<string, string>, body: ReadableStream<Uint8Array>): RequestInit & { duplex: 'half' } {
  return { method: 'PUT', headers, body, duplex: 'half' }
}
const quota = (auth: Auth) => read<AiCloudQuota>(request('/ai/quota', auth))
const stream = (auth: Auth) => request('/ai/chat/stream', auth, message)
const mutation = (id: string, patch: Partial<SyncMutation> = {}): SyncMutation => ({
  entityType: 'document', entityId: id, baseRevision: 0, clientRevision: 1, updatedAt: time,
  deletedAt: null, payload: { title: id }, ...patch
})
const push = (auth: Auth, mutations: SyncMutation[], vaultId = 'vault') =>
  read<SyncPushResponse>(request('/sync/push', auth, { vaultId, clientCursor: 0, mutations }))
const pull = (auth: Auth, query = '', vault = 'vault') =>
  read<SyncPullResponse>(request('/sync/pull?vaultId=' + vault + query, auth))

describe('HJM·Cloud configuration and credentials', () => {
  it('refuses unsafe production settings and initializes the isolated WAL database', async () => {
    for (const key of ['', 'short']) {
      expect(() => start({ env: { NODE_ENV: 'production', JWT_SECRET: key } })).toThrow(/JWT_SECRET/)
    }
    for (const path of ['/../private', '/api/v1', '/%2e%2e', '/', '/admin\\file', '/x?:']) {
      expect(() => start({ env: { ADMIN_PATH: path } })).toThrow(/ADMIN_PATH/)
    }
    const { db, port, bindHost, app } = start({ env: { ADMIN_DIST_DIR: join(dir, 'absent-admin-dist') } })
    expect([bindHost, port]).toEqual(['127.0.0.1', 18780])
    expect(db.prepare('PRAGMA journal_mode').get()?.journal_mode).toBe('wal')
    expect(db.prepare('PRAGMA foreign_keys').get()?.foreign_keys).toBe(1)
    expect(db.prepare('PRAGMA busy_timeout').get()?.timeout).toBe(5000)
    expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([])
    expect(await read(request('/health'))).toEqual({ ok: true, version: '1.3.0', registrationMode: 'open', aiProxyEnabled: false })
    expect((await app.request('/admin')).status).toBe(404)
    expect((await request('/auth/me')).status).toBe(401)
    expect((await app.request(prefix + '/auth/register', { method: 'POST', body: '{' })).status).toBe(400)
    expect((await request('/auth/register', undefined, { ...login(), role: 'admin' })).status).toBe(400)
    expect((await request('/auth/register', undefined, { ...login(), password: 'weak' })).status).toBe(400)
    expect((await request('/auth/register', undefined, { ...login(), password: 'a'.repeat(65536) })).status).toBe(413)
  })

  it('uses per-account salts, strict signed 15 minute access, and single-use device refresh hashes', async () => {
    const { db } = start()
    const a = await register(' Paper@EXAMPLE.com ', { displayName: '  手记  ' })
    expect(a.user).toMatchObject({
      email, displayName: '手记', role: 'user', status: 'active', storageQuotaBytes: 524288000,
      storageUsedBytes: 0, aiDailyUsed: 0, aiDailyQuota: 15
    })
    z.uuidv7().parse(a.user.id)
    z.uuidv7().parse(a.device.id)
    const other = await register('other@example.com')
    const hashes = db.prepare('SELECT password_hash FROM users').all().map(row => row.password_hash)
    expect(hashes[0]).toMatch(/^scrypt:[a-f0-9]{32}:[a-f0-9]{128}$/)
    expect(hashes[1]).not.toEqual(hashes[0])
    expect(Buffer.from(a.refreshToken, 'base64url')).toHaveLength(32)
    expect(db.prepare('SELECT refresh_token_hash AS hash FROM devices WHERE id = ?').get(a.device.id)?.hash)
      .toBe(sha(a.refreshToken))
    const [header, payload, signature] = a.accessToken.split('.')
    expect(JSON.parse(Buffer.from(header!, 'base64url').toString())).toEqual({ alg: 'HS256', typ: 'JWT' })
    expect(JSON.parse(Buffer.from(payload!, 'base64url').toString())).toMatchObject({
      sub: a.user.id, deviceId: a.device.id, role: 'user', exp: (time + 900_000) / 1000
    })
    expect(signature).toBe(createHmac('sha256', secret).update(header + '.' + payload).digest('base64url'))
    expect(a.expiresAt).toBe(time + 900_000)
    expect((await request('/auth/register', undefined, login())).status).toBe(409)
    expect((await request('/auth/login', undefined, { ...login(), password: 'wrong' })).status).toBe(401)
    expect((await request('/auth/login', undefined, login('missing@example.com'))).status).toBe(401)
    for (const token of ['malformed', a.accessToken + 'x', header + '.' + payload + '.' + 'A'.repeat(43)]) {
      expect((await request('/auth/me', token)).status).toBe(401)
    }
    const b = await signIn()
    const devices = await read<CloudDevice[]>(request('/devices', b))
    expect(devices).toHaveLength(2)
    expect(devices.find(d => d.isCurrent)?.id).toBe(b.device.id)
    expect((await request('/devices/' + a.device.id, other, undefined, 'DELETE')).status).toBe(404)
    time = a.expiresAt - 1
    expect((await request('/auth/me', a)).status).toBe(200)
    time++
    expect((await request('/auth/me', a)).status).toBe(401)
    const attempts = await Promise.all([refresh(a.refreshToken), refresh(a.refreshToken)])
    expect(attempts.map(r => r.status).sort()).toEqual([200, 401])
    const rotated = await read<AuthSessionResponse>(attempts.find(r => r.ok)!)
    expect(rotated.device.id).toBe(a.device.id)
    expect(rotated.refreshToken).not.toBe(a.refreshToken)
    const active = await read<AuthSessionResponse>(refresh(b.refreshToken))
    expect((await request('/devices/' + a.device.id, active, undefined, 'DELETE')).status).toBe(200)
    expect((await request('/auth/me', rotated)).status).toBe(401)
    expect((await refresh(rotated.refreshToken)).status).toBe(401)
    expect((await request('/auth/logout', active, {})).status).toBe(200)
    expect((await request('/auth/me', active)).status).toBe(401)
    expect((await refresh(active.refreshToken)).status).toBe(401)
  })

  it('rechecks policy and credentials after concurrent password work', async () => {
    start()
    const admin = await register(adminEmail)
    const user = await register()
    const [signup, policy] = await Promise.all([
      request('/auth/register', undefined, login('queued@example.com')),
      change(admin, { registrationMode: 'closed' })
    ])
    expect(policy.registrationMode).toBe('closed')
    expect(signup.status).toBe(403)
    const reset = request('/admin/users/' + user.user.id + '/reset-password', admin, { newPassword: 'after-reset' })
    await new Promise<void>(resolve => setImmediate(resolve))
    const inFlight = request('/auth/login', undefined, login())
    expect((await reset).status).toBe(200)
    expect((await inFlight).status).toBe(401)
    expect(await read(request('/admin/users/' + user.user.id + '/devices', admin))).toEqual([])
  })

  it('promotes allowlisted emails at startup and login, and checks current roles rather than old claims', async () => {
    start({ env: { ADMIN_EMAILS: '' } })
    const original = await register()
    expect((await request('/admin/config', original)).status).toBe(403)
    start({ env: { ADMIN_EMAILS: ' admin@example.com, PAPER@EXAMPLE.COM ' } })
    expect((await request('/admin/config', original)).status).toBe(200)
    const admin = await register(adminEmail)
    const elevated = await signIn()
    await edit(admin, original.user.id, { role: 'user' })
    expect((await request('/admin/users', elevated)).status).toBe(403)
    expect((await signIn()).user.role).toBe('admin')
  })
})

describe('Registration policy and rate limits', () => {
  it('atomically consumes invitations, rolls back duplicate accounts and remembers hot policy after restart', async () => {
    start({ rateLimits: { register: { limit: 30, windowMs: 60_000 } } })
    const admin = await register(adminEmail)
    expect((await change(admin, {
      registrationMode: 'invite_only', defaultStorageQuotaBytes: 10 * 1024 ** 2,
      maxAssetSizeBytes: 1024 ** 2, aiDefaultDailyQuota: 3
    })).registrationMode).toBe('invite_only')
    const invites = await read<AdminInviteCode[]>(request('/admin/invites', admin, { count: 3, maxUses: 1, expiresInDays: 1 }))
    expect(new Set(invites.map(item => item.code)).size).toBe(3)
    expect(invites[0]).toMatchObject({ usedCount: 0, maxUses: 1, expiresAt: time + 86400_000 })
    const signup = (account: string, inviteCode?: string) =>
      request('/auth/register', undefined, { ...login(account), inviteCode })
    expect((await signup(email)).status).toBe(403)
    expect((await signup(email, 'bogus')).status).toBe(403)
    const code = invites[0]!.code
    expect((await signup(adminEmail, code)).status).toBe(409)
    const attempts = await Promise.all([signup(email, code), signup('second@example.com', code)])
    expect(attempts.map(r => r.status).sort()).toEqual([200, 403])
    const joined = await read<AuthSessionResponse>(attempts.find(r => r.ok)!)
    expect(joined.user).toMatchObject({ storageQuotaBytes: 10 * 1024 ** 2, aiDailyQuota: 3 })
    expect((await signup('third@example.com', code)).status).toBe(403)
    expect((await request('/admin/invites/' + invites[1]!.code, admin, undefined, 'DELETE')).status).toBe(200)
    expect((await signup(email, invites[1]!.code)).status).toBe(403)
    const list = await read<AdminInviteCode[]>(request('/admin/invites', admin))
    expect(list.find(item => item.code === code)?.usedCount).toBe(1)
    expect(list.find(item => item.code === invites[1]!.code)?.revokedAt).toBe(time)
    time += 86400_000
    expect((await signup('expired@example.com', invites[2]!.code)).status).toBe(403)
    const after = await read<AuthSessionResponse>(refresh(admin.refreshToken))
    await change(after, { registrationMode: 'closed' })
    start({ env: { DEFAULT_REGISTRATION_MODE: 'open' } })
    expect(await read(request('/health'))).toMatchObject({ registrationMode: 'closed' })
    expect((await signup('late@example.com')).status).toBe(403)
    expect(await read(request('/admin/config', after))).toMatchObject({ registrationMode: 'closed', aiDefaultDailyQuota: 3 })
    expect((await signIn(adminEmail)).user.aiDailyQuota).toBe(15)
    await change(after, { registrationMode: 'open' })
    expect((await register('late@example.com')).user.aiDailyQuota).toBe(3)
  })

  it('slides IP windows independently for login and signup, and shares user buckets across devices', async () => {
    const ipLimit = { limit: 2, windowMs: 10_000 }
    const userLimit = { limit: 1, windowMs: 10_000 }
    start({ rateLimits: { register: ipLimit, login: ipLimit, sync: userLimit, assets: userLimit, ai: userLimit } })
    const forwarded = { 'X-Forwarded-For': '192.0.2.1, 192.0.2.3' }
    const real = { 'X-Real-IP': '192.0.2.1' }
    const post = (path: string, headers: Record<string, string>) => request(path, undefined, login(), 'POST', headers)
    const a = await read<AuthSessionResponse>(post('/auth/register', forwarded))
    time += 2_000
    expect((await post('/auth/register', real)).status).toBe(409)
    const blocked = await post('/auth/register', forwarded)
    expect(blocked.status).toBe(429)
    expect(blocked.headers.get('retry-after')).toBe('8')
    const b = await read<AuthSessionResponse>(post('/auth/login', real))
    expect((await post('/auth/login', forwarded)).status).toBe(200)
    expect((await post('/auth/login', real)).status).toBe(429)
    const other = await register('other@example.com')
    for (const path of ['/sync/pull?vaultId=v', '/assets/check', '/ai/quota']) {
      const body = path === '/assets/check' ? { hashes: [] } : undefined
      expect((await request(path, a, body)).status).toBe(200)
      expect((await request(path, b, body)).status).toBe(429)
      expect((await request(path, other, body)).status).toBe(200)
    }
    time += 8_000
    expect((await post('/auth/register', real)).status).toBe(409)
    expect((await post('/auth/register', real)).status).toBe(429)
    time += 2_000
    expect((await request('/ai/quota', b)).status).toBe(200)
  })
})

describe('Record-level sync', () => {
  it('pages all ten types, isolates users and vaults, and preserves both versions on concurrent edits', async () => {
    start()
    const a = await register()
    const b = await signIn()
    const other = await register('other@example.com')
    const initial = syncEntityTypes.map(entityType => mutation('id', {
      entityType, clientRevision: 3, payload: { title: entityType, nested: { fields: [1, '中文', true, null] } }
    }))
    const first = await push(a, initial)
    expect(first.applied.map(row => row.syncSeq)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10])
    expect(first.cursor).toBe(10)
    expect(await push(a, initial)).toEqual(first)
    const page = await pull(b, '&limit=4')
    expect(page).toMatchObject({ cursor: 4, hasMore: true })
    const last = await pull(b, '&limit=6&since=4')
    expect(last).toMatchObject({ cursor: 10, hasMore: false })
    const all = [...page.changes, ...last.changes]
    expect(all.map(row => row.entityType)).toEqual(syncEntityTypes)
    expect(all[0]).toMatchObject({ revision: 3, payload: initial[0]!.payload })
    expect(await pull(other)).toEqual({ cursor: 0, hasMore: false, changes: [] })
    expect((await push(other, [initial[0]!])).cursor).toBe(1)
    expect((await push(a, [initial[0]!], 'second')).cursor).toBe(1)
    expect(await pull(b, '&since=10')).toEqual({ cursor: 10, hasMore: false, changes: [] })

    const remote = mutation('id', { baseRevision: 3, clientRevision: 9, updatedAt: time + 10,
      payload: { title: '云端', blocks: [{ text: '保留远端原文' }] } })
    const applied = await push(a, [remote])
    expect(applied.applied[0]).toMatchObject({ revision: 4, syncSeq: 11 })
    expect(await push(a, [remote])).toEqual(applied)
    const local = { ...remote, payload: { title: '本地', blocks: [{ text: '保留本地原文' }] } }
    const stale = await push(b, [local, mutation('new')])
    expect(stale.cursor).toBe(12)
    expect(stale.applied).toEqual([{ entityType: 'document', entityId: 'new', revision: 1, syncSeq: 12 }])
    expect(stale.conflicts).toEqual([{
      entityType: 'document', entityId: 'id', title: '本地', baseRevision: 3, localRevision: 9, remoteRevision: 4,
      localUpdatedAt: local.updatedAt, remoteUpdatedAt: remote.updatedAt,
      localPayload: local.payload, remotePayload: remote.payload
    }])
    expect((await push(b, [{ ...local, baseRevision: 99 }])).conflicts).toHaveLength(1)
    expect((await pull(a, '&since=10')).changes[0]).toMatchObject({ payload: remote.payload, revision: 4 })
    const deleted = { ...local, deletedAt: time + 20, baseRevision: 4 }
    expect((await push(b, [deleted])).cursor).toBe(13)
    expect((await pull(a, '&since=12')).changes).toMatchObject([{ deletedAt: time + 20, revision: 5 }])
    expect((await push(a, [remote])).conflicts[0]?.remoteRevision).toBe(5)
  })

  it('rejects invalid batches and rolls back earlier writes if a later revision overflows', async () => {
    start()
    const a = await register()
    const huge = mutation('end', { clientRevision: Number.MAX_SAFE_INTEGER })
    await push(a, [huge])
    const send = (mutations: SyncMutation[]) => request('/sync/push', a, { vaultId: 'vault', clientCursor: 1, mutations })
    expect((await send([mutation('valid'), { ...huge, baseRevision: huge.clientRevision }])).status).toBe(400)
    expect(await pull(a, '&since=1')).toEqual({ cursor: 1, hasMore: false, changes: [] })
    expect((await send(Array.from({ length: 501 }, () => mutation('x')))).status).toBe(400)
    for (const q of ['since=-1', 'since=oops', 'limit=0', 'limit=501', 'extra=bad']) {
      expect((await request('/sync/pull?vaultId=v&' + q, a)).status).toBe(400)
    }
    expect((await push(a, [mutation('valid')])).applied[0]).toMatchObject({ revision: 1, syncSeq: 2 })
  })
})

describe('Content-addressed storage', () => {
  it('requires the bytes, enforces logical quotas on dedup, and repairs missing files without another charge', async () => {
    const { db } = start()
    const a = await register(adminEmail)
    const b = await register()
    const data = Buffer.from('相同附件')
    const hash = sha(data)
    const path = '/assets/' + hash
    const check = (auth: Auth) => read(request('/assets/check', auth, { hashes: [hash] }))
    expect((await upload(a, data, 'invalid')).status).toBe(400)
    expect((await upload(a, data, hash.toUpperCase())).status).toBe(400)
    expect((await upload(a, Buffer.from('wrong'), hash)).status).toBe(400)
    expect((await request('/assets/check', a, { hashes: ['bogus'] })).status).toBe(400)
    expect(existsSync(blob(hash))).toBe(false)
    expect(await read(upload(a, data))).toMatchObject({ sha256: hash, sizeBytes: data.length })
    expect(readFileSync(blob(hash))).toEqual(data)
    expect(await check(a)).toEqual({ existing: [hash], missing: [] })
    expect(await check(b)).toEqual({ existing: [], missing: [hash] })
    expect((await request(path, b)).status).toBe(404)
    await edit(a, b.user.id, { storageQuotaBytes: data.length - 1 })
    expect(await read(upload(b, data), 413)).toMatchObject({ error: expect.stringContaining('配额') })
    expect((await request(path, b)).status).toBe(404)
    await edit(a, b.user.id, { storageQuotaBytes: data.length })
    await read(upload(b, data))
    await read(upload(b, data))
    expect(db.prepare('SELECT count(*) AS n FROM blobs').get()?.n).toBe(1)
    expect(db.prepare('SELECT count(*) AS n FROM user_assets').get()?.n).toBe(2)
    expect(await read(request('/auth/me', b))).toMatchObject({ user: { storageUsedBytes: data.length } })
    expect(await read(request('/admin/overview', a))).toMatchObject({
      totalAssetsCount: 2, totalStorageUsedBytes: 2 * data.length, deduplicatedBlobBytes: data.length
    })
    const downloaded = await request(path, b)
    expect(downloaded.headers.get('etag')).toBe('"' + hash + '"')
    expect(downloaded.headers.get('cache-control')).toBe('private, max-age=31536000, immutable')
    expect(downloaded.headers.get('content-disposition')).toContain(encodeURIComponent('摘要.txt'))
    expect(Buffer.from(await downloaded.arrayBuffer())).toEqual(data)
    expect((await request(path, b, undefined, 'GET', { 'If-None-Match': '"' + hash + '"' })).status).toBe(304)
    writeFileSync(blob(hash), Buffer.alloc(data.length))
    await read(upload(b, data))
    expect(readFileSync(blob(hash))).toEqual(data)
    rmSync(blob(hash))
    expect(await check(b)).toEqual({ existing: [], missing: [hash] })
    expect((await request(path, a)).status).toBe(404)
    await read(upload(b, data))
    expect(await check(a)).toEqual({ existing: [hash], missing: [] })
    expect(readdirSync(dirname(blob(hash)))).toEqual([hash])
    await change(a, { maxAssetSizeBytes: 1024 ** 2 })
    const tooBig = Buffer.alloc(1024 ** 2 + 1)
    expect((await upload(a, tooBig)).status).toBe(413)
    expect(existsSync(blob(sha(tooBig)))).toBe(false)
  })

  it('serializes quota charges and removes staging files on rejected or revoked uploads', async () => {
    start({ env: { DEFAULT_STORAGE_QUOTA_BYTES: '4' } })
    const admin = await register(adminEmail)
    const b = await register()
    const replies = await Promise.all([upload(b, Buffer.from('aaaa')), upload(b, Buffer.from('bbbb'))])
    expect(replies.map(r => r.status).sort()).toEqual([200, 413])
    expect(await read(request('/auth/me', b))).toMatchObject({ user: { storageUsedBytes: 4 } })
    const other = await signIn()
    const payload = Buffer.from('z')
    const started = Promise.withResolvers<void>()
    const finish = Promise.withResolvers<void>()
    const body = new ReadableStream<Uint8Array>({
      async pull(controller) {
        started.resolve()
        await finish.promise
        controller.enqueue(payload)
        controller.close()
      }
    }, { highWaterMark: 0 })
    const pending = cloud.app.request(prefix + '/assets/' + sha(payload),
      streamingPut({ Authorization: 'Bearer ' + other.accessToken }, body))
    await started.promise
    await edit(admin, other.user.id, { status: 'banned' })
    finish.resolve()
    expect((await pending).status).toBe(401)
    const files = readdirSync(join(dir, 'blobs'), { recursive: true, encoding: 'utf8' })
    expect(files.some(name => name.includes('.upload-'))).toBe(false)
    expect(existsSync(blob(sha(payload)))).toBe(false)
  })

  it('GC keeps live cross-vault references, revokes only orphan ownership and sweeps untracked disk files', async () => {
    start()
    const admin = await register(adminEmail)
    const user = await register()
    const shared = Buffer.from('share')
    const orphan = Buffer.from('detached')
    const deleted = Buffer.from('deleted')
    const untracked = Buffer.from('crash')
    for (const data of [shared, orphan, deleted]) await read(upload(admin, data))
    await read(upload(user, shared))
    const ref = (id: string, data: Buffer) => mutation(id, {
      payload: { content_json: JSON.stringify({ src: 'hjm-asset://' + sha(data) }) }
    })
    await push(admin, [ref('doc', deleted)])
    await push(admin, [{ ...ref('doc', deleted), baseRevision: 1, clientRevision: 2, deletedAt: time }])
    await push(user, [ref('still-live', shared)], 'other-vault')
    const loose = blob(sha(untracked))
    mkdirSync(dirname(loose), { recursive: true })
    writeFileSync(loose, untracked)
    const gc = () => read(request('/admin/ops/gc', admin, {}))
    expect(await gc()).toEqual({ removedBlobs: 3, reclaimedBytes: orphan.length + deleted.length + untracked.length })
    expect(await gc()).toEqual({ removedBlobs: 0, reclaimedBytes: 0 })
    expect(existsSync(loose)).toBe(false)
    expect(existsSync(blob(sha(deleted)))).toBe(false)
    expect(existsSync(blob(sha(orphan)))).toBe(false)
    expect((await request('/assets/' + sha(shared), admin)).status).toBe(404)
    expect(await (await request('/assets/' + sha(shared), user)).text()).toBe('share')
    expect(await read(request('/auth/me', admin))).toMatchObject({ user: { storageUsedBytes: 0 } })
  })
})

function providerFrames(text: string) {
  return ': heartbeat\r\n\r\ndata: ' + JSON.stringify({ choices: [{ delta: { content: text } }] }) + '\r\n\r\ndata: [DONE]\r\n\r\n'
}

const aiEnv = {
  AI_PROXY_ENABLED: 'true', AI_UPSTREAM_BASE_URL: 'https://upstream.example/v1/',
  AI_UPSTREAM_MODEL: 'test-chat', AI_UPSTREAM_API_KEY: 'provider-secret', AI_DEFAULT_DAILY_QUOTA: '1'
}

describe('AI experience proxy', () => {
  it('redacts and encrypts secrets, forwards fragmented SSE, and rolls over quotas at UTC+8 midnight', async () => {
    const fetchImpl = vi.fn<typeof fetch>(async () => {
      const bytes = Buffer.from(providerFrames('北方🌙'))
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          for (const byte of bytes) controller.enqueue(Uint8Array.of(byte))
          controller.close()
        }
      })
      return new Response(stream)
    })
    start({ fetchImpl, env: { AI_DEFAULT_DAILY_QUOTA: '1' } })
    const admin = await register(adminEmail)
    const user = await register()
    expect((await stream(user)).status).toBe(503)
    await change(admin, { aiProxyEnabled: true })
    expect((await stream(user)).status).toBe(503)
    const settings = await change(admin, {
      aiUpstreamBaseUrl: aiEnv.AI_UPSTREAM_BASE_URL, aiUpstreamApiKey: aiEnv.AI_UPSTREAM_API_KEY,
      aiUpstreamModel: 'test-chat'
    })
    expect(settings.aiUpstreamApiKeyConfigured).toBe(true)
    expect(settings).not.toHaveProperty('aiUpstreamApiKey')
    await change(admin, { aiProviders: [{ id: 'custom', apiMode: 'chat' }] })
    expect(JSON.stringify(cloud.db.prepare('SELECT * FROM runtime_config').get())).not.toContain('provider-secret')
    start({ fetchImpl })
    expect(await quota(user)).toEqual({ enabled: true, usedToday: 0, dailyLimit: 1, model: 'test-chat' })
    expect((await request('/ai/chat/stream', user, { ...message, model: 'other' })).status).toBe(400)
    const response = await request('/ai/chat/stream', user, { ...message, temperature: 0.6, maxTokens: 500 })
    expect(response.headers.get('x-accel-buffering')).toBe('no')
    expect(response.headers.get('cache-control')).toBe('no-cache')
    expect(response.headers.get('content-type')).toContain('text/event-stream')
    const events = (await response.text()).trim().split('\n\n').map(line => JSON.parse(line.slice(6)) as unknown)
    expect(events).toEqual([{ delta: '北方🌙' }, { done: true, quota: { enabled: true, usedToday: 1, dailyLimit: 1, model: 'test-chat' } }])
    const [url, init] = fetchImpl.mock.calls[0]!
    expect(url).toBe('https://upstream.example/v1/chat/completions')
    expect(new Headers(init?.headers).get('authorization')).toBe('Bearer provider-secret')
    expect(JSON.parse(String(init?.body))).toEqual({ ...message, model: 'test-chat', stream: true, temperature: 0.6, max_tokens: 500 })
    expect(await read(stream(user), 429)).toMatchObject({ error: expect.stringContaining('今日') })
    expect(fetchImpl).toHaveBeenCalledTimes(1)
    expect((await quota(admin)).usedToday).toBe(0)
    time += 30_000
    expect((await quota(user)).usedToday).toBe(0)
    expect(await (await stream(user)).text()).toContain('"done":true')
    expect(await read(request('/admin/overview', admin))).toMatchObject({ aiRequestsToday: 1, aiRequests7d: 2 })
    await change(admin, { aiProxyEnabled: false })
    expect((await stream(user)).status).toBe(503)
    expect(JSON.stringify(await read(request('/admin/audit', admin)))).not.toContain('provider-secret')
    expect((await change(admin, { aiUpstreamBaseUrl: 'https://new.example/v1' })).aiUpstreamApiKeyConfigured).toBe(false)
    expect((await request('/admin/config', admin, { aiUpstreamBaseUrl: 'file:///etc/hosts' }, 'PATCH')).status).toBe(400)
  })

  it('cancels the upstream request when the downstream reader disconnects', async () => {
    const aborted = Promise.withResolvers<void>()
    const fetchImpl: typeof fetch = async (_, init) => new Response(new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(Buffer.from('data: {"type":"response.output_text.delta","delta":"partial"}\n\n'))
        init?.signal?.addEventListener('abort', () => {
          controller.error(new Error('cancelled'))
          aborted.resolve()
        }, { once: true })
      }
    }))
    start({ env: aiEnv, fetchImpl })
    const user = await register()
    const reader = (await stream(user)).body!.getReader()
    expect(new TextDecoder().decode((await reader.read()).value)).toContain('partial')
    await reader.cancel()
    await aborted.promise
    expect((await quota(user)).usedToday).toBe(1)
  })

  it('reserves a single slot while in flight, refunds upstream failures, and denies zero quota', async () => {
    const pending = Promise.withResolvers<Response>()
    const entered = Promise.withResolvers<void>()
    const fetchImpl = vi.fn<typeof fetch>(async () => { entered.resolve(); return pending.promise })
    start({ env: aiEnv, fetchImpl })
    const admin = await register(adminEmail)
    const user = await register()
    const first = stream(user)
    await entered.promise
    expect((await stream(user)).status).toBe(429)
    pending.resolve(new Response('provider-secret', { status: 401 }))
    expect(await read(first, 502)).toMatchObject({ error: expect.not.stringContaining('provider-secret') })
    expect((await quota(user)).usedToday).toBe(0)
    fetchImpl.mockResolvedValueOnce(new Response('data: {"type":"error","message":"provider-secret"}\n\n'))
    const failed = await (await stream(user)).text()
    expect(failed).toContain('响应中断')
    expect(failed).not.toContain('provider-secret')
    expect((await quota(user)).usedToday).toBe(0)
    await edit(admin, user.user.id, { aiDailyQuota: 0 })
    expect((await stream(user)).status).toBe(429)
    expect(fetchImpl).toHaveBeenCalledTimes(2)
  })
})

describe('Admin governance and operations', () => {
  it('protects each admin route and applies user permissions, bans, password changes and auditing immediately', async () => {
    start()
    const admin = await register(adminEmail)
    const a = await register()
    const b = await signIn()
    const target = '/admin/users/' + a.user.id
    for (const [path, method] of [
      ['/admin/overview', 'GET'], ['/admin/users', 'GET'], [target, 'PATCH'], [target + '/reset-password', 'POST'],
      [target + '/devices', 'GET'], [target + '/devices/' + b.device.id, 'DELETE'],
      ['/admin/config', 'GET'], ['/admin/config', 'PATCH'], ['/admin/invites', 'GET'],
      ['/admin/invites', 'POST'], ['/admin/invites/test', 'DELETE'], ['/admin/audit', 'GET'],
      ['/admin/ops/backup', 'POST'], ['/admin/ops/gc', 'POST']
    ] as const) {
      expect((await request(path, undefined, undefined, method)).status, path).toBe(401)
      expect((await request(path, a, undefined, method)).status, path).toBe(403)
    }
    expect((await request('/admin/users/' + admin.user.id, admin, { status: 'banned' }, 'PATCH')).status).toBe(400)
    expect((await request('/admin/config', admin, { registrationMode: 'unsafe' }, 'PATCH')).status).toBe(400)
    expect((await request('/admin/users?page=0', admin)).status).toBe(400)
    const row = await edit(admin, a.user.id, { aiDailyQuota: 7, storageQuotaBytes: 12345, displayName: '手记_%' })
    expect(row).toMatchObject({ deviceCount: 2, entityCount: 0, displayName: '手记_%', aiDailyQuota: 7, storageQuotaBytes: 12345 })
    expect(await read(request('/admin/users?q=' + encodeURIComponent('_%'), admin))).toEqual({ items: [row], total: 1 })
    expect(await read(request('/admin/users?q=PAPER&status=active&page=2&pageSize=1', admin))).toEqual({ items: [], total: 1 })
    expect(await read(request('/auth/me', a))).toMatchObject({ user: { aiDailyQuota: 7, storageQuotaBytes: 12345 } })
    expect(await read(request(target + '/devices', admin))).toHaveLength(2)
    expect((await request(target + '/devices/' + admin.device.id, admin, undefined, 'DELETE')).status).toBe(404)
    expect((await request(target + '/devices/' + b.device.id, admin, undefined, 'DELETE')).status).toBe(200)
    expect((await request('/auth/me', b)).status).toBe(401)
    const c = await signIn()
    expect((await edit(admin, a.user.id, { status: 'banned' })).deviceCount).toBe(0)
    for (const session of [a, b, c]) {
      expect((await request('/auth/me', session)).status).toBe(401)
      expect((await refresh(session.refreshToken)).status).toBe(401)
    }
    expect((await request('/auth/login', undefined, login())).status).toBe(403)
    expect(await read(request('/admin/users?status=banned', admin))).toMatchObject({ total: 1 })
    expect(await read(request('/admin/overview', admin))).toMatchObject({ totalUsers: 2, bannedUsers: 1, totalDevices: 1 })
    await edit(admin, a.user.id, { status: 'active' })
    expect((await request('/auth/me', a)).status).toBe(401)
    const d = await signIn()
    const newPassword = 'private-reset-password'
    await read(request(target + '/reset-password', admin, { newPassword }))
    expect((await request('/auth/me', d)).status).toBe(401)
    expect((await refresh(d.refreshToken)).status).toBe(401)
    expect((await request('/auth/login', undefined, login())).status).toBe(401)
    expect((await request('/auth/login', undefined, { ...login(), password: newPassword })).status).toBe(200)
    const logs = await read<AdminAuditEntry[]>(request('/admin/audit?limit=100', admin))
    expect(logs.map(log => log.action)).toEqual(['user.reset_password', 'user.update', 'user.update', 'device.revoke', 'user.update'])
    expect(logs.every(log => log.actorEmail === adminEmail)).toBe(true)
    expect(JSON.stringify(logs)).not.toContain(newPassword)
    expect(await read(request('/admin/audit?limit=1', admin))).toEqual([logs[0]])
  })

  it('backs up a consistent, standalone WAL snapshot with VACUUM INTO while accepting reads', async () => {
    start()
    const admin = await register(adminEmail)
    await push(admin, [mutation('snapshot')])
    const running = request('/admin/ops/backup', admin, {})
    const simultaneous = request('/admin/ops/backup', admin, {})
    const stats = await read<AdminOverviewStats>(request('/admin/overview', admin))
    expect(stats).toMatchObject({ totalUsers: 1, activeUsers7d: 1, totalDevices: 1, totalSyncedEntities: 1 })
    expect(stats.dbSizeBytes).toBeGreaterThan(0)
    expect(stats.diskTotalBytes).toBeGreaterThan(0)
    expect(stats.diskFreeBytes).toBeGreaterThan(0)
    const replies = await Promise.all([running, simultaneous])
    expect(replies.map(r => r.status).sort()).toEqual([200, 409])
    const result = await read<AdminBackupResult>(replies.find(r => r.ok)!)
    const path = join(dir, 'backups', result.filename)
    expect(result.sizeBytes).toBe(statSync(path).size)
    expect(readdirSync(join(dir, 'backups'))).toEqual([result.filename])
    const copy = new DatabaseSync(path, { readOnly: true })
    try {
      expect(copy.prepare('PRAGMA integrity_check').get()?.integrity_check).toBe('ok')
      expect(copy.prepare('SELECT entity_id FROM sync_entities').get()?.entity_id).toBe('snapshot')
      expect(copy.prepare('SELECT email FROM users').get()?.email).toBe(adminEmail)
    } finally {
      copy.close()
    }
    await read(request('/admin/ops/gc', admin, {}))
    expect(await read(request('/admin/audit', admin))).toMatchObject([{ action: 'ops.gc' }, { action: 'ops.backup' }])
  })

  it('restores a hot backup with blobs, runtime settings and a working sync counter in a clean directory', async () => {
    start({ env: aiEnv })
    const admin = await register(adminEmail)
    const data = Buffer.from('归档内的原始附件')
    await read(upload(admin, data))
    await push(admin, [mutation('original', { payload: { sha256: sha(data) } })])
    await change(admin, { registrationMode: 'closed', aiProviders: [{ id: 'custom', apiMode: 'chat' }] })
    const { filename } = await read<AdminBackupResult>(request('/admin/ops/backup', admin, {}))
    const restoredDir = join(dir, 'restore')
    mkdirSync(restoredDir)
    cpSync(join(dir, 'backups', filename), join(restoredDir, 'cloud.db'))
    cpSync(join(dir, 'blobs'), join(restoredDir, 'blobs'), { recursive: true })
    const restored = createCloudServer({
      env: { DATA_DIR: restoredDir, NODE_ENV: 'production', JWT_SECRET: secret }, now: () => time,
      fetchImpl: async (_, init) => {
        expect(new Headers(init?.headers).get('authorization')).toBe('Bearer provider-secret')
        return new Response(providerFrames('restored'))
      }
    })
    try {
      const headers = { Authorization: 'Bearer ' + admin.accessToken }
      const get = (path: string) => restored.app.request(prefix + path, { headers })
      const post = (path: string, body: unknown) =>
        restored.app.request(prefix + path, { headers, method: 'POST', body: JSON.stringify(body) })
      expect(await read(await get('/health'))).toMatchObject({ registrationMode: 'closed' })
      expect(await (await get('/assets/' + sha(data))).text()).toBe(data.toString())
      expect(await (await post('/ai/chat/stream', message)).text()).toContain('restored')
      expect(await read(await post('/sync/push', { vaultId: 'vault', clientCursor: 1, mutations: [mutation('after')] })))
        .toMatchObject({ cursor: 2, applied: [{ entityId: 'after', syncSeq: 2 }] })
      expect((await pull(admin)).cursor).toBe(1)
    } finally {
      restored.close()
    }
  })

  it('mounts the SPA below the normalized route, restricts assets to the distribution and never exposes data files', async () => {
    for (const path of [dir, join(dir, 'blobs'), join(dir, 'backups')]) {
      expect(() => start({ env: { ADMIN_DIST_DIR: path } })).toThrow(/ADMIN_DIST_DIR/)
    }
    const dist = join(dir, 'ui')
    mkdirSync(join(dist, 'assets'), { recursive: true })
    writeFileSync(join(dist, 'index.html'), '<html><head></head><body>管理台</body></html>')
    writeFileSync(join(dist, 'assets', 'app.js'), 'export const ready = true')
    symlinkSync(join(dir, 'cloud.db'), join(dist, 'private.db'))
    const { app } = start({ env: { ADMIN_DIST_DIR: dist, ADMIN_PATH: 'studio/control///' } })
    for (const route of ['/studio/control', '/studio/control/', '/studio/control/users/123']) {
      const res = await app.request(route)
      expect(res.status).toBe(200)
      expect(res.headers.get('content-type')).toContain('text/html')
      expect(await res.text()).toContain('<base href="/studio/control/">')
    }
    const js = await app.request('/studio/control/assets/app.js')
    expect(js.headers.get('content-type')).toContain('javascript')
    expect(await js.text()).toContain('ready')
    for (const route of ['/admin', '/studio/control/private.db', '/studio/control/..%2fcloud.db',
      '/studio/control/..%5ccloud.db', '/studio/control/%00', '/studio/control/assets/missing.js']) {
      expect((await app.request(route)).status, route).toBe(404)
    }
    expect((await request('/admin/config')).status).toBe(401)
  })
})

describe('Node HTTP adapter', () => {
  it('serves binary uploads, auth, incremental changes and live SSE over a real loopback port', async () => {
    const end = Promise.withResolvers<void>()
    const fetchImpl: typeof fetch = async () => new Response(new ReadableStream<Uint8Array>({
      async start(controller) {
        controller.enqueue(Buffer.from('data: {"type":"response.output_text.delta","delta":"首段"}\n\n'))
        await end.promise
        controller.enqueue(Buffer.from('data: {"type":"response.completed"}\n\n'))
        controller.close()
      }
    }))
    const { app } = start({ env: { ...aiEnv, DEFAULT_MAX_ASSET_SIZE_BYTES: '1024' }, fetchImpl })
    const server = serve({ fetch: app.fetch, hostname: '127.0.0.1', port: 0, overrideGlobalObjects: false })
    try {
      await once(server, 'listening')
      const address = server.address()
      if (!address || typeof address === 'string') throw new Error('未能获取 HTTP 端口')
      const base = 'http://127.0.0.1:' + address.port + prefix
      const session = await read<AuthSessionResponse>(fetch(base + '/auth/register', {
        method: 'POST', body: JSON.stringify(login()), headers: { 'Content-Type': 'application/json' }
      }))
      const headers = { Authorization: 'Bearer ' + session.accessToken }
      const data = Buffer.from([0, 255, 7, 0, 225])
      const url = base + '/assets/' + sha(data)
      expect((await fetch(url, { method: 'PUT', headers, body: data })).status).toBe(200)
      expect(Buffer.from(await (await fetch(url, { headers })).arrayBuffer())).toEqual(data)
      const tooBig = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(Buffer.alloc(900))
          controller.enqueue(Buffer.alloc(125))
          controller.close()
        }
      })
      expect((await fetch(url, streamingPut(headers, tooBig))).status).toBe(413)
      expect(await read(fetch(base + '/sync/push', {
        method: 'POST', headers, body: JSON.stringify({ vaultId: 'v', clientCursor: 0, mutations: [mutation('live')] })
      }))).toMatchObject({ cursor: 1 })
      expect(await read(fetch(base + '/sync/pull?vaultId=v', { headers }))).toMatchObject({
        changes: [{ entityId: 'live', revision: 1 }]
      })
      const stream = await fetch(base + '/ai/chat/stream', { method: 'POST', headers, body: JSON.stringify(message) })
      expect(stream.status).toBe(200)
      const reader = stream.body!.getReader()
      const first = await reader.read()
      expect(new TextDecoder().decode(first.value)).toBe('data: {"delta":"首段"}\n\n')
      end.resolve()
      expect(new TextDecoder().decode((await reader.read()).value)).toContain('"done":true')
      expect((await reader.read()).done).toBe(true)
    } finally {
      end.resolve()
      server.close()
      await once(server, 'close')
    }
  })
})
