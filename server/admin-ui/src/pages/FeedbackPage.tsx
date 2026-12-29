import { useEffect, useState } from 'react'
import { AnimatePresence } from 'motion/react'
import { ImageIcon, Inbox, Paperclip, Search, Send, X, ZoomIn } from 'lucide-react'
import {
  feedbackCategories, feedbackStatuses,
  type AdminUpdateFeedbackInput, type FeedbackAttachment, type FeedbackCategory, type FeedbackStatus, type FeedbackTicket
} from '../../../../src/shared/contracts/community'
import { errorMessage, type AdminClient } from '../api/adminClient'
import { Overlay } from '../components/Overlay'
import {
  Badge, Button, FormError, IconButton, LoadNotice, PageTitle, Pagination, RefreshButton, Segments, SelectField, useNotice
} from '../components/ui'
import { usePagedList } from '../components/usePagedList'
import { useAction } from '../components/useRequest'
import { feedbackStatusLabels as statuses } from '../utils/community'
import { formatBytes, formatDate } from '../utils/format'

const categories = { bug: 'Bug', feature: '建议', ux: '体验', other: '其他' }
const tones = { open: 'accent', in_progress: 'accent', resolved: 'success', closed: 'neutral' } as const
const statusOptions = feedbackStatuses.map(value => ({ value, label: statuses[value] }))
const statusFilters = [{ value: 'all', label: '全部' }, ...statusOptions] as const
const categoryFilters = [
  { value: 'all', label: '全部类型' }, ...feedbackCategories.map(value => ({ value, label: categories[value] }))
] as const
const initialFilters: { q: string; status?: FeedbackStatus; category?: FeedbackCategory } = {
  q: '', status: undefined, category: undefined
}

function StatusBadge({ status }: { status: FeedbackStatus }) {
  return <Badge tone={tones[status]} dot>{statuses[status]}</Badge>
}

function Screenshot({ client, file }: { client: AdminClient; file: FeedbackAttachment }) {
  const [src, setSrc] = useState('')
  const [error, setError] = useState('')
  const [attempt, retry] = useState(0)
  const [open, setOpen] = useState(false)
  useEffect(() => {
    let disposed = false
    let objectUrl = ''
    setSrc('')
    setError('')
    void client.fetchAttachmentBlobUrl(file.url).then(url => {
      if (disposed) URL.revokeObjectURL(url)
      else {
        objectUrl = url
        setSrc(url)
      }
    }, (cause: unknown) => {
      if (!disposed) setError(errorMessage(cause))
    })
    return () => {
      disposed = true
      if (objectUrl) URL.revokeObjectURL(objectUrl)
    }
  }, [client, file.url, attempt])

  if (error) return <Button className="secondary screenshot" title={error} onClick={() => retry(attempt + 1)}>
    <ImageIcon size={16} />重新加载
  </Button>
  if (!src) return <span className="screenshot hint" role="status"><ImageIcon size={16} />加载中…</span>
  return <>
    <Button className="plain screenshot" aria-label={`查看大图：${file.filename}`} onClick={() => setOpen(true)}>
      <img src={src} alt={file.filename} onError={() => setError('无法显示截图')} />
      <ZoomIn size={16} />
    </Button>
    <AnimatePresence>
      {open && <Overlay variant="lightbox" title={file.filename} description={formatBytes(file.sizeBytes)}
        close={() => setOpen(false)}>
        <img src={src} alt={file.filename} />
      </Overlay>}
    </AnimatePresence>
  </>
}

export function FeedbackDrawer({ client, ticket, close, saved }: {
  client: AdminClient; ticket: FeedbackTicket; close: () => void; saved: (next: FeedbackTicket) => void
}) {
  const [status, setStatus] = useState(ticket.status)
  const [reply, setReply] = useState(ticket.adminReply ?? '')
  const action = useAction()
  const notify = useNotice()
  const patch: AdminUpdateFeedbackInput = {}
  if (status !== ticket.status) patch.status = status
  if (reply.trim() !== (ticket.adminReply?.trim() ?? '')) patch.adminReply = reply.trim() || null
  const dirty = Object.keys(patch).length > 0
  const sendsMessage = Boolean(patch.adminReply) || patch.status === 'resolved'

  return <Overlay variant="drawer" title="反馈详情" description={formatDate(ticket.createdAt)}
    close={close} pending={action.pending}>
    <div className="stack ticket-detail">
      <div>
        <div className="flex gap-2"><Badge>{categories[ticket.category]}</Badge><StatusBadge status={ticket.status} /></div>
        <h3>{ticket.title}</h3>
        <p className="ops-copy">{ticket.description}</p>
      </div>
      <dl className="ticket-meta">
        <dt>提交用户</dt><dd>{ticket.userDisplayName || '未设置昵称'}</dd>
        <dt>{ticket.userEmail ? '用户邮箱' : '用户 ID'}</dt><dd>{ticket.userEmail || ticket.userId}</dd>
        <dt>客户端版本</dt><dd>{ticket.clientVersion || '未提供'}</dd>
        <dt>系统环境</dt><dd>{ticket.osInfo || '未提供'}</dd>
      </dl>
      {ticket.attachments.length > 0 && <div className="screenshots" role="group" aria-label="反馈截图">
        {ticket.attachments.map(file => <Screenshot key={file.id} client={client} file={file} />)}
      </div>}
      <form className="ticket-form" noValidate onSubmit={event => {
        event.preventDefault()
        if (!dirty) return
        void action.run(async () => {
          saved(await client.updateFeedback(ticket.id, patch))
          notify(sendsMessage ? '反馈已保存，已通知用户' : '反馈已保存')
        })
      }}>
        <fieldset className="stack" disabled={action.pending}>
          <SelectField label="处理状态" value={status} options={statusOptions}
            onChange={next => { setStatus(next); action.setError('') }} />
          <label className="field">
            <span className="field-head">站长回复{ticket.repliedAt !== null && <small>上次回复 {formatDate(ticket.repliedAt)}</small>}</span>
            <textarea aria-label="站长回复" className="ops-text" maxLength={5000} value={reply}
              placeholder="向用户说明处理进展或解决办法" onChange={event => { setReply(event.target.value); action.setError('') }} />
          </label>
          <p className="field-hint">填写新回复或标记为已解决时，系统会自动发送站内信。</p>
          <FormError message={action.error} />
          <div className="dialog-actions">
            <Button className="secondary" disabled={action.pending} onClick={close}>取消</Button>
            <Button type="submit" className="primary" disabled={!dirty || action.pending}>
              <Send size={14} />{action.pending ? '保存中…' : dirty && !sendsMessage ? '保存更改' : '保存并通知用户'}
            </Button>
          </div>
        </fieldset>
      </form>
    </div>
  </Overlay>
}

function unresolved(status: FeedbackStatus) {
  return status === 'open' || status === 'in_progress'
}

export function FeedbackPage({ client, onOpenCountChange }: {
  client: AdminClient; onOpenCountChange?: (count: number) => void
}) {
  const [search, setSearch] = useState('')
  const [selected, setSelected] = useState<FeedbackTicket | null>(null)
  const list = usePagedList(client, initialFilters, query => client.listFeedback(query))
  const { data, query, change } = list
  useEffect(() => {
    const q = search.trim()
    if (q === query.q) return
    const timer = window.setTimeout(() => change({ q }), 300)
    return () => window.clearTimeout(timer)
  }, [search, query.q, change])
  useEffect(() => {
    if (data) onOpenCountChange?.(data.openCount)
  }, [data, onOpenCountChange])

  function saved(next: FeedbackTicket) {
    setSelected(null)
    if (selected && data) {
      const delta = Number(unresolved(next.status)) - Number(unresolved(selected.status))
      const removed = query.status && next.status !== query.status
      list.setData({
        ...data, openCount: Math.max(0, data.openCount + delta),
        total: removed ? Math.max(0, data.total - 1) : data.total,
        items: removed ? data.items.filter(item => item.id !== next.id)
          : data.items.map(item => item.id === next.id ? { ...item, ...next } : item)
      })
    }
    list.reload()
  }

  const filtered = query.q || query.category || query.status
  return <>
    <PageTitle title="问题反馈">
      <div className="flex items-center gap-3">
        {data && <Badge tone={data.openCount ? 'accent' : 'neutral'}>未处理 {data.openCount}</Badge>}
        <RefreshButton {...list} />
      </div>
    </PageTitle>
    <div className="feedback-filters">
      <Segments label="工单状态" options={statusFilters} value={query.status ?? 'all'}
        onChange={status => change({ status: status === 'all' ? undefined : status, q: search.trim() })} />
      <SelectField label="反馈类型" compact value={query.category ?? 'all'} options={categoryFilters}
        onChange={category => change({ category: category === 'all' ? undefined : category, q: search.trim() })} />
      <div className="input-shell">
        <Search size={16} />
        <input id="feedback-search" aria-label="搜索反馈" placeholder="搜索反馈关键词" value={search}
          onChange={event => setSearch(event.target.value)} />
        {search && <IconButton label="清空搜索" onClick={() => setSearch('')}><X size={14} /></IconButton>}
      </div>
    </div>
    <section className="card table-card" aria-label="反馈工单" aria-busy={list.loading}>
      <div className="scroll-table">
        <table className="ops-table tickets">
          <thead><tr>
            <th>标题与分类</th><th>提交用户</th><th>状态</th><th>客户端版本</th><th>附件</th><th>提交时间</th>
          </tr></thead>
          <tbody>
            {data?.items.map(ticket => <tr key={ticket.id} onClick={() => setSelected(ticket)}>
              <td>
                <Button className="plain ticket-title" title={ticket.title} aria-haspopup="dialog">
                  <span className="truncate">{ticket.title}</span>
                </Button>
                <Badge>{categories[ticket.category]}</Badge>
              </td>
              <td>
                <b className="block truncate">{ticket.userDisplayName || '未设置昵称'}</b>
                <span className="block truncate hint" title={ticket.userEmail}>{ticket.userEmail || ticket.userId}</span>
              </td>
              <td><StatusBadge status={ticket.status} /></td>
              <td className="truncate" data-label="客户端版本">{ticket.clientVersion || '—'}</td>
              <td><span className="flex items-center gap-1 muted" aria-label={`${ticket.attachments.length} 个附件`}>
                <Paperclip size={13} />{ticket.attachments.length}
              </span></td>
              <td className="muted">{formatDate(ticket.createdAt)}</td>
            </tr>)}
          </tbody>
        </table>
      </div>
      {(list.error || !data) && <div className="table-message"><LoadNotice state={list} /></div>}
      {data && !data.items.length && !list.error && <div className="empty">
        <Inbox size={26} /><h3>{filtered ? '没有匹配的反馈' : '暂无问题反馈'}</h3>
        {filtered && <Button className="small secondary" onClick={() => {
          setSearch('')
          change(initialFilters)
        }}>清除筛选</Button>}
      </div>}
      <Pagination {...list.pagination} unit="条反馈" />
    </section>
    <AnimatePresence>
      {selected && <FeedbackDrawer key={selected.id} ticket={selected} client={client}
        saved={saved} close={() => setSelected(null)} />}
    </AnimatePresence>
  </>
}
