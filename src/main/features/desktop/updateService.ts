import { existsSync } from 'node:fs'
import { join } from 'node:path'
import electronUpdater from 'electron-updater'
import {
  DEFAULT_CLOUD_UPDATE_FEED_URL, DEFAULT_GITHUB_RELEASE_REPO, semverTagSchema, updatePolicySchema,
  type UpdateSourceMode
} from '../../../shared/contracts/community'
import type { UpdateState } from '../../../shared/contracts/desktop'

export interface UpdateReleaseNoteEntry {
  version?: string
  note?: string | null
}

export interface UpdateInfoLike {
  version: string
  releaseName?: string | null
  releaseNotes?: string | UpdateReleaseNoteEntry[] | null
  releaseDate?: string | null
}

export interface UpdateProgressLike {
  percent: number
  transferred: number
  total: number
  bytesPerSecond: number
}

export interface UpdateDriver {
  autoDownload: boolean
  autoInstallOnAppQuit: boolean
  requestHeaders?: Record<string, string>
  setFeedURL?(options: { provider: 'generic'; url: string } | { provider: 'github'; owner: string; repo: string }): void
  checkForUpdates(): Promise<unknown>
  downloadUpdate(): Promise<unknown>
  quitAndInstall(isSilent?: boolean, isForceRunAfter?: boolean): void
  on(event: 'checking-for-update', listener: () => void): void
  on(event: 'update-available', listener: (info: UpdateInfoLike) => void): void
  on(event: 'update-not-available', listener: (info: UpdateInfoLike) => void): void
  on(event: 'download-progress', listener: (progress: UpdateProgressLike) => void): void
  on(event: 'update-downloaded', listener: (info: UpdateInfoLike) => void): void
  on(event: 'error', listener: (error: Error) => void): void
  removeAllListeners?(event?: string): void
}

export interface UpdateServiceOptions {
  currentVersion: string
  isPackaged: boolean
  feedConfigured: boolean
  releaseUrl?: string
  getAutoCheckEnabled?: () => boolean
  getUpdateSource?: () => UpdateSourceMode
  getCloudFeedUrl?: () => string
  fetchImpl?: typeof fetch
  driver?: UpdateDriver
  onStateChange?: (state: UpdateState) => void
  onBeforeInstall?: () => void
  startupDelayMs?: number
  periodicIntervalMs?: number
}

export const DEFAULT_RELEASE_URL = 'https://github.com/' + DEFAULT_GITHUB_RELEASE_REPO + '/releases'
export const DEFAULT_PERIODIC_CHECK_MS = 4 * 60 * 60 * 1000
const emptyPolicy = { minRequiredVersion: undefined, mandatory: false, customNotes: undefined }

function versionParts(value: string) {
  const tag = semverTagSchema.safeParse(value)
  if (!tag.success) return
  const [version, suffix] = tag.data.replace(/^v/, '').split(/-(.*)/)
  const pre = suffix?.split('.').map(id => /^\d+$/.test(id) ? BigInt(id) : id) ?? []
  if (pre.includes('')) return
  return { core: version!.split('.').map(BigInt), pre }
}

/** An unrecognised version must never trigger a mandatory upgrade. */
export function compareSemver(a: string, b: string): number {
  const left = versionParts(a)
  const right = versionParts(b)
  if (!left || !right) return 0
  for (let i = 0; i < 3; i++) {
    const x = left.core[i]!
    const y = right.core[i]!
    if (x !== y) return x < y ? -1 : 1
  }
  if (!left.pre.length || !right.pre.length) return Math.sign(right.pre.length - left.pre.length)
  for (let i = 0; i < Math.min(left.pre.length, right.pre.length); i++) {
    const x = left.pre[i]!
    const y = right.pre[i]!
    if (typeof x !== typeof y) return typeof x === 'bigint' ? -1 : 1
    if (x !== y) return x < y ? -1 : 1
  }
  return Math.sign(left.pre.length - right.pre.length)
}

export function normalizeReleaseNotes(raw: UpdateInfoLike['releaseNotes']): string | undefined {
  if (!raw) return undefined
  const text = typeof raw === 'string'
    ? raw
    : raw.map(item => {
      const head = item.version ? `v${item.version}` : ''
      const body = item.note ? item.note : ''
      return [head, body].filter(Boolean).join('\n')
    }).join('\n\n')
  const cleaned = text
    .replace(/\r\n?/g, '\n')
    .replace(/<\s*br\s*\/?>/gi, '\n')
    .replace(/<\/\s*(?:p|div|li|h[1-6]|tr)\s*>/gi, '\n')
    .replace(/<\s*li[^>]*>/gi, '• ')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/\0/g, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
    .slice(0, 32_000)
  return cleaned || undefined
}

export function friendlyUpdateError(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error ?? '')
  if (/ERR_INTERNET_DISCONNECTED|ENOTFOUND|EAI_AGAIN|ECONNREFUSED|ETIMEDOUT|network|fetch failed/i.test(message)) {
    return '无法连接更新服务器（GitHub Releases），请检查网络或代理设置后重试。'
  }
  if (/404|No published versions|Cannot find latest-mac\.yml/i.test(message)) {
    return '暂未检测到已发布的更新清单，请稍后再试。'
  }
  if (/403|rate limit/i.test(message)) {
    return '访问更新服务过于频繁，请稍后再试。'
  }
  if (/code signature|signature|not pass validation|sha512|checksum/i.test(message)) {
    return '更新包签名或完整性校验未通过，为保护安全已中止更新。'
  }
  if (/Read-only file system|EACCES|EPERM|App Translocation/i.test(message)) {
    return '请先将 HJM·NOTE 拖入「应用程序」文件夹后再运行更新。'
  }
  return '检查或下载更新失败，请稍后重试。'
}

function cleanSingleLine(value: string | null | undefined, max: number): string | undefined {
  if (!value) return undefined
  const trimmed = value.replace(/[\p{Cc}\0]+/gu, ' ').trim().slice(0, max)
  return trimmed || undefined
}

export class UpdateService {
  private readonly driver?: UpdateDriver
  private readonly options: UpdateServiceOptions
  private state: UpdateState
  private cloudFeedUrl?: string
  private activeCheck?: { controller: AbortController; done: Promise<void> }
  private silentCheck = false
  private disposed = false
  private startupTimer?: ReturnType<typeof setTimeout>
  private periodicTimer?: ReturnType<typeof setInterval>
  private lastProgressEmit = 0

  constructor(options: UpdateServiceOptions) {
    this.options = options
    this.driver = options.driver
    const available = options.isPackaged && options.feedConfigured && !!options.driver
    this.state = {
      status: available ? 'idle' : 'unavailable',
      currentVersion: cleanSingleLine(options.currentVersion, 64) ?? '1.0.0',
      autoCheckEnabled: options.getAutoCheckEnabled?.() ?? true,
      feedConfigured: available,
      releaseUrl: cleanSingleLine(options.releaseUrl ?? DEFAULT_RELEASE_URL, 500)
    }
    this.applyFeedSource()
    if (this.driver && available) {
      this.driver.autoDownload = false
      this.driver.autoInstallOnAppQuit = true
      this.bindDriver(this.driver)
    }
  }

  private applyFeedSource() {
    const updateSource = this.options.getUpdateSource?.() ?? 'cloud'
    const url = updateSource === 'cloud'
      ? this.options.getCloudFeedUrl?.().trim().replace(/\/+$/, '') || DEFAULT_CLOUD_UPDATE_FEED_URL
      : undefined
    const changed = this.state.updateSource !== updateSource || this.cloudFeedUrl !== url
    if (changed) {
      this.activeCheck?.controller.abort()
      this.cloudFeedUrl = url
      // electron-updater caches the provider with the last manifest. Discard old
      // offers on a switch, but keep an in-progress or completed download usable.
      const { status, currentVersion, autoCheckEnabled, feedConfigured, releaseUrl } = this.state
      if (status !== 'downloading' && status !== 'downloaded') {
        this.state = {
          status: feedConfigured ? 'idle' : 'unavailable', currentVersion, autoCheckEnabled, feedConfigured, releaseUrl
        }
      }
      this.state = { ...this.state, updateSource, ...emptyPolicy }
    }
    if (this.driver && this.state.feedConfigured) {
      Reflect.set(this.driver, 'requestHeaders', {
        ...this.driver.requestHeaders, 'X-HJM-App-Version': this.state.currentVersion
      })
      if (url) this.driver.setFeedURL?.({ provider: 'generic', url })
      else {
        const [owner, repo] = DEFAULT_GITHUB_RELEASE_REPO.split('/')
        this.driver.setFeedURL?.({ provider: 'github', owner: owner!, repo: repo! })
      }
    }
    return changed
  }

  private async fetchPolicy(check: AbortSignal) {
    // Older drivers with a fixed, unknown feed must not contact a different server.
    if (!this.cloudFeedUrl || check.aborted) return
    if (!this.driver?.setFeedURL && !this.options.fetchImpl && !this.options.getCloudFeedUrl) return
    const signal = AbortSignal.any([check, AbortSignal.timeout(5_000)])
    try {
      const request = (this.options.fetchImpl ?? fetch)(this.cloudFeedUrl + '/policy', {
        method: 'GET', headers: { 'X-HJM-App-Version': this.state.currentVersion },
        signal, redirect: 'error', credentials: 'omit'
      }).then(async response => {
        if (!response.ok || signal.aborted) {
          await response.body?.cancel()
          return
        }
        return updatePolicySchema.safeParse(await response.json()).data
      })
      // A custom transport or response stream may not honour the abort signal.
      const cancelled = new Promise<undefined>(resolve => {
        if (signal.aborted) resolve(undefined)
        else signal.addEventListener('abort', () => resolve(undefined), { once: true })
      })
      return await Promise.race([request, cancelled])
    } catch {
      // Policy is supplemental. The signed manifest remains authoritative.
      return undefined
    }
  }

  private bindDriver(driver: UpdateDriver) {
    driver.on('checking-for-update', () => {
      if (this.activeCheck?.controller.signal.aborted) return
      this.setState({
        status: 'checking',
        errorMessage: undefined
      })
    })
    driver.on('update-available', info => {
      if (this.activeCheck?.controller.signal.aborted) return
      this.silentCheck = false
      this.setState({
        status: 'available',
        availableVersion: cleanSingleLine(info.version, 64),
        releaseName: cleanSingleLine(info.releaseName, 200),
        releaseNotes: normalizeReleaseNotes(info.releaseNotes),
        releaseDate: cleanSingleLine(info.releaseDate, 64),
        downloadPercent: undefined,
        transferredBytes: undefined,
        totalBytes: undefined,
        bytesPerSecond: undefined,
        checkedAt: Date.now(),
        errorMessage: undefined
      })
    })
    driver.on('update-not-available', () => {
      if (this.activeCheck?.controller.signal.aborted) return
      this.silentCheck = false
      this.setState({
        status: 'up_to_date',
        availableVersion: undefined,
        releaseName: undefined,
        releaseNotes: undefined,
        releaseDate: undefined,
        downloadPercent: undefined,
        transferredBytes: undefined,
        totalBytes: undefined,
        bytesPerSecond: undefined,
        checkedAt: Date.now(),
        errorMessage: undefined
      })
    })
    driver.on('download-progress', progress => {
      const now = Date.now()
      const percent = Math.max(0, Math.min(100, Number.isFinite(progress.percent) ? Math.round(progress.percent * 10) / 10 : 0))
      if (percent < 100 && now - this.lastProgressEmit < 120) return
      this.lastProgressEmit = now
      this.setState({
        status: 'downloading',
        downloadPercent: percent,
        transferredBytes: Math.max(0, Math.trunc(progress.transferred || 0)),
        totalBytes: Math.max(0, Math.trunc(progress.total || 0)),
        bytesPerSecond: Math.max(0, Math.trunc(progress.bytesPerSecond || 0)),
        errorMessage: undefined
      })
    })
    driver.on('update-downloaded', info => {
      this.setState({
        status: 'downloaded',
        availableVersion: cleanSingleLine(info.version, 64) ?? this.state.availableVersion,
        releaseName: cleanSingleLine(info.releaseName, 200) ?? this.state.releaseName,
        releaseNotes: normalizeReleaseNotes(info.releaseNotes) ?? this.state.releaseNotes,
        releaseDate: cleanSingleLine(info.releaseDate, 64) ?? this.state.releaseDate,
        downloadPercent: 100,
        errorMessage: undefined
      })
    })
    driver.on('error', error => {
      if (this.activeCheck?.controller.signal.aborted) return
      this.activeCheck?.controller.abort()
      if (this.silentCheck) {
        this.silentCheck = false
        this.setState({ status: 'idle', errorMessage: undefined })
        return
      }
      this.setState({
        status: 'error',
        errorMessage: friendlyUpdateError(error),
        checkedAt: Date.now()
      })
    })
  }

  private setState(patch: Partial<UpdateState>) {
    if (this.disposed) return
    this.state = {
      ...this.state,
      ...patch,
      autoCheckEnabled: this.options.getAutoCheckEnabled?.() ?? this.state.autoCheckEnabled
    }
    this.options.onStateChange?.(this.getState())
  }

  getState(): UpdateState {
    const autoCheckEnabled = this.options.getAutoCheckEnabled?.() ?? this.state.autoCheckEnabled
    const state = { ...this.state, autoCheckEnabled }
    if (!state.feedConfigured) state.updateSource = this.options.getUpdateSource?.() ?? 'cloud'
    if (state.availableVersion && state.customNotes) state.releaseNotes = state.customNotes
    return state
  }

  syncPreferences() {
    if (this.disposed) return
    const sourceChanged = this.applyFeedSource()
    const autoCheckEnabled = this.options.getAutoCheckEnabled?.() ?? this.state.autoCheckEnabled
    if (sourceChanged || autoCheckEnabled !== this.state.autoCheckEnabled) {
      this.state = { ...this.state, autoCheckEnabled }
      this.options.onStateChange?.(this.getState())
    }
  }

  scheduleStartupCheck() {
    if (this.disposed || !this.state.feedConfigured) return
    if (!this.startupTimer) {
      const delay = this.options.startupDelayMs ?? 8000
      this.startupTimer = setTimeout(() => {
        this.startupTimer = undefined
        if (this.disposed || !(this.options.getAutoCheckEnabled?.() ?? true)) return
        void this.checkForUpdates({ silent: true })
      }, delay)
      this.startupTimer.unref?.()
    }
    const interval = this.options.periodicIntervalMs ?? DEFAULT_PERIODIC_CHECK_MS
    if (!this.periodicTimer && interval > 0) {
      this.periodicTimer = setInterval(() => {
        if (this.disposed || !(this.options.getAutoCheckEnabled?.() ?? true)) return
        if (this.state.status !== 'idle' && this.state.status !== 'up_to_date') return
        void this.checkForUpdates({ silent: true })
      }, interval)
      this.periodicTimer.unref?.()
    }
  }

  async checkForUpdates(opts: { silent?: boolean } = {}): Promise<UpdateState> {
    if (this.disposed || !this.driver || !this.state.feedConfigured) return this.getState()
    this.syncPreferences()
    if (this.activeCheck) {
      if (!this.activeCheck.controller.signal.aborted) return this.getState()
      // The native updater coalesces concurrent checks, even across different feeds.
      await this.activeCheck.done
      return this.checkForUpdates(opts)
    }
    if (this.state.status === 'checking' || this.state.status === 'downloading') return this.getState()
    const controller = new AbortController()
    const { promise, resolve } = Promise.withResolvers<void>()
    this.activeCheck = { controller, done: promise }
    this.silentCheck = !!opts.silent
    try {
      if (!this.silentCheck) this.setState({ status: 'checking', errorMessage: undefined, ...emptyPolicy })
      else if (this.state.customNotes || this.state.minRequiredVersion) this.setState(emptyPolicy)
      const pendingPolicy = this.fetchPolicy(controller.signal)
      await this.driver.checkForUpdates()
      const policy = await pendingPolicy
      if (policy && !controller.signal.aborted) {
        const minRequiredVersion = policy.minRequiredVersion ?? undefined
        this.setState({
          minRequiredVersion,
          mandatory: !!minRequiredVersion && compareSemver(this.state.currentVersion, minRequiredVersion) < 0,
          customNotes: policy.customNotes?.trim() || undefined
        })
      }
    } catch (error) {
      if (controller.signal.aborted) return this.getState()
      if (opts.silent) {
        this.silentCheck = false
        this.setState({ status: 'idle', errorMessage: undefined })
      } else {
        this.setState({
          status: 'error',
          errorMessage: friendlyUpdateError(error),
          checkedAt: Date.now()
        })
      }
    } finally {
      controller.abort()
      this.activeCheck = undefined
      this.silentCheck = false
      resolve()
    }
    return this.getState()
  }

  async downloadUpdate(): Promise<UpdateState> {
    if (this.disposed || !this.driver || !this.state.feedConfigured) return this.getState()
    if (this.state.status !== 'available' && !(this.state.status === 'error' && this.state.availableVersion)) {
      return this.getState()
    }
    this.lastProgressEmit = 0
    this.setState({
      status: 'downloading',
      downloadPercent: 0,
      transferredBytes: 0,
      errorMessage: undefined
    })
    try {
      await this.driver.downloadUpdate()
    } catch (error) {
      this.setState({
        status: 'error',
        errorMessage: friendlyUpdateError(error)
      })
    }
    return this.getState()
  }

  installUpdate(): { ok: true } {
    if (this.disposed || !this.driver || this.state.status !== 'downloaded') {
      throw new Error('当前没有已就绪的更新包')
    }
    this.options.onBeforeInstall?.()
    // Defer slightly so the IPC reply reaches the renderer cleanly before quitAndInstall triggers shutdown.
    setTimeout(() => {
      this.driver?.quitAndInstall(false, true)
    }, 60)
    return { ok: true }
  }

  dispose() {
    if (this.disposed) return
    this.disposed = true
    this.activeCheck?.controller.abort()
    if (this.startupTimer) {
      clearTimeout(this.startupTimer)
      this.startupTimer = undefined
    }
    if (this.periodicTimer) {
      clearInterval(this.periodicTimer)
      this.periodicTimer = undefined
    }
    this.driver?.removeAllListeners?.()
  }
}

export function hasPackagedUpdateConfig(resourcesPath: string | undefined): boolean {
  return !!resourcesPath && existsSync(join(resourcesPath, 'app-update.yml'))
}

export function createElectronUpdateDriver(): UpdateDriver {
  // Access the lazy getter only inside a packaged Electron runtime.
  return electronUpdater.autoUpdater as unknown as UpdateDriver
}
