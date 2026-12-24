import {
  KeyboardCode, KeyboardSensor, PointerSensor, closestCenter, pointerWithin, useSensor, useSensors,
  type CollisionDetection, type KeyboardCoordinateGetter
} from '@dnd-kit/core'
import { sortableKeyboardCoordinates } from '@dnd-kit/sortable'

// Calendar events are draggable, but only days (not events) are drop targets.
// Move the event's center onto the adjacent day, including across a week boundary.
export const calendarCoordinates: KeyboardCoordinateGetter = (event, { context }) => {
  const steps: Record<string, number> = { ArrowRight: 1, ArrowLeft: -1, ArrowDown: 7, ArrowUp: -7 }
  const step = steps[event.code]
  if (step === undefined) return
  event.preventDefault()
  const { collisionRect, droppableRects, over } = context
  if (!collisionRect || !over) return
  const ids = [...droppableRects.keys()].sort()
  const id = ids[ids.indexOf(over.id) + step]
  if (!id) return
  const target = droppableRects.get(id)
  if (!target) return
  return {
    x: target.left + (target.width - collisionRect.width) / 2,
    y: target.top + (target.height - collisionRect.height) / 2
  }
}

export function useDragSensors(coordinateGetter: KeyboardCoordinateGetter = sortableKeyboardCoordinates) {
  return useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 5 } }),
    useSensor(KeyboardSensor, {
      coordinateGetter,
      keyboardCodes: { start: [KeyboardCode.Space], cancel: [KeyboardCode.Esc], end: [KeyboardCode.Space, KeyboardCode.Enter] }
    })
  )
}

// Prefer a card under the cursor over its enclosing column. Keyboard moves have no pointer.
export const dropTarget: CollisionDetection = args => {
  if (!args.pointerCoordinates) return closestCenter(args)
  const hits = pointerWithin(args)
  const card = hits.find(hit => !String(hit.id).startsWith('column:'))
  return card ? [card] : hits
}
