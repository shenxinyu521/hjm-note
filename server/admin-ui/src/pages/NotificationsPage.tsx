import { useEffect, useState } from 'react'
import { AnimatePresence } from 'motion/react'
import { History, Mail, Undo2 } from 'lucide-react'
import type { AdminNotificationRow, NotificationScope } from '../../../../src/shared/contracts/community'
import type { AdminClient } from '../api/adminClient'
import { NotificationComposer } from '../components/NotificationComposer'
import { ConfirmDialog } from '../components/Overlay'
import { Badge, Button, LoadNotice, PageTitle, Pagination, RefreshButton, Segments, useNotice } from '../components/ui'
import { usePagedList } from '../components/usePagedList'
import { useAction } from '../components/useRequest'
import { broadcastKindLabels, notificationKindLabels } from '../utils/community'
import { formatDate } from '../utils/format'

const scopes = [
  { value: 'all', label: '全部' }, { value: 'broadcast', label: '全站公告' }, { value: 'user', label: '定向消息' }
] as const
const initial: { scope?: NotificationScope } = {}

function NotificationRow({ row, now, recall }: { row: AdminNotificationRow; now: number; recall: () => void }) {
  const direct = row.scope === 'user'
  const recalled = row.status === 'recalled'
  const expired = row.expiresAt !== null && row.expiresAt <= now
  const target = row.targetUserEmail || row.targetUserId || '未提供收件人'

  return <tr>
    <td>
      <div className="flex gap-2 items-center">
        <Badge tone={direct ? 'neutral' : 'accent'}>{direct ? '定向消息' : '全站公告'}</Badge>
        <Badge>{(direct ? notificationKindLabels : broadcastKindLabels)[row.kind]}</Badge>
      </div>
      {direct && <span className="block truncate hint" title={target}>{target}</span>}
    </td>
    <td>
      <b className="block truncate" title={row.title}>{row.title}</b>
      <span className="block truncate hint" title={row.body}>{row.body}</span>
    </td>
    <td>{row.readCount.toLocaleString()} 人</td>
    <td>
      <Badge dot tone={recalled || expired ? 'neutral' : 'success'}>{recalled ? '已撤回' : expired ? '已过期' : '生效中'}</Badge>
    </td>
    <td className="muted">
      {formatDate(row.createdAt)}
      <span className="block hint">{row.expiresAt === null ? '永久有效' : `至 ${formatDate(row.expiresAt)}`}</span>
    </td>
    <td>
      {!recalled && !expired && <Button className="plain small danger-text" aria-label={`撤回「${row.title}」`} onClick={recall}>
        <Undo2 size={13} />撤回
      </Button>}
    </td>
  </tr>
}

export function NotificationsPage({ client, onDirty }: { client: AdminClient; onDirty?: (dirty: boolean) => void }) {
  const list = usePagedList(client, initial, query => client.listNotifications(query))
  const { query, data } = list
  const [selected, setSelected] = useState<AdminNotificationRow | null>(null)
  const [now, setNow] = useState(Date.now)
  const recall = useAction()
  const notify = useNotice()

  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 30_000)
    return () => window.clearInterval(timer)
  }, [])

  function published(row: AdminNotificationRow) {
    if (query.page !== 1 || query.scope === 'user') {
      list.change({ scope: 'broadcast' })
      return
    }
    list.setData(current => current && { items: [row, ...current.items], total: current.total + 1 })
    list.reload()
  }

  function confirmRecall() {
    if (!selected) return
    void recall.run(async () => {
      const updated = await client.recallNotification(selected.id)
      list.setData(current => current && {
        ...current, items: current.items.map(row => row.id === updated.id ? updated : row)
      })
      setSelected(null)
      notify('通知已撤回')
      list.reload()
    })
  }

  return <>
    <PageTitle title="消息通知"><RefreshButton {...list} /></PageTitle>
    <NotificationComposer scope="broadcast" client={client} onDirty={onDirty} published={published} />
    <section id="notification-history" tabIndex={-1} className="card table-card notification-history"
      aria-label="历史通知与已读统计" aria-busy={list.loading}>
      <div className="card-heading">
        <h2><History size={18} />历史通知与已读统计</h2>
        <Segments label="通知范围" options={scopes} value={query.scope ?? 'all'}
          onChange={scope => list.change({ scope: scope === 'all' ? undefined : scope })} />
      </div>
      <div className="scroll-table">
        <table className="ops-table notifications">
          <thead><tr><th>范围与类型</th><th>标题与内容</th><th>已读人数</th><th>状态</th><th>发布时间</th>
            <th><span className="sr-only">操作</span></th></tr></thead>
          <tbody>
            {data?.items.map(row => <NotificationRow key={row.id} row={row} now={now}
              recall={() => { recall.setError(''); setSelected(row) }} />)}
          </tbody>
        </table>
      </div>
      {(list.error || !data) && <div className="table-message"><LoadNotice state={list} /></div>}
      {data && !data.items.length && !list.error && <div className="empty"><Mail size={26} />暂无通知记录</div>}
      <Pagination {...list.pagination} unit="条通知" />
    </section>
    <AnimatePresence>
      {selected && <ConfirmDialog title="撤回通知？" action="确认撤回" danger error={recall.error}
        pending={recall.pending} onAccept={confirmRecall} close={() => setSelected(null)}>
        撤回后，{selected.scope === 'broadcast' ? '所有用户' : selected.targetUserEmail || '该用户'}将无法在消息中心查看「{selected.title}」。
      </ConfirmDialog>}
    </AnimatePresence>
  </>
}
