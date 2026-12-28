import { useEffect, useRef, useState } from 'react'
import * as Menu from '@radix-ui/react-dropdown-menu'
import { AnimatePresence, motion } from 'motion/react'
import { Archive, Check, ChevronDown, FolderOpen, HardDrive, History, RefreshCw, RotateCcw, Trash2 } from 'lucide-react'
import type {
  AutoBackupConfig, BackupSnapshotEntry, OrganizationApi, StorageBreakdown
} from '../../../shared/contracts/organization'
import { useWorkbenchMotion } from '../workbench/useWorkbenchMotion'
import { errorText } from './client'
import { DesktopDialog, Toggle } from './controls'

type BackupApi = Pick<OrganizationApi, 'getAutoBackupConfig' | 'setAutoBackupConfig' |
  'runBackupNow' | 'listBackups' | 'deleteBackup' | 'restoreBackup' | 'openBackupFolder' |
  'getStorageBreakdown' | 'cleanOrphanedAssets'>

export interface AutoBackupPanelProps {
  api: BackupApi
  vaultId?: string
  onStorageChange?: (storage: StorageBreakdown) => void
  onRestored?: (path: string) => void
}

interface BackupData {
  config: AutoBackupConfig
  history: BackupSnapshotEntry[]
  storage: StorageBreakdown
}

type Review = { action: 'delete' | 'restore'; entry: BackupSnapshotEntry } | { action: 'clean' }
type Task = Review['action'] | 'open' | 'backup' | 'config' | 'refresh'

function bytes(value: number) {
  if (value < 1024) return value + ' B'
  const index = Math.min(4, Math.floor(Math.log(value) / Math.log(1024)))
  return (value / 1024 ** index).toLocaleString('zh-CN', { maximumFractionDigits: 2 }) +
    ' ' + ['B', 'KB', 'MB', 'GB', 'TB'][index]
}

const format = new Intl.DateTimeFormat('zh-CN', {
  year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit',
  hourCycle: 'h23'
})

function Options({ label, value, unit, options, disabled, onChange }: {
  label: string; value: number; unit: string; options: number[]
  disabled: boolean; onChange: (value: number) => void
}) {
  const { spring, reduced } = useWorkbenchMotion()
  const choices = [...new Set([...options, value])].sort((a, b) => a - b)
  return <div className="ds-actions">
    <span className="text-xs text-secondary">{label}</span>
    <Menu.Root>
      <Menu.Trigger asChild disabled={disabled}>
        <motion.button type="button" className="ds-button ds-bordered" aria-label={label + ' ' + value + ' ' + unit}
          whileTap={reduced ? undefined : { scale: .97 }} transition={spring}>
          {value} {unit}<ChevronDown size={13} />
        </motion.button>
      </Menu.Trigger>
      <Menu.Portal>
        <Menu.Content aria-label={label} align="end" sideOffset={5} collisionPadding={12} asChild>
          <motion.div className="popup" style={{ minWidth: 128, zIndex: 'calc(var(--layer-modal) + 4)' }}
            initial={reduced ? false : { opacity: 0, scale: .97, y: 4 }} animate={{ opacity: 1, scale: 1, y: 0 }}
            transition={spring}>
            <Menu.RadioGroup value={String(value)} onValueChange={raw => onChange(Number(raw))}>
              {choices.map(choice => <Menu.RadioItem key={choice} value={String(choice)}
                className="menu-action cursor-pointer justify-between tabular-nums">
                {choice} {unit}<Menu.ItemIndicator><Check size={14} /></Menu.ItemIndicator>
              </Menu.RadioItem>)}
            </Menu.RadioGroup>
          </motion.div>
        </Menu.Content>
      </Menu.Portal>
    </Menu.Root>
  </div>
}

function DiskUsage({ storage }: { storage: StorageBreakdown }) {
  const { spring } = useWorkbenchMotion()
  const parts = [
    ['数据库', storage.dbBytes, 'var(--accent)'],
    ['附件', storage.assetsBytes, 'var(--success)'],
    ['备份', storage.backupsBytes, 'var(--text-muted)']
  ] as const
  return <div className="grid gap-3 py-4">
    <div className="flex h-2 overflow-hidden rounded-full" style={{ background: 'var(--bg-active)' }} aria-hidden>
      {parts.map(([name, amount, color]) => <motion.span key={name} initial={false} transition={spring}
        animate={{ width: amount / Math.max(1, storage.totalBytes) * 100 + '%' }} style={{ backgroundColor: color }} />)}
    </div>
    <dl className="flex flex-wrap justify-between gap-x-4 gap-y-2 text-xs tabular-nums">
      {parts.map(([name, amount, color]) => <div key={name} className="flex items-center gap-1.5">
        <dt className="flex items-center gap-1.5 text-secondary">
          <span aria-hidden className="size-2 rounded-full" style={{ backgroundColor: color }} />{name}
        </dt>
        <dd title={amount + ' 字节'}>{bytes(amount)}</dd>
      </div>)}
    </dl>
  </div>
}

async function load(api: BackupApi): Promise<BackupData> {
  const [config, history, storage] = await Promise.all([
    api.getAutoBackupConfig(), api.listBackups(), api.getStorageBreakdown()
  ])
  return { config, history, storage }
}

function BackupContent({ api, onStorageChange, onRestored }: AutoBackupPanelProps) {
  const { reduced, spring } = useWorkbenchMotion()
  const press = { whileTap: reduced ? undefined : { scale: .97 }, transition: spring }
  const [data, setData] = useState<BackupData>()
  const [review, setReview] = useState<Review>()
  const [pending, setPending] = useState<Task>()
  const [status, setStatus] = useState('')
  const [error, setError] = useState('')
  const [restored, setRestored] = useState('')
  const generation = useRef(0)

  async function run(task: Task, change?: Partial<AutoBackupConfig>) {
    if (pending && task !== 'refresh') return
    const request = ++generation.current
    setPending(task)
    setError('')
    setStatus('')
    setRestored('')
    setReview(undefined)
    let completed = false
    try {
      if (task === 'refresh') {
        const next = await load(api)
        if (request === generation.current) setData(next)
        return
      }
      if (!data) return
      if (task === 'config') {
        const config = { ...data.config, ...change }
        setData({ ...data, config })
        const saved = await api.setAutoBackupConfig(config)
        if (request === generation.current) setData({ ...data, config: saved })
        return
      }
      if (task === 'open') {
        await api.openBackupFolder()
        return
      }
      let message = ''
      if (task === 'delete' && review?.action === 'delete') {
        setData({ ...data, history: data.history.filter(item => item.filename !== review.entry.filename) })
        await api.deleteBackup(review.entry.filename)
        message = '已删除所选备份'
      } else if (task === 'restore' && review?.action === 'restore') {
        const { path } = await api.restoreBackup(review.entry.filename)
        if (request !== generation.current) return
        completed = true
        setRestored(path)
        setStatus('已恢复到独立目录，可通过「打开已有知识库」查看。')
        onRestored?.(path)
        return
      } else if (task === 'backup') {
        const item = await api.runBackupNow()
        message = '已创建本地备份，大小为 ' + bytes(item.sizeBytes)
      } else if (task === 'clean' && review?.action === 'clean') {
        const result = await api.cleanOrphanedAssets()
        message = `已清理 ${result.removedFiles} 个文件、${result.removedRecords} 条记录，释放 ${bytes(result.reclaimedBytes)}`
      }
      completed = true
      if (request !== generation.current) return
      setStatus(message)
      const next = await load(api)
      if (request === generation.current) {
        setData(next)
        onStorageChange?.(next.storage)
      }
    } catch (reason) {
      if (request !== generation.current) return
      if (!completed) setData(data)
      setError((completed ? '状态刷新失败，' : '') + errorText(reason))
    } finally {
      if (request === generation.current) setPending(undefined)
    }
  }

  useEffect(() => {
    void run('refresh')
    return () => { generation.current++ }
  }, [api])

  const { config, history, storage } = data ?? {}
  const orphanCount = storage?.orphanedFiles.length ?? 0
  const busy = !!pending
  const confirmTitle = review?.action === 'clean' ? '清理孤儿附件' :
    review?.action === 'restore' ? '恢复到新目录' : '删除备份'

  return <section aria-label="本地备份与存储" className="mt-6" aria-busy={busy}>
    <div className="ds-card-heading flex-wrap">
      <h3><Archive size={15} />本地备份</h3>
      <div className="ds-actions">
        <motion.button type="button" className="ds-icon" title="刷新备份与存储" aria-label="刷新备份与存储"
          {...press} disabled={busy} onClick={() => void run('refresh')}><RefreshCw size={14} /></motion.button>
        <motion.button type="button" className="ds-button ds-bordered" {...press} disabled={!data || busy}
          onClick={() => void run('open')}><FolderOpen size={14} />打开目录</motion.button>
        <motion.button type="button" className="ds-button ds-primary" {...press} disabled={!data || busy}
          onClick={() => void run('backup')}>{pending === 'backup' ? '正在备份…' : '立即备份'}</motion.button>
      </div>
    </div>
    {!data && !error && <p role="status">正在读取本地备份…</p>}
    <AnimatePresence>
      {(status || error || pending === 'restore' || pending === 'clean') && <motion.div className="mb-3"
        initial={{ opacity: 0, y: reduced ? 0 : 4 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }} transition={spring}>
        {status && <p className="flex items-center gap-1.5" role="status">
          <Check size={14} style={{ color: 'var(--ds-good)' }} />{status}
        </p>}
        {restored && <code className="select-text break-all">{restored}</code>}
        {(pending === 'restore' || pending === 'clean') && <p role="status">
          {pending === 'restore' ? '正在验证备份并恢复到独立目录…' : '正在重新检查引用并清理附件…'}
        </p>}
        {error && <p role="alert" style={{ color: 'var(--ds-error)' }}>{error}</p>}
      </motion.div>}
    </AnimatePresence>
    {config && history && storage && <>
      <div className="ds-group">
        <div className="ds-row">
          <div className="ds-grow">
            <strong>自动备份</strong>
            <p>{config.enabled ? '启动时检查间隔，知识库有更新才备份。' : '已暂停自动备份，仍可手动创建快照。'}</p>
          </div>
          <Toggle label="自动备份" checked={config.enabled} disabled={busy}
            onChange={enabled => void run('config', { enabled })} />
        </div>
        <div className="ds-row flex-wrap justify-between">
          <Options label="最短间隔" value={config.intervalHours} unit="小时" options={[1, 3, 6, 12, 24, 48, 72, 168]}
            disabled={busy || !config.enabled} onChange={intervalHours => void run('config', { intervalHours })} />
          <Options label="保留自动备份" value={config.keepCount} unit="份" options={[1, 3, 7, 14, 21, 30, 60]}
            disabled={busy || !config.enabled} onChange={keepCount => void run('config', { keepCount })} />
        </div>
        <div className="ds-row">
          <History size={15} />
          <div className="ds-grow"><strong>历史备份</strong>
            <p>{history.length ? '手动备份不会被自动清理。' : '还没有备份，点击「立即备份」创建第一份。'}</p>
          </div>
          <span className="text-xs text-secondary tabular-nums">{history.length} 份</span>
        </div>
        {history.length > 0 && <ul className="max-h-52 overflow-y-auto overscroll-contain border-t border-line py-1"
          aria-label="历史备份">
          {history.map(item => {
            const date = format.format(item.createdAt)
            return <motion.li key={item.filename} className="group flex flex-wrap items-center gap-2 rounded-(--radius-row) px-1 py-1.5 hover:bg-hover focus-within:bg-hover"
              layout={reduced ? false : 'position'} transition={spring}>
              <span className="rounded-(--radius-chip) bg-canvas px-1.5 py-0.5 text-[11.5px] text-secondary"
                style={item.reason === 'auto' ? { background: 'var(--accent-soft)', color: 'var(--ds-tint-ink)' } : undefined}>
                {item.reason === 'auto' ? '自动' : '手动'}
              </span>
              <time className="text-xs tabular-nums" title={item.filename}
                dateTime={new Date(item.createdAt).toISOString()}>{date}</time>
              <span className="ml-auto text-xs text-secondary tabular-nums" title={item.sizeBytes + ' 字节'}>
                {bytes(item.sizeBytes)}
              </span>
              <div className="ds-actions [@media(hover:hover)]:opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 motion-safe:transition-opacity motion-safe:duration-120">
                <motion.button type="button" className="ds-icon" {...press} title="恢复到新目录"
                  aria-label={'恢复备份 ' + date} disabled={busy} onClick={() => setReview({ action: 'restore', entry: item })}>
                  <RotateCcw size={14} />
                </motion.button>
                <motion.button type="button" className="ds-icon ds-danger" {...press} title="删除备份"
                  aria-label={'删除备份 ' + date} disabled={busy} onClick={() => setReview({ action: 'delete', entry: item })}>
                  <Trash2 size={14} />
                </motion.button>
              </div>
            </motion.li>
          })}
        </ul>}
      </div>
      <div className="ds-card-heading">
        <h3><HardDrive size={15} />存储分布</h3>
        <span className="text-xs text-secondary tabular-nums">共 {bytes(storage.totalBytes)}</span>
      </div>
      <div className="ds-group">
        <DiskUsage storage={storage} />
        <div className="ds-row flex-wrap border-t border-line">
          <div className="ds-grow">
            <strong>孤儿附件</strong>
            <p>{orphanCount || storage.danglingRecords
              ? `${orphanCount} 个未登记文件（${bytes(storage.orphanedBytes)}），${storage.danglingRecords} 条记录缺少文件。仍有引用的记录将保留。`
              : '没有发现未登记的文件或缺失的附件。'}</p>
          </div>
          <motion.button type="button" className="ds-button ds-bordered" {...press}
            disabled={busy || !(orphanCount || storage.danglingRecords)} onClick={() => setReview({ action: 'clean' })}>
            清理孤儿附件
          </motion.button>
        </div>
      </div>
      <DesktopDialog open={!!review} title={confirmTitle} onClose={() => setReview(undefined)} className="ds-discard">
        {review && <>
          <h2>{confirmTitle}</h2>
          {review.action === 'clean' ? <>
            <p>将重新检查 {orphanCount} 个未登记文件和 {storage.danglingRecords} 条缺失记录，只删除无引用的项目。此操作无法撤销。</p>
            {orphanCount > 0 && <ul className="mt-3 max-h-28 overflow-auto rounded-(--radius-row) bg-canvas p-2 text-xs text-secondary">
              {storage.orphanedFiles.map(path => <li className="break-all" key={path}>{path}</li>)}
            </ul>}
          </> : <>
            <p>{format.format(review.entry.createdAt)} · {bytes(review.entry.sizeBytes)}</p>
            <p>{review.action === 'restore' ? '在当前知识库旁新建一个独立目录。当前知识库和未保存的编辑会保留。'
              : '将永久删除此 ZIP 文件，不影响知识库里的文档。此操作无法撤销。'}</p>
          </>}
          <footer>
            <motion.button type="button" className="ds-button ds-bordered" data-ds-focus {...press}
              onClick={() => setReview(undefined)}>取消</motion.button>
            <motion.button type="button" className={'ds-button ' + (review.action === 'restore' ? 'ds-primary' : 'ds-danger ds-bordered')}
              {...press} disabled={busy} onClick={() => void run(review.action)}>
              {review.action === 'clean' ? '确认清理' : review.action === 'delete' ? '确认删除' : '确认恢复'}
            </motion.button>
          </footer>
        </>}
      </DesktopDialog>
    </>}
  </section>
}

/** Pass the vault ID to discard pending responses when switching vaults. */
export function AutoBackupPanel(props: AutoBackupPanelProps) {
  return <BackupContent key={props.vaultId} {...props} />
}
