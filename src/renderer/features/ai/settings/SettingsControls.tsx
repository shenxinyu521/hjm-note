import { useId, useRef, useState } from 'react'
import { motion, useReducedMotion } from 'motion/react'
import type { LucideIcon } from 'lucide-react'
import { SPRING_SNAPPY } from '../../../motion'

export function Switch({ checked, label, id, disabled, onChange }: {
  checked: boolean; label: string; id: string; disabled?: boolean; onChange: (checked: boolean) => void
}) {
  const reduced = useReducedMotion()
  const transition = reduced ? { duration: 0 } : SPRING_SNAPPY
  return <motion.button type="button" aria-label={label} role="switch" aria-checked={checked} disabled={disabled}
    className="ai-switch" data-testid={id} onClick={() => onChange(!checked)}
    whileTap={reduced ? undefined : { scale: .97 }} transition={transition}>
    <motion.span initial={false} animate={{ x: checked ? 16 : 0 }} transition={transition} />
  </motion.button>
}

export function ChoiceCards<T extends string>({ label, id, value, options, onChange }: {
  label: string; id: string; value: T
  options: readonly { id: T; label: string; detail?: string; Icon: LucideIcon }[]
  onChange: (value: T) => void
}) {
  const group = useId()
  const reduced = useReducedMotion()
  const transition = reduced ? { duration: 0 } : SPRING_SNAPPY
  return <div role="radiogroup" aria-label={label} className="ai-modes" onKeyDown={event => {
    const delta = ['ArrowUp', 'ArrowLeft'].includes(event.key) ? -1 :
      ['ArrowDown', 'ArrowRight'].includes(event.key) ? 1 : 0
    if (!delta && event.key !== 'Home' && event.key !== 'End') return
    event.preventDefault()
    const index = event.key === 'Home' ? 0 : event.key === 'End' ? options.length - 1 :
      (options.findIndex(option => option.id === value) + delta + options.length) % options.length
    onChange(options[index]!.id)
    event.currentTarget.querySelectorAll('button')[index]?.focus()
  }}>
    {options.map(option => <motion.button key={option.id} type="button" role="radio"
      data-testid={id + '-' + option.id} aria-checked={value === option.id} tabIndex={value === option.id ? 0 : -1}
      onClick={() => onChange(option.id)} whileTap={reduced ? undefined : { scale: .97 }} transition={transition}>
      {value === option.id && <motion.span className="ai-mode-fill" layoutId={group} transition={transition} />}
      <option.Icon size={16} /><strong>{option.label}</strong>
      {option.detail && <small>{option.detail}</small>}
    </motion.button>)}
  </div>
}

/** Show pointer movement immediately, committing one settings patch at the end of a drag. */
export function RangeField({ label, id, value, min, max, step, captions, onSave }: {
  label: string; id: string; value: number; min: number; max: number; step: number
  captions: [string, string]; onSave: (value: number) => void
}) {
  const dragging = useRef(false)
  const [draft, setDraft] = useState<number>()
  function commit() {
    dragging.current = false
    setDraft(undefined)
    if (draft !== undefined && draft !== value) onSave(draft)
  }
  return <label className="ai-row ai-range">
    <span>{label}</span>
    <small>{captions[0]}</small>
    <input type="range" min={min} max={max} step={step} value={draft ?? value} aria-label={label}
      data-testid={id} onPointerDown={() => { dragging.current = true }}
      onChange={event => {
        const next = event.currentTarget.valueAsNumber
        if (dragging.current) setDraft(next)
        else if (next !== value) onSave(next)
      }}
      onPointerUp={commit} onPointerCancel={commit} onBlur={commit} />
    <small>{captions[1]}</small><output>{(draft ?? value).toFixed(step === 1 ? 0 : 2)}</output>
  </label>
}
