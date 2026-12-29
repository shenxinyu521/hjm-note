import { startTransition, useCallback, useEffect, useOptimistic, useRef, useState, type Ref } from 'react'
import {
  autoUpdate, flip, FloatingFocusManager, FloatingPortal, offset, shift, useClick, useDismiss,
  useFloating, useInteractions, useMergeRefs, useRole
} from '@floating-ui/react'
import { ArrowUpRight, Bell, CheckCheck, Inbox, RefreshCw } from 'lucide-react'
import { AnimatePresence, motion } from 'motion/react'
import type {
  CommunityApi, NotificationActionType, NotificationInboxResponse, NotificationItem, NotificationKind
} from '../../../shared/contracts/community'
import { Button, Timestamp, useCommunityMotion } from './ui'
import './community.css'

export interface NotificationBellProps {
  api?: CommunityApi
  signedIn: boolean
  /** Increment after sync to refresh in the background. */
  refreshToken?: number
  onAction?: (action: { type: NotificationActionType; payload: string | null }) => void
  ref?: Ref<HTMLButtonElement>
}

const labels: Record<NotificationKind, string> = {
  announcement: '公告', release: '版本更新', feedback_reply: '反馈回复', billing: '余额变动', system: '系统'
}

function withRead(inbox: NotificationInboxResponse, id: string | null): NotificationInboxResponse {
  const items = inbox.items.map(item => item.read || (id !== null && item.id !== id) ? item : { ...item, read: true })
  // The server count can exceed the number of rows returned. Reapplying a pending read is idempotent.
  const changed = inbox.items.some(item => item.id === id && !item.read)
  return { items, unreadCount: id === null ? 0 : Math.max(0, inbox.unreadCount - Number(changed)) }
}

export function NotificationBell({ api, signedIn, ...props }: NotificationBellProps) {
  if (!signedIn || !api) return null
  return <SignedInBell api={api} {...props} />
}

function SignedInBell({ api, refreshToken, onAction, ref }: Omit<NotificationBellProps, 'signedIn'> & { api: CommunityApi }) {
  const [open, setOpen] = useState(false)
  const [inbox, setInbox] = useState<NotificationInboxResponse>({ items: [], unreadCount: 0 })
  const [{ items, unreadCount }, showRead] = useOptimistic(inbox, withRead)
  const [refreshing, setRefreshing] = useState(true)
  const request = useRef(0)
  const { initial, visible, snappy, reduced } = useCommunityMotion()
  const { context, refs, floatingStyles } = useFloating({
    open, onOpenChange: setOpen, placement: 'bottom-end', strategy: 'fixed', transform: false,
    middleware: [offset(8), flip(), shift({ padding: 12 })], whileElementsMounted: autoUpdate
  })
  const trigger = useMergeRefs([refs.setReference, ref])
  const { getReferenceProps, getFloatingProps } = useInteractions([
    useClick(context), useDismiss(context), useRole(context, { role: 'dialog' })
  ])

  const refresh = useCallback(async () => {
    const current = ++request.current
    setRefreshing(true)
    try {
      const result = await api.listNotifications()
      if (request.current === current) setInbox(result)
    } catch {
      // A background refresh must never interrupt writing or discard the last good inbox.
    } finally {
      if (request.current === current) setRefreshing(false)
    }
  }, [api])

  useEffect(() => {
    void refresh()
    window.addEventListener('focus', refresh)
    return () => {
      request.current++
      window.removeEventListener('focus', refresh)
    }
  }, [refresh, refreshToken])

  function markRead(id: string | null) {
    startTransition(async () => {
      showRead(id)
      try {
        if (id === null) await api.markAllNotificationsRead()
        else await api.markNotificationRead(id)
        // Ignore any older snapshot still in flight when the server acknowledges the read.
        request.current++
        setRefreshing(false)
        setInbox(current => withRead(current, id))
      } catch {
        // React drops the optimistic change when this transition settles.
      }
    })
  }

  function activate(item: NotificationItem) {
    if (!item.read) markRead(item.id)
    if (item.actionType === 'none') return
    setOpen(false)
    onAction?.({ type: item.actionType, payload: item.actionPayload })
  }

  const title = unreadCount ? '消息通知（' + unreadCount + ' 条未读）' : '消息通知'
  return <>
    <Button className="cm-bell-trigger no-drag" ref={trigger} aria-label={title} title={title} {...getReferenceProps()}>
      <Bell size={16} aria-hidden />
      {unreadCount > 0 && <motion.span className="cm-badge" aria-hidden key={unreadCount}
        initial={reduced ? false : { scale: .8 }} animate={{ scale: 1 }} transition={snappy}>
        {unreadCount > 99 ? '99+' : unreadCount}
      </motion.span>}
    </Button>
    <AnimatePresence>
      {open && <FloatingPortal>
        <FloatingFocusManager context={context} modal={false}>
          <motion.section ref={refs.setFloating} style={floatingStyles} className="cm-inbox no-drag"
            aria-label="消息通知" {...getFloatingProps()} initial={initial} animate={visible}
            exit={{ opacity: 0 }} transition={snappy}>
            <header className="cm-inbox-head">
              <h2>消息通知</h2>
              <Button className="cm-icon" aria-label="刷新消息" title="刷新消息" aria-busy={refreshing}
                onClick={() => void refresh()}>
                <motion.span animate={{ rotate: refreshing && !reduced ? 180 : 0 }} transition={snappy}>
                  <RefreshCw size={14} />
                </motion.span>
              </Button>
              {unreadCount > 0 && <Button className="cm-text-button" onClick={() => markRead(null)}>
                <CheckCheck size={15} />全部已读
              </Button>}
            </header>
            <div className="cm-messages" aria-busy={refreshing}>
              {items.length === 0 && <div className="cm-empty" role="status">
                <Inbox size={25} />
                <p>{refreshing ? '正在读取消息…' : '暂无新消息，全站公告与反馈回复会第一时间出现在这里'}</p>
              </div>}
              {items.map(item => <Button key={item.id} className="cm-message" data-unread={!item.read}
                onClick={() => activate(item)}>
                {!item.read && <span className="cm-dot" aria-label="未读" role="img" />}
                <span className="cm-message-meta">
                  <span className="cm-tag">{labels[item.kind]}</span>
                  <Timestamp value={item.createdAt} relative />
                  {item.actionType !== 'none' && <ArrowUpRight size={14} aria-hidden />}
                </span>
                <strong>{item.title}</strong>
                <span className="cm-message-body" title={item.body}>{item.body}</span>
              </Button>)}
            </div>
          </motion.section>
        </FloatingFocusManager>
      </FloatingPortal>}
    </AnimatePresence>
  </>
}
