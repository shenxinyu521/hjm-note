import { memo, useId } from 'react'
import {
  canvasToScreen, canvasTones, computeSmartAnchorPath, type CanvasEdge, type CanvasNode, type CanvasRect,
  type CanvasViewport, type SnapGuide
} from '../../../shared/contracts/canvas'
import type { Wire } from './gestures'
import type { DraftChange } from './session'
import { InlineText } from './Nodes'

interface EdgeActions {
  edit: (id: string) => void
  finish: (id: string, text?: string) => void
  draft: DraftChange
  focusEdge: (id: string) => void
}

interface LinkProps extends EdgeActions {
  edge: CanvasEdge
  source: CanvasNode
  target: CanvasNode
  selected: boolean
  editing: boolean
  prefix: string
}

const Link = memo(function Link({ edge, source, target, selected, editing, prefix, edit, finish, draft, focusEdge }: LinkProps) {
  const { path, label } = computeSmartAnchorPath(source, target, edge.sourceAnchor, edge.targetAnchor, edge.style.route)
  const { style, id } = edge
  const tone = style.tone ?? 'paper'
  const arrow = `url(#${prefix}-${selected ? 'active' : tone})`
  return <>
    <svg className="cv-link" width="1" height="1" data-tone={tone} data-route={style.route ?? 'curve'} data-selected={selected}>
      <path d={path} stroke="transparent" strokeWidth={16} pointerEvents="stroke" data-cv-edge={id}
        tabIndex={0} role="button" aria-label={'连线 · ' + (edge.label || '未命名')}
        onFocus={() => focusEdge(id)} onDoubleClick={() => edit(id)} />
      <path d={path} className="cv-line" strokeDasharray={style.dashed ? '7 5' : undefined}
        markerStart={style.arrowStart ? arrow : undefined} markerEnd={style.arrowEnd ? arrow : undefined} />
    </svg>
    {(editing || edge.label) && <div className="cv-link-label" data-cv-edge={id} data-tone={tone} data-selected={selected}
      style={{ left: label.x, top: label.y }} onDoubleClick={() => edit(id)}>
      {editing ? <InlineText id={id} single initial={edge.label ?? ''} label="连线文字" finish={finish} draft={draft} /> : edge.label}
    </div>}
  </>
})

function Pending({ wire, nodes }: { wire: Wire; nodes: ReadonlyMap<string, CanvasNode> }) {
  const source = nodes.get(wire.source.id)
  if (!source) return null
  const target = (wire.target && nodes.get(wire.target.id)) ?? { ...wire.cursor, width: 0, height: 0 }
  const { path, start, end } = computeSmartAnchorPath(source, target, wire.source.side, wire.target?.side)
  return <svg className="cv-link cv-pending" width="1" height="1" aria-hidden>
    <path d={path} className="cv-line" strokeDasharray="6 4" />
    <circle cx={start.x} cy={start.y} r={4} />
    <circle cx={end.x} cy={end.y} r={4} />
  </svg>
}

export function Edges({ edges, nodes, active, editing, wire, ...actions }: EdgeActions & {
  edges: CanvasEdge[]; nodes: ReadonlyMap<string, CanvasNode>; active?: string; editing?: string; wire?: Wire
}) {
  const prefix = useId()
  return <>
    <svg width="0" height="0" aria-hidden className="cv-defs">
      <defs>
        {[...canvasTones, 'active'].map(tone =>
          <marker key={tone} id={`${prefix}-${tone}`} markerWidth="10" markerHeight="10" markerUnits="userSpaceOnUse"
            orient="auto-start-reverse" refX="9" refY="5" data-tone={tone}>
            <path d="M1 1 L9 5 L1 9" fill="none" stroke="var(--cv-line)" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
          </marker>)}
      </defs>
    </svg>
    {edges.map(edge => {
      const source = nodes.get(edge.sourceNodeId), target = nodes.get(edge.targetNodeId)
      return source && target && <Link key={edge.id} edge={edge} source={source} target={target} prefix={prefix}
        selected={active === edge.id} editing={edge.id === editing} {...actions} />
    })}
    {wire && <Pending wire={wire} nodes={nodes} />}
  </>
}

export function Guides({ guides, view, box }: { guides?: SnapGuide[]; view: CanvasViewport; box?: CanvasRect }) {
  return <svg className="cv-guides" width="100%" height="100%" aria-hidden>
    {guides?.map(({ axis, value, from, to }) => {
      const coordinate = Math.round(value * view.zoom + view[axis]) + 0.5
      const cross = axis === 'x' ? view.y : view.x
      const start = Math.round(from * view.zoom + cross) - 8
      const end = Math.round(to * view.zoom + cross) + 8
      return axis === 'x' ? <line key={axis} x1={coordinate} x2={coordinate} y1={start} y2={end} /> :
        <line key={axis} y1={coordinate} y2={coordinate} x1={start} x2={end} />
    })}
    {box && <rect {...canvasToScreen(box, view)} width={box.width * view.zoom} height={box.height * view.zoom} rx={3} />}
  </svg>
}
