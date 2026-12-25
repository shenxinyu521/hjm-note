import { useEffect, useRef, useState } from 'react'
import { CircleAlert, History, RotateCcw, ShieldCheck } from 'lucide-react'
import type { HistoryApi, SnapshotDetail, SnapshotSummary } from '../../../shared/contracts/portability'
import { uuidv7 } from '../../../shared/ids'
import { displayTitle } from '../../../shared/text'
import type { DocumentDetail } from '../../../shared/types'
import { ensureSaved, failureMessage, historyApi, type Flush } from './client'
import { DiffPreview, type HistoryDocument } from './DiffPreview'
import { exactTime, Timeline } from './Timeline'
import { Button, Frame } from './ui'
import './history.css'

// A named checkpoint changes the timeline without changing the document revision.
// Notify the mounted inspector when a separate history dialog commits one.
const checkpoints = new EventTarget()

export interface VersionHistoryPanelProps {
  document: HistoryDocument
  api?: HistoryApi
  flush?: Flush
  onRestored: (document: DocumentDetail) => void | Promise<void>
  startCreating?: boolean
}

export interface VersionHistoryModalProps extends VersionHistoryPanelProps {
  open: boolean
  onClose: () => void
}

function HistoryExplorer(props: VersionHistoryPanelProps | VersionHistoryModalProps) {
  const { document: doc, api, flush, onRestored, startCreating } = props
  const modal = 'open' in props
  const visible = !modal || props.open
  const [entries, setEntries] = useState<SnapshotSummary[]>()
  const [selected, setSelected] = useState<string>()
  const [detail, setDetail] = useState<SnapshotDetail>()
  const [error, setError] = useState('')
  const [feedback, setFeedback] = useState('')
  const [confirm, setConfirm] = useState(false)
  const [pending, setPending] = useState<SnapshotSummary>()
  const [restoring, setRestoring] = useState(false)
  const locked = useRef(false)
  const [refresh, setRefresh] = useState(0)
  const busy = restoring || !!pending
  const preview = modal ? props.open : !!selected
  const activeId = preview ? selected ?? entries?.[0]?.id : undefined
  const snapshot = detail?.id === activeId ? detail : undefined

  useEffect(() => {
    if (modal) return
    function reload() {
      setFeedback('')
      setRefresh(value => value + 1)
    }
    checkpoints.addEventListener(doc.id, reload)
    return () => checkpoints.removeEventListener(doc.id, reload)
  }, [modal, doc.id])

  useEffect(() => {
    if (!visible || busy) return
    let current = true
    void Promise.resolve().then(() => historyApi(api).list(doc.id)).then(list => {
      if (current) setEntries(list)
    }, reason => {
      if (current) setError(failureMessage(reason))
    })
    return () => { current = false }
  }, [doc.id, doc.revision, visible, api, busy, refresh])

  useEffect(() => {
    if (!activeId) return
    let current = true
    void Promise.resolve().then(() => historyApi(api).get(activeId)).then(result => {
      if (!current) return
      if (!result || result.docId !== doc.id) setError('找不到该文档的历史版本')
      else setDetail(result)
    }, reason => {
      if (current) setError(failureMessage(reason))
    })
    return () => { current = false }
  }, [api, activeId, doc.id, refresh])

  function close() {
    if (locked.current) return
    setSelected(undefined)
    setConfirm(false)
    setDetail(undefined)
    setError('')
    if (modal) {
      setFeedback('')
      props.onClose()
    }
  }

  async function create(label: string) {
    if (locked.current) return false
    locked.current = true
    setError('')
    setFeedback('')
    setPending({
      id: uuidv7(), docId: doc.id, createdAt: Date.now(), title: label || doc.title,
      reason: 'manual', wordCount: doc.wordCount
    })
    try {
      await ensureSaved(flush)
      const result = await historyApi(api).create({ docId: doc.id, reason: 'manual', label: label || undefined })
      if (!result) throw new Error('快照未保存，请重试')
      setEntries(items => [result, ...(items ?? []).filter(item => item.id !== result.id)])
      if (modal) checkpoints.dispatchEvent(new Event(doc.id))
      if (preview) setSelected(result.id)
      setFeedback('已创建快照')
      return true
    } catch (reason) {
      setError(failureMessage(reason))
      return false
    } finally {
      setPending(undefined)
      locked.current = false
    }
  }

  async function restore() {
    if (locked.current || !snapshot || snapshot.docId !== doc.id) return
    locked.current = true
    setRestoring(true)
    let committed = false
    setError('')
    setFeedback('')
    try {
      // Never start a restore while the host still has an unsaved draft.
      await ensureSaved(flush)
      const restored = await historyApi(api).restore(snapshot.id)
      committed = true
      setConfirm(false)
      setSelected(undefined)
      setDetail(undefined)
      if (!modal) setFeedback('已恢复版本，原内容已备份')
      await onRestored(restored)
      if (modal) props.onClose()
    } catch (reason) {
      setError(committed ? '版本已恢复，窗口刷新失败。请重新打开文档。' : failureMessage(reason))
    } finally {
      locked.current = false
      setRestoring(false)
    }
  }

  const errorBar = error && <div className="pt-error" role="alert">
    <CircleAlert size={14} /><span>{error}</span>
    {!busy && <Button onClick={() => { setError(''); setRefresh(n => n + 1) }}>重新读取</Button>}
  </div>
  const timeline = (inModal: boolean) => <Timeline inModal={inModal}
    entries={pending ? [pending, ...(entries ?? [])] : entries} busy={busy}
    activeId={activeId} pendingId={pending?.id} onCreate={create} startCreating={startCreating}
    onSelect={id => { setSelected(id); setError(''); setFeedback('') }} />
  return <>
    {!modal && <div className="pt-scope pt-history-panel">
      {timeline(false)}
      {!preview && errorBar}
      {feedback && <div className="pt-toast" role="status">{feedback}</div>}
    </div>}
    <Frame open={preview} onClose={close} busy={busy} title="版本历史" icon={History}
      description={displayTitle(doc.title)} className="pt-history">
      <div className="pt-history-main">
        {timeline(true)}
        <section className="pt-preview" aria-label="快照预览">
          {!confirm && errorBar}
          <DiffPreview snapshot={snapshot} document={doc} />
          {snapshot ? <footer className="pt-footer">
            <div className="pt-feedback" role="status"><ShieldCheck size={15} />{feedback || '恢复前会自动备份当前版本'}</div>
            <Button className="pt-primary" disabled={busy} onClick={() => {
              // A background save may prepend another entry during confirmation.
              setSelected(snapshot.id)
              setError('')
              setConfirm(true)
            }}>
              <RotateCcw size={14} />恢复到此版本
            </Button>
          </footer> : !error && <div className="pt-empty" role="status"><History size={28} />
            {entries?.length === 0 ? '创建首个快照，记录此刻的文稿。' : '正在读取本地快照…'}
          </div>}
        </section>
      </div>
      <Frame open={confirm && !!snapshot} onClose={() => { setConfirm(false); setError('') }}
        title="恢复到此版本？" icon={RotateCcw} className="pt-confirm" confirm busy={restoring}>
        <div className="pt-confirm-copy">
          <strong>{displayTitle(snapshot?.title ?? '')}</strong>
          {snapshot && <time>{exactTime(snapshot.createdAt)}</time>}
          <p>恢复标题和正文前，会先保存当前版本。你可以随时从「恢复前备份」找回。</p>
          {error && <p role="alert" className="pt-error">{error}</p>}
        </div>
        <footer className="pt-footer">
          <Button disabled={restoring} onClick={() => { setConfirm(false); setError('') }} data-pt-initial>取消</Button>
          <Button disabled={restoring} onClick={() => void restore()} className="pt-primary">
            {restoring ? '正在恢复…' : '确认恢复'}
          </Button>
        </footer>
      </Frame>
    </Frame>
  </>
}

export function VersionHistoryPanel(props: VersionHistoryPanelProps) {
  return <HistoryExplorer key={props.document.id} {...props} />
}

export function VersionHistoryModal(props: VersionHistoryModalProps) {
  return <HistoryExplorer key={props.document.id} {...props} />
}
