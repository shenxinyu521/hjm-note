import { existsSync } from 'node:fs'
import { join } from 'node:path'
import electronUpdater from 'electron-updater'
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
  driver?: UpdateDriver
  onStateChange?: (state: UpdateState) => void
  onBeforeInstall?: () => void
  startupDelayMs?: number
  periodicIntervalMs?: number
}

export const DEFAULT_RELEASE_URL = 'https://github.com/shenxinyu521/hjm-note/releases'
export const DEFAULT_PERIODIC_CHECK_MS = 4 * 60 * 60 * 1000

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
    if (this.driver && available) {
      this.driver.autoDownload = false
      this.driver.autoInstallOnAppQuit = true
      this.bindDriver(this.driver)
    }
  }

  private bindDriver(driver: UpdateDriver) {
    driver.on('checking-for-update', () => {
      this.setState({
        status: 'checking',
        errorMessage: undefined
      })
    })
    driver.on('update-available', info => {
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
    return { ...this.state, autoCheckEnabled }
  }

  syncPreferences() {
    if (this.disposed) return
    const autoCheckEnabled = this.options.getAutoCheckEnabled?.() ?? this.state.autoCheckEnabled
    if (autoCheckEnabled !== this.state.autoCheckEnabled) {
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
    if (this.state.status === 'checking' || this.state.status === 'downloading') return this.getState()
    this.silentCheck = !!opts.silent
    if (!this.silentCheck) {
      this.setState({ status: 'checking', errorMessage: undefined })
    }
    try {
      await this.driver.checkForUpdates()
    } catch (error) {
      if (this.silentCheck) {
        this.silentCheck = false
        this.setState({ status: 'idle', errorMessage: undefined })
      } else {
        this.setState({
          status: 'error',
          errorMessage: friendlyUpdateError(error),
          checkedAt: Date.now()
        })
      }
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
