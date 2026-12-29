import { useRef, type ReactNode } from 'react'
import * as Dialog from '@radix-ui/react-dialog'
import { motion, useReducedMotion } from 'motion/react'
import { X } from 'lucide-react'
import { Button, FormError, IconButton, SPRING_MODAL, SPRING_PANEL } from './ui'

interface OverlayProps {
  title: string
  description?: string
  variant?: 'modal' | 'drawer' | 'palette' | 'lightbox'
  pending?: boolean
  close: () => void
  children: ReactNode
}

export function Overlay({ title, description, variant = 'modal', pending, close, children }: OverlayProps) {
  const reduce = useReducedMotion()
  const previous = useRef(document.activeElement)
  const drawer = variant === 'drawer'
  const from = reduce ? { opacity: 0 } : drawer ? { x: '100%' } : { y: 8, scale: 0.97, opacity: 0 }
  return <Dialog.Root open onOpenChange={open => { if (!open && !pending) close() }}>
    <Dialog.Portal>
      {/* Dialog.Overlay injects a scroll-lock stylesheet. Keep the backdrop in the
          external CSS and let Dialog.Content manage focus and outside dismissal. */}
      <motion.div aria-hidden className="veil" data-variant={variant} initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}
        transition={SPRING_MODAL} />
      <Dialog.Content asChild {...(!description && { 'aria-describedby': undefined })}
        onOpenAutoFocus={event => {
          const input = event.currentTarget instanceof HTMLElement
            ? event.currentTarget.querySelector<HTMLElement>('input:not([disabled]), [data-autofocus]') : null
          if (input) { event.preventDefault(); input.focus() }
        }}
        onCloseAutoFocus={event => {
          // A command may already have moved focus to its destination while this dialog was exiting.
          event.preventDefault()
          if (document.activeElement === document.body && previous.current instanceof HTMLElement && previous.current.isConnected) {
            previous.current.focus({ preventScroll: true })
          }
        }}>
        <motion.div className={`overlay ${variant}`} initial={from} animate={{ x: 0, y: 0, opacity: 1, scale: 1 }}
          exit={from} transition={drawer ? SPRING_PANEL : SPRING_MODAL}>
          <div className={variant === 'palette' ? 'sr-only' : 'overlay-heading'}>
            <div className="min-w-0">
              <Dialog.Title>{title}</Dialog.Title>
              {description && <Dialog.Description>{description}</Dialog.Description>}
            </div>
            {variant !== 'palette' && <IconButton label="关闭" disabled={pending} onClick={close}><X size={17} /></IconButton>}
          </div>
          {children}
        </motion.div>
      </Dialog.Content>
    </Dialog.Portal>
  </Dialog.Root>
}

export function ConfirmDialog({ title, description, close, children, pending, action, danger = false, error, onAccept }:
  Omit<OverlayProps, 'variant'> & { action: string; danger?: boolean; error?: string; onAccept: () => void }) {
  return <Overlay title={title} description={description} close={close} pending={pending}>
    <div className="stack">
      <div className="dialog-copy">{children}</div>
      <FormError message={error ?? ''} />
      <div className="dialog-actions">
        <Button data-autofocus className="secondary" disabled={pending} onClick={close}>取消</Button>
        <Button className={danger ? 'destructive' : 'primary'} disabled={pending} onClick={onAccept}>
          {pending ? '处理中…' : action}
        </Button>
      </div>
    </div>
  </Overlay>
}
