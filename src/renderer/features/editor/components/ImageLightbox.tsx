import * as Dialog from '@radix-ui/react-dialog'
import { AnimatePresence, motion, useReducedMotion } from 'motion/react'
import { X } from 'lucide-react'
import { SPRING_MODAL } from '../../../motion'
import { isComposing, ToolButton } from './Popover'

export interface ImageLightboxProps {
  src: string
  alt?: string
  caption?: string
  open: boolean
  onClose: () => void
}

export function ImageLightbox({ src, alt = '', caption, open, onClose }: ImageLightboxProps) {
  const reduced = useReducedMotion()
  const transition = reduced ? { duration: 0 } : SPRING_MODAL
  return <AnimatePresence>
    {open && <Dialog.Root open onOpenChange={value => { if (!value) onClose() }}>
      <Dialog.Portal forceMount>
        <Dialog.Overlay asChild forceMount>
          <motion.div className="ed-lightbox-shade" initial={{ opacity: 0 }} animate={{ opacity: 1 }}
            exit={{ opacity: 0 }} transition={transition} />
        </Dialog.Overlay>
        <Dialog.Content asChild forceMount aria-describedby={undefined}
          onEscapeKeyDown={event => { if (isComposing(event)) event.preventDefault() }}>
          <motion.div className="ed-lightbox" initial={{ opacity: 0, scale: reduced ? 1 : 0.92 }}
            animate={{ opacity: 1, scale: 1 }} exit={{ opacity: 0, scale: reduced ? 1 : 0.96 }} transition={transition}>
            <Dialog.Title className="ed-visually-hidden">{caption || alt || '图片预览'}</Dialog.Title>
            <ToolButton label="关闭预览" icon={X} onClick={onClose} />
            <img alt={alt} src={src} draggable={false} />
            {caption && <p>{caption}</p>}
          </motion.div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>}
  </AnimatePresence>
}
