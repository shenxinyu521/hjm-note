import type { z } from 'zod'
import {
  FEEDBACK_ALLOWED_MIME_TYPES, MAX_FEEDBACK_IMAGE_BYTES, adminCreateNotificationInputSchema,
  adminUpdateFeedbackInputSchema, adminUpdateGovernancePatchSchema,
  type AdminCreateNotificationInput, type AdminUpdateFeedbackInput, type AdminUpdateGovernancePatch,
  type FeedbackCategory, type FeedbackStatus, type NotificationScope, type NotificationStatus
} from '../../../../src/shared/contracts/community'
import {
  adminCreateInvitesSchema, adminResetPasswordSchema, adminUpdateRuntimeConfigSchema, adminUpdateUserSchema,
  loginRequestSchema, registerRequestSchema,
  type AdminCreateInvitesInput, type AdminUpdateRuntimeConfigInput, type AdminUpdateUserInput,
  type AiCloudProviderId, type AuthSessionResponse, type LoginRequest, type RegisterRequest, type UserStatus
} from '../../../../src/shared/contracts/sync'
import * as responses from './responses'

export type AdminIdentity = Pick<AuthSessionResponse, 'user' | 'device'>
export interface UserQuery {
  q?: string
  status?: UserStatus
  page?: number
  pageSize?: number
}

interface ClientOptions {
  fetchImpl?: typeof fetch
  storage?: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>
  onSessionChange?: (identity: AdminIdentity | null, reason?: string) => void
}

const refreshKey = 'hjm.cloud.admin.refresh'
const expired = '登录已过期，请重新登录'
const denied = '该账号没有管理员权限'
const browser = { deviceName: 'HJM·Cloud Admin', platform: 'web' } as const
const pathPart = encodeURIComponent

export class AdminError extends Error {
  constructor(message: string, readonly status = 0) {
    super(message)
    this.name = 'AdminError'
  }
}

export function errorMessage(error: unknown): string {
  return error instanceof AdminError ? error.message : '操作未完成，请稍后重试'
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function responseMessage(data: unknown, status: number): string {
  if (isRecord(data)) {
    const error = data.error
    const message = (isRecord(error) ? error.message : undefined) ?? data.message ?? error
    if (typeof message === 'string' && message.trim()) return message
  }
  if (typeof data === 'string' && data.trim()) return data
  if (status === 401) return expired
  if (status === 403) return denied
  if (status === 429) return '操作太频繁，请稍后再试'
  return `服务请求失败（${status}）`
}

function validate<T>(schema: z.ZodType<T>, data: unknown, input = false): T {
  const result = schema.safeParse(data)
  if (result.success) return result.data
  const message = result.error.issues[0]?.message ?? ''
  if (input) throw new AdminError(/[\u4e00-\u9fff]/.test(message) ? message : '请检查输入内容和取值范围')
  throw new AdminError('服务返回的数据格式异常，请刷新后重试')
}

function collection(data: unknown, field: string): unknown {
  return isRecord(data) ? data.items ?? data[field] : data
}

interface RequestOptions {
  method?: 'POST' | 'PATCH' | 'DELETE'
  body?: unknown
  image?: boolean
}

function queryString(filters: Record<string, string | number | undefined>): string {
  const params = new URLSearchParams()
  for (const [key, value] of Object.entries(filters)) {
    if (value !== undefined && value !== '') params.set(key, String(value))
  }
  return params.size ? `?${params}` : ''
}

export class AdminClient {
  private readonly fetchImpl: typeof fetch
  private readonly storage: ClientOptions['storage']
  private readonly onSessionChange: ClientOptions['onSessionChange']
  private session: AuthSessionResponse | null = null
  private renewing: Promise<AdminIdentity> | null = null
  private generation = 0

  constructor({ fetchImpl, storage, onSessionChange }: ClientOptions = {}) {
    this.fetchImpl = fetchImpl ?? globalThis.fetch.bind(globalThis)
    this.storage = storage
    this.onSessionChange = onSessionChange
  }

  private async send(path: string, { method, body, image }: RequestOptions, token?: string): Promise<unknown> {
    const headers: Record<string, string> = { Accept: image ? FEEDBACK_ALLOWED_MIME_TYPES.join(', ') : 'application/json' }
    if (token) headers.Authorization = `Bearer ${token}`
    if (body !== undefined) headers['Content-Type'] = 'application/json'
    let response: Response
    let raw: string
    try {
      response = await this.fetchImpl(`/api/v1${path}`, {
        method: method ?? 'GET', headers, body: body === undefined ? undefined : JSON.stringify(body),
        cache: 'no-store', redirect: 'error',
        signal: AbortSignal.timeout(path.startsWith('/admin/ops/') ? 180_000 : 30_000)
      })
      if (response.ok && image) {
        const mime = response.headers.get('Content-Type')?.split(';')[0]?.trim().toLowerCase()
        if (!FEEDBACK_ALLOWED_MIME_TYPES.some(type => type === mime) ||
          Number(response.headers.get('Content-Length')) > MAX_FEEDBACK_IMAGE_BYTES) {
          throw new AdminError('截图格式或大小不符合要求')
        }
        return await response.blob()
      }
      raw = await response.text()
    } catch (error) {
      if (error instanceof AdminError) throw error
      throw new AdminError('无法连接到云端服务，请检查网络后重试')
    }
    let data: unknown
    if (raw) {
      try {
        data = JSON.parse(raw)
      } catch {
        if (response.ok) throw new AdminError('服务返回的数据格式异常，请刷新后重试')
        if (raw.length < 256 && !raw.includes('<')) data = { message: raw }
      }
    }
    if (!response.ok) {
      let message = responseMessage(data, response.status)
      // Even a misconfigured upstream must not echo submitted secrets back into an error banner.
      if (isRecord(body)) {
        for (const field of ['password', 'newPassword', 'refreshToken', 'aiUpstreamApiKey']) {
          const value = body[field]
          if (typeof value === 'string' && value) message = message.replaceAll(value, '••••')
        }
        if (Array.isArray(body.aiProviders)) {
          for (const item of body.aiProviders) {
            if (isRecord(item) && typeof item.apiKey === 'string' && item.apiKey) {
              message = message.replaceAll(item.apiKey, '••••')
            }
          }
        }
      }
      throw new AdminError(message, response.status)
    }
    return data
  }

  private persist(token: string | null) {
    try {
      if (token) this.storage?.setItem(refreshKey, token)
      else this.storage?.removeItem(refreshKey)
    } catch {
      // Browser storage can be disabled. This tab still has its in-memory session.
    }
  }

  private clear(reason?: string) {
    this.generation++
    this.session = null
    this.renewing = null
    this.persist(null)
    this.onSessionChange?.(null, reason)
  }

  private ensureCurrent(generation: number) {
    if (this.generation !== generation) throw new AdminError('登录状态已更改')
  }

  private accept(data: unknown, generation: number): AdminIdentity {
    this.ensureCurrent(generation)
    const next = validate(responses.session, data)
    if (next.user.role !== 'admin' || next.user.status !== 'active') {
      // Do not leave a new web device active after a denied login.
      void this.send('/auth/logout', { method: 'POST' }, next.accessToken).catch(() => {})
      throw new AdminError(denied, 403)
    }
    if (this.session && (this.session.user.id !== next.user.id || this.session.device.id !== next.device.id)) {
      throw new AdminError(expired, 401)
    }
    this.session = next
    this.persist(next.refreshToken)
    const identity = { user: next.user, device: next.device }
    this.onSessionChange?.(identity)
    return identity
  }

  private async authenticate(path: string, body: LoginRequest | RegisterRequest) {
    this.clear()
    const generation = this.generation
    const data = await this.send(path, { method: 'POST', body })
    return this.accept(data, generation)
  }

  async login(input: Pick<LoginRequest, 'email' | 'password'>) {
    return this.authenticate('/auth/login', validate(loginRequestSchema, { ...input, ...browser }, true))
  }

  async register(input: Omit<RegisterRequest, 'platform' | 'deviceName'>) {
    return this.authenticate('/auth/register', validate(registerRequestSchema, { ...input, ...browser }, true))
  }

  async restore(): Promise<AdminIdentity | null> {
    if (this.session) return { user: this.session.user, device: this.session.device }
    let token: string | null = null
    try { token = this.storage?.getItem(refreshKey) ?? null } catch { return null }
    return token ? this.refresh(token) : null
  }

  // The server rotates the refresh token on every use. Concurrent 401s must share one exchange.
  private refresh(refreshToken: string): Promise<AdminIdentity> {
    if (this.renewing) return this.renewing
    const generation = this.generation
    this.renewing = this.send('/auth/refresh', { method: 'POST', body: { refreshToken } })
      .then(data => this.accept(data, generation))
      .catch((error: unknown) => {
        if (generation === this.generation) this.clear(error instanceof AdminError && error.status === 403 ? denied : expired)
        throw error
      })
      .finally(() => { if (generation === this.generation) this.renewing = null })
    return this.renewing
  }

  private async request(path: string, options: RequestOptions = {}): Promise<unknown> {
    const generation = this.generation
    for (const retry of [false, true]) {
      const session = this.session
      if (!session) throw new AdminError(expired, 401)
      try {
        const data = await this.send(path, options, session.accessToken)
        this.ensureCurrent(generation)
        return data
      } catch (error) {
        this.ensureCurrent(generation)
        if (!(error instanceof AdminError) || error.status !== 401) throw error
        if (retry) {
          this.clear(expired)
          throw error
        }
        // A slow response can arrive after a sibling request already rotated both tokens.
        if (session === this.session) await this.refresh(session.refreshToken)
        this.ensureCurrent(generation)
      }
    }
  }

  async me(): Promise<AdminIdentity> {
    const identity = validate(responses.identity, await this.request('/auth/me'))
    if (identity.user.role !== 'admin' || identity.user.status !== 'active') {
      this.clear(denied)
      throw new AdminError(denied, 403)
    }
    return identity
  }

  async logout() {
    const generation = this.generation
    try {
      if (this.session) await this.request('/auth/logout', { method: 'POST' })
    } finally {
      if (generation === this.generation) this.clear()
    }
  }

  async getOverview() {
    return validate(responses.overview, await this.request('/admin/overview'))
  }

  async getUpdatesStatus() {
    return validate(responses.updatesStatus, await this.request('/admin/updates'))
  }

  async syncUpdates() {
    return validate(responses.updatesStatus, await this.request('/admin/updates/sync', { method: 'POST' }))
  }

  async updateUpdatesPolicy(patch: AdminUpdateGovernancePatch) {
    const body = validate(adminUpdateGovernancePatchSchema, patch, true)
    return validate(responses.updatesStatus, await this.request('/admin/updates/policy', { method: 'PATCH', body }))
  }

  async clearUpdatesCache() {
    return validate(responses.clearedUpdateCache, await this.request('/admin/updates/cache/clear', { method: 'POST' }))
  }

  async listFeedback({ status, category, q, page, pageSize }: {
    status?: FeedbackStatus; category?: FeedbackCategory; q?: string; page?: number; pageSize?: number
  } = {}) {
    const query = queryString({ status, category, q: q?.trim(), page, pageSize })
    return validate(responses.feedbackList, await this.request(`/admin/feedback${query}`))
  }

  async updateFeedback(id: string, input: AdminUpdateFeedbackInput) {
    const body = validate(adminUpdateFeedbackInputSchema, input, true)
    return validate(responses.feedbackTicket, await this.request(`/admin/feedback/${pathPart(id)}`, { method: 'PATCH', body }))
  }

  async fetchAttachmentBlobUrl(url: string): Promise<string> {
    // Treat even server-supplied attachment paths as untrusted. Never forward a bearer to another origin or route.
    if (!/^\/api\/v1\/feedback\/attachments\/[a-zA-Z0-9_-]+$/.test(url)) throw new AdminError('截图地址无效')
    const blob = await this.request(url.slice('/api/v1'.length), { image: true })
    if (!(blob instanceof Blob) || !blob.size || blob.size > MAX_FEEDBACK_IMAGE_BYTES) {
      throw new AdminError('截图格式或大小不符合要求')
    }
    return URL.createObjectURL(blob)
  }

  async listNotifications({ scope, status, page, pageSize }: {
    scope?: NotificationScope; status?: NotificationStatus; page?: number; pageSize?: number
  } = {}) {
    const query = queryString({ scope, status, page, pageSize })
    return validate(responses.notificationList, await this.request(`/admin/notifications${query}`))
  }

  async createNotification(input: AdminCreateNotificationInput) {
    const body = validate(adminCreateNotificationInputSchema, input, true)
    if (body.actionType === 'open_url' && !URL.canParse(body.actionPayload ?? '')) {
      throw new AdminError('请填写有效的 HTTP(S) 链接')
    }
    return validate(responses.notification, await this.request('/admin/notifications', { method: 'POST', body }))
  }

  async recallNotification(id: string) {
    return validate(responses.notification, await this.request(`/admin/notifications/${pathPart(id)}/recall`, { method: 'POST' }))
  }

  async getUsers({ q, status, page = 1, pageSize = 20 }: UserQuery = {}) {
    const params = new URLSearchParams()
    if (q?.trim()) params.set('q', q.trim())
    if (status) params.set('status', status)
    params.set('page', String(page))
    params.set('pageSize', String(pageSize))
    return validate(responses.users, await this.request(`/admin/users?${params}`))
  }

  async updateUser(id: string, input: AdminUpdateUserInput) {
    const body = validate(adminUpdateUserSchema, input, true)
    const data = await this.request(`/admin/users/${pathPart(id)}`, { method: 'PATCH', body })
    // A concurrent request may have spent tokens since the dialog opened. Prefer the
    // settled balance when available, while still supporting acknowledgement-only servers.
    const result = responses.row.safeParse(data)
    if (result.success && result.data.id === id) return result.data
  }

  async resetPassword(id: string, newPassword: string) {
    const body = validate(adminResetPasswordSchema, { newPassword }, true)
    await this.request(`/admin/users/${pathPart(id)}/reset-password`, { method: 'POST', body })
    if (id === this.session?.user.id) this.clear('密码已重置，请使用新密码登录')
  }

  async getDevices(id: string) {
    const data = await this.request(`/admin/users/${pathPart(id)}/devices`)
    return validate(responses.devices, collection(data, 'devices'))
  }

  async revokeDevice(id: string, deviceId: string) {
    await this.request(`/admin/users/${pathPart(id)}/devices/${pathPart(deviceId)}`, { method: 'DELETE' })
    if (deviceId === this.session?.device.id) this.clear()
  }

  async getConfig() {
    return validate(responses.config, await this.request('/admin/config'))
  }

  async updateConfig(input: AdminUpdateRuntimeConfigInput) {
    const body = validate(adminUpdateRuntimeConfigSchema, input, true)
    const data = await this.request('/admin/config', { method: 'PATCH', body })
    if (isRecord(data) && 'registrationMode' in data) return validate(responses.config, data)
    return this.getConfig()
  }

  async listAiModels(input: { provider?: AiCloudProviderId; aiUpstreamBaseUrl?: string; aiUpstreamApiKey?: string } = {}): Promise<string[]> {
    const data = await this.request('/admin/ai/models', { method: 'POST', body: input })
    if (!isRecord(data) || !Array.isArray(data.models) || !data.models.every(item => typeof item === 'string')) {
      throw new AdminError('服务返回的数据格式异常，请刷新后重试')
    }
    return data.models
  }

  async getInvites() {
    return validate(responses.invites, collection(await this.request('/admin/invites'), 'invites'))
  }

  async createInvites(input: AdminCreateInvitesInput) {
    const body = validate(adminCreateInvitesSchema, input, true)
    const data = await this.request('/admin/invites', { method: 'POST', body })
    return validate(responses.invites, collection(data, 'invites'))
  }

  async revokeInvite(code: string) {
    await this.request(`/admin/invites/${pathPart(code)}`, { method: 'DELETE' })
  }

  async getAudit(limit = 100) {
    const data = await this.request(`/admin/audit?limit=${limit}`)
    return validate(responses.audit, collection(data, 'entries'))
  }

  async backup() {
    return validate(responses.backup, await this.request('/admin/ops/backup', { method: 'POST' }))
  }

  async gc() {
    return validate(responses.gc, await this.request('/admin/ops/gc', { method: 'POST' }))
  }
}
