import { useEffect, useMemo, useState } from 'react'
import { ChevronLeft, ChevronRight, ChevronsUpDown, Cloud, CopyPlus, GitCompareArrows, Laptop } from 'lucide-react'
import { AnimatePresence, motion, useReducedMotion } from 'motion/react'
import type {
  ConflictResolutionStrategy, SyncConflictRecord, SyncEntityType
} from '../../../shared/contracts/sync'
import { SPRING_SNAPPY } from '../../motion'
import { diffLines, type DiffLine } from './diffLines'
import { SyncButton, SyncDialog, syncMessage, timeLabel, type SyncModalProps } from './SyncAccountModal'
import './sync.css'

export type ConflictResolverModalProps = SyncModalProps

const names: Record<SyncEntityType, string> = {
  document: '文档', database: '多维表', database_property: '属性', database_row: '记录', database_view: '视图',
  canvas: '白板', canvas_node: '白板元素', canvas_edge: '白板连线', tag: '标签', vault_settings: '知识库偏好'
}

function Version({ local = false, revision, updated }: { local?: boolean; revision: number; updated: number }) {
  const Icon = local ? Laptop : Cloud
  return <th scope="col">
    <div className="sync-version">
      <Icon size={15} /><strong>{local ? '本机版本' : '云端版本'}</strong>
      <span>v{revision}</span><time title={new Date(updated).toLocaleString('zh-CN')}>{timeLabel(updated)}</time>
    </div>
  </th>
}

type Fold = { hidden: number }
function foldUnchanged(rows: DiffLine[]): (DiffLine | Fold)[] {
  const lines: (DiffLine | Fold)[] = []
  for (let i = 0; i < rows.length;) {
    let j = i
    while (rows[j]?.kind === 'equal') j++
    if (j - i > 9) {
      lines.push(...rows.slice(i, i + 3), { hidden: j - i - 6 }, ...rows.slice(j - 3, j))
    } else lines.push(...rows.slice(i, j))
    if (rows[j]) lines.push(rows[j]!)
    i = j + 1
  }
  return lines
}

function Cell({ line, text }: { line: number | null; text: string | null }) {
  return <td data-blank={line === null}>
    <div><span aria-hidden>{line}</span><span>{text}</span></div>
  </td>
}

function Comparison({ record }: { record: SyncConflictRecord }) {
  const [expanded, setExpanded] = useState(false)
  const { localPreviewText, remotePreviewText, localRevision, remoteRevision, localUpdatedAt, remoteUpdatedAt } = record
  const rows = useMemo(() => diffLines(localPreviewText, remotePreviewText), [localPreviewText, remotePreviewText])
  const shown = useMemo(() => expanded ? rows : foldUnchanged(rows), [rows, expanded])
  return <div className="sync-comparison" data-sync-initial tabIndex={0} role="region" aria-label="逐行比较，左右同步滚动">
    <table>
      <thead><tr>
        <Version local revision={localRevision} updated={localUpdatedAt} />
        <Version revision={remoteRevision} updated={remoteUpdatedAt} />
      </tr></thead>
      <tbody>
        {localPreviewText === remotePreviewText && <tr>
          <td className="sync-meta-change" colSpan={2}>可见文字相同，格式、附件或属性存在差异。</td>
        </tr>}
        {shown.map((row, i) => 'hidden' in row ? <tr key={'fold-' + i}>
          <td className="sync-fold" colSpan={2}><SyncButton onClick={() => setExpanded(true)}>
            <ChevronsUpDown size={14} />展开相同的 {row.hidden} 行
          </SyncButton></td>
        </tr> : <tr key={i} data-kind={row.kind}>
          <Cell line={row.localLine} text={row.local} />
          <Cell line={row.remoteLine} text={row.remote} />
        </tr>)}
      </tbody>
    </table>
  </div>
}

function Resolver({ api, state, onStateChange, onClose }: SyncModalProps) {
  const [records, setRecords] = useState<SyncConflictRecord[]>([])
  const [index, setIndex] = useState(0)
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState<ConflictResolutionStrategy>()
  const [error, setError] = useState('')
  const [reload, setReload] = useState(0)
  const reduced = useReducedMotion()
  const offset = Math.min(index, Math.max(0, records.length - 1))
  const record = records[offset]

  useEffect(() => {
    if (busy) return
    let active = true
    setLoading(true)
    api.listConflicts().then(items => {
      if (!active) return
      setRecords(items)
      setIndex(i => Math.max(0, Math.min(i, items.length - 1)))
    }, reason => {
      if (active) setError(syncMessage(reason))
    }).finally(() => { if (active) setLoading(false) })
    return () => { active = false }
  }, [api, state.conflictCount, state.lastSyncedAt, reload, busy])

  async function choose(strategy: ConflictResolutionStrategy) {
    if (!record || busy || loading) return
    setBusy(strategy)
    setError('')
    try {
      const next = await api.resolveConflict(record.id, strategy)
      onStateChange?.(next)
      if (!next.conflictCount) onClose()
      else setRecords(list => list.filter(item => item.id !== record.id))
    } catch (reason) {
      setError(syncMessage(reason))
    } finally { setBusy(undefined) }
  }

  const disabled = !!busy || loading
  return <>
    {error && <div role="alert" className="sync-error">{error}<SyncButton disabled={disabled}
      onClick={() => { setError(''); setReload(n => n + 1) }}>重新加载</SyncButton></div>}
    {!record ? <div className="sync-empty" role="status">
      {loading ? '正在读取本机与云端版本…' : error ? '未能读取冲突内容' : '所有内容差异均已处理'}
    </div> : <>
      <nav className="sync-switch" aria-label="切换冲突">
        <span>{names[record.entityType]}</span><strong className="sync-cut" title={record.title}>{record.title || '未命名内容'}</strong>
        <SyncButton className="sync-icon" aria-label="上一处冲突" disabled={disabled || offset === 0}
          onClick={() => setIndex(offset - 1)}><ChevronLeft size={16} /></SyncButton>
        <span aria-live="polite">{offset + 1} / {records.length}</span>
        <SyncButton className="sync-icon" aria-label="下一处冲突" disabled={disabled || offset + 1 >= records.length}
          onClick={() => setIndex(offset + 1)}><ChevronRight size={16} /></SyncButton>
      </nav>
      <AnimatePresence mode="wait" initial={false}>
        <motion.div key={record.id} className="sync-compare-panel" initial={{ opacity: 0 }} animate={{ opacity: 1 }}
          exit={{ opacity: 0 }} transition={reduced ? { duration: 0 } : SPRING_SNAPPY}>
          <Comparison record={record} />
        </motion.div>
      </AnimatePresence>
      <footer className="sync-resolution">
        <p className="sync-note" role="status">{busy ? '正在保存选择…' :
          '保留双方时，原条目采用云端版本，本机内容另存为一篇文档。'}</p>
        <div>
          <SyncButton className="sync-secondary" disabled={disabled} onClick={() => void choose('keep_local')}
            title="用本机版本覆盖云端"><Laptop size={14} />保留本机</SyncButton>
          <SyncButton className="sync-secondary" disabled={disabled} onClick={() => void choose('use_remote')}
            title="用云端版本替换本机内容"><Cloud size={14} />采用云端</SyncButton>
          <SyncButton className="sync-primary" disabled={disabled} onClick={() => void choose('keep_both')}>
            <CopyPlus size={14} />保留双方副本
          </SyncButton>
        </div>
      </footer>
    </>}
  </>
}

export function ConflictResolverModal(props: ConflictResolverModalProps) {
  return <SyncDialog wide open={props.open} onClose={props.onClose} icon={GitCompareArrows} title="比较与合并"
    description={props.state.conflictCount ? `云端与本机存在 ${props.state.conflictCount} 处内容差异` : '查看本机与云端的内容差异'}>
    <Resolver {...props} />
  </SyncDialog>
}
