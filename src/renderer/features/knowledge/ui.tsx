import type { ComponentProps, ReactNode } from 'react'
import { motion, useReducedMotion } from 'motion/react'
import { RefreshCw } from 'lucide-react'
import { SPRING_SNAPPY } from '../../motion'
import { PageIcon } from '../../components/common'
import { displayTitle } from '../../../shared/text'

export function usePop() {
  const reduced = useReducedMotion()
  return {
    initial: { opacity: 0, y: reduced ? 0 : 4, scale: reduced ? 1 : 0.97 },
    animate: { opacity: 1, y: 0, scale: 1 },
    exit: { opacity: 0, y: reduced ? 0 : 2, scale: reduced ? 1 : 0.98 },
    transition: reduced ? { duration: 0 } : SPRING_SNAPPY
  }
}

export function Action({ label, className = '', ...props }: ComponentProps<typeof motion.button> & { label: string }) {
  const reduced = useReducedMotion()
  return <motion.button type="button" className={'kn-action ' + className} aria-label={label} title={label}
    whileTap={reduced ? undefined : { scale: 0.97 }} transition={SPRING_SNAPPY} {...props} />
}

export function PageLabel({ icon, title, children }: { icon: string | null; title: string; children?: ReactNode }) {
  return <span className="kn-page">
    <PageIcon icon={icon} size={14} /><span className="kn-ellipsis">{displayTitle(title)}</span>{children}
  </span>
}

export function Retry({ retry }: { retry: () => void }) {
  return <Action className="kn-retry" label="重新加载" onClick={retry}><RefreshCw size={13} />重新加载</Action>
}
