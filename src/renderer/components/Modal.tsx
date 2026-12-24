import type { ReactNode } from 'react'
import * as Dialog from '@radix-ui/react-dialog'
import { ArrowDown, ArrowUp, CornerDownLeft } from 'lucide-react'
import { motion, useReducedMotion } from 'motion/react'
import { SPRING_MODAL } from '../motion'
import { useWorkspace } from '../stores/workspaceStore'

export function ModalFrame({ title, children, className = '' }: {
  title: string; children: ReactNode; className?: string
}) {
  const showModal = useWorkspace(state => state.showModal)
  const reduced = useReducedMotion()
  return <Dialog.Root open onOpenChange={open => { if (!open) showModal(null) }}>
    <Dialog.Portal>
      <Dialog.Overlay asChild>
        <motion.div className="backdrop" initial={{ opacity: 0 }} animate={{ opacity: 1 }}
          transition={reduced ? { duration: 0 } : SPRING_MODAL} />
      </Dialog.Overlay>
      <Dialog.Content asChild aria-describedby={undefined} onOpenAutoFocus={event => {
        const field = (event.currentTarget as HTMLElement).querySelector<HTMLInputElement>('input')
        if (field) { event.preventDefault(); field.focus() }
      }}>
        <motion.div className={'modal ' + className} initial={reduced ? false : { opacity: 0, y: -9, scale: .98 }}
          animate={{ opacity: 1, y: 0, scale: 1 }} transition={SPRING_MODAL}>
          <Dialog.Title className="sr-only">{title}</Dialog.Title>
          {children}
        </motion.div>
      </Dialog.Content>
    </Dialog.Portal>
  </Dialog.Root>
}

export function ModalKeys({ action = '打开', children }: { action?: string; children?: ReactNode }) {
  return <div className="modal-footer">
    <div className="mr-auto flex items-center gap-2">{children}</div>
    <span><kbd><ArrowUp size={11} /></kbd><kbd><ArrowDown size={11} /></kbd>选择</span>
    <span><kbd><CornerDownLeft size={11} /></kbd>{action}</span>
  </div>
}

export function EscapeKey() {
  return <Dialog.Close aria-label="关闭弹窗"><kbd>Esc</kbd></Dialog.Close>
}
