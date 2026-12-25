import { useState, type ComponentProps } from 'react'
import { autoUpdate, flip, FloatingPortal, offset, shift, useFloating, useFocus, useHover, useInteractions } from '@floating-ui/react'
import { AnimatePresence, motion, useReducedMotion } from 'motion/react'
import { SPRING_SNAPPY } from '../../motion'

export function usePop() {
  const reduced = useReducedMotion()
  return {
    initial: reduced ? false as const : { opacity: 0, y: 4, scale: 0.97 },
    animate: { opacity: 1, y: 0, scale: 1 },
    exit: { opacity: 0, y: reduced ? 0 : 2, scale: reduced ? 1 : 0.98 },
    transition: reduced ? { duration: 0 } : SPRING_SNAPPY
  }
}

type ButtonProps = ComponentProps<typeof motion.button> & { label: string; shortcut?: string }
export function Button({ label, shortcut, children, className = '', ...props }: ButtonProps) {
  const [open, show] = useState(false)
  const pop = usePop()
  const reduced = useReducedMotion()
  const { refs, floatingStyles, context } = useFloating({
    open, onOpenChange: show, placement: 'top', whileElementsMounted: autoUpdate,
    middleware: [offset(10), flip(), shift({ padding: 8 })]
  })
  const { getReferenceProps, getFloatingProps } = useInteractions([
    useHover(context, { delay: { open: 420, close: 0 }, move: false }), useFocus(context)
  ])
  return <>
    <motion.button ref={refs.setReference} type="button" className={'cv-button ' + className}
      aria-label={label} whileTap={reduced ? undefined : { scale: 0.97 }} transition={SPRING_SNAPPY}
      {...props} {...getReferenceProps({ onPointerDown: () => show(false) })}>{children}</motion.button>
    <AnimatePresence>
      {open && !props.disabled && <FloatingPortal>
        <div ref={refs.setFloating} style={floatingStyles} className="cv-tip" {...getFloatingProps()}>
          <motion.div {...pop}>{label}{shortcut && <kbd>{shortcut}</kbd>}</motion.div>
        </div>
      </FloatingPortal>}
    </AnimatePresence>
  </>
}
