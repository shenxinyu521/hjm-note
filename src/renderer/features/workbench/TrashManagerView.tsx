import { useEffect, useState } from 'react'
import { AnimatePresence, motion, useReducedMotion } from 'motion/react'
import { ArrowUpRight, RotateCcw, Star, Trash2, X } from 'lucide-react'
import { displayTitle } from '../../../shared/text'
import type { DocumentDetail, DocumentSummary } from '../../../shared/types'
import { PageIcon, formatDate } from '../../components/common'
import { SPRING_SNAPPY } from '../../motion'
import { workbenchApi, errorMessage } from './api'
import { useSplitStore } from './splitStore'
import { WorkbenchDialog, WorkbenchSearch } from './WorkbenchDialog'

interface ManagerProps {
  documents?: DocumentSummary[]
  onDocumentsChange?: (docs: DocumentSummary[]) => void
}

export interface TrashManagerViewProps extends ManagerProps {
  onRestored?: (doc: DocumentDetail) => void
}
export interface FavoritesManagerViewProps extends ManagerProps {
  onOpen?: (id: string) => void
}

type Action = { kind: 'empty' } | { kind: 'restore' | 'purge' | 'unfavorite'; doc: DocumentSummary }
type Confirmation = { kind: 'empty' } | { kind: 'purge'; doc: DocumentSummary }

function DocumentManager({ favorites, documents, onOpen, onRestored, onDocumentsChange }:
  TrashManagerViewProps & FavoritesManagerViewProps & { favorites?: boolean }) {
  const [local, setLocal] = useState<{ base?: DocumentSummary[]; rows: DocumentSummary[] }>()
  const [error, setError] = useState('')
  const [query, setQuery] = useState('')
  const [confirm, setConfirm] = useState<Confirmation>()
  const [pending, setPending] = useState<Action>()
  const [reload, setReload] = useState(0)
  const [status, setStatus] = useState('')
  const reduced = useReducedMotion()
  const title = favorites ? '收藏夹' : '回收站'
  const Glyph = favorites ? Star : Trash2
  const source = local && local.base === documents ? local.rows : documents
  const rows = (source ?? []).filter(doc => favorites ? doc.deletedAt === null && doc.isFavorite : doc.deletedAt !== null)
    .sort((a, b) => (b.deletedAt ?? b.updatedAt) - (a.deletedAt ?? a.updatedAt))
  const phrase = query.trim().toLowerCase()
  const parents = new Map(source?.map(doc => [doc.id, displayTitle(doc.title)]))
  const visible = rows.filter(doc => pending?.kind !== 'empty' && pending?.doc.id !== doc.id &&
    (displayTitle(doc.title).toLowerCase().includes(phrase) || doc.tags.some(tag => tag.name.toLowerCase().includes(phrase))))
  const count = pending?.kind === 'empty' ? 0 : rows.length - Number(rows.some(doc => doc.id === pending?.doc.id))

  useEffect(() => {
    if (documents && !reload) return
    let live = true
    void window.hjmnote.documents.listTree(true).then(docs => {
      if (live) {
        setLocal({ base: documents, rows: docs })
        if (documents) setReload(0)
        setError('')
      }
    }, reason => { if (live) setError(errorMessage(reason)) })
    return () => { live = false }
  }, [documents, reload])

  async function run(action: Action) {
    if (pending) return
    setError('')
    setStatus('')
    setPending(action)
    setConfirm(undefined)
    const api = window.hjmnote.documents
    try {
      let restored: DocumentDetail | undefined
      if (action.kind === 'empty') {
        const result = await workbenchApi().emptyTrash()
        setStatus('已永久删除 ' + result.deletedCount + ' 篇文档')
      } else if (action.kind === 'purge') {
        await api.permanentDelete(action.doc.id)
        setStatus('已永久删除文档')
      } else if (action.kind === 'restore') {
        restored = await api.restore(action.doc.id)
        setStatus('已恢复「' + displayTitle(action.doc.title) + '」')
      } else {
        await api.update(action.doc.id, { isFavorite: false })
        setStatus('已取消收藏')
      }
      // A restore/purge can include descendants in the same trash batch. Re-read the actual result.
      const docs = await api.listTree(true)
      setLocal({ base: documents, rows: docs })
      onDocumentsChange?.(docs)
      if (restored) onRestored?.(restored)
    } catch (reason) { setError(errorMessage(reason)) }
    finally { setPending(undefined) }
  }

  function open(doc: DocumentSummary) {
    if (onOpen) onOpen(doc.id)
    else useSplitStore.getState().openTab({ id: doc.id, kind: 'document', refId: doc.id, title: doc.title })
  }

  const prompt = confirm?.kind === 'purge' ? '永久删除「' + displayTitle(confirm.doc.title) + '」？' : '清空回收站？'

  return <section className="wb-manager" aria-label={title}>
    <div className="wb-manager-inner">
      <header className="wb-manager-head">
        <Glyph size={21} /><h2>{title}</h2>
        <span className="wb-manager-count">{Math.max(0, count)}</span>
        {!favorites && <button className="wb-action wb-empty-trash" disabled={!rows.length || !!pending}
          onClick={() => setConfirm({ kind: 'empty' })}>清空回收站</button>}
      </header>
      <WorkbenchSearch label={'搜索' + title + '中的标题或标签'} value={query} setValue={setQuery} />
      <span className="sr-only" role="status">{status}</span>
      {error && <div className="wb-error" role="alert">{error}
        <button className="wb-action" onClick={() => setReload(value => value + 1)}>刷新列表</button>
      </div>}
      <ul aria-busy={!!pending || !source} aria-label={title + '文档'}>
        <AnimatePresence initial={false}>
          {visible.map(doc => {
            const name = displayTitle(doc.title)
            const time = doc.deletedAt ?? doc.updatedAt
            return <motion.li key={doc.id} className="wb-manager-row"
              initial={reduced ? false : { opacity: 0, y: 4 }} animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, height: 0 }} transition={reduced ? { duration: 0 } : SPRING_SNAPPY}>
              <PageIcon icon={doc.icon} size={17} />
              <div className="wb-manager-info">
                {favorites ? <button type="button" title={name} className="wb-open-favorite" onClick={() => open(doc)}>
                  <span className="wb-clip">{name}</span><ArrowUpRight size={13} /></button> :
                  <span className="wb-clip" title={name}>{name}</span>}
                <div className="wb-manager-meta">
                  {doc.parentId && parents.get(doc.parentId) && <span className="wb-clip">{parents.get(doc.parentId)}</span>}
                  <time dateTime={new Date(time).toISOString()}>{favorites ? '更新于 ' : '删除于 '}{formatDate(time)}</time>
                </div>
              </div>
              <div className="wb-manager-actions">
                {favorites ? <button disabled={!!pending} className="wb-icon wb-star" title="取消收藏"
                  aria-label={'取消收藏 ' + name} onClick={() => void run({ kind: 'unfavorite', doc })}>
                  <Star size={16} fill="currentColor" />
                </button> : <>
                  <button className="wb-icon wb-restore" disabled={!!pending} title="恢复" aria-label={'恢复 ' + name}
                    onClick={() => void run({ kind: 'restore', doc })}>
                    <RotateCcw size={14} /><span>恢复</span>
                  </button>
                  <button className="wb-icon wb-danger" disabled={!!pending} title="永久删除" aria-label={'永久删除 ' + name}
                    onClick={() => setConfirm({ kind: 'purge', doc })}><Trash2 size={15} /></button>
                </>}
              </div>
            </motion.li>
          })}
        </AnimatePresence>
      </ul>
      {!visible.length && !error && <div className="wb-blank">
        <Glyph size={26} />
        {!source ? '正在读取文档…' : phrase && rows.length ? '没有匹配的文档' :
          favorites ? '为常用文档点亮星标，就能在这里找到它们' : '回收站是空的'}
        {phrase && <button className="wb-action" onClick={() => setQuery('')}><X size={13} />清除搜索条件</button>}
      </div>}
    </div>
    <WorkbenchDialog confirm open={!!confirm} onClose={() => setConfirm(undefined)} title={prompt}>
      <div className="wb-confirm-heading"><Trash2 size={18} /><h3 title={prompt}>{prompt}</h3></div>
      <p>{confirm?.kind === 'purge' ? '此文档和与它一同移入回收站的子页面将被永久删除，无法恢复。' :
        `回收站中的全部 ${rows.length} 篇文档将被永久删除，包括当前搜索范围外的文档。此操作无法撤销。`}</p>
      <footer>
        <button className="wb-action" data-wb-autofocus onClick={() => setConfirm(undefined)}>取消</button>
        <button className="wb-action wb-danger" onClick={() => { if (confirm) void run(confirm) }}>
          {confirm?.kind === 'empty' ? '清空回收站' : '永久删除'}
        </button>
      </footer>
    </WorkbenchDialog>
  </section>
}

export function TrashManagerView(props: TrashManagerViewProps) {
  return <DocumentManager {...props} />
}

export function FavoritesManagerView(props: FavoritesManagerViewProps) {
  return <DocumentManager {...props} favorites />
}
