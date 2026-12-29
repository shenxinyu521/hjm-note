import { createContext, useContext, useEffect, useId, useState, type ComponentProps, type ReactNode } from 'react'
import { AnimatePresence, motion, useReducedMotion } from 'motion/react'
import { Check, ChevronDown, ChevronLeft, ChevronRight, CircleAlert, Eye, EyeOff, RefreshCw } from 'lucide-react'
import { formatPercent, formatTokens, quotaLevel, quotaRatio } from '../utils/format'

export const SPRING_SNAPPY = { type: 'spring', stiffness: 520, damping: 36, mass: 0.7 } as const
export const SPRING_PANEL = { type: 'spring', stiffness: 380, damping: 34, mass: 0.85 } as const
export const SPRING_MODAL = { type: 'spring', stiffness: 460, damping: 34, mass: 0.75 } as const

export function Button({ className = '', ...props }: ComponentProps<typeof motion.button>) {
  const reduce = useReducedMotion()
  return <motion.button type="button" className={`button ${className}`} transition={SPRING_SNAPPY}
    whileTap={reduce || props.disabled ? undefined : { scale: 0.97 }} {...props} />
}

export function IconButton({ label, className = '', ...props }: ComponentProps<typeof Button> & { label: string }) {
  return <Button className={`plain icon-button ${className}`} title={label} aria-label={label} {...props} />
}

export function Switch({ label, checked, onChange, disabled }: {
  label: string
  checked: boolean
  onChange: (value: boolean) => void
  disabled?: boolean
}) {
  const reduce = useReducedMotion()
  return <Button role="switch" aria-checked={checked} aria-label={label} className="switch"
    disabled={disabled} onClick={() => onChange(!checked)}>
    <motion.span initial={false} animate={{ x: checked ? 16 : 0 }} transition={reduce ? { duration: 0 } : SPRING_SNAPPY} />
  </Button>
}

export function TokenPresets({ options, value, onChange, bonus = false }: {
  options: readonly number[]
  value: string
  onChange: (value: string) => void
  bonus?: boolean
}) {
  return <div className="preset-list token-presets" role="group" aria-label={bonus ? '快捷发放加油包' : '每日 Token 额度预设'}>
    {options.map(amount => <Button key={amount} className="secondary small"
      aria-pressed={Number(value) === amount} onClick={() => onChange(String(amount))}>
      {bonus && '+'}{formatTokens(amount)}
    </Button>)}
  </div>
}

export function Badge({ tone = 'neutral', dot, children }: {
  tone?: 'success' | 'danger' | 'neutral' | 'accent'
  dot?: boolean
  children: ReactNode
}) {
  return <span className={`badge ${tone}`}>{dot && <i aria-hidden />}{children}</span>
}

export function Avatar({ name }: { name: string }) {
  return <span className="avatar" aria-hidden>{Array.from(name.trim())[0]?.toUpperCase()}</span>
}

export function Meter({ label, used, total }: { label: string; used: number; total: number }) {
  const ratio = quotaRatio(used, total)
  const reduce = useReducedMotion()
  return <div className="meter" data-level={quotaLevel(used, total)} role="meter" aria-label={label}
    aria-valuemin={0} aria-valuemax={100} aria-valuenow={ratio * 100} aria-valuetext={formatPercent(ratio)}>
    <motion.div initial={false} animate={{ scaleX: ratio }} transition={reduce ? { duration: 0 } : SPRING_PANEL} />
  </div>
}

export function Segments<T extends string>({ label, value, options, onChange, disabled }: {
  label: string
  value: T
  options: readonly { value: T; label: string }[]
  onChange: (value: T) => void
  disabled?: boolean
}) {
  const id = useId()
  return <div className="segments" role="group" aria-label={label}>
    {options.map(option => <Button key={option.value} className="plain segment" disabled={disabled}
      aria-pressed={value === option.value} onClick={() => onChange(option.value)}>
      {value === option.value && <motion.span className="segment-indicator" layoutId={id} transition={SPRING_SNAPPY} />}
      <span className="relative">{option.label}</span>
    </Button>)}
  </div>
}

export function SelectField<T extends string>({ label, value, options, onChange, compact }: {
  label: string
  value: T
  options: readonly { value: T; label: string }[]
  onChange: (value: T) => void
  compact?: boolean
}) {
  return <label className="field">
    <span className={compact ? 'sr-only' : undefined}>{label}</span>
    <span className="select-shell">
      <select aria-label={label} value={value} onChange={event => {
        const choice = options.find(option => option.value === event.currentTarget.value)
        if (choice) onChange(choice.value)
      }}>
        {options.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
      </select>
      <ChevronDown size={14} aria-hidden />
    </span>
  </label>
}

export function Pagination({ page, pages, total, unit, loading, error, onChange }: {
  page: number; pages: number; total?: number; unit: string; loading: boolean; error: string
  onChange: (page: number) => void
}) {
  return <div className="pagination">
    <span aria-live="polite">{total !== undefined ? `共 ${total.toLocaleString()} ${unit}` : error ? '查询失败' : '正在查询…'}</span>
    <div className="flex items-center gap-3">
      <IconButton label="上一页" disabled={loading || page <= 1} onClick={() => onChange(page - 1)}>
        <ChevronLeft size={15} />
      </IconButton>
      <span>{page} / {total !== undefined ? pages : '—'}</span>
      <IconButton label="下一页" disabled={loading || page >= pages} onClick={() => onChange(page + 1)}>
        <ChevronRight size={15} />
      </IconButton>
    </div>
  </div>
}

export function NumberField({ label, unit, value, onChange, ...props }: {
  label: string
  unit?: string
  value: string
  onChange: (value: string) => void
} & Omit<ComponentProps<'input'>, 'onChange' | 'value'>) {
  return <label className="field">
    {label}
    <span className="input-shell">
      <input type="number" inputMode="numeric" value={value} onChange={event => onChange(event.target.value)} {...props} />
      {unit && <span className="suffix">{unit}</span>}
    </span>
  </label>
}

export function PasswordField({ label, icon, ...props }: ComponentProps<'input'> & { label: string; icon?: ReactNode }) {
  const id = useId()
  const [show, setShow] = useState(false)
  return <div className="field">
    <label htmlFor={id}>{label}</label>
    <div className="input-shell">
      {icon}
      <input id={id} type={show ? 'text' : 'password'} autoComplete="new-password" maxLength={128} required {...props} />
      <IconButton label={show ? '隐藏密码' : '显示密码'} onClick={() => setShow(!show)}>
        {show ? <EyeOff size={16} /> : <Eye size={16} />}
      </IconButton>
    </div>
  </div>
}

export function PageTitle({ title, children }: { title: string; children?: ReactNode }) {
  return <div className="page-heading"><h1>{title}</h1>{children}</div>
}

export function RefreshButton({ loading, reload }: { loading: boolean; reload: () => void }) {
  return <Button className="secondary" onClick={reload} disabled={loading}>
    <RefreshCw size={14} />{loading ? '刷新中…' : '刷新'}
  </Button>
}

export function FormError({ message }: { message: string }) {
  if (!message) return null
  return <div className="form-error" role="alert"><CircleAlert size={15} />{message}</div>
}

export function LoadNotice({ state }: {
  state: { error: string; loading: boolean; reload: () => void; data: unknown }
}) {
  if (state.error) return <div className="flex items-center gap-3 flex-wrap">
    <FormError message={state.error} />
    <Button className="small secondary" onClick={state.reload}>重试</Button>
  </div>
  if (state.loading && !state.data) return <div className="loading" role="status">正在读取数据…</div>
  return null
}

const NoticeContext = createContext<(message: string) => void>(() => {})
export function useNotice() { return useContext(NoticeContext) }

export function NoticeProvider({ children }: { children: ReactNode }) {
  const [notice, notify] = useState('')
  const reduce = useReducedMotion()
  useEffect(() => {
    if (!notice) return
    const timer = window.setTimeout(() => notify(''), 3200)
    return () => window.clearTimeout(timer)
  }, [notice])
  return <NoticeContext.Provider value={notify}>
    {children}
    <div role="status" className="notice-host">
      <AnimatePresence>
        {notice && <motion.div key={notice} className="notice"
          initial={{ opacity: 0, y: reduce ? 0 : 6 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }}
          transition={SPRING_SNAPPY}><Check size={15} />{notice}</motion.div>}
      </AnimatePresence>
    </div>
  </NoticeContext.Provider>
}
