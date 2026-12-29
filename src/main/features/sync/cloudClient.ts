import { createHash } from 'node:crypto'
import { isIPv4 } from 'node:net'
import { z } from 'zod'
import { MAX_ASSET_BYTES } from '../../../shared/contracts/editor'
import {
  aiBillingCurrencies, assetCheckRequestSchema, cloudServerUrlSchema, DEFAULT_CLOUD_SERVER_URL, devicePlatforms,
  entityIdSchema, loginRequestSchema, refreshRequestSchema, registerRequestSchema, sha256HexSchema,
  syncEntityTypes, syncPullQuerySchema, syncPushRequestSchema, userRoles, userStatuses,
  type AssetCheckResponse, type AuthSessionResponse, type CloudDevice, type CloudUserProfile,
  type LoginRequest, type RegisterRequest, type SyncPullQuery, type SyncPullResponse,
  type SyncPushRequest, type SyncPushResponse
} from '../../../shared/contracts/sync'
import { SessionUnavailable } from './tokenVault'

const count = z.int().nonnegative()
const revision = z.int().positive()
const entity = { entityType: z.enum(syncEntityTypes), entityId: entityIdSchema }
const payload = z.record(z.string(), z.unknown())

export const profileSchema = z.object({
  id: entityIdSchema, email: z.string(), displayName: z.string(), role: z.enum(userRoles),
  status: z.enum(userStatuses), storageUsedBytes: count, storageQuotaBytes: count,
  aiDailyUsed: count, aiDailyQuota: count,
  aiDailyTokenQuota: count.optional(), aiDailyTokensUsed: count.optional(),
  aiBonusTokens: count.optional(), aiUnlimited: z.boolean().optional(),
  aiBillingCurrency: z.enum(aiBillingCurrencies).optional(),
  aiCreditBalance: z.number().nonnegative().optional(),
  aiCreditSpentTotal: z.number().nonnegative().optional(),
  createdAt: count
})
export const deviceSchema = z.object({
  id: entityIdSchema, name: z.string(), platform: z.enum(devicePlatforms), lastSeenAt: count,
  createdAt: count, isCurrent: z.boolean().optional()
})
const meSchema = z.object({ user: profileSchema, device: deviceSchema })
const authSchema = meSchema.extend({
  accessToken: z.string().min(1), refreshToken: refreshRequestSchema.shape.refreshToken, expiresAt: revision
})
const devices = z.array(deviceSchema)
const listSchema = z.union([devices, z.object({ devices }).transform(value => value.devices),
  z.object({ items: devices }).transform(value => value.items)])
export const conflictSchema = z.object({
  ...entity, title: z.string(), baseRevision: count, localRevision: revision, remoteRevision: revision,
  localUpdatedAt: count, remoteUpdatedAt: count, localPayload: payload, remotePayload: payload
})
const pushSchema = z.object({
  cursor: count,
  applied: z.array(z.object({ ...entity, revision, syncSeq: count })),
  conflicts: z.array(conflictSchema)
})
const pullSchema = z.object({
  cursor: count, hasMore: z.boolean(),
  changes: z.array(z.object({
    ...entity, syncSeq: revision, revision, updatedAt: count, deletedAt: count.nullable(), payload
  })).max(500)
})
const checkSchema = z.object({ existing: z.array(sha256HexSchema), missing: z.array(sha256HexSchema) })

export function serverAddress(serverUrl: string) {
  const parsed = new URL(cloudServerUrlSchema.parse(serverUrl))
  if (parsed.username || parsed.password || parsed.search || parsed.hash ||
    (parsed.protocol === 'http:' && parsed.hostname !== 'localhost' && !isIPv4(parsed.hostname))) {
    throw new Error('请输入有效的云端服务器地址')
  }
  return parsed.href.replace(/\/+$/, '')
}

export class CloudError extends Error {
  constructor(readonly status: number, message: string) { super(message) }
}

export class OfflineError extends Error {
  constructor() { super('无法连接云端。本机更改已保存，联网后将自动重试。') }
}

const messages: Record<number, string> = {
  400: '请求参数无效', 401: '登录已失效，请重新登录', 403: '没有访问权限',
  404: '未找到云端资源', 409: '云端数据已变更', 413: '附件过大或云端存储空间不足',
  429: '请求过于频繁，请稍后再试'
}

async function httpError(response: Response) {
  const reason = z.object({ message: z.string().optional(), error: z.union([z.string(),
    z.object({ message: z.string() })]).optional() }).safeParse(await response.json().catch(() => null)).data
  const message = reason?.message ?? (typeof reason?.error === 'string' ? reason.error : reason?.error?.message)
  return new CloudError(response.status, message?.slice(0, 240) || messages[response.status] || '云端服务暂不可用')
}

export interface CloudClientOptions {
  serverUrl?: string
  appVersion?: string
  fetchImpl?: typeof fetch
  getValidAccessToken?: (rejectedToken?: string) => Promise<string | null>
  signal?: AbortSignal
  timeoutMs?: number
}

export function sha256(bytes: Uint8Array | string) {
  return createHash('sha256').update(bytes).digest('hex')
}

export class CloudClient {
  readonly serverUrl: string

  constructor(private readonly options: CloudClientOptions = {}) {
    this.serverUrl = serverAddress(options.serverUrl ?? DEFAULT_CLOUD_SERVER_URL)
  }

  private async request(path: string, init: RequestInit = {}, auth = true): Promise<Response> {
    let rejected: string | undefined
    for (;;) {
      this.options.signal?.throwIfAborted()
      const headers = new Headers(init.headers)
      if (this.options.appVersion) headers.set('X-HJM-App-Version', this.options.appVersion)
      const token = auth && await this.options.getValidAccessToken?.(rejected)
      if (auth && !token) throw new SessionUnavailable()
      if (token) headers.set('Authorization', 'Bearer ' + token)
      const timeout = AbortSignal.timeout(this.options.timeoutMs ?? 30_000)
      const signal = this.options.signal ? AbortSignal.any([this.options.signal, timeout]) : timeout
      signal.throwIfAborted()
      let response: Response
      try {
        response = await (this.options.fetchImpl ?? fetch)(this.serverUrl + '/api/v1' + path, {
          ...init, headers, signal, redirect: 'error', credentials: 'omit'
        })
      } catch {
        this.options.signal?.throwIfAborted()
        throw new OfflineError()
      }
      this.options.signal?.throwIfAborted()
      if (response.ok) return response
      if (response.status === 401 && token && !rejected) {
        await response.body?.cancel()
        rejected = token
        continue
      }
      throw await httpError(response)
    }
  }

  private async json<T>(path: string, schema: z.ZodType<T>, body?: unknown, auth = true): Promise<T> {
    const response = await this.request(path, body === undefined ? {} : {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body)
    }, auth)
    let data: unknown
    try { data = await response.json() }
    catch (error) {
      if (!(error instanceof SyntaxError)) throw new OfflineError()
    }
    const parsed = schema.safeParse(data)
    if (!parsed.success) throw new Error('云端响应格式无效，请检查服务器地址或版本')
    return parsed.data
  }

  register(input: RegisterRequest): Promise<AuthSessionResponse> {
    return this.json('/auth/register', authSchema, registerRequestSchema.parse(input), false)
  }

  login(input: LoginRequest): Promise<AuthSessionResponse> {
    return this.json('/auth/login', authSchema, loginRequestSchema.parse(input), false)
  }

  refresh(refreshToken: string): Promise<AuthSessionResponse> {
    return this.json('/auth/refresh', authSchema, refreshRequestSchema.parse({ refreshToken }), false)
  }

  async logout() {
    const response = await this.request('/auth/logout', { method: 'POST' })
    await response.body?.cancel()
  }

  me(): Promise<{ user: CloudUserProfile; device: CloudDevice }> { return this.json('/auth/me', meSchema) }

  listDevices(): Promise<CloudDevice[]> { return this.json('/devices', listSchema) }

  async revokeDevice(deviceId: string) {
    const id = entityIdSchema.parse(deviceId)
    if (id === '.' || id === '..') throw new Error('设备标识无效')
    const response = await this.request('/devices/' + encodeURIComponent(id), { method: 'DELETE' })
    await response.body?.cancel()
    return { ok: true } as const
  }

  push(input: SyncPushRequest): Promise<SyncPushResponse> {
    return this.json('/sync/push', pushSchema, syncPushRequestSchema.parse(input))
  }

  async pull(input: SyncPullQuery): Promise<SyncPullResponse> {
    const { vaultId, since, limit } = syncPullQuerySchema.parse(input)
    const query = new URLSearchParams({ vaultId, since: String(since), limit: String(limit) })
    const result = await this.json('/sync/pull?' + query, pullSchema)
    let last = since
    for (const change of result.changes) {
      if (change.syncSeq <= last) throw new Error('云端变更顺序无效')
      last = change.syncSeq
    }
    if (result.cursor < last || (result.hasMore && (last === since || result.cursor !== last))) {
      throw new Error('云端同步游标无效')
    }
    return result
  }

  async checkAssets(hashes: string[]): Promise<AssetCheckResponse> {
    const result = await this.json('/assets/check', checkSchema, assetCheckRequestSchema.parse({ hashes }))
    const requested = new Set(hashes)
    for (const hash of [...result.existing, ...result.missing]) {
      if (!requested.delete(hash)) throw new Error('云端返回了未请求的附件')
    }
    if (requested.size) throw new Error('云端附件检查不完整')
    return result
  }

  async uploadAsset(hash: string, data: Buffer, filename: string, mimeType: string) {
    if (sha256HexSchema.parse(hash) !== sha256(data)) throw new Error('本地附件校验失败')
    const response = await this.request('/assets/' + hash, {
      method: 'PUT', headers: { 'Content-Type': mimeType, 'X-Filename': encodeURIComponent(filename) },
      body: new Uint8Array(data)
    })
    await response.body?.cancel()
  }

  async downloadAsset(hash: string) {
    const response = await this.request('/assets/' + sha256HexSchema.parse(hash))
    const reader = response.body?.getReader()
    if (!reader) throw new Error('云端附件为空')
    const chunks: Uint8Array[] = []
    let size = 0
    for (;;) {
      const part = await reader.read().catch(() => { throw new OfflineError() })
      if (part.done) break
      size += part.value.byteLength
      if (size > MAX_ASSET_BYTES) {
        await reader.cancel()
        throw new Error('云端附件过大')
      }
      chunks.push(part.value)
    }
    const data = Buffer.concat(chunks)
    if (sha256(data) !== hash) throw new Error('云端附件校验失败，已停止写入')
    return { data, mimeType: response.headers.get('Content-Type')?.split(';')[0]?.trim() }
  }
}
