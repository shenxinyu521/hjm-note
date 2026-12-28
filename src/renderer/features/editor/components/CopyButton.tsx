import { useEffect, useState } from 'react'
import { AnimatePresence, motion, useReducedMotion } from 'motion/react'
import { Check, Copy, TriangleAlert, type LucideIcon } from 'lucide-react'
import { SPRING_SNAPPY } from '../../../motion'
import { copyText } from '../clipboard'

interface Props {
  label: string
  text: string | (() => string)
  icon?: LucideIcon
  menu?: boolean
  className?: string
}

export function CopyButton({ label, text, icon = Copy, menu, className = '' }: Props) {
  const [copied, setCopied] = useState<boolean>()
  const reduced = useReducedMotion()
  useEffect(() => {
    if (copied === undefined) return
    const timer = setTimeout(() => setCopied(undefined), 1600)
    return () => clearTimeout(timer)
  }, [copied])
  const Icon = copied === undefined ? icon : copied ? Check : TriangleAlert
  const title = copied === undefined ? label : copied ? '已复制' : '复制失败'
  const transition = reduced ? { duration: 0 } : SPRING_SNAPPY
  return <motion.button type="button" title={title} aria-label={title} data-copied={copied}
    className={(menu ? 'ed-item ' : 'ed-tool ') + 'ed-copy ' + className}
    whileTap={reduced ? undefined : { scale: .97 }} transition={transition}
    onClick={async () => setCopied(await copyText(typeof text === 'function' ? text() : text))}>
    <span className={menu ? 'ed-tile' : undefined}>
      <AnimatePresence initial={false} mode="wait">
        <motion.span key={title} initial={{ opacity: 0, scale: reduced ? 1 : .8 }}
          animate={{ opacity: 1, scale: 1 }} exit={{ opacity: 0 }} transition={transition}>
          <Icon size={menu ? 16 : 14} />
        </motion.span>
      </AnimatePresence>
    </span>
    <span aria-live="polite" className={menu ? undefined : 'ed-visually-hidden'}>{title}</span>
  </motion.button>
}
