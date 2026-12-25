import { useEffect, useState, type RefObject } from 'react'
import type { OutlineHeading } from '../../../shared/contracts/editor'

export interface HeadingOffset { blockId: string; top: number }
export type ReadingContainer = RefObject<HTMLElement | null>

// Match the editor's reading edge, leaving room for its heading scroll margin.
const readingInset = 72

/** Last heading on or above the reading edge. A preface has no active heading. */
export function headingAtScrollTop(offsets: readonly HeadingOffset[], scrollTop: number, inset = 0) {
  let low = 0
  let high = offsets.length
  while (low < high) {
    const mid = (low + high) >>> 1
    if (offsets[mid]!.top <= scrollTop + inset) low = mid + 1
    else high = mid
  }
  return offsets[low - 1]?.blockId ?? null
}

function origin(container: HTMLElement) {
  return container.getBoundingClientRect().top + container.clientTop - container.scrollTop
}

function measure(container: HTMLElement, ids: ReadonlySet<string>) {
  const start = origin(container)
  const offsets: HeadingOffset[] = []
  for (const block of container.querySelectorAll<HTMLElement>('[data-block-id]')) {
    const blockId = block.dataset.blockId
    if (!blockId || !ids.has(blockId) || block.closest('[inert], [hidden]') || !block.getClientRects().length) continue
    offsets.push({ blockId, top: block.getBoundingClientRect().top - start })
  }
  return offsets.sort((a, b) => a.top - b.top)
}

export function scrollToHeading(container: HTMLElement, blockId: string, reduced: boolean) {
  const target = container.querySelector<HTMLElement>(`[data-block-id="${CSS.escape(blockId)}"]`)
  if (!target) return
  const top = target.getBoundingClientRect().top - origin(container) - readingInset
  container.scrollTo({ top: Math.max(0, Math.ceil(top)), behavior: reduced ? 'instant' : 'smooth' })
}

export function useHeadingScrollspy(containerRef: ReadingContainer, headings: readonly Pick<OutlineHeading, 'blockId'>[]) {
  const [active, setActive] = useState<string | null>(null)

  useEffect(() => {
    const container = containerRef.current
    if (!container || !headings.length) {
      setActive(null)
      return
    }
    const ids = new Set(headings.map(item => item.blockId))
    let offsets: HeadingOffset[] = []
    let current: string | null | undefined
    let frame = 0
    let dirty = true

    const schedule = () => {
      if (frame) return
      frame = requestAnimationFrame(() => {
        frame = 0
        if (dirty) {
          offsets = measure(container, ids)
          dirty = false
        }
        const { scrollTop, scrollHeight, clientHeight } = container
        // A short last section may never reach the reading edge.
        const end = scrollTop > 0 && scrollHeight - clientHeight - scrollTop <= 1
        const id = headingAtScrollTop(offsets, scrollTop, end ? clientHeight : readingInset)
        if (id !== current) {
          current = id
          setActive(id)
        }
      })
    }

    function invalidate() { dirty = true; schedule() }
    const resize = new ResizeObserver(invalidate)
    resize.observe(container)
    for (const child of container.children) resize.observe(child)
    const changes = new MutationObserver(invalidate)
    changes.observe(container, {
      subtree: true, childList: true, characterData: true, attributes: true,
      attributeFilter: ['data-block-id', 'hidden', 'inert', 'open', 'data-font', 'data-font-size', 'data-line-height', 'data-full', 'data-cover']
    })
    container.addEventListener('scroll', schedule, { passive: true })
    container.addEventListener('load', invalidate, true)
    schedule()
    return () => {
      cancelAnimationFrame(frame)
      container.removeEventListener('scroll', schedule)
      container.removeEventListener('load', invalidate, true)
      resize.disconnect()
      changes.disconnect()
    }
  }, [containerRef, headings])
  return active
}
