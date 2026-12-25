import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react'
import { autoUpdate, FloatingPortal, offset, size, useFloating } from '@floating-ui/react'
import { AnimatePresence, motion } from 'motion/react'
import type { OutlineHeading } from '../../../shared/contracts/editor'
import { useWorkbenchMotion } from './useWorkbenchMotion'
import { scrollToHeading, useHeadingScrollspy, type ReadingContainer } from './useHeadingScrollspy'

export interface FloatingTocRailProps {
  visible: boolean
  headings: readonly Pick<OutlineHeading, 'blockId' | 'level' | 'text'>[]
  containerRef: ReadingContainer
  /** Supply the inspector's scrollspy result to share its measurements across both surfaces. */
  activeHeading?: string | null
  onJump?: (blockId: string) => void
}

const untracked = [] as const
const tickWidth = { 1: 16, 2: 11, 3: 7 }

function ReadingRail({ containerRef, headings, activeHeading, onJump }: FloatingTocRailProps) {
  const measured = useHeadingScrollspy(containerRef, activeHeading === undefined ? headings : untracked)
  const active = activeHeading === undefined ? measured : activeHeading
  const currentIndex = headings.findIndex(heading => heading.blockId === active)
  const [open, setOpen] = useState(false)
  const closing = useRef<number | undefined>(undefined)
  const rail = useRef<HTMLButtonElement>(null)
  const list = useRef<HTMLDivElement>(null)
  const id = useId()
  const { reduced, spring } = useWorkbenchMotion()
  // Anchor to the actual scroll viewport, including when it lives in a resizable split.
  const { refs, floatingStyles } = useFloating({
    strategy: 'fixed', placement: 'right', whileElementsMounted: autoUpdate,
    middleware: [
      offset(({ rects }) => -rects.floating.width - 6),
      size({ apply({ elements, rects }) {
        const style = elements.floating.style
        style.setProperty('--toc-height', Math.max(0, rects.reference.height - 32) + 'px')
        style.setProperty('--toc-width', Math.max(0, rects.reference.width - 56) + 'px')
      } })
    ]
  })
  useEffect(() => { refs.setReference(containerRef.current) }, [containerRef, refs.setReference])
  useLayoutEffect(() => {
    rail.current?.querySelector('[data-current=true]')?.scrollIntoView({ block: 'nearest' })
    if (open && !list.current?.matches(':focus-within')) {
      // On long outlines show both the preceding and upcoming sections.
      list.current?.querySelector('[aria-current]')?.scrollIntoView({ block: 'center' })
    }
  }, [open, active])

  useEffect(() => () => window.clearTimeout(closing.current), [])
  function expand() {
    window.clearTimeout(closing.current)
    setOpen(true)
  }
  function close() {
    window.clearTimeout(closing.current)
    if (list.current?.matches(':focus-within')) rail.current?.focus({ preventScroll: true })
    setOpen(false)
  }

  function navigate(event: KeyboardEvent) {
    if (event.key === 'Escape') {
      if (!open) return
      close()
    } else {
      if (!['ArrowUp', 'ArrowDown', 'End', 'Home'].includes(event.key)) return
      const buttons = Array.from(list.current?.querySelectorAll('button') ?? [])
      const index = buttons.findIndex(button => button === event.target)
      if (!open) setOpen(true)
      const next = event.key === 'Home' ? 0 : event.key === 'End' ? buttons.length - 1
        : index < 0 ? currentIndex : index + (event.key === 'ArrowDown' ? 1 : -1)
      buttons[Math.max(0, Math.min(next, buttons.length - 1))]?.focus()
    }
    event.preventDefault()
    event.stopPropagation()
  }

  return <FloatingPortal>
    <nav ref={refs.setFloating} style={floatingStyles} className="wb-toc-rail" aria-label="浮动目录"
      onMouseEnter={expand}
      onMouseLeave={event => {
        // Permit diagonal movement across the edge of the expanding panel.
        const nav = event.currentTarget
        window.clearTimeout(closing.current)
        closing.current = window.setTimeout(() => {
          if (!nav.matches(':hover') && !nav.querySelector(':focus-visible')) setOpen(false)
        }, 140)
      }}
      onFocus={expand}
      onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget)) setOpen(false) }}
      onKeyDown={navigate}>
      <button type="button" ref={rail} className="wb-toc-ticks" aria-label="文章目录" aria-expanded={open}
        aria-controls={open ? id : undefined} onClick={() => setOpen(true)}>
        {headings.map(({ blockId, level }, i) => <span key={blockId + i} aria-hidden
          style={{ width: tickWidth[level] }} data-current={i === currentIndex} />)}
      </button>
      <AnimatePresence>
        {open && <motion.div className="wb-toc-panel" key="outline" id={id}
          initial={reduced ? false : { scale: .97, y: 4, opacity: 0 }} animate={{ scale: 1, y: 0, opacity: 1 }}
          exit={{ scale: .97, y: 4, opacity: 0 }} transition={spring}>
          <div className="wb-toc-list wb-reading-glass" ref={list}>
            <div className="wb-toc-title">文章目录</div>
            {headings.map(({ blockId, level, text }, i) =>
              <button type="button" key={blockId + i} aria-current={i === currentIndex ? 'location' : undefined}
                tabIndex={i === Math.max(0, currentIndex) ? 0 : -1}
                style={{ paddingLeft: 12 + (level - 1) * 12 }} title={text} onClick={() => {
                  if (onJump) onJump(blockId)
                  else if (containerRef.current) scrollToHeading(containerRef.current, blockId, reduced)
                  close()
                }}>
                <span className="wb-clip">{text.trim() || '无标题'}</span>
              </button>)}
          </div>
        </motion.div>}
      </AnimatePresence>
    </nav>
  </FloatingPortal>
}

export function FloatingTocRail(props: FloatingTocRailProps) {
  return props.visible && props.headings.length >= 2 ? <ReadingRail {...props} /> : null
}
