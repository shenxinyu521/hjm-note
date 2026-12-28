import { useId, useLayoutEffect, useMemo, useRef, useState, type DragEvent, type KeyboardEvent, type MouseEvent, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import {
  DndContext, DragOverlay, PointerSensor, pointerWithin, useDraggable, useDroppable, useSensor, useSensors,
  type CollisionDetection, type DragMoveEvent, type Modifier
} from '@dnd-kit/core'
import * as Menu from '@radix-ui/react-dropdown-menu'
import { defaultRangeExtractor, useVirtualizer } from '@tanstack/react-virtual'
import { motion } from 'motion/react'
import { ChevronRight, FilePlus2, Folder, FolderOpen, FolderPlus, PanelsTopLeft, Pencil, Table2 } from 'lucide-react'
import type { CanvasSummary } from '../../../shared/contracts/canvas'
import type { DatabaseSummary } from '../../../shared/contracts/database'
import type { MoveDocumentInput } from '../../../shared/contracts/workbench'
import type { DocumentSummary } from '../../../shared/types'
import { MenuAction, PageIcon } from '../../components/common'
import { useWorkbenchMotion } from './useWorkbenchMotion'
import { errorMessage, workbenchApi } from './api'
import {
  dropInput, indexUnifiedTree, keyboardMove, unifiedCollectionParentForDrop, visibleUnifiedRows,
  type CollectionItem, type DropZone, type UnifiedEntityType, type UnifiedTreeItem, type UnifiedTreeRow
} from './treeModel'

export interface DraggableDocTreeProps {
  documents: DocumentSummary[]
  databases?: DatabaseSummary[]
  canvases?: CanvasSummary[]
  activeId?: string | null
  activeItem?: { kind: UnifiedEntityType; id: string } | null
  onOpenDatabase?: (id: string) => void
  onOpenCanvas?: (id: string) => void
  onMoveDatabase?: (id: string, docId: string | null) => Promise<void>
  onMoveCanvas?: (id: string, parentId: string | null) => Promise<void>
  renderCollectionActions?: (item: CollectionItem) => ReactNode
  onCollectionContextMenu?: (item: CollectionItem, event: MouseEvent<HTMLDivElement>) => void
  onOpen: (id: string) => void
  onExportDrag?: (doc: DocumentSummary, data: DataTransfer) => void
  onContextMenu?: (doc: DocumentSummary, event: MouseEvent<HTMLDivElement>) => void
  onCreatePage?: (parentId: string) => void
  onCreateFolder?: (parentId: string) => void
  onMove?: (input: MoveDocumentInput) => Promise<DocumentSummary[]>
  onDocumentsChange?: (docs: DocumentSummary[]) => void
  renderActions?: (doc: DocumentSummary) => ReactNode
  defaultCollapsed?: string[]
  renamingId?: string | null
  onStartRename?: (item: UnifiedTreeItem) => void
  onCommitRename?: (item: UnifiedTreeItem, nextTitle: string) => Promise<void> | void
  onCancelRename?: () => void
  sortMode?: 'manual' | 'updated' | 'title'
  expandSignal?: { mode: 'expand' | 'collapse'; token: number }
}

const titleOrder = new Intl.Collator('zh-Hans-CN-u-co-pinyin', { numeric: true, sensitivity: 'base' })

function entity(item: UnifiedTreeItem) {
  return item.entityType === 'document' ? item.doc : item.entityType === 'database' ? item.database : item.canvas
}

interface InlineRenameProps {
  title: string
  label: string
  maxLength?: number
  onFinish: (value: string | null, keyboard: boolean) => void
}

/** One completion per edit, including Enter followed by blur and IME blur before compositionend. */
export function InlineRenameInput({ title, label, maxLength = 1024, onFinish }: InlineRenameProps) {
  const input = useRef<HTMLInputElement>(null)
  const composing = useRef(false)
  const blurred = useRef(false)
  const finished = useRef(false)
  const { spring, reduced } = useWorkbenchMotion()
  useLayoutEffect(() => {
    input.current?.focus({ preventScroll: true })
    input.current?.select()
  }, [])

  function finish(field: HTMLInputElement, keyboard: boolean, cancel = false) {
    if (finished.current) return
    finished.current = true
    const value = field.value.trim()
    onFinish(cancel || !value || value === title ? null : value, keyboard)
  }

  return <motion.input ref={input} className="wb-inline-rename" aria-label={label} data-commit-on-blur
    initial={reduced ? false : { opacity: 0, scale: .98 }} animate={{ opacity: 1, scale: 1 }} transition={spring}
    defaultValue={title} maxLength={maxLength} autoComplete="off" spellCheck={false} draggable={false}
    onPointerDown={event => event.stopPropagation()}
    onClick={event => event.stopPropagation()} onDoubleClick={event => event.stopPropagation()}
    onDragStartCapture={event => { event.preventDefault(); event.stopPropagation() }}
    onContextMenu={event => event.stopPropagation()}
    onCompositionStart={() => { composing.current = true }}
    onCompositionEnd={event => {
      composing.current = false
      if (blurred.current) finish(event.currentTarget, false)
    }}
    onFocus={() => { blurred.current = false }}
    onBlur={event => {
      blurred.current = true
      if (!composing.current) finish(event.currentTarget, false)
    }}
    onKeyDown={event => {
      event.stopPropagation()
      if (composing.current || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return
      if (event.key !== 'Enter' && event.key !== 'Escape') return
      event.preventDefault()
      finish(event.currentTarget, true, event.key === 'Escape')
    }} />
}

const rowHeight = 32
// Offset only the preview. The actual drop zones remain under the pointer, even while scrolling.
const floatBesidePointer: Modifier = ({ active, activatorEvent, transform, windowRect }) => {
  const initial = active?.rect.current.initial
  if (!initial || !(activatorEvent instanceof PointerEvent)) return transform
  const { clientX, clientY } = activatorEvent
  const above = windowRect && clientY + transform.y + 48 > windowRect.height
  return {
    ...transform,
    x: transform.x + clientX - initial.left + 12,
    y: transform.y + clientY - initial.top + (above ? -46 : 16)
  }
}

function zoneAt(offset: number): DropZone {
  return offset < .25 ? 'before' : offset > .75 ? 'after' : 'inside'
}

const detectZone: CollisionDetection = args => {
  const hit = pointerWithin(args)[0]
  if (!hit || !args.pointerCoordinates) return []
  const rect = args.droppableRects.get(hit.id)
  if (!rect) return []
  const offset = (args.pointerCoordinates.y - rect.top) / rect.height
  const zone = zoneAt(offset)
  return [{ ...hit, data: { ...hit.data, zone } }]
}

interface RowProps {
  motionSettings: ReturnType<typeof useWorkbenchMotion>
  row: UnifiedTreeRow
  index: number
  expanded: boolean
  selected: boolean
  tabbable: boolean
  disabled: boolean
  zone?: DropZone
  instructions: string
  onNativePress: () => void
  nativeDrag?: (event: DragEvent<HTMLButtonElement>) => void
  onContextMenu?: (event: MouseEvent<HTMLDivElement>) => void
  nativeActive: boolean
  editing: boolean
  onRename?: () => void
  onFinish: InlineRenameProps['onFinish']
  actions?: ReactNode
  onFocus: () => void
  onOpen: () => void
  onToggle: () => void
  onKeyDown: (event: KeyboardEvent) => void
}

function TreeIcon({ item, expanded }: { item: UnifiedTreeItem; expanded?: boolean }) {
  if (item.entityType === 'database') return <Table2 size={15} aria-hidden />
  if (item.entityType === 'canvas') return <PanelsTopLeft size={15} aria-hidden />
  if (item.doc.kind !== 'folder') return <PageIcon icon={item.doc.icon} size={15} />
  const Icon = expanded ? FolderOpen : Folder
  return <Icon size={15} aria-hidden />
}

function DocRow({ row, index, expanded, selected, tabbable, disabled, zone, instructions, motionSettings,
  actions, onToggle, ...events }: RowProps) {
  const { item, depth, hasChildren, childCount, count, position } = row
  const { setNodeRef, listeners, isDragging } = useDraggable({ id: item.id, disabled })
  const drop = useDroppable({ id: item.id, disabled })
  const { reduced, spring } = motionSettings
  const folder = item.entityType === 'document' && item.doc.kind === 'folder'
  const { title } = item
  const click = useRef<number | undefined>(undefined)
  useLayoutEffect(() => () => window.clearTimeout(click.current), [item.id, events.editing])
  const treeItem = {
    'data-entity': item.entityType, 'data-tree-index': index, 'aria-level': depth + 1,
    'aria-selected': selected, 'aria-posinset': position, 'aria-setsize': count,
    'aria-expanded': hasChildren ? expanded : undefined, 'aria-describedby': instructions
  }

  function open(event: MouseEvent<HTMLButtonElement>) {
    window.clearTimeout(click.current)
    // Only defer editable title clicks. Icons, keyboard navigation and legacy
    // callers still open immediately, and a double-click doesn't open a tab.
    if (!events.onRename || !event.detail || !(event.target instanceof Element && event.target.closest('.wb-clip'))) {
      return events.onOpen()
    }
    if (event.detail === 1) click.current = window.setTimeout(events.onOpen, 250)
  }

  return <div role="none" ref={drop.setNodeRef} className="wb-tree-row" data-zone={zone}
    onContextMenu={events.editing ? undefined : events.onContextMenu} data-dragging={isDragging || events.nativeActive} data-active={selected} style={{ paddingLeft: 4 + 16 * Math.min(depth, 6) }}>
    {hasChildren ? <button type="button" tabIndex={-1} className="wb-icon wb-tree-toggle"
      aria-label={(expanded ? '收起 ' : '展开 ') + title} onClick={onToggle}>
      <motion.span initial={false} animate={{ rotate: expanded ? 90 : 0 }}
        transition={spring}><ChevronRight size={13} /></motion.span>
    </button> : <span className="wb-tree-toggle" />}
    {events.editing ? <div role="treeitem" {...treeItem} className="wb-tree-open wb-tree-editing">
      <TreeIcon item={item} expanded={hasChildren && expanded} />
      <InlineRenameInput title={entity(item).title} label={'重命名 ' + title} onFinish={events.onFinish} />
    </div> : <button ref={setNodeRef} type="button" role="treeitem" tabIndex={tabbable ? 0 : -1}
      {...treeItem} className="wb-tree-open" title={title} onClick={open}
      onFocus={events.onFocus} onKeyDown={events.onKeyDown}
      draggable={!disabled && !!events.nativeDrag} onDragStart={disabled ? event => event.preventDefault() : events.nativeDrag}
      onPointerDown={event => {
        if (disabled) return
        // A pointer sensor cancels the native dragstart. Keep it for touch and
        // pen, while desktop drags can cross into a separate canvas surface.
        if (events.nativeDrag && event.pointerType === 'mouse') events.onNativePress()
        else listeners?.onPointerDown?.(event)
      }}>
      <TreeIcon item={item} expanded={hasChildren && expanded} />
      <span className="wb-clip" onDoubleClick={events.onRename && (event => {
        event.preventDefault()
        window.clearTimeout(click.current)
        events.onRename?.()
      })}>{title}</span>
      {folder && <span className="wb-tree-count" aria-label={childCount + ' 个子项'}>{childCount}</span>}
    </button>}
    {!events.editing && actions && <div className="wb-tree-actions">{actions}</div>}
    {zone && zone !== 'inside' && <motion.span aria-hidden className="wb-beam"
      style={{ left: 8 + Math.min(depth, 6) * 16 }} initial={reduced ? false : { opacity: 0, scaleX: .92 }}
      animate={{ opacity: 1, scaleX: 1 }} transition={spring} />}
  </div>
}

type TreeMove =
  | { entityType: 'document'; input: MoveDocumentInput }
  | { entityType: 'database' | 'canvas'; input: { id: string; parentId: string | null } }
interface Placement { target: string; zone: DropZone; move: TreeMove }

export function DraggableDocTree({ documents, databases, canvases, activeId, activeItem, onOpen, onMove,
  onOpenDatabase, onOpenCanvas, onMoveDatabase, onMoveCanvas, onDocumentsChange, renderActions,
  renderCollectionActions, onCollectionContextMenu, defaultCollapsed, onCreatePage, onCreateFolder,
  onContextMenu, onExportDrag, onStartRename, onCommitRename, onCancelRename, renamingId, sortMode = 'manual',
  expandSignal }: DraggableDocTreeProps) {
  const [localRename, setLocalRename] = useState<string | null>(null)
  const [renamed, setRenamed] = useState<{ id: string; title: string }>()
  const [menu, setMenu] = useState<{ item: UnifiedTreeItem; x: number; y: number }>()
  const [collapsed, setCollapsed] = useState(() => new Set(defaultCollapsed))
  const [focused, setFocused] = useState<string | null>(null)
  const [dragging, setDragging] = useState<UnifiedTreeItem>()
  const [native, setNative] = useState<string>()
  const [placement, setPlacement] = useState<Placement>()
  const [pending, setPending] = useState<TreeMove>()
  const [saved, setSaved] = useState<{ base: DocumentSummary[]; docs: DocumentSummary[] }>()
  const [error, setError] = useState('')
  const ref = useRef<HTMLDivElement>(null)
  const requestedFocus = useRef<string | null>(null)
  const appliedSignal = useRef<DraggableDocTreeProps['expandSignal']>(undefined)
  const pressed = useRef<string | null>(null)
  const instructions = useId()
  const motionSettings = useWorkbenchMotion()
  const { reduced, spring } = motionSettings
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 5 } }))
  const docs = saved?.base === documents ? saved.docs : documents
  const selected = activeItem === undefined && activeId ? { kind: 'document', id: activeId } : activeItem
  const preview = pending?.entityType === 'document' ? pending.input : undefined
  const tree = useMemo(() => {
    const index = indexUnifiedTree(docs, databases, canvases, preview)
    if (renamed) {
      const item = index.byId.get(renamed.id)
      if (item) item.title = renamed.title
    }
    if (sortMode !== 'manual') {
      for (const siblings of index.groups.values()) {
        siblings.sort((a, b) => sortMode === 'updated'
          ? entity(b).updatedAt - entity(a).updatedAt
          : titleOrder.compare(a.title, b.title))
      }
    }
    return index
  }, [docs, databases, canvases, preview, sortMode, renamed])
  const requestedRename = renamingId === undefined ? localRename : renamingId
  const editingId = onCommitRename && requestedRename && tree.byId.has(requestedRename) ? requestedRename : null
  const canMove = !pending && sortMode === 'manual' && !editingId
  const canRename = !!(onStartRename || onCommitRename) && !pending && !renamed
  const rows = useMemo(() => visibleUnifiedRows(tree, collapsed), [tree, collapsed])
  const editingIndex = editingId ? rows.findIndex(row => row.item.id === editingId) : -1
  const cursor = rows.some(row => row.item.id === focused) ? focused :
    rows.some(row => row.item.id === selected?.id) ? selected?.id : rows[0]?.item.id
  const virtual = rows.length > 100
  const viewport = useVirtualizer({
    count: rows.length, getScrollElement: () => ref.current, estimateSize: () => rowHeight,
    getItemKey: index => rows[index]!.item.id, overscan: 8, enabled: virtual,
    rangeExtractor: range => {
      const indices = defaultRangeExtractor(range)
      if (editingIndex >= 0 && !indices.includes(editingIndex)) indices.push(editingIndex)
      return indices
    }
  })

  function focusRow(index: number) {
    const row = rows[index]
    if (!row) return
    requestedFocus.current = row.item.id
    if (virtual) viewport.scrollToIndex(index)
    setFocused(row.item.id)
  }
  useLayoutEffect(() => {
    if (!requestedFocus.current || editingId) return
    const index = rows.findIndex(row => row.item.id === requestedFocus.current)
    const button = ref.current?.querySelector<HTMLButtonElement>(`[data-tree-index="${index}"]`)
    if (button) {
      requestedFocus.current = null
      button.focus({ preventScroll: true })
      button.scrollIntoView({ block: 'nearest' })
    } else if (virtual && index >= 0) viewport.scrollToIndex(index)
  })

  // A jump from a tab, backlink or search result reveals its path without
  // re-opening folders that the user later collapses by hand.
  const revealId = editingId ?? selected?.id
  const parentId = revealId && tree.byId.get(revealId)?.parentId
  useLayoutEffect(() => {
    if (!parentId) return
    const ancestors = new Set<string>()
    let parent: string | null | undefined = parentId
    while (parent && !ancestors.has(parent)) {
      ancestors.add(parent)
      parent = tree.byId.get(parent)?.parentId
    }
    setCollapsed(previous => {
      if (![...ancestors].some(id => previous.has(id))) return previous
      return new Set([...previous].filter(id => !ancestors.has(id)))
    })
  }, [revealId, parentId])

  // Signals are edge-triggered. Re-renders and edits must not continually
  // re-apply a previous "collapse all" over the user's manual toggles.
  useLayoutEffect(() => {
    if (!expandSignal) {
      appliedSignal.current = undefined
      return
    }
    const applied = appliedSignal.current
    if (applied?.mode === expandSignal.mode && applied.token === expandSignal.token) return
    if (editingId) {
      // A keyboard command may collapse a branch without first blurring
      // its input. Keep it mounted until blur (or IME compositionend) commits.
      ref.current?.querySelector<HTMLInputElement>('.wb-inline-rename')?.blur()
      return
    }
    appliedSignal.current = expandSignal
    const ids = [...tree.groups.keys()].filter(id => id !== null)
    setCollapsed(new Set(expandSignal.mode === 'expand' ? [] : ids))
  }, [expandSignal?.mode, expandSignal?.token, editingId])

  useLayoutEffect(() => {
    if (editingIndex < 0) return
    if (virtual) viewport.scrollToIndex(editingIndex)
    else ref.current?.querySelector('.wb-tree-editing')?.scrollIntoView({ block: 'nearest' })
  }, [editingIndex, editingId, virtual])

  useLayoutEffect(() => {
    if (!canMove) clear()
  }, [canMove])

  function startRename(item: UnifiedTreeItem) {
    if (!canRename) return
    setError('')
    clear()
    setFocused(item.id)
    if (renamingId === undefined && onCommitRename) setLocalRename(item.id)
    onStartRename?.(item)
  }

  async function finishRename(item: UnifiedTreeItem, title: string | null, keyboard: boolean) {
    setLocalRename(null)
    if (keyboard) requestedFocus.current = item.id
    if (!title || !onCommitRename) {
      onCancelRename?.()
      return
    }
    setRenamed({ id: item.id, title })
    try {
      await onCommitRename(item, title)
    } catch (reason) {
      setError(errorMessage(reason))
      onCancelRename?.()
    } finally {
      setRenamed(undefined)
    }
  }

  function contextMenu(item: UnifiedTreeItem, event: MouseEvent<HTMLDivElement>) {
    if (item.entityType === 'document' && onContextMenu) return onContextMenu(item.doc, event)
    if (item.entityType !== 'document' && onCollectionContextMenu) return onCollectionContextMenu(item, event)
    if (!canRename) return
    event.preventDefault()
    setMenu({ item, x: event.clientX, y: event.clientY })
  }

  function toggle(id: string) {
    setCollapsed(previous => {
      const next = new Set(previous)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  async function commit(move: TreeMove, keyboard = false) {
    if (!canMove) return
    const { input, entityType } = move
    setError('')
    setPending(move)
    if (input.parentId && collapsed.has(input.parentId)) toggle(input.parentId)
    if (keyboard) requestedFocus.current = input.id
    try {
      if (entityType === 'document') {
        const next = await (onMove ? onMove(input) : workbenchApi().moveDocument(input))
        setSaved({ base: documents, docs: next })
        onDocumentsChange?.(next)
      } else {
        const changeParent = entityType === 'database' ? onMoveDatabase : onMoveCanvas
        await changeParent?.(input.id, input.parentId)
      }
    } catch (reason) {
      if (keyboard) requestedFocus.current = input.id
      setError(errorMessage(reason))
    } finally { setPending(undefined) }
  }

  function placementFor(id: string, target: string, zone: DropZone): Placement | undefined {
    if (!canMove) return
    const source = tree.byId.get(id)
    const over = tree.byId.get(target)
    if (!source || !over || id === target) return
    const { entityType } = source
    if (entityType === 'document') {
      // Only documents have ranks. A collection must never become a SQLite rank anchor.
      if (over.entityType !== 'document') return
      const input = dropInput(tree.documents, id, target, zone)
      if (input) return { target, zone, move: { entityType, input } }
    } else {
      if (entityType === 'database' ? !onMoveDatabase : !onMoveCanvas) return
      const parent = unifiedCollectionParentForDrop(tree, over, zone, source)
      if (parent) return { target, zone, move: { entityType, input: { id, ...parent } } }
    }
  }

  function keyDown(event: KeyboardEvent, row: UnifiedTreeRow, index: number) {
    const { item, hasChildren } = row
    if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return
    if (event.key === 'F2' && canRename) {
      event.preventDefault()
      startRename(item)
      return
    }
    if (event.altKey && event.key.startsWith('Arrow')) {
      event.preventDefault()
      if (!canMove) return
      if (item.entityType === 'document') {
        const input = keyboardMove(tree.documents, item.doc, event.key)
        if (input) void commit({ entityType: 'document', input }, true)
      } else {
        const outdent = event.key === 'ArrowLeft'
        const target = outdent ? item.parentId :
          event.key === 'ArrowRight' && tree.documents.groups.get(item.parentId)?.at(-1)?.id
        const result = target && placementFor(item.id, target, outdent ? 'after' : 'inside')
        if (result) void commit(result.move, true)
      }
      return
    }
    switch (event.key) {
      case 'ArrowDown': focusRow(index + 1); break
      case 'ArrowUp': focusRow(index - 1); break
      case 'Home': focusRow(0); break
      case 'End': focusRow(rows.length - 1); break
      case 'ArrowRight':
        if (hasChildren && collapsed.has(item.id)) toggle(item.id)
        else if (hasChildren) focusRow(index + 1)
        break
      case 'ArrowLeft':
        if (hasChildren && !collapsed.has(item.id)) toggle(item.id)
        else if (item.parentId) focusRow(rows.findIndex(row => row.item.id === item.parentId))
        break
      default: return
    }
    event.preventDefault()
  }

  function destination({ active, collisions }: DragMoveEvent): Placement | undefined {
    const hit = collisions?.[0]
    const zone: unknown = hit?.data?.zone
    if (!hit || (zone !== 'before' && zone !== 'after' && zone !== 'inside')) return
    return placementFor(String(active.id), String(hit.id), zone)
  }
  function show(event: DragMoveEvent) {
    const next = destination(event)
    setPlacement(old => old?.target === next?.target && old?.zone === next?.zone ? old : next)
  }
  function release() { pressed.current = null }
  function clear() { release(); setDragging(undefined); setPlacement(undefined); setNative(undefined) }

  function startNativeDrag(event: DragEvent<HTMLButtonElement>, item: UnifiedTreeItem) {
    // Chromium hit-tests the original pointer coordinates again at dragstart.
    // Scrolling or a save-induced reorder must not pick up the neighbouring row.
    const source = pressed.current ? tree.byId.get(pressed.current) : item
    if (!canMove || !source || !onExportDrag) {
      event.preventDefault()
      return
    }
    event.dataTransfer.effectAllowed = source.entityType === 'document' ? 'copyMove' : 'move'
    if (source.entityType === 'document') onExportDrag(source.doc, event.dataTransfer)
    else event.dataTransfer.setData('application/x-hjmnote-collection', source.id)
    setNative(source.id)
    const pill = document.createElement('div')
    pill.className = 'wb-drag-pill wb-native-pill'
    pill.textContent = source.title
    document.body.append(pill)
    event.dataTransfer.setDragImage(pill, 4, 12)
    requestAnimationFrame(() => pill.remove())
  }

  function nativeTarget(event: DragEvent): Placement | undefined {
    if (!native || !(event.target instanceof Element)) return
    const row = event.target.closest('.wb-tree-row')
    const index = row?.querySelector<HTMLElement>('[data-tree-index]')?.dataset.treeIndex
    const target = rows[Number(index)]?.item.id
    if (!row || !target) return
    const rect = row.getBoundingClientRect()
    return placementFor(native, target, zoneAt((event.clientY - rect.top) / rect.height))
  }

  function actionsFor(item: UnifiedTreeItem) {
    if (item.entityType !== 'document') return renderCollectionActions?.(item)
    const custom = renderActions?.(item.doc)
    if (!onCreatePage && !onCreateFolder) return custom
    function create(callback: (parentId: string) => void) {
      if (collapsed.has(item.id)) toggle(item.id)
      callback(item.id)
    }
    return <>
      {custom}
      {onCreatePage && <button type="button" className="wb-icon" aria-label="新建子文档" title="新建子文档"
        onClick={() => create(onCreatePage)}><FilePlus2 size={14} /></button>}
      {onCreateFolder && <button type="button" className="wb-icon" aria-label="新建子文件夹" title="新建子文件夹"
        onClick={() => create(onCreateFolder)}><FolderPlus size={14} /></button>}
    </>
  }

  function render(row: UnifiedTreeRow, index: number) {
    const { item } = row
    const { id, entityType } = item
    const open = entityType === 'document' ? onOpen : entityType === 'database' ? onOpenDatabase : onOpenCanvas
    return <DocRow key={id} row={row} index={index} selected={selected?.kind === entityType && selected.id === id}
      tabbable={cursor === id} nativeActive={native === id}
      editing={editingId === id} onRename={canRename ? () => startRename(item) : undefined}
      onFinish={(title, keyboard) => void finishRename(item, title, keyboard)}
      onContextMenu={event => contextMenu(item, event)}
      onNativePress={() => { pressed.current = id }}
      nativeDrag={onExportDrag && (event => startNativeDrag(event, item))}
      disabled={!canMove} expanded={!collapsed.has(id)} zone={placement?.target === id ? placement.zone : undefined}
      motionSettings={motionSettings} instructions={instructions} actions={actionsFor(item)} onFocus={() => setFocused(id)}
      onOpen={() => open?.(id)} onKeyDown={event => keyDown(event, row, index)} onToggle={() => toggle(id)} />
  }

  return <DndContext sensors={sensors} collisionDetection={detectZone}
    accessibility={{ announcements: {
      onDragStart: () => '开始移动项目', onDragOver: () => undefined,
      onDragEnd: () => '结束拖动', onDragCancel: () => '已取消移动'
    } }}
    onDragStart={({ active }) => setDragging(tree.byId.get(String(active.id)))}
    onDragMove={show} onDragOver={show} onDragCancel={clear}
    onDragEnd={event => {
      const result = destination(event)
      clear()
      if (result) void commit(result.move)
    }}>
    <span className="sr-only" id={instructions}>方向键浏览、展开或收起。{canRename && '按 F2 重命名。'}
      {sortMode === 'manual' ? '按住 Option 或 Alt，按上下键排序文档，左右键调整层级。' : '切换回手动排序后可拖动项目。'}
    </span>
    <div className="wb-tree" role="tree" aria-label="知识目录" ref={ref} data-sort={sortMode} data-virtual={virtual} aria-busy={!!pending}
      onPointerUp={release} onPointerCancel={release}
      onDragOver={event => {
        if (!native) return
        const next = nativeTarget(event)
        setPlacement(old => old?.target === next?.target && old?.zone === next?.zone ? old : next)
        if (!next) return
        event.preventDefault()
        event.dataTransfer.dropEffect = 'move'
      }}
      onDragLeave={event => {
        if (native && !(event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget))) {
          setPlacement(undefined)
        }
      }}
      onDrop={event => {
        if (!native) return
        event.preventDefault()
        const result = nativeTarget(event)
        clear()
        if (result) void commit(result.move)
      }} onDragEnd={clear}>
      {virtual ? <div role="none" style={{ height: viewport.getTotalSize(), position: 'relative' }}>
        {viewport.getVirtualItems().map(item => <div role="none" key={item.key}
          style={{ position: 'absolute', top: item.start, width: '100%' }}>{render(rows[item.index]!, item.index)}</div>)}
      </div> : rows.map(render)}
    </div>
    {menu && <Menu.Root open modal={false} onOpenChange={open => { if (!open) setMenu(undefined) }}>
      <Menu.Trigger aria-hidden tabIndex={-1} className="wb-menu-anchor" style={{ left: menu.x, top: menu.y }} />
      <Menu.Portal>
        <Menu.Content aria-label="目录项目操作" align="start" collisionPadding={10} asChild
          onCloseAutoFocus={event => event.preventDefault()}>
          <motion.div className="popup" initial={reduced ? false : { opacity: 0, scale: .97, y: 4 }}
            animate={{ opacity: 1, scale: 1, y: 0 }} transition={spring}>
            <MenuAction icon={Pencil} label="重命名" onSelect={() => startRename(menu.item)} />
          </motion.div>
        </Menu.Content>
      </Menu.Portal>
    </Menu.Root>}
    {!rows.length && <div className="empty-hint">目录还是空的，按 ⌘N 新建文档</div>}
    {error && <p className="wb-error" role="alert">{error}</p>}
    {createPortal(<DragOverlay dropAnimation={null} zIndex={70} adjustScale={false} modifiers={[floatBesidePointer]}>
      {dragging && <motion.div className="wb-drag-pill" initial={reduced ? false : { scale: .98, opacity: .6 }}
        animate={{ scale: reduced ? 1 : 1.02, opacity: 1 }} transition={spring}>
        <TreeIcon item={dragging} />
        <span className="wb-clip">{dragging.title}</span>
      </motion.div>}
    </DragOverlay>, document.body)}
  </DndContext>
}
