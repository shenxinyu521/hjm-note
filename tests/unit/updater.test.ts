import { EventEmitter } from 'node:events'
import { readFileSync } from 'node:fs'
import { changelogEntries } from '../../src/shared/changelog'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  friendlyUpdateError, normalizeReleaseNotes, UpdateService,
  type UpdateDriver, type UpdateInfoLike, type UpdateProgressLike
} from '../../src/main/features/desktop'
import { updateStateSchema, type UpdateState } from '../../src/shared/contracts/desktop'

class FakeDriver extends EventEmitter implements UpdateDriver {
  autoDownload = true
  autoInstallOnAppQuit = false
  checkForUpdates = vi.fn(async () => undefined)
  downloadUpdate = vi.fn(async () => undefined)
  quitAndInstall = vi.fn()
}

afterEach(() => {
  vi.useRealTimers()
})

it('ships the same current release in package metadata, the in-app dialog and the Markdown changelog', () => {
  const { version, date } = changelogEntries[0]!
  const metadata = readFileSync(new URL('../../package.json', import.meta.url), 'utf8')
  expect(JSON.parse(metadata)).toMatchObject({ version })
  const markdown = readFileSync(new URL('../../CHANGELOG.md', import.meta.url), 'utf8')
  expect(markdown.match(/^## .+$/m)?.[0]).toBe('## [v' + version + '] - ' + date)
})

describe('UpdateService', () => {
  it('stays unavailable in unpackaged or unconfigured builds', async () => {
    const driver = new FakeDriver()
    const service = new UpdateService({
      currentVersion: '1.0.0',
      isPackaged: false,
      feedConfigured: false,
      driver
    })
    expect(updateStateSchema.parse(service.getState())).toMatchObject({
      status: 'unavailable',
      currentVersion: '1.0.0',
      feedConfigured: false
    })
    expect((await service.checkForUpdates()).status).toBe('unavailable')
    expect(driver.checkForUpdates).not.toHaveBeenCalled()
    expect(() => service.installUpdate()).toThrow('当前没有已就绪的更新包')
    service.dispose()
  })

  it('walks the full check -> available -> download -> downloaded -> install lifecycle cleanly', async () => {
    vi.useFakeTimers()
    const driver = new FakeDriver()
    const emitted: UpdateState[] = []
    const beforeInstall = vi.fn()
    const service = new UpdateService({
      currentVersion: '1.0.0',
      isPackaged: true,
      feedConfigured: true,
      driver,
      onStateChange: next => emitted.push(updateStateSchema.parse(next)),
      onBeforeInstall: beforeInstall
    })
    expect(driver.autoDownload).toBe(false)
    expect(driver.autoInstallOnAppQuit).toBe(true)

    driver.checkForUpdates.mockImplementationOnce(async () => {
      driver.emit('checking-for-update')
      driver.emit('update-available', {
        version: '1.1.0',
        releaseName: 'HJM·NOTE 1.1.0',
        releaseNotes: '<ul><li>新增自动更新</li><li>优化白板渲染 &amp; 搜索</li></ul>',
        releaseDate: '2026-12-30T08:00:00.000Z'
      } satisfies UpdateInfoLike)
    })

    const available = await service.checkForUpdates()
    expect(available).toMatchObject({
      status: 'available',
      currentVersion: '1.0.0',
      availableVersion: '1.1.0',
      releaseName: 'HJM·NOTE 1.1.0',
      releaseNotes: '• 新增自动更新\n• 优化白板渲染 & 搜索'
    })

    driver.downloadUpdate.mockImplementationOnce(async () => {
      driver.emit('download-progress', {
        percent: 42.36, transferred: 42_000_000, total: 100_000_000, bytesPerSecond: 5_000_000
      } satisfies UpdateProgressLike)
      driver.emit('update-downloaded', { version: '1.1.0' } satisfies UpdateInfoLike)
    })

    const downloaded = await service.downloadUpdate()
    expect(downloaded).toMatchObject({
      status: 'downloaded',
      availableVersion: '1.1.0',
      downloadPercent: 100
    })
    expect(emitted.some(item => item.status === 'downloading' && item.downloadPercent === 42.4)).toBe(true)

    expect(service.installUpdate()).toEqual({ ok: true })
    expect(beforeInstall).toHaveBeenCalledOnce()
    expect(driver.quitAndInstall).not.toHaveBeenCalled()
    vi.advanceTimersByTime(100)
    expect(driver.quitAndInstall).toHaveBeenCalledWith(false, true)
    service.dispose()
  })

  it('keeps silent startup checks quiet when offline, while surfacing friendly errors on manual checks', async () => {
    vi.useFakeTimers()
    const driver = new FakeDriver()
    let autoCheck = true
    const service = new UpdateService({
      currentVersion: '1.0.0',
      isPackaged: true,
      feedConfigured: true,
      driver,
      startupDelayMs: 500,
      getAutoCheckEnabled: () => autoCheck
    })

    driver.checkForUpdates.mockRejectedValueOnce(new Error('net::ERR_INTERNET_DISCONNECTED'))
    service.scheduleStartupCheck()
    await vi.advanceTimersByTimeAsync(500)
    expect(driver.checkForUpdates).toHaveBeenCalledTimes(1)
    expect(service.getState().status).toBe('idle')
    expect(service.getState().errorMessage).toBeUndefined()

    driver.checkForUpdates.mockRejectedValueOnce(new Error('net::ERR_INTERNET_DISCONNECTED'))
    const failed = await service.checkForUpdates()
    expect(failed.status).toBe('error')
    expect(failed.errorMessage).toContain('GitHub Releases')

    autoCheck = false
    service.syncPreferences()
    expect(service.getState().autoCheckEnabled).toBe(false)
    service.dispose()
  })

  it('runs periodic silent background checks on schedule and respects autoCheckUpdates toggle', async () => {
    vi.useFakeTimers()
    const driver = new FakeDriver()
    let autoCheck = true
    const service = new UpdateService({
      currentVersion: '1.0.1',
      isPackaged: true,
      feedConfigured: true,
      driver,
      startupDelayMs: 500,
      periodicIntervalMs: 10_000,
      getAutoCheckEnabled: () => autoCheck
    })

    driver.checkForUpdates.mockImplementation(async () => {
      driver.emit('update-not-available', { version: '1.0.1' } satisfies UpdateInfoLike)
    })

    service.scheduleStartupCheck()
    await vi.advanceTimersByTimeAsync(500)
    expect(driver.checkForUpdates).toHaveBeenCalledTimes(1)

    await vi.advanceTimersByTimeAsync(10_000)
    expect(driver.checkForUpdates).toHaveBeenCalledTimes(2)

    autoCheck = false
    await vi.advanceTimersByTimeAsync(20_000)
    expect(driver.checkForUpdates).toHaveBeenCalledTimes(2)

    service.dispose()
  })

  it('sanitizes release notes and maps common update failures to calm Chinese messages', () => {
    expect(normalizeReleaseNotes([
      { version: '1.1.0', note: '<p>修复 <b>若干</b> 问题<br/>支持一键重启</p>' }
    ])).toBe('v1.1.0\n修复 若干 问题\n支持一键重启')
    expect(friendlyUpdateError(new Error('Code signature at URL did not pass validation'))).toContain('签名或完整性校验')
    expect(friendlyUpdateError(new Error('Cannot find latest-mac.yml: 404'))).toContain('更新清单')
    expect(friendlyUpdateError(new Error('App Translocation read-only'))).toContain('应用程序')
  })
})
