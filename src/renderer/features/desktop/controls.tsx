import { useId, useRef, type KeyboardEvent, type ReactNode } from 'react'
import * as Dialog from '@radix-ui/react-dialog'
import { AnimatePresence, LayoutGroup, motion, useReducedMotion } from 'motion/react'
import { SPRING_MODAL, SPRING_SNAPPY } from '../../motion'
import './controls.css'

export function useSnappy() {
  return useReducedMotion() ? { duration: 0 } : SPRING_SNAPPY
}

interface ModalProps {
  open: boolean
  title: string
  onClose: () => void
  children: ReactNode
  className: string
  standalone?: boolean
}

export function DesktopDialog({ open, title, onClose, children, className, standalone }: ModalProps) {
  const reduced = useReducedMotion()
  const group = useId()
  const restore = useRef<HTMLElement | null>(null)
  const transition = reduced ? { duration: 0 } : standalone ? SPRING_SNAPPY : SPRING_MODAL
  return <AnimatePresence>
    {open && <Dialog.Root open key={group} onOpenChange={value => { if (!value) onClose() }}>
      <Dialog.Portal>
        {!standalone && <Dialog.Overlay asChild>
          <motion.div className="ds-backdrop" initial={{ opacity: 0 }} animate={{ opacity: 1 }}
            exit={{ opacity: 0 }} transition={transition} />
        </Dialog.Overlay>}
        <Dialog.Content asChild aria-describedby={undefined}
          onEscapeKeyDown={event => {
            if (event.isComposing || event.keyCode === 229 ||
              (event.target instanceof HTMLElement && event.target.dataset.recording)) event.preventDefault()
          }}
          onOpenAutoFocus={event => {
            restore.current = document.activeElement instanceof HTMLElement ? document.activeElement : null
            const target = event.currentTarget instanceof HTMLElement &&
              event.currentTarget.querySelector<HTMLElement>('[data-ds-focus]')
            if (target) { event.preventDefault(); target.focus({ preventScroll: true }) }
          }}
          onCloseAutoFocus={event => {
            event.preventDefault()
            if (restore.current?.isConnected) restore.current.focus({ preventScroll: true })
          }}>
          <motion.div className={'ds-surface ' + className} data-standalone={standalone || undefined}
            initial={reduced || standalone ? false : { scale: .97, y: 4, opacity: 0 }}
            animate={{ scale: 1, y: 0, opacity: 1 }}
            exit={standalone ? { opacity: 0 } : { scale: .98, y: 4, opacity: 0 }}
            transition={transition}>
            <Dialog.Title className="sr-only">{title}</Dialog.Title>
            <LayoutGroup id={group}>{children}</LayoutGroup>
          </motion.div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>}
  </AnimatePresence>
}

interface ToggleProps {
  label: string
  checked: boolean
  disabled?: boolean
  onChange: (next: boolean) => void
}

export function Toggle({ label, checked, disabled, onChange }: ToggleProps) {
  const transition = useSnappy()
  return <motion.button type="button" className="ds-toggle" role="switch" aria-label={label}
    aria-checked={checked} aria-disabled={disabled} onClick={() => { if (!disabled) onChange(!checked) }}>
    <motion.span initial={false} animate={{ x: checked ? 15 : 0 }} transition={transition} />
  </motion.button>
}

interface SegmentsProps<T extends string> {
  label: string
  options: readonly { id: T; label: string; icon?: ReactNode }[]
  value: T
  onChange: (next: T) => void
  disabled?: boolean
}

export function Segments<T extends string>({ label, options, value, onChange, disabled }: SegmentsProps<T>) {
  const id = useId()
  const transition = useSnappy()
  function navigate(event: KeyboardEvent<HTMLDivElement>) {
    const current = options.findIndex(option => option.id === value)
    const offsets: Record<string, number> = {
      ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1, Home: -current, End: options.length - 1 - current
    }
    const offset = offsets[event.key]
    if (disabled || offset === undefined) return
    event.preventDefault()
    const index = (current + offset + options.length) % options.length
    event.currentTarget.querySelectorAll('button')[index]?.focus()
    onChange(options[index]!.id)
  }
  return <div role="radiogroup" aria-label={label} className="ds-segments" onKeyDown={navigate}>
    {options.map(option => <button type="button" role="radio" key={option.id} aria-checked={option.id === value}
      aria-disabled={disabled} tabIndex={option.id === value ? 0 : -1}
      onClick={() => { if (!disabled) onChange(option.id) }}>
      {option.id === value && <motion.span className="ds-segment-pill" layoutId={id} transition={transition} />}
      {option.icon}{option.label}
    </button>)}
  </div>
}
