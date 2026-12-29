import { useEffect, useId, useRef, useState } from 'react'
import { CheckCircle2, ChevronRight, ImageOff, MessagesSquare, Reply } from 'lucide-react'
import { AnimatePresence, motion } from 'motion/react'
import type { CommunityApi, FeedbackAttachment, FeedbackStatus, FeedbackTicket } from '../../../shared/contracts/community'
import { Button, categoryLabels, Timestamp, useCommunityMotion } from './ui'

const statusLabels: Record<FeedbackStatus, string> = {
  open: '待处理', in_progress: '处理中', resolved: '已解决', closed: '已关闭'
}

function Screenshot({ api, attachment }: { api: CommunityApi; attachment: FeedbackAttachment }) {
  const { filename, id, mimeType } = attachment
  const [url, setUrl] = useState<string | null>()
  const [expanded, setExpanded] = useState(false)
  const [retry, setRetry] = useState(0)
  const { reduced, snappy } = useCommunityMotion()
  useEffect(() => {
    let current = true
    setUrl(undefined)
    // Never render the remote ticket URL. Only the authenticated bridge can supply a preview.
    void api.getFeedbackAttachmentDataUrl(id).then(data => {
      if (current) setUrl(data?.startsWith('data:' + mimeType + ';base64,') ? data : null)
    }).catch(() => { if (current) setUrl(null) })
    return () => { current = false }
  }, [api, id, mimeType, retry])

  if (url === undefined) return <span className="cm-shot cm-caption">载入截图…</span>
  if (!url) return <Button className="cm-shot cm-caption" onClick={() => setRetry(value => value + 1)}
    aria-label={'重新加载截图 ' + filename}><ImageOff size={16} />重新加载</Button>
  return <Button className="cm-shot" aria-expanded={expanded} aria-label={(expanded ? '缩小' : '放大') + '截图 ' + filename}
    layout={reduced ? false : 'position'} transition={snappy} onClick={() => setExpanded(!expanded)}>
    <img src={url} alt={filename} onError={() => setUrl(null)} />
  </Button>
}

function Ticket({ api, ticket, expanded, onToggle }: {
  api: CommunityApi
  ticket: FeedbackTicket
  expanded: boolean
  onToggle: () => void
}) {
  const id = useId()
  const card = useRef<HTMLElement>(null)
  const { reduced, snappy } = useCommunityMotion()
  useEffect(() => {
    if (expanded) card.current?.scrollIntoView({ block: 'nearest' })
  }, [expanded])

  return <article ref={card} className="cm-ticket" data-expanded={expanded}>
    <Button className="cm-summary" aria-expanded={expanded} aria-controls={expanded ? id : undefined}
      onClick={onToggle}>
      <motion.span animate={{ rotate: expanded ? 90 : 0 }} transition={snappy}>
        <ChevronRight size={15} aria-hidden />
      </motion.span>
      <span className="cm-ticket-heading">
        <strong>{ticket.title}</strong>
        <span className="cm-ticket-meta">
          <span className="cm-tag">{categoryLabels[ticket.category]}</span>
          <Timestamp value={ticket.createdAt} />
        </span>
      </span>
      <span className="cm-status" data-status={ticket.status}>{statusLabels[ticket.status]}</span>
    </Button>
    <AnimatePresence initial={false}>
      {expanded && <motion.div className="cm-details" id={id} transition={snappy}
        initial={reduced ? false : { height: 0, opacity: 0 }} animate={{ height: 'auto', opacity: 1 }}
        exit={{ height: 0, opacity: 0 }}>
        <div>
          <p>{ticket.description}</p>
          {ticket.attachments.length > 0 && <div className="cm-shots">
            {ticket.attachments.map(attachment => <Screenshot key={attachment.id} api={api} attachment={attachment} />)}
          </div>}
          {ticket.adminReply && <section className="cm-reply">
            <header><Reply size={15} /><strong>站长回复</strong>
              {ticket.repliedAt !== null && <Timestamp value={ticket.repliedAt} />}
            </header>
            <p>{ticket.adminReply}</p>
          </section>}
        </div>
      </motion.div>}
    </AnimatePresence>
  </article>
}

export function FeedbackHistory({ api, created, focusTicketId }: {
  api: CommunityApi
  created: FeedbackTicket | null
  focusTicketId: string | null
}) {
  const [items, setItems] = useState<FeedbackTicket[]>()
  const [expanded, setExpanded] = useState(focusTicketId)
  const [error, setError] = useState(false)
  const [retry, setRetry] = useState(0)
  useEffect(() => {
    let current = true
    setError(false)
    void api.listMyFeedback().then(result => {
      if (current) setItems(result.items)
    }).catch(() => { if (current) setError(true) })
    return () => { current = false }
  }, [api, retry])

  // A successful write can reach the client before it appears in the history feed.
  const tickets = items ?? []
  const rows = created && !tickets.some(ticket => ticket.id === created.id) ? [created, ...tickets] : tickets
  return <div className="cm-history">
    {created && <p className="cm-sent" role="status"><CheckCircle2 size={16} />反馈已提交，收到回复后会在消息中心通知你。</p>}
    {error && <p className="cm-retry" role="alert">
      暂时无法加载反馈记录<Button className="cm-text-button" onClick={() => setRetry(value => value + 1)}>重试</Button>
    </p>}
    {!error && !rows.length && !(items && focusTicketId) && <div className="cm-empty" role="status">
      <MessagesSquare size={26} />
      <p>{items ? '还没有反馈记录，提交后可以在这里查看处理进度。' : '正在读取反馈记录…'}</p>
    </div>}
    {items && focusTicketId && !rows.some(ticket => ticket.id === focusTicketId) &&
      <p className="cm-caption" role="status">未找到这条反馈，可能已被移除。</p>}
    {rows.map(ticket => <Ticket key={ticket.id} ticket={ticket} api={api}
      expanded={expanded === ticket.id} onToggle={() => setExpanded(expanded === ticket.id ? null : ticket.id)} />)}
  </div>
}
