import { useEffect, useId, useRef, useState, type ComponentProps, type KeyboardEvent } from 'react'
import * as Dialog from '@radix-ui/react-dialog'
import { Cloud, History, MessageSquarePlus, X } from 'lucide-react'
import { AnimatePresence, motion } from 'motion/react'
import type { CommunityApi, FeedbackTicket } from '../../../shared/contracts/community'
import { FeedbackForm } from './FeedbackForm'
import { FeedbackHistory } from './FeedbackHistory'
import { useFeedbackImages } from './FeedbackImages'
import { Button, useCommunityMotion } from './ui'
import './community.css'

export interface FeedbackModalProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  api?: CommunityApi
  signedIn: boolean
  initialTab?: 'submit' | 'history'
  focusTicketId?: string | null
  onOpenCloudLogin?: () => void
}

const tabs = [
  { id: 'submit', label: '提交反馈', Icon: MessageSquarePlus },
  { id: 'history', label: '我的反馈', Icon: History }
] as const

function CloseButton() {
  return <Dialog.Close asChild>
    <Button className="cm-icon" aria-label="关闭反馈" title="关闭（Esc）"><X size={16} /></Button>
  </Dialog.Close>
}

function FeedbackWorkspace({ api, initialTab = 'submit', focusTicketId = null }: {
  api: CommunityApi
  initialTab?: FeedbackModalProps['initialTab']
  focusTicketId?: string | null
}) {
  const id = useId()
  const [tab, setTab] = useState(focusTicketId ? 'history' : initialTab)
  const [created, setCreated] = useState<FeedbackTicket | null>(null)
  const [submitting, setSubmitting] = useState(false)
  const historyTab = useRef<HTMLButtonElement>(null)
  const { reduced, snappy } = useCommunityMotion()
  const images = useFeedbackImages(api, submitting || tab !== 'submit')
  const target = created?.id ?? focusTicketId

  useEffect(() => {
    setTab(focusTicketId ? 'history' : initialTab)
    setCreated(null)
  }, [initialTab, focusTicketId])

  useEffect(() => {
    if (created) historyTab.current?.focus({ preventScroll: true })
  }, [created])

  function selectTab(next: 'submit' | 'history') {
    if (next === 'submit') setCreated(null)
    setTab(next)
  }

  function navigate(event: KeyboardEvent<HTMLDivElement>) {
    if (submitting) return
    const { key } = event
    const next = key === 'Home' ? 'submit' : key === 'End' ? 'history'
      : key === 'ArrowLeft' || key === 'ArrowRight' ? (tab === 'submit' ? 'history' : 'submit') : null
    if (!next) return
    event.preventDefault()
    document.getElementById(id + '-' + next)?.focus()
    selectTab(next)
  }

  function onCreated(ticket: FeedbackTicket) {
    images.clear()
    setCreated(ticket)
    setTab('history')
  }

  return <FeedbackSurface {...images.events}>
    <Dialog.Title className="sr-only">问题反馈</Dialog.Title>
    <header className="cm-head">
      <div className="cm-tabs" role="tablist" aria-label="问题反馈" onKeyDown={navigate}>
        {tabs.map(({ id: value, label, Icon }) => <Button key={value} role="tab" id={id + '-' + value}
          ref={value === 'history' ? historyTab : undefined} aria-selected={tab === value}
          aria-controls={id + '-' + value + '-panel'} tabIndex={tab === value ? 0 : -1}
          data-cm-initial={value === 'history' && tab === value ? '' : undefined}
          disabled={submitting} onClick={() => selectTab(value)}>
          <Icon size={16} aria-hidden />{label}
          {tab === value && <motion.span className="cm-tab-line" layoutId={reduced ? undefined : id} transition={snappy} />}
        </Button>)}
      </div>
      <CloseButton />
    </header>
    <div className="cm-panel" role="tabpanel" hidden={tab !== 'submit'}
      aria-labelledby={id + '-submit'} id={id + '-submit-panel'}>
      <FeedbackForm key={created?.id} active={tab === 'submit'} api={api} images={images}
        submitting={submitting} setSubmitting={setSubmitting} onCreated={onCreated} />
    </div>
    <div className="cm-panel" role="tabpanel" hidden={tab !== 'history'}
      aria-labelledby={id + '-history'} id={id + '-history-panel'}>
      {tab === 'history' && <FeedbackHistory key={target} api={api} created={created} focusTicketId={target} />}
    </div>
  </FeedbackSurface>
}

function FeedbackSurface(props: ComponentProps<typeof motion.section>) {
  const { reduced, initial, visible, panel } = useCommunityMotion()
  const previous = useRef<HTMLElement | null>(null)
  return <Dialog.Content forceMount asChild aria-describedby={undefined}
    onOpenAutoFocus={event => {
      previous.current = document.activeElement instanceof HTMLElement ? document.activeElement : null
      const first = (event.target as HTMLElement).querySelector<HTMLElement>('[data-cm-initial]')
      if (first) { event.preventDefault(); first.focus({ preventScroll: true }) }
    }}
    onCloseAutoFocus={event => {
      if (previous.current?.isConnected) {
        event.preventDefault()
        previous.current.focus({ preventScroll: true })
      }
    }}
    onEscapeKeyDown={event => { if (event.isComposing || event.keyCode === 229) event.preventDefault() }}>
    <motion.section className="cm-dialog no-drag" initial={initial} animate={visible}
      exit={reduced ? { opacity: 0 } : { opacity: 0, scale: .98, y: 4 }} transition={panel} {...props} />
  </Dialog.Content>
}

export function FeedbackModal({ open, onOpenChange, api, signedIn, initialTab, focusTicketId, onOpenCloudLogin }: FeedbackModalProps) {
  const { reduced, panel } = useCommunityMotion()
  return <Dialog.Root open={open} onOpenChange={onOpenChange}>
    <AnimatePresence>
      {open && <Dialog.Portal forceMount>
        <Dialog.Overlay forceMount asChild>
          <motion.div className="cm-backdrop" initial={reduced ? false : { opacity: 0 }}
            animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={panel} />
        </Dialog.Overlay>
        {signedIn && api ? <FeedbackWorkspace api={api} initialTab={initialTab} focusTicketId={focusTicketId} />
          : <FeedbackSurface>
            <header className="cm-head">
              <Dialog.Title>问题反馈</Dialog.Title>
              <CloseButton />
            </header>
            <div className="cm-login">
              <span className="cm-mark"><Cloud size={24} /></span>
              {signedIn ? <p>反馈服务暂不可用，请稍后重试。</p> : <>
                <strong>登录后即可提交反馈</strong>
                <p>你可以随时查看处理进度，站长回复后会第一时间收到站内通知。</p>
                <Button className="cm-primary" data-cm-initial disabled={!onOpenCloudLogin}
                  onClick={onOpenCloudLogin}>登录 HJM·Cloud</Button>
              </>}
            </div>
          </FeedbackSurface>}
      </Dialog.Portal>}
    </AnimatePresence>
  </Dialog.Root>
}
