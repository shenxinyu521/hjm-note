import { memo, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type PointerEvent } from 'react'
import { AnimatePresence, motion } from 'motion/react'
import {
  ArrowLeft, ArrowRight, BringToFront, Check, Circle, Copy, Diamond, Frame, Hand, ImagePlus,
  LetterText, Map, Maximize, Minus, MousePointer2, MoveUpRight, NotepadText, PenLine, Pencil,
  Plus, RectangleHorizontal, Redo2, SendToBack, Square, StickyNote, Trash2, Type, Undo2, type LucideIcon
} from 'lucide-react'
import {
  canvasShapes, canvasToScreen, canvasTones, computeBoundingBox, computeSmartAnchorPath, screenToCanvas,
  type CanvasEdge, type CanvasNode, type CanvasNodeData, type CanvasShape, type CanvasTone, type CanvasViewport
} from '../../../shared/contracts/canvas'
import { SPRING_SNAPPY } from '../../motion'
import type { Camera } from './camera'
import { overview, type Size, type Tool } from './model'
import { Button, usePop } from './ui'

export const toolList: { id: Tool; label: string; key: string; Icon: LucideIcon }[] = [
  { id: 'select', label: '选择', key: 'V', Icon: MousePointer2 },
  { id: 'hand', label: '平移', key: 'H', Icon: Hand },
  { id: 'sticky', label: '便签', key: 'S', Icon: StickyNote },
  { id: 'text', label: '文本', key: 'T', Icon: Type },
  { id: 'shape', label: '形状', key: 'R', Icon: RectangleHorizontal },
  { id: 'frame', label: '画框', key: 'F', Icon: Frame },
  { id: 'pen', label: '画笔', key: 'P', Icon: PenLine },
  { id: 'connect', label: '连线', key: 'C', Icon: MoveUpRight },
  { id: 'reference', label: '嵌入文档或块', key: 'D', Icon: NotepadText },
  { id: 'image', label: '插入本地图片', key: 'I', Icon: ImagePlus }
]

export const toneNames: Record<CanvasTone, string> = {
  paper: '素纸', terracotta: '陶土', amber: '琥珀', sage: '鼠尾草', sky: '雾蓝', lavender: '薰衣草'
}
export const shapes: Record<CanvasShape, [string, LucideIcon]> = {
  rect: ['矩形', Square], rounded: ['圆角矩形', RectangleHorizontal], diamond: ['菱形', Diamond], ellipse: ['椭圆', Circle]
}

interface DockProps {
  active: Tool
  choose: (tool: Tool) => void
  canUndo: boolean
  canRedo: boolean
  undo: () => void
  redo: () => void
}

export const Dock = memo(function Dock({ active, choose, canUndo, canRedo, undo, redo }: DockProps) {
  const pop = usePop()
  return <motion.div className="cv-dock cv-glass" role="toolbar" aria-label="画布工具" {...pop}>
    {toolList.map(({ id, label, Icon, key }) =>
      <Button key={id} label={label} shortcut={key} aria-pressed={active === id}
        className={id === 'sticky' || id === 'reference' ? 'cv-start-group' : ''}
        onClick={() => choose(id)}>
        {active === id && <motion.span className="cv-pill" layoutId="cv-tool" transition={SPRING_SNAPPY} />}
        <Icon size={18} />
      </Button>)}
    <Button label="撤销" shortcut="⌘Z" className="cv-start-group" disabled={!canUndo} onClick={undo}><Undo2 size={17} /></Button>
    <Button label="重做" shortcut="⇧⌘Z" disabled={!canRedo} onClick={redo}><Redo2 size={17} /></Button>
  </motion.div>
})

interface StyleProps {
  camera: Camera
  size: Size
  nodes: CanvasNode[]
  all: ReadonlyMap<string, CanvasNode>
  edge?: CanvasEdge
  update: (data: CanvasNodeData) => void
  styleEdge: (style: CanvasEdge['style']) => void
  edit: () => void
  order: (front: boolean) => void
  copy: () => void
  remove: () => void
}

export function StyleBar({ camera, size, nodes, all, edge, update, styleEdge, edit, order, copy, remove }: StyleProps) {
  const view = useSyncExternalStore(camera.subscribe, camera.snapshot)
  const pop = usePop()
  const bar = useRef<HTMLDivElement>(null)
  const [width, measure] = useState(0)
  useLayoutEffect(() => {
    const el = bar.current!
    const resize = new ResizeObserver(() => measure(el.offsetWidth))
    resize.observe(el)
    measure(el.offsetWidth)
    return () => resize.disconnect()
  }, [])
  const bounds = computeBoundingBox(nodes)
  const target = edge && computeSmartAnchorPath(all.get(edge.sourceNodeId)!, all.get(edge.targetNodeId)!,
    edge.sourceAnchor, edge.targetAnchor).label
  if (!bounds && !target) return null
  const center = canvasToScreen(target ?? { x: bounds!.x + bounds!.width / 2, y: bounds!.y }, view)
  const left = Math.max(12, Math.min(size.width - width - 12, center.x - width / 2))
  const top = Math.max(12, Math.min(size.height - 132, center.y - 64))
  const only = nodes.length === 1 ? nodes[0] : undefined
  const active = edge ? edge.style.tone ?? 'paper' : nodes[0]?.data.tone ?? 'paper'
  const shape = nodes.find(node => node.kind === 'shape')
  return <motion.div ref={bar} className="cv-style cv-glass" role="toolbar" aria-label="所选内容样式"
    style={{ left, top }} {...pop}>
    {(edge || nodes.some(node => node.kind !== 'image')) && <div className="cv-tones">
      {canvasTones.map(tone => <Button key={tone} label={toneNames[tone]} data-tone={tone}
        aria-pressed={tone === active && (edge !== undefined || nodes.every(node => (node.data.tone ?? 'paper') === tone))}
        onClick={() => edge ? styleEdge({ tone }) : update({ tone })}>
        <span>{tone === active && <Check size={12} />}</span>
      </Button>)}
    </div>}
    {shape && canvasShapes.map(kind => {
      const [label, Icon] = shapes[kind]
      return <Button key={kind} label={label} aria-pressed={shape.data.shape === kind}
        onClick={() => update({ shape: kind })}><Icon size={15} /></Button>
    })}
    {edge ? <>
      <Button label="虚线" aria-pressed={!!edge.style.dashed} onClick={() => styleEdge({ dashed: !edge.style.dashed })}>
        <svg width="18" height="14" aria-hidden><path d="M1 7 H17" stroke="currentColor" strokeWidth={1.75} strokeDasharray="4 2" /></svg>
      </Button>
      <Button label="起点箭头" aria-pressed={!!edge.style.arrowStart} onClick={() => styleEdge({ arrowStart: !edge.style.arrowStart })}>
        <ArrowLeft size={16} />
      </Button>
      <Button label="终点箭头" aria-pressed={!!edge.style.arrowEnd} onClick={() => styleEdge({ arrowEnd: !edge.style.arrowEnd })}>
        <ArrowRight size={16} />
      </Button>
      <Button label="编辑连线文字" shortcut="↵" onClick={edit}><LetterText size={16} /></Button>
    </> : <>
      {only && !['image', 'drawing'].includes(only.kind) &&
        <Button label={only.kind.endsWith('_card') ? '展开编辑' : '编辑文字'} shortcut="↵" onClick={edit}><Pencil size={15} /></Button>}
      <Button label="置于顶层" onClick={() => order(true)}><BringToFront size={16} /></Button>
      <Button label="置于底层" onClick={() => order(false)}><SendToBack size={16} /></Button>
      <Button label="复制副本" shortcut="⌘D" onClick={copy}><Copy size={15} /></Button>
    </>}
    <Button label="删除" className="cv-remove" shortcut="⌫" onClick={remove}><Trash2 size={15} /></Button>
  </motion.div>
}

const mapSize = { width: 164, height: 96 }
const Marks = memo(function Marks({ nodes }: { nodes: CanvasNode[] }) {
  return nodes.map(node => <rect key={node.id} data-tone={node.data.tone ?? 'paper'}
    x={node.x} y={node.y} width={node.width} height={node.height} rx={node.kind === 'shape' ? 14 : 6}
    className={node.kind === 'frame' ? 'cv-map-frame' : 'cv-map-node'} />)
})

export function Minimap({ camera, nodes, size, fit, open, toggle }: {
  camera: Camera; nodes: CanvasNode[]; size: Size; fit: () => void; open: boolean; toggle: () => void
}) {
  const view = useSyncExternalStore(camera.subscribe, camera.snapshot)
  const pop = usePop()
  const center = { x: size.width / 2, y: size.height / 2 }
  const bounds = useMemo(() => computeBoundingBox(nodes), [nodes])
  const { visible, transform } = overview(bounds ? [bounds] : [], view, size, mapSize)
  const [locked, lock] = useState<CanvasViewport>()
  const map = locked ?? transform
  function pan(event: PointerEvent<SVGSVGElement>) {
    const rect = event.currentTarget.getBoundingClientRect()
    const point = screenToCanvas({ x: (event.clientX - rect.left) * mapSize.width / rect.width,
      y: (event.clientY - rect.top) * mapSize.height / rect.height }, map)
    const zoom = camera.view.zoom
    camera.set({ x: center.x - point.x * zoom, y: center.y - point.y * zoom, zoom })
  }
  function zoom(factor: number) { camera.zoom(center, factor, true) }
  return <aside className="cv-overview" aria-label="视图导航">
    <AnimatePresence>
      {open && <motion.div className="cv-map cv-glass" {...pop}>
        <svg viewBox="0 0 164 96" role="img" aria-label="画布缩略图" onPointerDown={e => {
          e.currentTarget.setPointerCapture(e.pointerId)
          lock(map)
          pan(e)
        }} onPointerMove={e => { if (e.currentTarget.hasPointerCapture(e.pointerId)) pan(e) }}
          onLostPointerCapture={() => lock(undefined)}>
          <g transform={`translate(${map.x} ${map.y}) scale(${map.zoom})`}>
            <Marks nodes={nodes} />
            <rect className="cv-map-view" {...visible} rx={4 / map.zoom} />
          </g>
        </svg>
      </motion.div>}
    </AnimatePresence>
    <div className="cv-zoom cv-glass">
      <Button label="切换缩略图" shortcut="M" aria-pressed={open} onClick={toggle}><Map size={15} /></Button>
      <Button label="缩小" shortcut="−" onClick={() => zoom(view.zoom / 1.2)}><Minus size={14} /></Button>
      <Button label="重置缩放" shortcut="⇧0" className="cv-percent" onClick={() => zoom(1)}>
        {Math.round(view.zoom * 100)}%
      </Button>
      <Button label="放大" shortcut="+" onClick={() => zoom(view.zoom * 1.2)}><Plus size={14} /></Button>
      <Button label="适应画布" shortcut="⇧1" onClick={fit}><Maximize size={15} /></Button>
    </div>
  </aside>
}
