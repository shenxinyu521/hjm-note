import { useEffect, useRef, useState } from 'react'
import { AnimatePresence, motion, useReducedMotion } from 'motion/react'
import {
  ArrowLeftRight, Blocks, Check, CircleAlert, Database, FileText, HardDrive, Link2, Paperclip, RefreshCw, ShieldCheck
} from 'lucide-react'
import type { DesktopApi, VaultHealthReport, VaultMaintenanceResult } from '../../../shared/contracts/desktop'
import { AutoBackupPanel } from './AutoBackupPanel'
import { errorText } from './client'
import { useSnappy } from './controls'
import './maintenance.css'

function bytes(value: number) {
  if (value < 1024) return value + ' B'
  const power = Math.min(4, Math.floor(Math.log(value) / Math.log(1024)))
  const amount = value / 1024 ** power
  return amount.toLocaleString('zh-CN', { maximumFractionDigits: 2 }) + ' ' + ['B', 'KB', 'MB', 'GB', 'TB'][power]
}

const stats = [
  { key: 'documentCount', label: '文档', icon: FileText },
  { key: 'blockCount', label: '内容块', icon: Blocks },
  { key: 'linkCount', label: '双链', icon: Link2 },
  { key: 'assetCount', label: '附件', icon: Paperclip }
] as const

function HealthOverview({ health }: { health: VaultHealthReport }) {
  const { integrityOk, sqliteEngine, dbSizeBytes, checkedAt, orphanedAssets } = health
  return <>
    <div className="ds-group ds-health">
      <div className="ds-row">
        <span className="ds-extension-icon"><Database size={16} /></span>
        <div className="ds-grow"><strong>{sqliteEngine}</strong>
          <p>检查于 {new Date(checkedAt).toLocaleString('zh-CN', { hour12: false })}</p></div>
        <span className="ds-badge" data-status={integrityOk ? 'enabled' : 'error'}>
          {integrityOk ? <><ShieldCheck size={14} />完整性正常</> : <><CircleAlert size={14} />检查未通过</>}
        </span>
      </div>
      <dl>{stats.map(({ key, label, icon: Icon }) => <div key={key}>
        <dt><Icon size={14} />{label}</dt><dd>{health[key].toLocaleString('zh-CN')}</dd>
      </div>)}</dl>
      <div className="ds-row ds-storage">
        <HardDrive size={15} /><span>数据库文件</span>
        <strong title={dbSizeBytes + ' 字节'}>{bytes(dbSizeBytes)}</strong>
        <span className={orphanedAssets ? 'ds-warning' : undefined}>{orphanedAssets ? orphanedAssets + ' 项附件异常' : '附件无异常'}</span>
      </div>
    </div>
    {orphanedAssets > 0 && <p className="ds-warning">发现未登记或缺失的附件，请核对 assets 目录。维护不会删除文件。</p>}
  </>
}

export function HealthPanel({ api, onOpenImportExport }: {
  api?: DesktopApi
  onOpenImportExport?: (tab: 'import' | 'backup') => void
}) {
  const organizationApi = typeof window !== 'undefined' ? window.hjmnote?.organization : undefined
  const [health, setHealth] = useState<VaultHealthReport>()
  const [result, setResult] = useState<VaultMaintenanceResult>()
  const [error, setError] = useState('')
  const [pending, setPending] = useState<'check' | 'maintenance'>()
  const generation = useRef(0)
  const transition = useSnappy()
  const reduced = useReducedMotion()
  const working = pending === 'maintenance'

  async function run(action: 'check' | 'maintenance') {
    if (!api || pending || (action === 'maintenance' && !health?.integrityOk)) return
    const request = ++generation.current
    setError('')
    setResult(undefined)
    setPending(action)
    try {
      if (action === 'maintenance') {
        const next = await api.runVaultMaintenance()
        if (generation.current === request) {
          setHealth(next.health)
          setResult(next)
        }
      } else {
        const next = await api.checkVaultHealth()
        if (generation.current === request) setHealth(next)
      }
    } catch (reason) {
      if (generation.current === request) setError(errorText(reason))
    } finally {
      if (generation.current === request) setPending(undefined)
    }
  }

  useEffect(() => {
    void run('check')
    return () => { generation.current++ }
  }, [api])

  return <>
    <div className="ds-card-heading">
      <h3>知识库概览</h3>
      <button type="button" className="ds-button ds-bordered" aria-disabled={!!pending || !api} onClick={() => void run('check')}>
        <RefreshCw size={14} />{pending === 'check' ? '检查中…' : '重新检查'}
      </button>
    </div>
    {health ? <HealthOverview health={health} /> : pending && <p role="status">正在检查数据库完整性和附件目录…</p>}
    <h3>索引与存储</h3>
    <div className="ds-group ds-maintain" aria-busy={working}>
      <div className="ds-row">
        <div className="ds-grow">
          <strong>知识库维护</strong>
          <p>重建中英文全文索引，同步双链并压缩数据库。<br />大型知识库可能需要几分钟。</p>
        </div>
        <button type="button" className="ds-button ds-primary" aria-disabled={!health?.integrityOk || !!pending}
          onClick={() => void run('maintenance')}>{working ? '正在优化…' : '重建索引与压缩优化'}</button>
      </div>
      <AnimatePresence>
        {working && <motion.div key="progress" className="ds-progress" role="progressbar" aria-label="正在重建索引与压缩优化"
          initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={transition}>
          <motion.span initial={false} animate={reduced ? { x: 0 } : { x: ['-100%', '300%'] }}
            transition={reduced ? { duration: 0 } : { duration: 1.2, repeat: Infinity, ease: 'easeInOut' }} />
        </motion.div>}
        {result && <motion.p key="result" role="status" className="ds-maintained"
          initial={{ opacity: 0, y: reduced ? 0 : 4 }} animate={{ opacity: 1, y: 0 }} transition={transition}>
          <Check size={15} />已重建 {result.rebuiltFtsDocs} 篇文档索引，同步 {result.resyncedLinkDocs} 篇双链，
          释放 {bytes(result.reclaimedBytes)}。
        </motion.p>}
      </AnimatePresence>
    </div>
    {error && <p className="ds-warning" role="alert">{error}</p>}
    {health && !health.integrityOk && <p role="alert" className="ds-warning">维护已暂停，请先检查备份并恢复数据库。</p>}
    {organizationApi && <AutoBackupPanel api={organizationApi}
      onStorageChange={() => { void run('check') }} />}
    {onOpenImportExport && <>
      <h3>数据导入与备份</h3>
      <div className="ds-group">
        <div className="ds-row">
          <ArrowLeftRight size={16} />
          <div className="ds-grow">
            <strong>导入与导出中心</strong>
            <p>从 Obsidian、Notion 或 Markdown 目录迁移，或导出可移植的全库备份。</p>
          </div>
          <div className="ds-actions">
            <button type="button" className="ds-button ds-bordered" onClick={() => onOpenImportExport('import')}>导入知识库</button>
            <button type="button" className="ds-button ds-bordered" onClick={() => onOpenImportExport('backup')}>全库备份</button>
          </div>
        </div>
      </div>
    </>}
  </>
}
