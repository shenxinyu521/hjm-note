import { useId, useRef, type KeyboardEvent, type ReactNode } from 'react'
import * as Dialog from '@radix-ui/react-dialog'
import { AnimatePresence, motion, useReducedMotion, type HTMLMotionProps } from 'motion/react'
import { X, type LucideIcon } from 'lucide-react'
import { SPRING_MODAL, SPRING_SNAPPY } from '../../motion'
import './portability.css'

export function useEntrance() {
  const reduced = useReducedMotion()
  return {
    transition: reduced ? { duration: 0 } : SPRING_SNAPPY,
    initial: reduced ? { opacity: 1 } : { opacity: 0, scale: .97, y: 4 },
    animate: { opacity: 1, scale: 1, y: 0 },
    exit: reduced ? { opacity: 0 } : { opacity: 0, scale: .98, y: 2 }
  }
}

export function Button({ className = '', ...props }: HTMLMotionProps<'button'>) {
  const reduced = useReducedMotion()
  return <motion.button type="button" className={'pt-button ' + className}
    whileTap={reduced || props.disabled ? undefined : { scale: .97 }}
    transition={reduced ? { duration: 0 } : SPRING_SNAPPY} {...props} />
}

interface FrameProps {
  open: boolean
  onClose: () => void
  title: string
  description?: string
  icon: LucideIcon
  className: string
  children: ReactNode
  busy?: boolean
  confirm?: boolean
}

export function Frame({ open, onClose, title, description, icon: Icon, className, children, busy, confirm }: FrameProps) {
  const reduced = useReducedMotion()
  const transition = reduced ? { duration: 0 } : SPRING_MODAL
  const previous = useRef<HTMLElement | null>(null)
  return <AnimatePresence>
    {open && <Dialog.Root key="frame" open onOpenChange={value => { if (!value && !busy) onClose() }}>
      <Dialog.Portal>
        <Dialog.Overlay asChild>
          <motion.div className={'pt-shade' + (confirm ? ' pt-front' : '')} initial={{ opacity: 0 }}
            animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={transition} />
        </Dialog.Overlay>
        <Dialog.Content asChild role={confirm ? 'alertdialog' : 'dialog'}
          onOpenAutoFocus={event => {
            previous.current = document.activeElement instanceof HTMLElement ? document.activeElement : null
            if (event.currentTarget instanceof HTMLElement) {
              const first = event.currentTarget.querySelector<HTMLElement>('[data-pt-initial]:not(:disabled)')
              event.preventDefault()
              const target = first ?? event.currentTarget
              target.focus({ preventScroll: true })
            }
          }}
          onCloseAutoFocus={event => {
            event.preventDefault()
            if (previous.current?.isConnected) previous.current.focus({ preventScroll: true })
          }}
          onEscapeKeyDown={event => {
            if (busy || (event.target instanceof HTMLInputElement && event.target.hasAttribute('data-pt-label'))) {
              event.preventDefault()
            }
          }}
          onInteractOutside={event => { if (busy) event.preventDefault() }}>
          <motion.section className={'pt-scope pt-dialog ' + className + (confirm ? ' pt-front' : '')}
            initial={reduced ? false : { opacity: 0, scale: .97, y: 8 }} transition={transition}
            animate={{ opacity: 1, scale: 1, y: 0 }} exit={reduced ? { opacity: 0 } : { opacity: 0, scale: .98, y: 4 }}>
            <header className="pt-heading">
              <Icon size={18} aria-hidden />
              <Dialog.Title>{title}</Dialog.Title>
              <Dialog.Description className={description ? 'pt-description' : 'sr-only'} title={description}>
                {description || title}
              </Dialog.Description>
              {!confirm && <Button className="pt-icon" aria-label="关闭" title="关闭（Esc）"
                onClick={onClose} disabled={busy}><X size={16} /></Button>}
            </header>
            {children}
          </motion.section>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>}
  </AnimatePresence>
}

export function selectWithKeys(event: KeyboardEvent<HTMLButtonElement>, index: number, length: number) {
  const next = event.key === 'Home' ? 0 : event.key === 'End' ? length - 1 :
    event.key === 'ArrowRight' || event.key === 'ArrowDown' ? (index + 1) % length :
      event.key === 'ArrowLeft' || event.key === 'ArrowUp' ? (index + length - 1) % length : -1
  if (next < 0 || event.altKey || event.metaKey || event.ctrlKey) return
  event.preventDefault()
  const button = event.currentTarget.parentElement?.querySelectorAll('button')[next]
  if (!button?.disabled) { button?.focus(); button?.click() }
}

export interface Choice<T> { value: T; label: string; icon?: LucideIcon }

export function Segments<T extends string>({ items, value, label, onChange, disabled, panelId }: {
  items: readonly Choice<T>[]; value: T; label: string; onChange: (value: T) => void; disabled?: boolean; panelId?: string
}) {
  const id = useId()
  const reduced = useReducedMotion()
  return <div role={panelId ? 'tablist' : 'radiogroup'} aria-label={label} className="pt-segments">
    {items.map(({ value: key, label: text, icon: Icon }, i) => {
      const active = key === value
      return <Button role={panelId ? 'tab' : 'radio'} key={key} disabled={disabled}
        aria-checked={panelId ? undefined : active} aria-selected={panelId ? active : undefined}
        aria-controls={panelId} id={panelId && panelId + '-' + key} aria-label={text}
        data-pt-initial={panelId && active ? true : undefined} tabIndex={active ? 0 : -1}
        onClick={() => onChange(key)} onKeyDown={event => selectWithKeys(event, i, items.length)}>
        {active && <motion.span className="pt-pill" layoutId={reduced ? undefined : 'pt-selection-' + id}
          transition={reduced ? { duration: 0 } : SPRING_SNAPPY} />}
        {Icon && <Icon size={14} aria-hidden />}<span>{text}</span>
      </Button>
    })}
  </div>
}
