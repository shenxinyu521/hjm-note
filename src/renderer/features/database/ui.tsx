import {
  createContext, useContext, useId, useLayoutEffect, useRef, useState, type ComponentProps, type KeyboardEvent, type ReactNode
} from 'react'
import {
  FloatingFocusManager, FloatingNode, FloatingPortal, autoUpdate, flip, offset, shift, useClick, useDismiss,
  useFloating, useFloatingNodeId, useInteractions, useRole, type Placement
} from '@floating-ui/react'
import {
  ALargeSmall, AlignLeft, ArrowUpRight, BookOpen, CalendarDays, Check, ChevronDown, CircleDot, FileText, Minus,
  GalleryHorizontalEnd, Hash, Kanban, Keyboard, Layers, Lightbulb, Link2, List, ListChecks, Mail, PenLine,
  Sigma, SquareCheck, Table2, Tags, Workflow, type LucideIcon
} from 'lucide-react'
import { AnimatePresence, motion, useReducedMotion } from 'motion/react'
import type { Aggregation, DatabaseViewType, PropertyType, SelectOption } from '../../../shared/contracts/database'
import { SPRING_SNAPPY } from '../../motion'
import { GridNavigation } from './views/gridNavigation'

export const viewInfo: Record<DatabaseViewType, [string, LucideIcon]> = {
  table: ['表格', Table2], board: ['看板', Kanban], calendar: ['日历', CalendarDays],
  gallery: ['画廊', GalleryHorizontalEnd], list: ['列表', List]
}
export const fieldInfo: Record<PropertyType, [string, LucideIcon]> = {
  title: ['标题', ALargeSmall], text: ['文本', AlignLeft], number: ['数字', Hash], select: ['单选', CircleDot],
  multi_select: ['多选', Tags], status: ['状态', ListChecks], date: ['日期', CalendarDays],
  checkbox: ['复选框', SquareCheck], url: ['链接', Link2], email: ['邮箱', Mail],
  relation: ['关联', ArrowUpRight], rollup: ['汇总', Workflow], formula: ['公式', Sigma]
}
export const aggregationNames: Record<Aggregation | 'none', string> = {
  none: '无', count: '计数', sum: '求和', avg: '平均值', min: '最小值', max: '最大值',
  percent_checked: '选中比例', show_original: '显示原值'
}

export const icons: Record<string, LucideIcon> = {
  file: FileText, book: BookOpen, layers: Layers, table: Table2, pen: PenLine,
  calendar: CalendarDays, bulb: Lightbulb, keyboard: Keyboard, link: Link2
}
export function Glyph({ name, size = 16 }: { name: string | null; size?: number }) {
  if (name && !Object.hasOwn(icons, name)) return <span aria-hidden style={{ fontSize: size }}>{name}</span>
  const Icon = icons[name ?? 'file'] ?? FileText
  return <Icon size={size} aria-hidden />
}
export function Pill({ option }: { option: SelectOption }) {
  return <span className="db-pill db-tint" data-tone={option.color}>
    <i aria-hidden /><span className="db-clip">{option.label}</span>
  </span>
}

export function Button({ label, children, className = '', ...props }: ComponentProps<typeof motion.button> & { label?: string }) {
  const reduced = useReducedMotion()
  return <motion.button type="button" className={`db-btn ${className}`} aria-label={label} title={label}
    whileTap={reduced || props.disabled ? undefined : { scale: .97 }} transition={SPRING_SNAPPY} {...props}>
    {children}
  </motion.button>
}

export function Toggle({ label, checked, onChange, disabled }: {
  label: string; checked: boolean | 'mixed'; onChange: (checked: boolean, shift: boolean) => void; disabled?: boolean
}) {
  const reduced = useReducedMotion()
  const Icon = checked === 'mixed' ? Minus : Check
  return <motion.button type="button" className="db-check" aria-label={label} role="checkbox" aria-checked={checked}
    disabled={disabled} onClick={event => onChange(checked !== true, event.shiftKey)}
    whileTap={reduced || disabled ? undefined : { scale: .97 }} transition={SPRING_SNAPPY}>
    <span>
      <AnimatePresence>{checked && <motion.span initial={reduced ? false : { opacity: 0, scale: .5 }}
        animate={{ opacity: 1, scale: 1 }} exit={{ opacity: 0 }} transition={reduced ? { duration: 0 } : SPRING_SNAPPY}>
        <Icon size={12} strokeWidth={3} />
      </motion.span>}</AnimatePresence>
    </span>
  </motion.button>
}

export function Editable({ value, onCommit, className = '', label, placeholder, maxLength = 1024,
  autoFocus, multiline, inputMode }: {
  value: string; onCommit: (value: string) => void; className?: string; label: string; placeholder?: string
  maxLength?: number; autoFocus?: boolean; multiline?: boolean; inputMode?: 'decimal' | 'text' | 'url' | 'email'
}) {
  const [draft, setDraft] = useState<string | null>(null)
  function keydown(event: KeyboardEvent<HTMLInputElement | HTMLTextAreaElement>) {
    if (event.nativeEvent.isComposing || event.keyCode === 229) return
    if (event.key === 'Enter' && (!multiline || event.metaKey || event.ctrlKey)) {
      event.preventDefault()
      event.currentTarget.blur()
    } else if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      event.currentTarget.value = value
      const cell = event.currentTarget.closest('td[data-col]')
      if (cell instanceof HTMLElement) cell.focus({ preventScroll: true })
      else event.currentTarget.blur()
    }
  }
  const props = {
    value: draft ?? value, placeholder, 'aria-label': label, 'data-commit-on-blur': '', maxLength, autoFocus, inputMode,
    className: `db-edit ${className}`, onKeyDown: keydown,
    onBlur: (event: React.FocusEvent<HTMLInputElement | HTMLTextAreaElement>) => {
      const text = event.currentTarget.value
      setDraft(null)
      if (text !== value) onCommit(text)
    },
    onChange: (event: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => setDraft(event.target.value)
  }
  return multiline ? <textarea {...props} rows={1} /> : <input {...props} />
}

// Keep pickers inside the active dialog's focus trap, even when their anchors scroll.
export const PopoverRoot = createContext<HTMLElement | undefined>(undefined)
export interface PopoverProps {
  label: string
  trigger: ReactNode
  children: (close: () => void) => ReactNode
  className?: string
  panelClass?: string
  placement?: Placement
  open?: boolean
  onOpenChange?: (open: boolean) => void
  disabled?: boolean
}

export function Popover({ label, trigger, children, className = 'db-btn', panelClass = '', placement = 'bottom-start',
  open: controlled, onOpenChange, disabled }: PopoverProps) {
  const [internal, setInternal] = useState(false)
  const open = controlled ?? internal
  const root = useContext(PopoverRoot)
  const navigate = useContext(GridNavigation)
  const confirm = useRef(false)
  const nodeId = useFloatingNodeId()
  const reduced = useReducedMotion()
  function setOpen(next: boolean) { setInternal(next); onOpenChange?.(next) }
  const { refs, floatingStyles, context } = useFloating({
    nodeId, open, onOpenChange: setOpen, placement, strategy: 'fixed',
    whileElementsMounted: autoUpdate, middleware: [offset(6), flip({ padding: 12 }), shift({ padding: 12 })]
  })
  const { domReference, floating } = context.elements
  const cell = navigate && domReference?.closest<HTMLElement>('td[data-col]')
  useLayoutEffect(() => {
    if (!open || !cell || !floating || floating.contains(document.activeElement)) return
    // The default focus runs on the next animation frame. A quick Tab or Esc
    // can already have moved to another cell by then.
    const first = floating.querySelector<HTMLElement>('[data-picker-start]') ??
      floating.querySelector<HTMLElement>('input:not(:disabled), button:not(:disabled)')
    first?.focus({ preventScroll: true })
  }, [cell, floating, open])
  const click = useClick(context)
  const dismiss = useDismiss(context, { bubbles: { escapeKey: false, outsidePress: true } })
  const role = useRole(context, { role: 'dialog' })
  const { getReferenceProps, getFloatingProps } = useInteractions([click, dismiss, role])
  function closePicker(key = '', shift = false) {
    setOpen(false)
    if (cell) navigate?.(cell, key, shift)
    confirm.current = false
  }
  function pickerKey(event: KeyboardEvent<HTMLDivElement>) {
    if (!cell || event.nativeEvent.isComposing || event.keyCode === 229) return
    confirm.current = event.key === 'Enter'
    if (event.key !== 'Tab' && event.key !== 'Escape') return
    event.preventDefault()
    event.stopPropagation()
    closePicker(event.key, event.shiftKey)
  }
  function keys(event: KeyboardEvent<HTMLDivElement>) {
    if (!['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key) || event.nativeEvent.isComposing || event.keyCode === 229 ||
      (event.target as Element).closest('input,textarea,[contenteditable]')) return
    const items = [...event.currentTarget.querySelectorAll<HTMLElement>('button:not(:disabled),input:not(:disabled)')]
    if (!items.length) return
    const index = items.indexOf(document.activeElement as HTMLElement)
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1 :
      (index + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length
    event.preventDefault()
    event.stopPropagation()
    items[next]?.focus()
  }
  return <FloatingNode id={nodeId}>
    <motion.button ref={refs.setReference} type="button" className={className} aria-label={label} title={label}
      disabled={disabled} whileTap={reduced || disabled ? undefined : { scale: .97 }} transition={SPRING_SNAPPY}
      {...getReferenceProps()}>{trigger}</motion.button>
    <AnimatePresence>
      {open && <FloatingPortal root={root}>
        <FloatingFocusManager context={context} modal={false} initialFocus={cell ? -1 : 0} closeOnFocusOut>
          <div ref={refs.setFloating} className="db-float" style={floatingStyles}
            onKeyDownCapture={pickerKey} onPointerDownCapture={() => { confirm.current = false }}
            {...getFloatingProps({ 'aria-label': label, onKeyDown: keys })}>
            <motion.div className={`db-pop ${panelClass}`} initial={reduced ? false : { opacity: 0, scale: .97, y: 4 }}
              animate={{ opacity: 1, scale: 1, y: 0 }} exit={{ opacity: 0, scale: reduced ? 1 : .98,
                transition: reduced ? { duration: 0 } : { ...SPRING_SNAPPY, restSpeed: 1, restDelta: .04 } }}
              transition={reduced ? { duration: 0 } : SPRING_SNAPPY}>
              {children(() => closePicker(confirm.current ? 'Enter' : ''))}
            </motion.div>
          </div>
        </FloatingFocusManager>
      </FloatingPortal>}
    </AnimatePresence>
  </FloatingNode>
}

export interface ChoiceOption<T extends string> { value: T; label: string; content?: ReactNode }
export function Choice<T extends string>({ label, options, value, onChange, placeholder, disabled }: {
  label: string; options: ChoiceOption<T>[]; value?: T | null; onChange: (value: T) => void
  placeholder?: string; disabled?: boolean
}) {
  const current = options.find(item => value === item.value)
  return <Popover label={label} disabled={disabled || !options.length} className="db-btn db-choice"
    trigger={<><span className="db-clip">{current?.content ?? current?.label ?? placeholder ?? '请选择'}</span>
      <ChevronDown size={13} /></>}>
    {close => options.map(item => <Button className="db-menu-item" key={item.value} onClick={() => {
      onChange(item.value)
      close()
    }}>
      <span className="db-clip">{item.content ?? item.label}</span>{item === current && <Check size={14} />}
    </Button>)}
  </Popover>
}

export function IconPicker({ value, onChange, size = 22 }: {
  value: string | null; onChange: (icon: string | null) => void; size?: number
}) {
  return <Popover label="更换图标" className="db-btn db-icon-pick" trigger={<Glyph name={value} size={size} />}>
    {close => <div className="db-icon-grid">{Object.entries(icons).map(([name, Icon]) =>
      <Button label={name} key={name} onClick={() => { onChange(name); close() }}><Icon size={18} /></Button>)}
      <Button onClick={() => { onChange(null); close() }}>清除</Button>
    </div>}
  </Popover>
}

export function Confirm({ label, description, onConfirm, trigger, className }: {
  label: string; description: string; onConfirm: () => void; trigger: ReactNode; className?: string
}) {
  const id = useId()
  return <Popover label={label} trigger={trigger} className={className} placement="bottom-end">
    {close => <div className="db-form db-confirm">
      <p id={id}>{description}</p>
      <div className="db-flex db-end"><Button onClick={close}>取消</Button>
        <Button className="db-danger" aria-describedby={id} onClick={() => { close(); onConfirm() }}>{label}</Button>
      </div>
    </div>}
  </Popover>
}
