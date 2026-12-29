import { useState } from 'react'
import { AnimatePresence, motion, useReducedMotion } from 'motion/react'
import {
  ArrowUpCircle, CheckCircle2, CircleAlert, Download, LoaderCircle, RefreshCw, RotateCcw, ShieldCheck
} from 'lucide-react'
import { changelogEntries } from '../../../shared/changelog'
import type { UpdateState } from '../../../shared/contracts/desktop'
import { UpdatePolicyBanner, UpdateSourceSetting } from '../community'
import { errorText } from './client'
import { Toggle, useSnappy } from './controls'
import type { DesktopState } from './useDesktopState'
import './maintenance.css'

function formatBytes(value: number): string {
  if (value < 1024) return value + ' B'
  const power = Math.min(4, Math.floor(Math.log(value) / Math.log(1024)))
  const amount = value / 1024 ** power
  return amount.toLocaleString('zh-CN', { maximumFractionDigits: 1 }) + ' ' + ['B', 'KB', 'MB', 'GB', 'TB'][power]
}

function formatDate(raw?: string): string | undefined {
  if (!raw) return undefined
  const time = Date.parse(raw)
  if (!Number.isFinite(time)) return undefined
  return new Date(time).toLocaleDateString('zh-CN', { year: 'numeric', month: '2-digit', day: '2-digit' })
}

function statusBadge(update: UpdateState) {
  switch (update.status) {
    case 'checking':
      return { tone: 'neutral', icon: <LoaderCircle size={13} className="ds-spin" />, label: '检查中' }
    case 'up_to_date':
      return { tone: 'enabled', icon: <CheckCircle2 size={13} />, label: '已是最新' }
    case 'available':
      return { tone: 'accent', icon: <ArrowUpCircle size={13} />, label: '发现新版本' }
    case 'downloading':
      return { tone: 'accent', icon: <LoaderCircle size={13} className="ds-spin" />, label: '下载中' }
    case 'downloaded':
      return { tone: 'enabled', icon: <ShieldCheck size={13} />, label: '准备就绪' }
    case 'error':
      return { tone: 'error', icon: <CircleAlert size={13} />, label: '检查失败' }
    case 'unavailable':
      return { tone: 'neutral', icon: <ShieldCheck size={13} />, label: '本地开发态' }
    default:
      return { tone: 'neutral', icon: <ShieldCheck size={13} />, label: '自动更新就绪' }
  }
}

export interface UpdatePanelProps {
  state: DesktopState
  updateState?: UpdateState
  onCheck: () => Promise<void>
  onDownload: () => Promise<void>
  onInstall: () => Promise<void>
  onOpenChangelog?: () => void
}

export function UpdatePanel({ state, updateState, onCheck, onDownload, onInstall, onOpenChangelog }: UpdatePanelProps) {
  const [installing, setInstalling] = useState(false)
  const [actionError, setActionError] = useState('')
  const transition = useSnappy()
  const reduced = useReducedMotion()

  const update: UpdateState = updateState ?? {
    status: 'unavailable',
    currentVersion: '1.0.0',
    autoCheckEnabled: state.preferences.autoCheckUpdates,
    feedConfigured: false
  }
  const badge = statusBadge(update)
  const checking = update.status === 'checking'
  const downloading = update.status === 'downloading'
  const busy = checking || downloading || installing
  const percent = Math.max(0, Math.min(100, update.downloadPercent ?? 0))
  const releaseDate = formatDate(update.releaseDate)

  async function runAction(action: () => Promise<void>, markInstalling = false) {
    if (busy) return
    setActionError('')
    if (markInstalling) setInstalling(true)
    try {
      await action()
    } catch (reason) {
      setActionError(errorText(reason))
      if (markInstalling) setInstalling(false)
    }
  }

  const updateSource = state.preferences.updateSource ?? 'cloud'
  const sourceLabel = updateSource === 'github' ? 'GitHub Releases（备用）' : '官方加速通道'

  return <>
    <div className="ds-card-heading">
      <h3>版本与更新</h3>
      <button type="button" className="ds-button ds-bordered"
        aria-disabled={busy || !update.feedConfigured}
        onClick={() => void runAction(onCheck)}>
        <RefreshCw size={14} className={checking ? 'ds-spin' : undefined} />
        {checking ? '正在检查…' : '检查更新'}
      </button>
    </div>

    <div className="ds-group ds-update">
      <div className="ds-row">
        <span className="ds-extension-icon" data-highlight={update.status === 'available' || update.status === 'downloaded' || undefined}>
          <ArrowUpCircle size={17} />
        </span>
        <div className="ds-grow">
          <strong>HJM·NOTE v{update.currentVersion}</strong>
          <p>
            macOS Universal · {sourceLabel}
            {update.checkedAt ? ' · 上次检查 ' + new Date(update.checkedAt).toLocaleString('zh-CN', { hour12: false }) : ''}
          </p>
        </div>
        <span className="ds-badge" data-status={badge.tone}>
          {badge.icon}{badge.label}
        </span>
      </div>

      {(update.mandatory || Boolean(update.customNotes?.trim())) && (
        <div className="ds-row">
          <div className="ds-grow">
            <UpdatePolicyBanner update={update} />
          </div>
        </div>
      )}

      <AnimatePresence initial={false}>
        {(update.status === 'available' || update.status === 'downloading' || update.status === 'downloaded') && (
          <motion.div key="release" className="ds-update-release"
            initial={reduced ? false : { opacity: 0, y: 4 }}
            animate={{ opacity: 1, y: 0 }}
            exit={reduced ? { opacity: 0 } : { opacity: 0, y: -2 }}
            transition={transition}>
            <div className="ds-row">
              <div className="ds-grow">
                <strong>
                  {update.status === 'downloaded'
                    ? `新版本 v${update.availableVersion ?? ''} 已下载完成`
                    : `发现新版本 v${update.availableVersion ?? ''}`}
                </strong>
                <p>
                  {update.releaseName && update.releaseName !== update.availableVersion ? update.releaseName : 'Apple 正式签名与公证安装包'}
                  {releaseDate ? ` · 发布于 ${releaseDate}` : ''}
                </p>
              </div>
              {update.status === 'available' && (
                <button type="button" className="ds-button ds-primary" onClick={() => void runAction(onDownload)}>
                  <Download size={14} />下载更新
                </button>
              )}
              {update.status === 'downloaded' && (
                <button type="button" className="ds-button ds-primary" aria-disabled={installing}
                  onClick={() => void runAction(onInstall, true)}>
                  <RotateCcw size={14} />{installing ? '正在保存并重启…' : '保存并立即重启更新'}
                </button>
              )}
            </div>

            {downloading && (
              <div className="ds-update-progress">
                <div className="ds-progress ds-progress-determinate" role="progressbar"
                  aria-label="正在下载更新" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(percent)}>
                  <motion.span initial={false} animate={{ width: `${Math.max(4, percent)}%` }} transition={transition} />
                </div>
                <div className="ds-update-meta">
                  <span>
                    {update.totalBytes
                      ? `${formatBytes(update.transferredBytes ?? 0)} / ${formatBytes(update.totalBytes)}`
                      : '正在连接下载…'}
                  </span>
                  <span>
                    {percent.toFixed(1)}%
                    {update.bytesPerSecond ? ` · ${formatBytes(update.bytesPerSecond)}/s` : ''}
                  </span>
                </div>
              </div>
            )}

            {update.releaseNotes && (
              <div className="ds-release-notes" aria-label="更新说明">{update.releaseNotes}</div>
            )}
          </motion.div>
        )}
      </AnimatePresence>

      {update.status === 'unavailable' && (
        <div className="ds-row ds-update-footnote">
          <p>当前运行于本地开发模式或未打包更新清单。使用打包后的正式版 macOS 应用打开时，将自动启用在线检查与一键更新（默认走官方加速通道，并支持切换 GitHub 备用源）。</p>
        </div>
      )}

      {update.status === 'error' && (
        <div className="ds-row ds-update-error" role="alert">
          <CircleAlert size={15} />
          <p className="ds-grow">{update.errorMessage || '检查更新失败，请稍后重试。'}</p>
          {update.availableVersion && (
            <button type="button" className="ds-button ds-bordered" onClick={() => void runAction(onDownload)}>
              重试下载
            </button>
          )}
        </div>
      )}
    </div>

    {actionError && <p className="ds-warning" role="alert">{actionError}</p>}

    <h3>更新源</h3>
    <UpdateSourceSetting
      value={updateSource}
      disabled={state.busy || state.loading || downloading}
      onChange={next => void state.configure({ updateSource: next })}
    />

    <h3>更新偏好</h3>
    <div className="ds-group">
      <div className="ds-row">
        <div className="ds-grow">
          <strong>自动检查更新</strong>
          <p>启动后静默检查并每 4 小时定时复查新版本；发现新版时弹窗提醒，仅在你手动点击后才下载安装包，不偷跑流量。</p>
        </div>
        <Toggle label="启动时自动检查更新" checked={state.preferences.autoCheckUpdates} disabled={state.busy || state.loading}
          onChange={autoCheckUpdates => void state.configure({ autoCheckUpdates })} />
      </div>
    </div>
    <p className="ds-caption ds-update-privacy">
      遵循本地优先原则：支持官方加速通道（HJM·Cloud）与 GitHub Releases 备用源，安装包均严格通过 Apple 正式公证与 SHA-512 完整性校验，不上传任何文档或隐私内容。
    </p>

    <div className="ds-card-heading">
      <h3>更新日志</h3>
      {onOpenChangelog && <button type="button" className="ds-button ds-bordered" onClick={onOpenChangelog}>
        弹窗查看
      </button>}
    </div>
    <div className="ds-group ds-changelog">
      {changelogEntries.map(entry => (
        <article key={entry.version} className="ds-changelog-entry">
          <div className="ds-changelog-head">
            <span className="ds-badge" data-status={entry.version === update.currentVersion ? 'accent' : 'neutral'}>
              v{entry.version}
            </span>
            <strong>{entry.title}</strong>
            <time dateTime={entry.date}>{entry.date}</time>
          </div>
          <ul>
            {entry.highlights.map(item => <li key={item}>{item}</li>)}
          </ul>
        </article>
      ))}
    </div>
  </>
}
