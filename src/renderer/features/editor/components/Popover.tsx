import { useEffect, useLayoutEffect, useRef, type ComponentProps, type ReactNode } from 'react'
import { autoUpdate, flip, FloatingPortal, hide, offset, shift, size, useFloating, type Placement, type VirtualElement } from '@floating-ui/react'
import { AnimatePresence, motion, useReducedMotion } from 'motion/react'
import type { LucideIcon } from 'lucide-react'
import { SPRING_SNAPPY } from '../../../motion'

export function isComposing(event: KeyboardEvent) {
  return event.isComposing || event.keyCode === 229
}

type Anchor = Element | VirtualElement
interface PopoverProps {
  anchor: Anchor | null
  placement?: Placement
  className?: string
  label: string
  children: ReactNode
  onDismiss: () => void
  focusFirst?: boolean | string
  returnFocus?: HTMLElement
  role?: 'dialog' | 'toolbar' | 'listbox' | 'menu'
  id?: string
}

/** A fixed portal keeps controls outside both contenteditable and scrolling panes. */
export function Popover({ anchor, placement = 'bottom-start', children, className = '', label,
  onDismiss, focusFirst, returnFocus, role = 'dialog', id }: PopoverProps) {
  const reduced = useReducedMotion()
  const { refs, floatingStyles, middlewareData, isPositioned } = useFloating({
    open: !!anchor, placement, strategy: 'fixed', whileElementsMounted: autoUpdate,
    middleware: [
      offset(8), flip({ padding: 10 }), shift({ padding: 10 }),
      size({ padding: 10, apply({ availableHeight, elements }) {
        elements.floating.style.setProperty('--ed-available', Math.max(80, availableHeight) + 'px')
      } }),
      hide()
    ]
  })
  const dismiss = useRef(onDismiss)
  dismiss.current = onDismiss
  useLayoutEffect(() => { refs.setReference(anchor) }, [anchor, refs])
  useLayoutEffect(() => {
    if (!anchor) return
    const inside = (target: EventTarget | null) => target instanceof Node &&
      (refs.floating.current?.contains(target) || (anchor instanceof Element && anchor.contains(target)))
    function outside(event: PointerEvent) {
      if (!inside(event.target)) dismiss.current()
    }
    function key(event: KeyboardEvent) {
      if (isComposing(event) || event.key !== 'Escape') return
      event.stopPropagation()
      event.preventDefault()
      const owner = returnFocus ?? (anchor instanceof Element ? anchor : anchor?.contextElement)
      if (inside(event.target) && owner instanceof HTMLElement) owner.focus({ preventScroll: true })
      dismiss.current()
    }
    document.addEventListener('pointerdown', outside, true)
    document.addEventListener('keydown', key, true)
    return () => {
      document.removeEventListener('pointerdown', outside, true)
      document.removeEventListener('keydown', key, true)
    }
  }, [anchor, refs, returnFocus])
  useEffect(() => {
    if (anchor && focusFirst && isPositioned) {
      const selector = typeof focusFirst === 'string' ? focusFirst : 'input,textarea,button:not(:disabled)'
      refs.floating.current?.querySelector<HTMLElement>(selector)?.focus({ preventScroll: true })
    }
  }, [!!anchor, focusFirst, isPositioned, refs])
  const owner = anchor instanceof Element ? anchor : anchor?.contextElement
  const portal = owner?.closest<HTMLElement>('[role="dialog"]')
  const rest = reduced ? { opacity: 0 } : { opacity: 0, y: 4, scale: 0.97 }
  return <AnimatePresence>
    {anchor && <FloatingPortal root={portal ?? undefined}>
      <div ref={refs.setFloating} className="ed-overlay" style={{
        ...floatingStyles, visibility: middlewareData.hide?.referenceHidden || !isPositioned ? 'hidden' : undefined
      }}>
        <motion.div className={`ed-pop ${className}`} role={role} id={id} aria-label={label}
          initial={rest} animate={{ opacity: 1, y: 0, scale: 1 }} exit={rest}
          transition={reduced ? { duration: 0 } : SPRING_SNAPPY}
          onMouseDown={event => {
            if (event.target instanceof Element && !event.target.closest('input,textarea')) event.preventDefault()
          }}
          onKeyDown={event => {
            event.stopPropagation()
            if (isComposing(event.nativeEvent) || !(event.target instanceof HTMLButtonElement)) return
            const group = event.key === 'ArrowLeft' || event.key === 'ArrowRight'
              ? event.target.closest('.ed-swatches, .ed-link-actions')
              : event.key === 'ArrowUp' || event.key === 'ArrowDown' ? event.currentTarget : null
            if (!group) return
            const items = [...group.querySelectorAll('button:not(:disabled)')]
            const delta = event.key === 'ArrowUp' || event.key === 'ArrowLeft' ? -1 : 1
            const next = items[(items.indexOf(event.target) + delta + items.length) % items.length]
            if (next instanceof HTMLElement) {
              event.preventDefault()
              next.focus()
            }
          }}>
          {children}
        </motion.div>
      </div>
    </FloatingPortal>}
  </AnimatePresence>
}

type ButtonProps = ComponentProps<'button'> & { icon: LucideIcon; label: string; shortcut?: string }
export function ToolButton({ icon: Icon, label, shortcut, className = '', children, ...props }: ButtonProps) {
  return <button type="button" className={`ed-tool ${className}`} aria-label={label}
    title={shortcut ? label + '  ' + shortcut : label} {...props}>
    <Icon size={16} />{children}
  </button>
}

export function MenuItem({ icon: Icon, label, shortcut, className = '', ...props }: ButtonProps) {
  return <button type="button" className={`ed-item ${className}`} {...props}>
    <span className="ed-tile"><Icon size={16} /></span>
    <span>{label}</span>{shortcut && <kbd>{shortcut}</kbd>}
  </button>
}
