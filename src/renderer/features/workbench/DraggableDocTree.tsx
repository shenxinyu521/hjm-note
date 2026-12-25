import { useId, useLayoutEffect, useMemo, useRef, useState, type DragEvent, type KeyboardEvent, type MouseEvent, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import {
  DndContext, DragOverlay, PointerSensor, pointerWithin, useDraggable, useDroppable, useSensor, useSensors,
  type CollisionDetection, type DragMoveEvent, type Modifier
} from '@dnd-kit/core'
import { useVirtualizer } from '@tanstack/react-virtual'
import { motion } from 'motion/react'
import { ChevronRight, FilePlus2, Folder, FolderOpen, FolderPlus } from 'lucide-react'
import type { MoveDocumentInput } from '../../../shared/contracts/workbench'
import type { DocumentSummary } from '../../../shared/types'
import { PageIcon } from '../../components/common'
import { useWorkbenchMotion } from './useWorkbenchMotion'
import { errorMessage, workbenchApi } from './api'
import { dropInput, indexTree, keyboardMove, treeTitle, visibleRows, type DropZone, type TreeRow } from './treeModel'

export interface DraggableDocTreeProps {
  documents: DocumentSummary[]
  activeId?: string | null
  onOpen: (id: string) => void
  onExportDrag?: (doc: DocumentSummary, data: DataTransfer) => void
  onContextMenu?: (doc: DocumentSummary, event: MouseEvent<HTMLDivElement>) => void
  onCreatePage?: (parentId: string) => void
  onCreateFolder?: (parentId: string) => void
  onMove?: (input: MoveDocumentInput) => Promise<DocumentSummary[]>
  onDocumentsChange?: (docs: DocumentSummary[]) => void
  renderActions?: (doc: DocumentSummary) => ReactNode
  defaultCollapsed?: string[]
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

const detectZone: CollisionDetection = args => {
  const hit = pointerWithin(args)[0]
  if (!hit || !args.pointerCoordinates) return []
  const rect = args.droppableRects.get(hit.id)
  if (!rect) return []
  const offset = (args.pointerCoordinates.y - rect.top) / rect.height
  const zone: DropZone = offset < .25 ? 'before' : offset > .75 ? 'after' : 'inside'
  return [{ ...hit, data: { ...hit.data, zone } }]
}

interface RowProps {
  motionSettings: ReturnType<typeof useWorkbenchMotion>
  row: TreeRow
  index: number
  expanded: boolean
  selected: boolean
  tabbable: boolean
  disabled: boolean
  zone?: DropZone
  instructions: string
  nativeDrag?: (event: DragEvent<HTMLButtonElement>) => void
  onContextMenu?: (event: MouseEvent<HTMLDivElement>) => void
  nativeActive: boolean
  actions?: ReactNode
  onFocus: () => void
  onOpen: () => void
  onToggle: () => void
  onKeyDown: (event: KeyboardEvent) => void
}

function DocRow({ row, index, expanded, selected, tabbable, disabled, zone, instructions, motionSettings,
  actions, onToggle, ...events }: RowProps) {
  const { doc, depth, hasChildren, childCount, count, position } = row
  const { setNodeRef, listeners, isDragging } = useDraggable({ id: doc.id, disabled })
  const drop = useDroppable({ id: doc.id, disabled })
  const { reduced, spring } = motionSettings
  const folder = doc.kind === 'folder'
  const FolderIcon = hasChildren && expanded ? FolderOpen : Folder
  const title = treeTitle(doc)

  return <div role="none" ref={drop.setNodeRef} className="wb-tree-row" data-zone={zone}
    onContextMenu={events.onContextMenu} data-dragging={isDragging || events.nativeActive} data-active={selected} style={{ paddingLeft: 4 + 16 * Math.min(depth, 6) }}>
    {hasChildren ? <button type="button" tabIndex={-1} className="wb-icon wb-tree-toggle"
      aria-label={(expanded ? '收起 ' : '展开 ') + title} onClick={onToggle}>
      <motion.span initial={false} animate={{ rotate: expanded ? 90 : 0 }}
        transition={spring}><ChevronRight size={13} /></motion.span>
    </button> : <span className="wb-tree-toggle" />}
    <button ref={setNodeRef} type="button" role="treeitem" tabIndex={tabbable ? 0 : -1}
      data-tree-index={index} aria-level={depth + 1} aria-selected={selected} aria-posinset={position}
      aria-setsize={count} aria-expanded={hasChildren ? expanded : undefined} aria-describedby={instructions}
      className="wb-tree-open" title={title} onClick={events.onOpen}
      onFocus={events.onFocus} onKeyDown={events.onKeyDown}
      draggable={!disabled && !!events.nativeDrag} onDragStart={events.nativeDrag}
      onPointerDown={event => {
        // A pointer sensor cancels the native dragstart. Keep it for touch and
        // pen, while desktop drags can cross into a separate canvas surface.
        if (!events.nativeDrag || event.pointerType !== 'mouse') listeners?.onPointerDown?.(event)
      }}>
      {folder ? <FolderIcon size={15} aria-hidden /> : <PageIcon icon={doc.icon} size={15} />}
      <span className="wb-clip">{title}</span>
      {folder && <span className="wb-tree-count" aria-label={childCount + ' 个子项'}>{childCount}</span>}
    </button>
    {actions && <div className="wb-tree-actions">{actions}</div>}
    {zone && zone !== 'inside' && <motion.span aria-hidden className="wb-beam"
      style={{ left: 8 + Math.min(depth, 6) * 16 }} initial={reduced ? false : { opacity: 0, scaleX: .92 }}
      animate={{ opacity: 1, scaleX: 1 }} transition={spring} />}
  </div>
}

interface Placement { target: string; zone: DropZone; input: MoveDocumentInput }

export function DraggableDocTree({ documents, activeId, onOpen, onMove, onDocumentsChange, renderActions,
  defaultCollapsed, onCreatePage, onCreateFolder, onContextMenu, onExportDrag }: DraggableDocTreeProps) {
  const [collapsed, setCollapsed] = useState(() => new Set(defaultCollapsed))
  const [focused, setFocused] = useState<string | null>(null)
  const [dragging, setDragging] = useState<DocumentSummary>()
  const [native, setNative] = useState<string>()
  const [placement, setPlacement] = useState<Placement>()
  const [pending, setPending] = useState<MoveDocumentInput>()
  const [saved, setSaved] = useState<{ base: DocumentSummary[]; docs: DocumentSummary[] }>()
  const [error, setError] = useState('')
  const ref = useRef<HTMLDivElement>(null)
  const requestedFocus = useRef<string | null>(null)
  const instructions = useId()
  const motionSettings = useWorkbenchMotion()
  const { reduced, spring } = motionSettings
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 5 } }))
  const docs = saved?.base === documents ? saved.docs : documents
  const tree = useMemo(() => indexTree(docs, pending), [docs, pending])
  const rows = useMemo(() => visibleRows(tree, collapsed), [tree, collapsed])
  const cursor = rows.some(row => row.doc.id === focused) ? focused :
    rows.some(row => row.doc.id === activeId) ? activeId : rows[0]?.doc.id
  const virtual = rows.length > 100
  const viewport = useVirtualizer({
    count: rows.length, getScrollElement: () => ref.current, estimateSize: () => rowHeight,
    getItemKey: index => rows[index]!.doc.id, overscan: 8, enabled: virtual
  })

  function focusRow(index: number) {
    const row = rows[index]
    if (!row) return
    requestedFocus.current = row.doc.id
    if (virtual) viewport.scrollToIndex(index)
    setFocused(row.doc.id)
  }
  useLayoutEffect(() => {
    if (!requestedFocus.current) return
    const index = rows.findIndex(row => row.doc.id === requestedFocus.current)
    const button = ref.current?.querySelector<HTMLButtonElement>(`[data-tree-index="${index}"]`)
    if (button) {
      requestedFocus.current = null
      button.focus({ preventScroll: true })
      button.scrollIntoView({ block: 'nearest' })
    } else if (virtual && index >= 0) viewport.scrollToIndex(index)
  })

  // A jump from a tab, backlink or search result reveals its path without
  // re-opening folders that the user later collapses by hand.
  useLayoutEffect(() => {
    if (!activeId) return
    const ancestors = new Set<string>()
    let parent = tree.byId.get(activeId)?.parentId
    while (parent && !ancestors.has(parent)) {
      ancestors.add(parent)
      parent = tree.byId.get(parent)?.parentId
    }
    setCollapsed(previous => {
      if (![...ancestors].some(id => previous.has(id))) return previous
      return new Set([...previous].filter(id => !ancestors.has(id)))
    })
  }, [activeId])

  function toggle(id: string) {
    setCollapsed(previous => {
      const next = new Set(previous)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  async function commit(input: MoveDocumentInput, keyboard = false) {
    if (pending) return
    setError('')
    setPending(input)
    if (input.parentId && collapsed.has(input.parentId)) toggle(input.parentId)
    if (keyboard) requestedFocus.current = input.id
    try {
      const next = await (onMove ? onMove(input) : workbenchApi().moveDocument(input))
      setSaved({ base: documents, docs: next })
      onDocumentsChange?.(next)
    } catch (reason) {
      if (keyboard) requestedFocus.current = input.id
      setError(errorMessage(reason))
    } finally { setPending(undefined) }
  }

  function keyDown(event: KeyboardEvent, row: TreeRow, index: number) {
    const { doc, hasChildren } = row
    if (event.altKey && event.key.startsWith('Arrow')) {
      event.preventDefault()
      const input = keyboardMove(tree, doc, event.key)
      if (input) void commit(input, true)
      return
    }
    switch (event.key) {
      case 'ArrowDown': focusRow(index + 1); break
      case 'ArrowUp': focusRow(index - 1); break
      case 'Home': focusRow(0); break
      case 'End': focusRow(rows.length - 1); break
      case 'ArrowRight':
        if (hasChildren && collapsed.has(doc.id)) toggle(doc.id)
        else if (hasChildren) focusRow(index + 1)
        break
      case 'ArrowLeft':
        if (hasChildren && !collapsed.has(doc.id)) toggle(doc.id)
        else if (doc.parentId) focusRow(rows.findIndex(item => item.doc.id === doc.parentId))
        break
      default: return
    }
    event.preventDefault()
  }

  function destination({ active, collisions }: DragMoveEvent): Placement | undefined {
    const hit = collisions?.[0]
    const zone: unknown = hit?.data?.zone
    if (!hit || (zone !== 'before' && zone !== 'after' && zone !== 'inside')) return
    const target = String(hit.id)
    const input = dropInput(tree, String(active.id), target, zone)
    if (input) return { target, zone, input }
  }
  function show(event: DragMoveEvent) {
    const next = destination(event)
    setPlacement(old => old?.target === next?.target && old?.zone === next?.zone ? old : next)
  }
  function clear() { setDragging(undefined); setPlacement(undefined); setNative(undefined) }

  function nativeTarget(event: DragEvent): Placement | undefined {
    if (!native || !(event.target instanceof Element)) return
    const row = event.target.closest('.wb-tree-row')
    const index = row?.querySelector<HTMLElement>('[data-tree-index]')?.dataset.treeIndex
    const target = rows[Number(index)]?.doc.id
    if (!row || !target) return
    const rect = row.getBoundingClientRect()
    const offset = (event.clientY - rect.top) / rect.height
    const zone = offset < .25 ? 'before' : offset > .75 ? 'after' : 'inside'
    const input = dropInput(tree, native, target, zone)
    if (input) return { target, zone, input }
  }

  function render(row: TreeRow, index: number) {
    const { doc } = row
    const custom = renderActions?.(doc)
    function create(callback: (parentId: string) => void) {
      if (collapsed.has(doc.id)) toggle(doc.id)
      callback(doc.id)
    }
    const actions = onCreatePage || onCreateFolder ? <>
      {custom}
      {onCreatePage && <button type="button" className="wb-icon" aria-label="新建子文档" title="新建子文档"
        onClick={() => create(onCreatePage)}><FilePlus2 size={14} /></button>}
      {onCreateFolder && <button type="button" className="wb-icon" aria-label="新建子文件夹" title="新建子文件夹"
        onClick={() => create(onCreateFolder)}><FolderPlus size={14} /></button>}
    </> : custom
    return <DocRow key={doc.id} row={row} index={index} selected={activeId === doc.id} tabbable={cursor === doc.id}
      nativeActive={native === doc.id} onContextMenu={event => onContextMenu?.(doc, event)}
      nativeDrag={onExportDrag && (event => {
        event.dataTransfer.effectAllowed = 'copyMove'
        onExportDrag(doc, event.dataTransfer)
        setNative(doc.id)
        const pill = document.createElement('div')
        pill.className = 'wb-drag-pill wb-native-pill'
        pill.textContent = treeTitle(doc)
        document.body.append(pill)
        event.dataTransfer.setDragImage(pill, 4, 12)
        requestAnimationFrame(() => pill.remove())
      })}
      disabled={!!pending} expanded={!collapsed.has(doc.id)} zone={placement?.target === doc.id ? placement.zone : undefined}
      motionSettings={motionSettings} instructions={instructions} actions={actions} onFocus={() => setFocused(doc.id)}
      onOpen={() => onOpen(doc.id)} onKeyDown={event => keyDown(event, row, index)} onToggle={() => toggle(doc.id)} />
  }

  return <DndContext sensors={sensors} collisionDetection={detectZone}
    accessibility={{ announcements: {
      onDragStart: () => '开始移动文档', onDragOver: () => undefined,
      onDragEnd: () => '结束拖动', onDragCancel: () => '已取消移动'
    } }}
    onDragStart={({ active }) => setDragging(tree.byId.get(String(active.id)))}
    onDragMove={show} onDragOver={show} onDragCancel={clear}
    onDragEnd={event => {
      const result = destination(event)
      clear()
      if (result) void commit(result.input)
    }}>
    <span className="sr-only" id={instructions}>方向键浏览、展开或收起。按住 Option 或 Alt，按上下键排序，左右键调整层级。</span>
    <div className="wb-tree" role="tree" aria-label="文档树" ref={ref} data-virtual={virtual} aria-busy={!!pending}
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
        if (result) void commit(result.input)
      }} onDragEnd={clear}>
      {virtual ? <div role="none" style={{ height: viewport.getTotalSize(), position: 'relative' }}>
        {viewport.getVirtualItems().map(item => <div role="none" key={item.key}
          style={{ position: 'absolute', top: item.start, width: '100%' }}>{render(rows[item.index]!, item.index)}</div>)}
      </div> : rows.map(render)}
    </div>
    {!rows.length && <div className="empty-hint">还没有文档，按 ⌘N 开始写作</div>}
    {error && <p className="wb-error" role="alert">{error}</p>}
    {createPortal(<DragOverlay dropAnimation={null} zIndex={70} adjustScale={false} modifiers={[floatBesidePointer]}>
      {dragging && <motion.div className="wb-drag-pill" initial={reduced ? false : { scale: .98, opacity: .6 }}
        animate={{ scale: reduced ? 1 : 1.02, opacity: 1 }} transition={spring}>
        {dragging.kind === 'folder' ? <Folder size={15} /> : <PageIcon icon={dragging.icon} size={15} />}
        <span className="wb-clip">{treeTitle(dragging)}</span>
      </motion.div>}
    </DragOverlay>, document.body)}
  </DndContext>
}
