import { useId, useLayoutEffect, useMemo, useRef, useState, type DragEvent, type KeyboardEvent, type MouseEvent, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import {
  DndContext, DragOverlay, PointerSensor, pointerWithin, useDraggable, useDroppable, useSensor, useSensors,
  type CollisionDetection, type DragMoveEvent, type Modifier
} from '@dnd-kit/core'
import { useVirtualizer } from '@tanstack/react-virtual'
import { motion } from 'motion/react'
import { ChevronRight, FilePlus2, Folder, FolderOpen, FolderPlus, PanelsTopLeft, Table2 } from 'lucide-react'
import type { CanvasSummary } from '../../../shared/contracts/canvas'
import type { DatabaseSummary } from '../../../shared/contracts/database'
import type { MoveDocumentInput } from '../../../shared/contracts/workbench'
import type { DocumentSummary } from '../../../shared/types'
import { PageIcon } from '../../components/common'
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

  return <div role="none" ref={drop.setNodeRef} className="wb-tree-row" data-zone={zone}
    onContextMenu={events.onContextMenu} data-dragging={isDragging || events.nativeActive} data-active={selected} style={{ paddingLeft: 4 + 16 * Math.min(depth, 6) }}>
    {hasChildren ? <button type="button" tabIndex={-1} className="wb-icon wb-tree-toggle"
      aria-label={(expanded ? '收起 ' : '展开 ') + title} onClick={onToggle}>
      <motion.span initial={false} animate={{ rotate: expanded ? 90 : 0 }}
        transition={spring}><ChevronRight size={13} /></motion.span>
    </button> : <span className="wb-tree-toggle" />}
    <button ref={setNodeRef} type="button" role="treeitem" tabIndex={tabbable ? 0 : -1}
      data-entity={item.entityType} data-tree-index={index} aria-level={depth + 1} aria-selected={selected} aria-posinset={position}
      aria-setsize={count} aria-expanded={hasChildren ? expanded : undefined} aria-describedby={instructions}
      className="wb-tree-open" title={title} onClick={events.onOpen}
      onFocus={events.onFocus} onKeyDown={events.onKeyDown}
      draggable={!disabled && !!events.nativeDrag} onDragStart={events.nativeDrag}
      onPointerDown={event => {
        // A pointer sensor cancels the native dragstart. Keep it for touch and
        // pen, while desktop drags can cross into a separate canvas surface.
        if (events.nativeDrag && event.pointerType === 'mouse') events.onNativePress()
        else listeners?.onPointerDown?.(event)
      }}>
      <TreeIcon item={item} expanded={hasChildren && expanded} />
      <span className="wb-clip">{title}</span>
      {folder && <span className="wb-tree-count" aria-label={childCount + ' 个子项'}>{childCount}</span>}
    </button>
    {actions && <div className="wb-tree-actions">{actions}</div>}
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
  onContextMenu, onExportDrag }: DraggableDocTreeProps) {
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
  const pressed = useRef<string | null>(null)
  const instructions = useId()
  const motionSettings = useWorkbenchMotion()
  const { reduced, spring } = motionSettings
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 5 } }))
  const docs = saved?.base === documents ? saved.docs : documents
  const selected = activeItem === undefined && activeId ? { kind: 'document', id: activeId } : activeItem
  const preview = pending?.entityType === 'document' ? pending.input : undefined
  const tree = useMemo(() => indexUnifiedTree(docs, databases, canvases, preview), [docs, databases, canvases, preview])
  const rows = useMemo(() => visibleUnifiedRows(tree, collapsed), [tree, collapsed])
  const cursor = rows.some(row => row.item.id === focused) ? focused :
    rows.some(row => row.item.id === selected?.id) ? selected?.id : rows[0]?.item.id
  const virtual = rows.length > 100
  const viewport = useVirtualizer({
    count: rows.length, getScrollElement: () => ref.current, estimateSize: () => rowHeight,
    getItemKey: index => rows[index]!.item.id, overscan: 8, enabled: virtual
  })

  function focusRow(index: number) {
    const row = rows[index]
    if (!row) return
    requestedFocus.current = row.item.id
    if (virtual) viewport.scrollToIndex(index)
    setFocused(row.item.id)
  }
  useLayoutEffect(() => {
    if (!requestedFocus.current) return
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
  const parentId = selected && tree.byId.get(selected.id)?.parentId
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
  }, [selected?.id, parentId])

  function toggle(id: string) {
    setCollapsed(previous => {
      const next = new Set(previous)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  async function commit(move: TreeMove, keyboard = false) {
    if (pending) return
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
    if (event.altKey && event.key.startsWith('Arrow')) {
      event.preventDefault()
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
    if (!source || !onExportDrag) {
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
      onContextMenu={event => item.entityType === 'document'
        ? onContextMenu?.(item.doc, event) : onCollectionContextMenu?.(item, event)}
      onNativePress={() => { pressed.current = id }}
      nativeDrag={onExportDrag && (event => startNativeDrag(event, item))}
      disabled={!!pending} expanded={!collapsed.has(id)} zone={placement?.target === id ? placement.zone : undefined}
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
    <span className="sr-only" id={instructions}>方向键浏览、展开或收起。按住 Option 或 Alt，按上下键排序文档，左右键调整层级。</span>
    <div className="wb-tree" role="tree" aria-label="知识目录" ref={ref} data-virtual={virtual} aria-busy={!!pending}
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
