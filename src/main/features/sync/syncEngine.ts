import { hostname } from 'node:os'
import type { ZodType } from 'zod'
import {
  clientLoginInputSchema, clientRegisterInputSchema, syncArgValidators, type ClientLoginInput, type ClientRegisterInput,
  type CloudDevice, type CloudUserProfile, type ConflictResolutionStrategy, type DevicePlatform, type SyncConnectionState,
  type SyncIpcContract, type SyncMutation, type SyncPushResponse, type SyncRemoteChange
} from '../../../shared/contracts/sync'
import type { Connection } from '../../db/connection'
import type { VaultManager } from '../../vault/vaultManager'
import { CloudClient, CloudError, OfflineError, serverAddress } from './cloudClient'
import { downloadAssets, EntityApplier, remoteOf, saveConflict, type PullSummary } from './entityApplier'
import { EntityCollector, entityHash, uploadAssets } from './entityCollector'
import { entityKey, SyncMetaStore } from './syncMetaStore'
import { SessionUnavailable, TokenVault, type SecretCipher } from './tokenVault'

type StateListener = (state: SyncConnectionState) => void
export interface SyncEngineOptions {
  cipher?: SecretCipher
  fetchImpl?: typeof fetch
  deviceName?: string
  platform?: DevicePlatform
  appVersion?: string
  now?: () => number
  autoStart?: boolean
  debounceMs?: number
  pullIntervalMs?: number
  retryBaseMs?: number
  retryMaxMs?: number
  timeoutMs?: number
  onStateChange?: StateListener
  onVaultPulled?: (summary: PullSummary) => void
}

function platform(): DevicePlatform {
  return process.platform === 'darwin' || process.platform === 'win32' ? process.platform : 'linux'
}

function loggedOut(serverUrl: string): SyncConnectionState {
  return { status: 'logged_out', serverUrl, user: null, device: null, lastSyncedAt: null,
    pendingCount: 0, conflictCount: 0, lastError: null }
}

function expired(error: unknown) {
  return error instanceof SessionUnavailable || (error instanceof CloudError && error.status === 401)
}

/** One engine belongs to one open vault. Dispose it on switch; handlers can resolve the active engine lazily. */
export class SyncEngine {
  private readonly db: Connection
  private readonly meta: SyncMetaStore
  private readonly tokens: TokenVault
  private readonly listeners = new Set<StateListener>()
  private readonly now: () => number
  private state: SyncConnectionState
  private session = new AbortController()
  private timer?: NodeJS.Timeout
  private pollTimer?: NodeJS.Timeout
  private cleanStamp?: string
  private needsAssetCheck = true
  private watcher?: NodeJS.Timeout
  private inFlight?: Promise<SyncConnectionState>
  private started = false
  private disposed = false
  private changingSession = false
  private resolving = false
  private retries = 0
  private lastChange = ''

  constructor(private readonly vault: VaultManager, private readonly options: SyncEngineOptions = {}) {
    this.now = options.now ?? Date.now
    this.db = vault.db
    this.meta = new SyncMetaStore(vault.vaultRoot, vault.vaultId)
    this.tokens = new TokenVault(vault.vaultRoot, {
      cipher: options.cipher, now: this.now,
      binding: () => {
        const { serverUrl, user, device } = this.state
        return JSON.stringify([serverUrl, user?.id, device?.id, vault.vaultId])
      },
      refresh: async token => {
        const signal = this.session.signal
        const auth = await this.client().refresh(token)
        this.check(signal)
        this.updateProfile(auth.user, auth.device)
        return auth
      }
    })
    const account = this.meta.account
    this.state = loggedOut(account.serverUrl)
    if (account.user && account.device && this.tokens.hasSession) {
      this.state = { ...this.state, ...account, lastSyncedAt: this.meta.checkpoint.lastSyncedAt,
        conflictCount: this.meta.conflictCount, status: this.meta.conflictCount ? 'conflict' : 'idle' }
    }
    if (options.onStateChange) this.listeners.add(options.onStateChange)
    if (options.autoStart !== false) this.start()
  }

  private ownsAccount() {
    const stored = this.meta.account
    return stored.serverUrl === this.state.serverUrl && stored.user?.id === this.state.user?.id &&
      stored.device?.id === this.state.device?.id
  }

  private check(signal: AbortSignal = this.session.signal) {
    if (this.disposed || signal.aborted || this.vault.db !== this.db) throw new Error('知识库已切换')
    if (this.state.user && !this.ownsAccount()) throw new SessionUnavailable()
  }

  private client(url = this.state.serverUrl) {
    return new CloudClient({
      serverUrl: url, appVersion: this.options.appVersion, fetchImpl: this.options.fetchImpl, signal: this.session.signal,
      timeoutMs: this.options.timeoutMs, getValidAccessToken: rejected => this.tokens.getValidAccessToken(rejected)
    })
  }

  private updateProfile(user: CloudUserProfile, device: CloudDevice) {
    if (user.id !== this.state.user?.id || device.id !== this.state.device?.id) throw new SessionUnavailable()
    this.meta.saveAccount({ serverUrl: this.state.serverUrl, user, device })
    this.state = { ...this.state, user, device }
  }

  private get cloudVaultId() {
    return this.state.user?.id ?? this.vault.vaultId
  }

  getState() { return structuredClone(this.state) }

  subscribe(listener: StateListener) {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  private publish(patch: Partial<SyncConnectionState>) {
    this.state = { ...this.state, ...patch }
    for (const listener of this.listeners) {
      try { listener(this.getState()) } catch { /* A closing renderer cannot invalidate a committed sync. */ }
    }
    return this.getState()
  }

  private pulled(summary: PullSummary) {
    if (summary.changedEntities) {
      try { this.options.onVaultPulled?.(summary) } catch { /* The vault transaction is already committed. */ }
    }
  }

  setServerUrl(serverUrl: string) {
    this.check()
    const url = serverAddress(serverUrl)
    if (this.state.serverUrl === url) return this.getState()
    if (this.state.user || this.changingSession) throw new Error('请先退出当前账号，再切换云端服务器')
    this.meta.saveAccount(loggedOut(url))
    return this.publish(loggedOut(url))
  }

  async register(input: ClientRegisterInput) {
    return this.authenticate('register', clientRegisterInputSchema.parse(input))
  }

  async login(input: ClientLoginInput) { return this.authenticate('login', clientLoginInputSchema.parse(input)) }

  private async authenticate(mode: 'register' | 'login', { serverUrl, ...input }: ClientRegisterInput) {
    this.check()
    if (this.changingSession || this.state.user) throw new Error('请先退出当前账号')
    const client = this.client(serverUrl ?? this.state.serverUrl)
    const deviceName = this.options.deviceName ?? (hostname().trim().slice(0, 100) || 'HJM·NOTE')
    const request = { ...input, deviceName, platform: this.options.platform ?? platform() }
    const signal = this.session.signal
    this.changingSession = true
    try {
      const auth = await client[mode](request)
      this.check(signal)
      const account = { serverUrl: client.serverUrl, user: auth.user, device: auth.device }
      const previous = this.state
      this.meta.saveAccount(account)
      this.state = { ...previous, ...account }
      try { this.tokens.save(auth) }
      catch {
        this.state = previous
        this.meta.saveAccount(previous)
        throw new Error('无法安全保存登录凭据，请检查本机钥匙串或知识库目录权限')
      }
      this.retries = 0
      this.needsAssetCheck = true
      const conflictCount = this.meta.conflictCount
      return this.publish({ ...account, status: conflictCount ? 'conflict' : 'idle', conflictCount,
        lastError: null, lastSyncedAt: this.meta.checkpoint.lastSyncedAt })
    } finally {
      this.changingSession = false
      this.scheduleWatch()
    }
  }

  private forgetSession(message: string | null = null) {
    this.clearTimers()
    this.session.abort()
    this.session = new AbortController()
    this.inFlight = undefined
    this.cleanStamp = undefined
    const state = loggedOut(this.state.serverUrl)
    // Another window may have replaced this account while our request was
    // in flight. Its session belongs to that window, never clear or reuse it.
    if (this.ownsAccount()) {
      this.tokens.clear()
      this.meta.saveAccount(state)
    }
    return this.publish({ ...state, lastError: message })
  }

  async logout() {
    this.check()
    if (this.changingSession) throw new Error('正在切换账号')
    if (!this.state.user) return this.getState()
    this.changingSession = true
    this.clearTimers()
    this.session.abort()
    this.session = new AbortController()
    this.inFlight = undefined
    this.cleanStamp = undefined
    try {
      const client = new CloudClient({
        serverUrl: this.state.serverUrl, fetchImpl: this.options.fetchImpl, signal: this.session.signal,
        timeoutMs: 3000, getValidAccessToken: token => this.tokens.getValidAccessToken(token)
      })
      await client.logout().catch(() => undefined)
      this.check()
      return this.forgetSession()
    } finally { this.changingSession = false }
  }

  async getValidAccessToken() {
    if (!this.state.user || this.changingSession) return null
    const signal = this.session.signal
    try {
      this.check(signal)
      const token = await this.tokens.getValidAccessToken()
      this.check(signal)
      if (!token) throw new SessionUnavailable()
      return token
    } catch (error) {
      if (!signal.aborted && expired(error)) {
        this.forgetSession('请重新登录 HJM·Cloud')
        return null
      }
      throw error
    }
  }

  /** Pass directly to Track 4's AI runtime. Never expose this hook over IPC. */
  readonly getCloudAuth = async () => {
    const serverUrl = this.state.serverUrl
    const accessToken = await this.getValidAccessToken()
    return accessToken ? { serverUrl, accessToken } : null
  }

  private async withSession<T>(request: (client: CloudClient) => Promise<T>) {
    const signal = this.session.signal
    if (!this.state.user || this.changingSession) throw new SessionUnavailable()
    try {
      this.check(signal)
      const result = await request(this.client())
      this.check(signal)
      return result
    } catch (error) {
      if (!signal.aborted && expired(error)) this.forgetSession('登录已失效，请重新登录 HJM·Cloud')
      throw error
    }
  }

  async listDevices() {
    if (!this.state.user) return []
    const devices = await this.withSession(client => client.listDevices())
    return devices.map(device => ({ ...device, isCurrent: device.id === this.state.device?.id }))
  }

  async revokeDevice(id: string) {
    if (this.state.device?.id === id) throw new Error('请使用退出登录来移除本机')
    return this.withSession(client => client.revokeDevice(id))
  }

  listConflicts() {
    this.check()
    if (!this.state.user) return []
    const records = this.meta.listConflicts()
    if (!records.length) return records
    const collector = new EntityCollector(this.vault, this.meta, this.cloudVaultId)
    for (const record of records) {
      const current = collector.read(record.entityType, record.entityId)
      if (current && entityHash(current.payload) !== entityHash(record.localPayload)) {
        saveConflict(this.db, this.meta, { ...record, localPayload: current.payload, localUpdatedAt: current.updatedAt,
          localRevision: current.clientRevision }, this.now())
      }
    }
    const next = this.meta.listConflicts()
    if (next.length !== this.state.conflictCount) {
      this.publish({ conflictCount: next.length, status: !next.length && this.state.status === 'conflict' ? 'idle' : this.state.status })
    }
    return next
  }

  async resolveConflict(id: string, strategy: ConflictResolutionStrategy) {
    if (this.inFlight) await this.inFlight
    this.check()
    if (!this.state.user) throw new SessionUnavailable()
    if (this.resolving || this.changingSession) throw new Error('正在处理其他同步操作')
    const record = this.meta.listConflicts().find(row => row.id === id)
    if (!record) throw new Error('该冲突已更新，请重新比对')
    const signal = this.session.signal
    this.resolving = true
    try {
      if (strategy !== 'keep_local') {
        await this.withSession(client => downloadAssets(this.vault, this.meta, client, [remoteOf(record)], () => this.check(signal)))
        this.check(signal)
      }
      this.cleanStamp = undefined
      this.pulled(new EntityApplier(this.vault, this.meta, this.cloudVaultId).resolve(record, strategy, this.now()))
      const conflictCount = this.meta.conflictCount
      this.publish({ conflictCount, status: conflictCount ? 'conflict' : 'idle', lastError: null })
    } finally { this.resolving = false }
    return this.syncNow()
  }

  private changes() {
    return this.db.get<{ stamp: string }>(
      "SELECT total_changes() || '/' || data_version AS stamp FROM pragma_data_version")!.stamp
  }

  private get debounce() { return this.options.debounceMs ?? 800 }

  start() {
    this.check()
    if (this.started) return
    this.started = true
    this.needsAssetCheck = true
    this.scheduleWatch()
  }

  private scheduleWatch() {
    if (!this.started || this.disposed || !this.state.user || this.watcher) return
    this.lastChange = this.changes()
    // Observe native repo writes even when integration has no explicit edit hook.
    this.watcher = setInterval(() => {
      try {
        this.check()
        if (this.lastChange !== this.changes()) this.notifyLocalChange()
      } catch { this.stop() }
    }, Math.max(100, Math.min(1000, this.debounce))).unref()
    this.schedulePoll()
    this.schedule(this.debounce)
  }

  notifyLocalChange() {
    if (!this.state.user || this.disposed || this.changingSession) return
    this.lastChange = this.changes()
    this.cleanStamp = undefined
    if (!this.state.pendingCount) this.publish({ pendingCount: 1 })
    if (this.state.status !== 'offline') this.schedule(this.debounce)
  }

  private schedule(delay: number) {
    clearTimeout(this.timer)
    if (!this.started || this.disposed || this.changingSession || !this.state.user) return
    this.timer = setTimeout(() => { void this.runSync(false) }, delay).unref()
  }

  // A continuous stream of editor debounces must not starve remote pulls.
  private schedulePoll() {
    clearTimeout(this.pollTimer)
    if (!this.started || this.disposed || this.changingSession || !this.state.user) return
    this.pollTimer = setTimeout(() => { void this.runSync(false) }, this.options.pullIntervalMs ?? 8_000).unref()
  }

  private clearTimers() {
    clearTimeout(this.timer)
    clearTimeout(this.pollTimer)
    clearInterval(this.watcher)
    this.watcher = undefined
  }

  stop() {
    this.started = false
    this.clearTimers()
  }

  dispose() {
    if (this.disposed) return
    this.stop()
    this.disposed = true
    this.session.abort()
    this.listeners.clear()
    this.meta.close()
  }

  private recordPush(batch: SyncMutation[], response: SyncPushResponse) {
    const sent = new Map(batch.map(item => [entityKey(item.entityType, item.entityId), item]))
    const consume = (item: Pick<SyncMutation, 'entityType' | 'entityId'>) => {
      const key = entityKey(item.entityType, item.entityId)
      const mutation = sent.get(key)
      if (!mutation) throw new Error('云端确认的变更与本机请求不匹配')
      sent.delete(key)
      return mutation
    }
    const collector = response.conflicts.length ? new EntityCollector(this.vault, this.meta, this.cloudVaultId) : undefined
    this.meta.transaction(() => {
      for (const applied of response.applied) {
        // Acknowledge exactly the immutable outbound snapshot, never a newer edit.
        const mutation = consume(applied)
        this.meta.acknowledge(applied.entityType, applied.entityId, applied.revision, entityHash(mutation.payload))
      }
      for (const conflict of response.conflicts) {
        const mutation = consume(conflict)
        const local = collector?.read(conflict.entityType, conflict.entityId) ?? mutation
        saveConflict(this.db, this.meta, { ...conflict, localPayload: local.payload, localRevision: local.clientRevision,
          localUpdatedAt: local.updatedAt }, this.now())
      }
      if (sent.size) throw new Error('云端尚未确认全部变更')
      // Push.cursor may include changes from other devices which we have not pulled.
    })
  }

  syncNow() { return this.runSync(true) }

  private runSync(manual: boolean): Promise<SyncConnectionState> {
    if (this.inFlight) return this.inFlight
    if (!this.state.user || this.changingSession || this.resolving || this.disposed) {
      return Promise.resolve(this.getState())
    }
    clearTimeout(this.timer)
    clearTimeout(this.pollTimer)
    const signal = this.session.signal
    // A local edit invalidates the content snapshot, not every attachment on disk.
    if (manual) this.needsAssetCheck = true
    const run = Promise.resolve().then(() => this.performSync(signal, this.needsAssetCheck)).finally(() => {
      if (this.inFlight === run) this.inFlight = undefined
      if (signal.aborted || this.disposed) return
      if (this.state.status === 'offline') {
        const backoff = (this.options.retryBaseMs ?? 1000) * 2 ** Math.min(this.retries++, 12)
        this.schedule(Math.min(this.options.retryMaxMs ?? 60_000, backoff))
      } else {
        this.schedulePoll()
        if (this.state.pendingCount && this.state.status !== 'error') this.schedule(this.debounce)
      }
    })
    this.inFlight = run
    return run
  }

  private async performSync(signal: AbortSignal, repair: boolean) {
    const active = () => this.check(signal)
    try {
      active()
      this.publish({ status: 'syncing', lastError: null })
      const client = this.client()
      const vaultId = this.cloudVaultId
      // total_changes covers this connection. data_version covers other writers.
      // Idle polling should not hash every document or lock vault.db.
      const startStamp = this.changes()
      const { mutations, assets } = this.cleanStamp === startStamp
        ? { mutations: [], assets: [] } : new EntityCollector(this.vault, this.meta, vaultId).collect()
      this.publish({ pendingCount: mutations.length + assets.length })
      await uploadAssets(this.vault, this.meta, client, assets, active)
      active()
      let cursor = this.meta.checkpoint.cursor
      for (let offset = 0; offset < mutations.length; offset += 500) {
        const batch = mutations.slice(offset, offset + 500)
        const result = await client.push({ vaultId, clientCursor: cursor, mutations: batch })
        active()
        this.recordPush(batch, result)
      }
      // Fetch all pages before sorting: a parent edited later than its child
      // can be on the last page of an initial pull.
      const changes: SyncRemoteChange[] = []
      for (;;) {
        const page = await client.pull({ vaultId, since: cursor, limit: 500 })
        active()
        changes.push(...page.changes)
        cursor = page.cursor
        if (!page.hasMore) break
      }
      const repaired = await downloadAssets(this.vault, this.meta, client, changes, active, repair)
      active()
      const profile = await client.me()
      active()
      this.updateProfile(profile.user, profile.device)
      const now = this.now()
      const editedDuringTransfer = startStamp !== this.changes()
      const summary = new EntityApplier(this.vault, this.meta, vaultId).apply(changes, { cursor, now })
      const appliedStamp = this.changes()
      this.lastChange = appliedStamp
      for (const id of summary.changedDocIds) repaired.delete(id)
      this.pulled({ changedDocIds: [...summary.changedDocIds, ...repaired],
        changedEntities: summary.changedEntities + repaired.size })
      active()
      let pendingCount = 0
      if (editedDuringTransfer || appliedStamp !== this.changes()) {
        const pending = new EntityCollector(this.vault, this.meta, vaultId).collect()
        pendingCount = pending.mutations.length + pending.assets.length
      }
      this.needsAssetCheck = false
      this.cleanStamp = pendingCount ? undefined : appliedStamp
      const conflictCount = this.meta.conflictCount
      this.retries = 0
      return this.publish({
        status: conflictCount ? 'conflict' : 'idle', lastSyncedAt: now, pendingCount, conflictCount, lastError: null
      })
    } catch (error) {
      if (signal.aborted || this.disposed) return this.getState()
      if (expired(error)) return this.forgetSession('登录已失效，请重新登录 HJM·Cloud')
      const offline = error instanceof OfflineError
      const message = offline || error instanceof CloudError ? error.message : '同步未完成，请检查云端数据与本机存储后重试'
      return this.publish({ status: offline ? 'offline' : 'error', lastError: message, conflictCount: this.meta.conflictCount })
    }
  }
}

export type SyncHandlers = {
  [K in keyof SyncIpcContract]: (...args: Parameters<SyncIpcContract[K]>) => Promise<ReturnType<SyncIpcContract[K]>>
}

function checked<A extends unknown[], R>(schema: ZodType<A>, fn: (...args: A) => R) {
  return async (...values: A): Promise<Awaited<R>> => {
    const result = schema.safeParse(values)
    if (!result.success) throw new Error(result.error.issues[0]?.message ?? '同步参数无效')
    return await fn(...result.data)
  }
}

export function createSyncHandlers(source: SyncEngine | (() => SyncEngine)): SyncHandlers {
  const engine = typeof source === 'function' ? source : () => source
  const v = syncArgValidators
  return {
    'sync:getState': checked(v['sync:getState'], () => engine().getState()),
    'sync:setServerUrl': checked(v['sync:setServerUrl'], url => engine().setServerUrl(url)),
    'sync:register': checked(v['sync:register'], input => engine().register(input)),
    'sync:login': checked(v['sync:login'], input => engine().login(input)),
    'sync:logout': checked(v['sync:logout'], () => engine().logout()),
    'sync:syncNow': checked(v['sync:syncNow'], () => engine().syncNow()),
    'sync:listDevices': checked(v['sync:listDevices'], () => engine().listDevices()),
    'sync:revokeDevice': checked(v['sync:revokeDevice'], id => engine().revokeDevice(id)),
    'sync:listConflicts': checked(v['sync:listConflicts'], () => engine().listConflicts()),
    'sync:resolveConflict': checked(v['sync:resolveConflict'], (id, strategy) => engine().resolveConflict(id, strategy))
  }
}
