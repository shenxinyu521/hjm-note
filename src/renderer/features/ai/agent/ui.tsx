import { useEffect, useId, useState, type ComponentProps, type ReactNode } from 'react'
import { AnimatePresence, motion, useReducedMotion } from 'motion/react'
import { Check, ChevronRight, Copy, ListOrdered, Orbit } from 'lucide-react'
import type { AgentMode } from '../../../../shared/contracts/agent'
import { SPRING_MODAL, SPRING_PANEL, SPRING_SNAPPY } from '../../../motion'

export function useAgentMotion() {
  const reduced = useReducedMotion()
  const instant = { duration: 0 }
  return {
    reduced, panel: reduced ? instant : SPRING_PANEL, modal: reduced ? instant : SPRING_MODAL,
    snappy: reduced ? instant : SPRING_SNAPPY,
    entrance: reduced ? false as const : { opacity: 0, scale: 0.97, y: 4 },
    visible: { opacity: 1, scale: 1, y: 0 }
  }
}

export function Button({ className = '', ...props }: ComponentProps<typeof motion.button>) {
  const { reduced, snappy } = useAgentMotion()
  return <motion.button type="button" className={'ag-btn ' + className}
    whileTap={reduced || props.disabled ? undefined : { scale: .97 }} transition={snappy} {...props} />
}

export function IconButton({ label, className = '', ...props }: ComponentProps<typeof Button> & { label: string }) {
  return <Button className={'ag-icon ' + className} title={label} aria-label={label} {...props} />
}

export function CopyButton({ text, label }: { text: string; label: string }) {
  const [state, setState] = useState<'copied' | 'error' | null>(null)
  useEffect(() => {
    if (!state) return
    const timer = setTimeout(() => setState(null), 1800)
    return () => clearTimeout(timer)
  }, [state])
  return <Button className="ag-copy" title={label} aria-label={label} onClick={async () => {
    try { await navigator.clipboard.writeText(text); setState('copied') }
    catch { setState('error') }
  }}>
    {state === 'copied' ? <Check size={13} /> : <Copy size={13} />}
    <span aria-live="polite">{state === 'copied' ? '已复制' : state === 'error' ? '复制失败' : '复制'}</span>
  </Button>
}

export function Reveal({ open, children, onOpened }: {
  open: boolean; children: ReactNode; onOpened?: () => void
}) {
  const { reduced, snappy } = useAgentMotion()
  return <AnimatePresence initial={false}>
    {open && <motion.div className="ag-reveal"
      initial={reduced ? false : { height: 0, opacity: 0 }} animate={{ height: 'auto', opacity: 1 }}
      exit={{ height: 0, opacity: 0 }} transition={snappy} onAnimationComplete={open ? onOpened : undefined}>
      {children}
    </motion.div>}
  </AnimatePresence>
}

export function Disclosure({ label, children }: { label: ReactNode; children: ReactNode }) {
  const [open, setOpen] = useState(false)
  return <>
    <Button className="ag-disclosure" aria-expanded={open} onClick={() => setOpen(!open)}>
      <ChevronRight size={13} />{label}
    </Button>
    <Reveal open={open}>{children}</Reveal>
  </>
}

export function ModeSwitch({ value, onChange, disabled, label = '执行模式' }: {
  value: AgentMode
  onChange: (mode: AgentMode) => void
  disabled?: boolean
  label?: string
}) {
  const id = useId()
  const { reduced, snappy } = useAgentMotion()
  return <div role="group" className="ag-mode" aria-label={label}>
    {(['agent', 'plan'] as const).map(mode => {
      const agent = mode === 'agent'
      const Icon = agent ? Orbit : ListOrdered
      return <Button key={mode} disabled={disabled} aria-pressed={value === mode} onClick={() => onChange(mode)}
        title={agent ? '直接调研并执行' : '先出计划，批准后执行'}>
        {mode === value && <motion.span className="ag-pill" layoutId={reduced ? undefined : id} transition={snappy} />}
        <Icon size={13} />{agent ? 'Agent' : 'Plan'}
      </Button>
    })}
  </div>
}

export function compactCount(n: number) {
  const unit = n >= 1_000_000 ? 1_000_000 : n >= 1_000 ? 1_000 : 1
  return String(Math.round(n / unit * 10) / 10) + (unit === 1_000_000 ? 'M' : unit === 1_000 ? 'K' : '')
}

export function composing(event: { isComposing: boolean; keyCode: number }) {
  return event.isComposing || event.keyCode === 229
}
