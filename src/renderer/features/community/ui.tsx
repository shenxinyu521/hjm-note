import type { ComponentProps, ReactNode } from 'react'
import { motion, useReducedMotion } from 'motion/react'
import type { FeedbackCategory } from '../../../shared/contracts/community'
import { SPRING_PANEL, SPRING_SNAPPY } from '../../motion'

export const categoryLabels: Record<FeedbackCategory, string> = {
  bug: 'Bug 反馈', feature: '功能建议', ux: '体验问题', other: '其他'
}

export function useCommunityMotion() {
  const reduced = useReducedMotion()
  return {
    reduced,
    snappy: reduced ? { duration: 0 } : SPRING_SNAPPY,
    panel: reduced ? { duration: 0 } : SPRING_PANEL,
    initial: reduced ? false as const : { opacity: 0, scale: .97, y: 4 },
    visible: { opacity: 1, scale: 1, y: 0 }
  }
}

export function Button(props: ComponentProps<typeof motion.button>) {
  const { reduced, snappy } = useCommunityMotion()
  return <motion.button type="button" transition={snappy}
    whileTap={reduced || props.disabled ? undefined : { scale: .97 }} {...props} />
}

export function Choice({ name, label, checked, disabled, onChange, children }: {
  name: string
  label: string
  checked: boolean
  disabled?: boolean
  onChange: () => void
  children: ReactNode
}) {
  const { reduced, snappy } = useCommunityMotion()
  // Motion makes pressable labels tabbable. The native radio owns keyboard focus.
  return <motion.label className="cm-choice" tabIndex={-1} data-selected={checked} transition={snappy}
    whileTap={reduced || disabled ? undefined : { scale: .97 }}>
    <input className="sr-only" type="radio" name={name} aria-label={label}
      checked={checked} disabled={disabled} onChange={onChange} />
    {checked && <motion.span className="cm-choice-fill" layoutId={reduced ? undefined : name} transition={snappy} />}
    {children}
  </motion.label>
}

const dateFormat = new Intl.DateTimeFormat('zh-CN', {
  year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false
})

export function Timestamp({ value, relative = false }: { value: number; relative?: boolean }) {
  const date = new Date(value)
  const full = dateFormat.format(date)
  const minutes = Math.floor((Date.now() - value) / 60_000)
  const label = !relative ? full : minutes < 1 ? '刚刚' : minutes < 60 ? minutes + ' 分钟前'
    : minutes < 1440 ? Math.floor(minutes / 60) + ' 小时前' : date.toLocaleDateString('zh-CN')
  return <time dateTime={date.toISOString()} title={full}>{label}</time>
}
