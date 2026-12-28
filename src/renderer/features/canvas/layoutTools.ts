import {
  computeBoundingBox, getNodesInsideFrame, type CanvasNode, type CanvasRect
} from '../../../shared/contracts/canvas'

export type Alignment = 'left' | 'centerX' | 'right' | 'top' | 'centerY' | 'bottom'
export type Distribution = 'horizontal' | 'vertical'
export type LayoutAction = Alignment | Distribution | 'tidy'

export function alignNodes<T extends CanvasRect>(nodes: readonly T[], direction: Alignment): T[] {
  const box = computeBoundingBox(nodes)
  if (!box || nodes.length < 2) return nodes.slice()
  const horizontal = direction === 'left' || direction === 'right' || direction === 'centerX'
  const axis = horizontal ? 'x' : 'y'
  const span = horizontal ? 'width' : 'height'
  const fraction = direction === 'left' || direction === 'top' ? 0 :
    direction === 'right' || direction === 'bottom' ? 1 : .5
  return nodes.map(node => ({ ...node, [axis]: box[axis] + (box[span] - node[span]) * fraction }))
}

/** Equalize edge-to-edge gaps. Expand a crowded run just enough to avoid overlap. */
export function distributeNodes<T extends CanvasRect>(nodes: readonly T[], direction: Distribution): T[] {
  if (nodes.length < 3) return nodes.slice()
  const axis = direction === 'horizontal' ? 'x' : 'y'
  const span = direction === 'horizontal' ? 'width' : 'height'
  const box = computeBoundingBox(nodes)!
  const occupied = nodes.reduce((sum, node) => sum + node[span], 0)
  const gap = Math.max(0, (box[span] - occupied) / (nodes.length - 1))
  const result = nodes.slice()
  let cursor = box[axis]
  for (const [index, node] of [...nodes.entries()].sort((a, b) => a[1][axis] - b[1][axis])) {
    result[index] = { ...node, [axis]: cursor }
    cursor += node[span] + gap
  }
  return result
}

/** Preserve the top-left corner and reading order, without changing z-order or sizes.
 * Each track fits its widest/tallest member, so mixed card sizes never collide. */
export function tidyUp<T extends CanvasRect>(nodes: readonly T[], gap = 24, columns = Math.ceil(Math.sqrt(nodes.length))): T[] {
  if (nodes.length < 2) return nodes.slice()
  const origin = computeBoundingBox(nodes)!
  const count = Math.max(1, Math.min(nodes.length, Math.trunc(columns) || 1))
  const spacing = Math.max(0, gap)
  const order = [...nodes.entries()].sort((a, b) => a[1].y - b[1].y || a[1].x - b[1].x)
  const rows: [number, T][][] = []
  const widths = Array<number>(count).fill(0)
  for (let i = 0; i < order.length; i += count) {
    const row = order.slice(i, i + count).sort((a, b) => a[1].x - b[1].x)
    row.forEach(([, node], column) => { widths[column] = Math.max(widths[column]!, node.width) })
    rows.push(row)
  }
  const result = nodes.slice()
  let y = origin.y
  for (const row of rows) {
    let x = origin.x, height = 0
    row.forEach(([index, node], column) => {
      result[index] = { ...node, x, y }
      x += widths[column]! + spacing
      height = Math.max(height, node.height)
    })
    y += height + spacing
  }
  return result
}

/** Freeze frame membership before moving anything. A frame and its contents
 * count as one layout target, even when the marquee selected both. */
export function layoutTargets(nodes: CanvasNode[], ids: ReadonlySet<string>) {
  const selected = nodes.filter(node => ids.has(node.id) && !node.data.locked)
  const owners = new Map<string, string>()
  const frames = selected.filter(node => node.kind === 'frame')
    .sort((a, b) => b.width * b.height - a.width * a.height)
  for (const frame of frames) {
    if (owners.has(frame.id)) continue
    for (const member of getNodesInsideFrame(frame, nodes)) {
      if (member.data.locked) continue
      if (member.kind === 'frame' && (member.width >= frame.width || member.height >= frame.height)) continue
      if (!owners.has(member.id)) owners.set(member.id, frame.id)
    }
  }
  return { targets: selected.filter(node => !owners.has(node.id)), owners }
}

export function layoutSelection(nodes: CanvasNode[], ids: ReadonlySet<string>, action: LayoutAction) {
  const { targets, owners } = layoutTargets(nodes, ids)
  if (targets.length < 2) return nodes
  const arranged = action === 'tidy' ? tidyUp(targets) :
    action === 'horizontal' || action === 'vertical' ? distributeNodes(targets, action) : alignNodes(targets, action)
  const deltas = new Map(targets.flatMap((node, index) => {
    const next = arranged[index]!
    const x = next.x - node.x, y = next.y - node.y
    return x || y ? [[node.id, { x, y }] as const] : []
  }))
  if (!deltas.size) return nodes
  return nodes.map(node => {
    if (node.data.locked) return node
    const delta = deltas.get(owners.get(node.id) ?? node.id)
    return delta ? { ...node, x: node.x + delta.x, y: node.y + delta.y } : node
  })
}
