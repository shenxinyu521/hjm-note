import { useEffect, useState } from 'react'
import { motion, useReducedMotion } from 'motion/react'
import { ArrowUpCircle, Sparkles, X } from 'lucide-react'
import { changelogEntries, type ChangelogEntry } from '../../../shared/changelog'
import { SPRING_PANEL } from '../../motion'
import { DesktopDialog, Segments } from './controls'
import './maintenance.css'

export interface ChangelogModalProps {
  open: boolean
  currentVersion: string
  upgraded?: boolean
  onClose: () => void
  onOpenUpdates?: () => void
}

function HighlightLine({ text }: { text: string }) {
  const split = text.indexOf('：')
  if (split > 0 && split <= 18) {
    return <>
      <strong>{text.slice(0, split)}</strong>
      <span>{text.slice(split)}</span>
    </>
  }
  return <span>{text}</span>
}

function EntryBlock({ entry, currentVersion, featured }: { entry: ChangelogEntry; currentVersion: string; featured: boolean }) {
  const isCurrent = entry.version === currentVersion
  return <article className={featured ? 'ds-changelog-entry ds-changelog-featured' : 'ds-changelog-entry'}>
    <div className="ds-changelog-head">
      <span className="ds-badge" data-status={isCurrent ? 'accent' : 'neutral'}>v{entry.version}</span>
      <strong>{entry.title}</strong>
      <time dateTime={entry.date}>{entry.date}</time>
    </div>
    <p className="ds-changelog-summary">{entry.summary}</p>
    <ul>
      {entry.highlights.map(item => <li key={item}><HighlightLine text={item} /></li>)}
    </ul>
  </article>
}

export function ChangelogModal({ open, currentVersion, upgraded = false, onClose, onOpenUpdates }: ChangelogModalProps) {
  const [scope, setScope] = useState<'latest' | 'all'>('latest')
  const reduced = useReducedMotion()
  const featured = changelogEntries.find(item => item.version === currentVersion) ?? changelogEntries[0]!
  const visible = scope === 'latest' ? [featured] : changelogEntries

  useEffect(() => {
    if (open) setScope('latest')
  }, [open])

  return <DesktopDialog
    open={open}
    title={upgraded ? `HJM·NOTE v${featured.version} 更新日志` : '版本更新日志'}
    className="ds-changelog-modal"
    onClose={onClose}>
    <header className="ds-modal-head">
      <div className="ds-modal-brand">
        <span className="ds-extension-icon" data-highlight="true"><Sparkles size={17} /></span>
        <div className="ds-grow">
          <h2>{upgraded ? `欢迎来到 HJM·NOTE v${featured.version}` : '版本更新日志'}</h2>
          <p>本地优先桌面知识工作室 · 当前版本 v{currentVersion}</p>
        </div>
      </div>
      <button type="button" className="ds-icon" aria-label="关闭更新日志" onClick={onClose}><X size={17} /></button>
    </header>

    {changelogEntries.length > 1 && <div className="ds-modal-tabs">
      <Segments
        label="更新日志视图"
        value={scope}
        onChange={setScope}
        options={[
          { id: 'latest', label: '本次更新' },
          { id: 'all', label: `全部版本 (${changelogEntries.length})` }
        ]}
      />
    </div>}

    <motion.div
      key={scope}
      className="ds-modal-body"
      initial={reduced ? false : { opacity: 0, y: 4 }}
      animate={{ opacity: 1, y: 0 }}
      transition={reduced ? { duration: 0 } : SPRING_PANEL}>
      <div className="ds-group ds-changelog">
        {visible.map(entry => (
          <EntryBlock key={entry.version} entry={entry} currentVersion={currentVersion} featured={scope === 'latest'} />
        ))}
      </div>
    </motion.div>

    <footer className="ds-modal-foot">
      {onOpenUpdates ? <button type="button" className="ds-button ds-bordered" onClick={() => { onClose(); onOpenUpdates() }}>
        <ArrowUpCircle size={14} />软件更新设置
      </button> : <span />}
      <button type="button" data-ds-focus className="ds-button ds-primary" onClick={onClose}>知道了</button>
    </footer>
  </DesktopDialog>
}
