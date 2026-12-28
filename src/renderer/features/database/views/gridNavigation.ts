import { createContext, useLayoutEffect, useRef, type KeyboardEvent, type MouseEvent, type RefObject } from 'react'
import { useReducedMotion } from 'motion/react'

type Position = { row: number; col: number }
type Navigate = (cell: HTMLElement, key: string, shift?: boolean) => void
// Pickers live in a portal. Return to the grid using the same navigation
// routine as text cells, including when a row is outside the overscan.
export const GridNavigation = createContext<Navigate | null>(null)

interface Navigation {
  scroll: RefObject<HTMLDivElement | null>
  rowCount: number
  columnCount: number
  reveal: (row: number) => void
  openRow: (row: number) => void
  toggleRow: (row: number, range: boolean) => void
  selectAll: () => void
  clear: () => void
}

export function nextCell({ row, col }: Position, key: string, shift: boolean, rows: number, columns: number) {
  if (key === 'Tab') {
    const index = row * columns + col + (shift ? -1 : 1)
    if (index < 0 || index >= rows * columns) return null
    return { row: Math.floor(index / columns), col: index % columns }
  }
  if (key === 'ArrowUp') row--
  if (key === 'ArrowDown' || key === 'Enter') row++
  if (key === 'ArrowLeft') col--
  if (key === 'ArrowRight') col++
  return { row: Math.max(0, Math.min(row, rows - 1)), col: Math.max(0, Math.min(col, columns - 1)) }
}

export function useGridNavigation({ scroll, rowCount, columnCount, reveal, openRow, toggleRow, selectAll, clear }: Navigation) {
  const pending = useRef<Position | null>(null)
  const composing = useRef(false)
  const reduced = useReducedMotion()

  function focus({ row, col }: Position, smooth = false) {
    const cell = scroll.current?.querySelector<HTMLElement>(`[data-row="${row}"] [data-col="${col}"]`)
    if (!cell) return false
    pending.current = null
    cell.focus({ preventScroll: true })
    cell.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: smooth && !reduced ? 'smooth' : 'instant' })
    return true
  }

  // A destination beyond the virtual overscan becomes focusable after scrolling.
  useLayoutEffect(() => {
    if (pending.current && pending.current.row < rowCount) focus(pending.current)
  })

  const navigate: Navigate = (cell, key, shift = false) => {
    const row = Number(cell.parentElement?.dataset.row)
    const col = Number(cell.dataset.col)
    const next = nextCell({ row, col }, key, shift, rowCount, columnCount)
    if (!next) {
      scroll.current?.querySelector<HTMLElement>(shift ? 'thead th:last-child button' : '.db-create')?.focus()
    } else if (!focus(next, key === 'Enter')) {
      scroll.current?.focus({ preventScroll: true })
      pending.current = next
      reveal(next.row)
    }
  }

  function keydown(event: KeyboardEvent<HTMLDivElement>) {
    const target = event.target
    if (composing.current || event.nativeEvent.isComposing || event.keyCode === 229) {
      event.stopPropagation()
      return
    }
    if (!(target instanceof HTMLElement) || !event.currentTarget.contains(target) || event.defaultPrevented || event.altKey) return
    const cell = target.closest<HTMLElement>('td[data-col]')
    const editing = target.matches('input,textarea') || target.isContentEditable
    const modifier = event.ctrlKey || event.metaKey
    if (modifier && !editing && event.key.toLowerCase() === 'a') {
      event.preventDefault()
      selectAll()
      return
    }
    if (!cell || target.closest('.db-peek-chip,.db-external')) {
      if (!editing && event.key === 'Escape' && !target.closest('[aria-expanded="true"]')) {
        event.preventDefault()
        clear()
      }
      return
    }
    const row = Number(cell.parentElement?.dataset.row)
    if (modifier) {
      if (event.key === 'Enter') {
        event.preventDefault()
        if (editing) target.blur()
        openRow(row)
      }
      return
    }
    if (event.key === 'Escape' && !editing) {
      event.preventDefault()
      if (cell !== target) cell.focus({ preventScroll: true })
      else clear()
      return
    }
    if (!editing && event.key === ' ' && (cell === target || event.shiftKey)) {
      event.preventDefault()
      toggleRow(row, event.shiftKey)
      return
    }
    if (event.key === 'Enter' && !editing) {
      const toggle = cell.querySelector<HTMLButtonElement>('.db-check')
      if (toggle) {
        toggle.click()
      } else if (target !== cell) return // Let a focused button open its own picker.
      const editor = cell.querySelector<HTMLElement>('.db-edit, .db-cell-btn')
      if (editor) {
        event.preventDefault()
        editor.focus({ preventScroll: true })
        if (editor instanceof HTMLInputElement) editor.select()
        else editor.click()
        return
      }
    }
    if (event.key !== 'Tab' && event.key !== 'Enter' &&
        (editing || !['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(event.key))) return
    event.preventDefault()
    event.stopPropagation()
    navigate(cell, event.key, event.shiftKey)
  }

  function mousedown(event: MouseEvent<HTMLDivElement>) {
    if (event.button !== 0 || !(event.target instanceof HTMLElement) || !event.currentTarget.contains(event.target)) return
    const cell = event.target.closest<HTMLElement>('td[data-col]')
    if (!cell || event.target.closest('button,a')) return
    // A first click selects the cell. The second click places the caret.
    if (event.target instanceof HTMLInputElement && cell.contains(document.activeElement)) return
    event.preventDefault()
    cell.focus({ preventScroll: true })
  }

  return {
    navigate,
    onKeyDownCapture: keydown,
    onMouseDownCapture: mousedown,
    onCompositionStartCapture: () => { composing.current = true },
    onCompositionEndCapture: () => { composing.current = false },
    onBlurCapture: () => { composing.current = false }
  }
}
