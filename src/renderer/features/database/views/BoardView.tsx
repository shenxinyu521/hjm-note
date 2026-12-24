import { useState } from 'react'
import { createPortal } from 'react-dom'
import { DndContext, DragOverlay, useDroppable, type DragEndEvent } from '@dnd-kit/core'
import { SortableContext, useSortable, verticalListSortingStrategy } from '@dnd-kit/sortable'
import { CSS } from '@dnd-kit/utilities'
import { Plus } from 'lucide-react'
import { motion, useReducedMotion } from 'motion/react'
import type { DatabaseRowRecord } from '../../../../shared/contracts/database'
import type { RowGroup } from '../../../../shared/formula'
import { SPRING_SNAPPY } from '../../../motion'
import { PreviewFields } from '../Cell'
import { useDatabase } from '../context'
import { Button, Glyph, Pill } from '../ui'
import { dropTarget, useDragSensors } from './drag'

function Preview({ row }: { row: DatabaseRowRecord }) {
  const { view } = useDatabase()
  return <>
    <div className="db-card-head"><Glyph name={row.icon} size={15} />
      <span>{row.title || '未命名记录'}</span>
    </div>
    <PreviewFields row={row} omit={view.config.groupByPropertyId ?? undefined} />
  </>
}

function Card({ row }: { row: DatabaseRowRecord }) {
  const { peek } = useDatabase()
  const { attributes, listeners, setNodeRef, isDragging, transform, transition, isOver } = useSortable({ id: row.id })
  const reduced = useReducedMotion()
  return <button type="button" ref={setNodeRef} {...attributes} {...listeners} className="db-card db-board-card"
    style={{ transform: reduced ? undefined : CSS.Translate.toString(transform), transition: reduced ? undefined : transition }}
    data-lifted={isDragging} data-over={isOver && !isDragging} onClick={() => peek(row.id)}>
    <Preview row={row} />
  </button>
}

const columnId = (group: RowGroup) => 'column:' + (group.key ?? '')
function Column({ group, fieldId }: { group: RowGroup; fieldId: string }) {
  const { create } = useDatabase()
  const { isOver, setNodeRef } = useDroppable({ id: columnId(group) })
  return <section className="db-column" ref={setNodeRef} data-over={isOver} aria-label={group.label}>
    <header className="db-flex">
      <Pill option={group.option ?? { id: '', label: group.label, color: 'gray' }} />
      <span className="db-count">{group.rows.length}</span>
    </header>
    <SortableContext items={group.rows.map(row => row.id)} strategy={verticalListSortingStrategy}>
      {group.rows.map(row => <Card key={row.id} row={row} />)}
    </SortableContext>
    <Button className="db-create" onClick={() => create({ [fieldId]: group.key })}><Plus size={14} />新建</Button>
  </section>
}

export function BoardView() {
  const { session, view, result, manage } = useDatabase()
  const sensors = useDragSensors()
  const reduced = useReducedMotion()
  const [active, setActive] = useState<DatabaseRowRecord | null>(null)
  const fieldId = view.config.groupByPropertyId
  if (!fieldId) return <div className="db-empty">选择状态或单选属性，将任务分列展示。
    <Button onClick={() => manage()}><Plus size={15} />新建属性</Button>
  </div>

  function drop({ active: dragged, over }: DragEndEvent) {
    setActive(null)
    if (!fieldId || !over || dragged.id === over.id) return
    const target = result.groups.find(group => columnId(group) === over.id || group.rows.some(row => row.id === over.id))
    if (!target) return
    const index = target.rows.findIndex(row => row.id === over.id)
    const original = target.rows.findIndex(row => row.id === dragged.id)
    const anchor = target.rows[index]
    const top = dragged.rect.current.translated?.top
    const below = original >= 0 ? original < index : top !== undefined && top > over.rect.top + over.rect.height / 2
    const otherRows = target.rows.filter(row => row.id !== dragged.id)
    const position = !anchor ? { afterRowId: otherRows.at(-1)?.id ?? null }
      : below ? { afterRowId: anchor.id } : { beforeRowId: anchor.id }
    session.moveRow(String(dragged.id), { ...position, groupPropertyId: fieldId, groupValue: target.key })
  }
  return <DndContext sensors={sensors} collisionDetection={dropTarget}
    onDragStart={event => setActive(result.rows.find(row => row.id === event.active.id) ?? null)}
    onDragCancel={() => setActive(null)} onDragEnd={drop}
    accessibility={{ screenReaderInstructions: { draggable: '按空格抓取卡片，方向键移动，再按空格放下，按 Esc 取消。' } }}>
    <div className="db-board">
      {result.groups.map(group => <Column key={columnId(group)} group={group} fieldId={fieldId} />)}
    </div>
    {createPortal(<DragOverlay dropAnimation={reduced ? null : undefined}>
      {active && <motion.div className="db-card db-board-card db-lift"
        initial={reduced ? false : { rotate: 0, scale: 1 }} animate={reduced ? {} : { rotate: 1.2, scale: 1.02 }}
        transition={SPRING_SNAPPY}><Preview row={active} /></motion.div>}
    </DragOverlay>, document.body)}
  </DndContext>
}
