import { useState } from 'react'
import { motion } from 'motion/react'
import { ArrowUpCircle, CircleAlert, Download, LoaderCircle, RotateCcw, ShieldCheck, X } from 'lucide-react'
import type { UpdateState } from '../../../shared/contracts/desktop'
import { UpdatePolicyBanner } from '../community'
import { errorText } from './client'
import { DesktopDialog, useSnappy } from './controls'
import './maintenance.css'

function formatBytes(value: number): string {
  if (value < 1024) return value + ' B'
  const power = Math.min(4, Math.floor(Math.log(value) / Math.log(1024)))
  const amount = value / 1024 ** power
  return amount.toLocaleString('zh-CN', { maximumFractionDigits: 1 }) + ' ' + ['B', 'KB', 'MB', 'GB', 'TB'][power]
}

export interface UpdatePromptModalProps {
  open: boolean
  updateState?: UpdateState
  onDismiss: () => void
  onDownload: () => Promise<void>
  onInstall: () => Promise<void>
}

export function UpdatePromptModal({ open, updateState, onDismiss, onDownload, onInstall }: UpdatePromptModalProps) {
  const [installing, setInstalling] = useState(false)
  const [actionError, setActionError] = useState('')
  const transition = useSnappy()

  if (!updateState) return null
  const version = updateState.availableVersion ?? ''
  const downloading = updateState.status === 'downloading'
  const downloaded = updateState.status === 'downloaded'
  const failed = updateState.status === 'error'
  const percent = Math.max(0, Math.min(100, updateState.downloadPercent ?? 0))

  const title = downloaded
    ? `新版本 v${version} 已准备就绪`
    : downloading
      ? `正在下载 HJM·NOTE v${version}`
      : `发现新版本 v${version}`

  async function run(action: () => Promise<void>, markInstalling = false) {
    setActionError('')
    if (markInstalling) setInstalling(true)
    try {
      await action()
    } catch (reason) {
      setActionError(errorText(reason))
      if (markInstalling) setInstalling(false)
    }
  }

  return <DesktopDialog open={open} title={title} className="ds-update-modal" onClose={onDismiss}>
    <header className="ds-modal-head">
      <div className="ds-modal-brand">
        <span className="ds-extension-icon" data-highlight="true">
          {downloaded ? <ShieldCheck size={17} /> : downloading ? <LoaderCircle size={17} className="ds-spin" /> : <ArrowUpCircle size={17} />}
        </span>
        <div className="ds-grow">
          <h2>{title}</h2>
          <p>当前版本 v{updateState.currentVersion} → 新版本 v{version} · Apple 正式签名与公证</p>
        </div>
      </div>
      <button type="button" className="ds-icon" aria-label="稍后提醒" onClick={onDismiss}><X size={17} /></button>
    </header>

    <div className="ds-modal-body">
      {(updateState.mandatory || Boolean(updateState.customNotes?.trim())) && (
        <UpdatePolicyBanner update={updateState} />
      )}
      {downloading && <div className="ds-group ds-update-modal-progress">
        <div className="ds-progress ds-progress-determinate" role="progressbar"
          aria-label="正在下载更新" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(percent)}>
          <motion.span initial={false} animate={{ width: `${Math.max(4, percent)}%` }} transition={transition} />
        </div>
        <div className="ds-update-meta">
          <span>
            {updateState.totalBytes
              ? `${formatBytes(updateState.transferredBytes ?? 0)} / ${formatBytes(updateState.totalBytes)}`
              : '正在连接更新服务器下载…'}
          </span>
          <span>
            {percent.toFixed(1)}%
            {updateState.bytesPerSecond ? ` · ${formatBytes(updateState.bytesPerSecond)}/s` : ''}
          </span>
        </div>
      </div>}

      {updateState.releaseNotes ? (
        <div className="ds-release-notes ds-release-notes-modal" aria-label="新版本更新日志">
          {updateState.releaseNotes}
        </div>
      ) : (
        <p className="ds-caption">此版本包含功能优化与稳定性改进。下载完成后将自动保存当前文档并平滑重启升级。</p>
      )}

      {(failed || actionError) && <div className="ds-update-modal-error" role="alert">
        <CircleAlert size={15} />
        <span>{actionError || updateState.errorMessage || '更新过程遇到问题，请重试。'}</span>
      </div>}
    </div>

    <footer className="ds-modal-foot">
      <button type="button" className="ds-button ds-bordered" onClick={onDismiss}>
        {downloading ? '后台下载' : '稍后提醒'}
      </button>
      {downloaded ? (
        <button type="button" data-ds-focus className="ds-button ds-primary" aria-disabled={installing}
          onClick={() => void run(onInstall, true)}>
          <RotateCcw size={14} />{installing ? '正在保存并重启…' : '保存并立即重启更新'}
        </button>
      ) : downloading ? (
        <button type="button" className="ds-button ds-primary" aria-disabled="true">
          <LoaderCircle size={14} className="ds-spin" />正在下载 {Math.round(percent)}%
        </button>
      ) : (
        <button type="button" data-ds-focus className="ds-button ds-primary"
          onClick={() => void run(onDownload)}>
          <Download size={14} />{failed ? '重试下载' : '立即下载更新'}
        </button>
      )}
    </footer>
  </DesktopDialog>
}
