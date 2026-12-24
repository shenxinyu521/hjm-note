import { useRef, type ReactNode } from 'react'
import * as Dialog from '@radix-ui/react-dialog'
import { AnimatePresence, motion, useReducedMotion } from 'motion/react'
import { Search, X } from 'lucide-react'
import { SPRING_MODAL } from '../../motion'

interface WorkbenchDialogProps {
  open: boolean
  onClose: () => void
  title: string
  confirm?: boolean
  children: ReactNode
}

export function WorkbenchDialog({ open, title, onClose, confirm, children }: WorkbenchDialogProps) {
  const reduced = useReducedMotion()
  const restore = useRef<HTMLElement | null>(null)
  const transition = reduced ? { duration: 0 } : SPRING_MODAL
  return <AnimatePresence>
    {open && <Dialog.Root key="workbench-dialog" open onOpenChange={value => { if (!value) onClose() }}>
      <Dialog.Portal>
        <Dialog.Overlay asChild>
          <motion.div className="wb-backdrop" initial={{ opacity: 0 }} animate={{ opacity: 1 }}
            exit={{ opacity: 0 }} transition={transition} />
        </Dialog.Overlay>
        <Dialog.Content asChild aria-describedby={undefined} role={confirm ? 'alertdialog' : 'dialog'}
          onOpenAutoFocus={event => {
            restore.current = document.activeElement instanceof HTMLElement ? document.activeElement : null
            const target = event.currentTarget instanceof HTMLElement ?
              event.currentTarget.querySelector<HTMLElement>('[data-wb-autofocus]') : null
            if (target) { event.preventDefault(); target.focus() }
          }}
          onCloseAutoFocus={event => {
            event.preventDefault()
            if (restore.current?.isConnected) restore.current.focus({ preventScroll: true })
          }}>
          <motion.div className={'wb-modal ' + (confirm ? 'wb-confirm' : 'wb-templates')}
            initial={reduced ? false : { scale: .97, y: 8, opacity: 0 }} animate={{ scale: 1, y: 0, opacity: 1 }}
            exit={{ scale: .98, opacity: 0, y: 4 }} transition={transition}>
            <Dialog.Title className="sr-only">{title}</Dialog.Title>
            {children}
          </motion.div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>}
  </AnimatePresence>
}

export function WorkbenchSearch({ value, setValue, label, autoFocus }: {
  value: string; setValue: (value: string) => void; label: string; autoFocus?: boolean
}) {
  return <div className="wb-search">
    <Search size={15} />
    <input type="text" aria-label={label} placeholder={label} data-wb-autofocus={autoFocus || undefined}
      value={value} onChange={event => setValue(event.target.value)} />
    {value && <button type="button" className="wb-icon" aria-label="清除搜索"
      onClick={event => {
        event.currentTarget.parentElement?.querySelector('input')?.focus()
        setValue('')
      }}><X size={13} /></button>}
  </div>
}
