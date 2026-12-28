import { memo, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type PointerEvent } from 'react'
import { AnimatePresence, motion, useReducedMotion } from 'motion/react'
import {
  AlignHorizontalJustifyCenter, AlignHorizontalJustifyEnd, AlignHorizontalJustifyStart, AlignHorizontalSpaceBetween,
  AlignVerticalJustifyCenter, AlignVerticalJustifyEnd, AlignVerticalJustifyStart, AlignVerticalSpaceBetween,
  ArrowLeft, ArrowRight, BringToFront, Check, Circle, Copy, Diamond, Frame, Hand, ImagePlus,
  LayoutGrid, LetterText, LockKeyhole, LockKeyholeOpen, Map, Maximize, Minus, MousePointer2, MoveUpRight, NotepadText, PenLine, Pencil, SlidersHorizontal,
  Plus, RectangleHorizontal, Redo2, Scan, SendToBack, Square, StickyNote, Trash2, Type, Undo2, type LucideIcon
} from 'lucide-react'
import {
  canvasRoutes, canvasShapes, canvasToScreen, canvasTones, computeBoundingBox, computeSmartAnchorPath, screenToCanvas,
  type CanvasEdge, type CanvasNode, type CanvasNodeData, type CanvasRoute, type CanvasShape, type CanvasTone, type CanvasViewport
} from '../../../shared/contracts/canvas'
import { SPRING_SNAPPY } from '../../motion'
import type { Camera } from './camera'
import type { LayoutAction } from './layoutTools'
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

export const layoutOptions: { action: LayoutAction; label: string; Icon: LucideIcon; minimum: number }[] = [
  { action: 'left', label: '左对齐', Icon: AlignHorizontalJustifyStart, minimum: 2 },
  { action: 'centerX', label: '水平居中', Icon: AlignHorizontalJustifyCenter, minimum: 2 },
  { action: 'right', label: '右对齐', Icon: AlignHorizontalJustifyEnd, minimum: 2 },
  { action: 'top', label: '顶对齐', Icon: AlignVerticalJustifyStart, minimum: 2 },
  { action: 'centerY', label: '垂直居中', Icon: AlignVerticalJustifyCenter, minimum: 2 },
  { action: 'bottom', label: '底对齐', Icon: AlignVerticalJustifyEnd, minimum: 2 },
  { action: 'horizontal', label: '水平等距', Icon: AlignHorizontalSpaceBetween, minimum: 3 },
  { action: 'vertical', label: '垂直等距', Icon: AlignVerticalSpaceBetween, minimum: 3 },
  { action: 'tidy', label: 'Tidy Up · 网格整理', Icon: LayoutGrid, minimum: 2 }
]

export const routeOptions: Record<CanvasRoute, { label: string; path: string }> = {
  curve: { label: '曲线', path: 'M2 15 C12 15 8 5 18 5' },
  orthogonal: { label: '折线', path: 'M2 15 H9 Q10 15 10 14 V6 Q10 5 11 5 H18' },
  straight: { label: '直线', path: 'M2 15 L18 5' }
}

function Routes({ value, choose }: { value: CanvasRoute; choose: (route: CanvasRoute) => void }) {
  const reduced = useReducedMotion()
  return <div className="cv-routes" role="group" aria-label="连线路径">
    {canvasRoutes.map(route => <Button label={routeOptions[route].label} key={route}
      aria-pressed={route === value} onClick={() => choose(route)}>
      {route === value && <motion.span className="cv-pill" layoutId={reduced ? undefined : 'cv-route'}
        transition={reduced ? { duration: 0 } : SPRING_SNAPPY} />}
      <svg width="18" height="18" viewBox="0 0 20 20" aria-hidden>
        <path d={routeOptions[route].path} fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" />
      </svg>
    </Button>)}
  </div>
}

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
  toggleLock: () => void
  fitSelection: () => void
  arrange: (action: LayoutAction) => void
  targetCount: number
}

export function StyleBar({ camera, size, nodes, all, edge, update, styleEdge, edit, order, copy, remove,
  arrange, targetCount, toggleLock, fitSelection }: StyleProps) {
  const view = useSyncExternalStore(camera.subscribe, camera.snapshot)
  const pop = usePop()
  const bar = useRef<HTMLDivElement>(null)
  const [styles, setStyles] = useState(false)
  const [{ width, height }, measure] = useState({ width: 0, height: 38 })
  useLayoutEffect(() => {
    const el = bar.current!
    const updateSize = () => measure({ width: el.offsetWidth, height: el.offsetHeight })
    const resize = new ResizeObserver(updateSize)
    resize.observe(el)
    updateSize()
    return () => resize.disconnect()
  }, [])
  const bounds = computeBoundingBox(nodes)
  const target = edge && computeSmartAnchorPath(all.get(edge.sourceNodeId)!, all.get(edge.targetNodeId)!,
    edge.sourceAnchor, edge.targetAnchor, edge.style.route).label
  if (!bounds && !target) return null
  const center = canvasToScreen(target ?? { x: bounds!.x + bounds!.width / 2, y: bounds!.y }, view)
  const left = Math.max(12, Math.min(size.width - width - 12, center.x - width / 2))
  // Leave the title and export button reachable even for a frame at the top
  // edge. The bottom tool dock wraps to two rows in narrow split panes.
  const minTop = 62
  const maxTop = size.height - height - (size.width < 470 ? 120 : 92)
  const above = center.y - height - 20
  const below = center.y + (bounds?.height ?? 0) * view.zoom + 20
  const preferred = above < minTop && below <= maxTop ? below : above
  const top = Math.max(12, Math.min(maxTop, Math.max(minTop, preferred)))
  const only = nodes.length === 1 ? nodes[0] : undefined
  const active = edge ? edge.style.tone ?? 'paper' : nodes[0]?.data.tone ?? 'paper'
  const unlocked = nodes.filter(node => !node.data.locked)
  const shape = unlocked.find(node => node.kind === 'shape')
  const locked = !edge && !unlocked.length
  const actions = !edge && <>
    <Button label={locked ? '解锁' : '锁定'} shortcut="⌘⇧L" onClick={toggleLock}>
      {locked ? <LockKeyholeOpen size={15} /> : <LockKeyhole size={15} />}
    </Button>
    <Button label="缩放至所选内容" shortcut="⇧2" onClick={fitSelection}><Scan size={16} /></Button>
  </>
  const multi = nodes.length >= 2
  if (multi && !styles) return <motion.div ref={bar} className="cv-style cv-glass cv-arrange" role="toolbar"
    aria-label="选区排版" style={{ left, top }} {...pop}>
    {layoutOptions.map(({ action, label, Icon, minimum }) => <Button key={action} label={label}
      disabled={targetCount < minimum} onClick={() => arrange(action)}
      className={action === 'tidy' ? 'cv-tidy' : action === 'horizontal' ? 'cv-start-group' : ''}>
      <Icon size={16} />{action === 'tidy' && <span>Tidy Up</span>}
    </Button>)}
    {actions}
    <Button label="更多样式与操作" onClick={() => setStyles(true)}><SlidersHorizontal size={15} /></Button>
  </motion.div>
  return <motion.div ref={bar} className="cv-style cv-glass" role="toolbar" aria-label="所选内容样式"
    style={{ left, top }} {...pop}>
    {multi && <Button label="返回选区排版" onClick={() => setStyles(false)}><ArrowLeft size={15} /></Button>}
    {(edge || unlocked.some(node => node.kind !== 'image')) && <div className="cv-tones">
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
      <Routes value={edge.style.route ?? 'curve'} choose={route => styleEdge({ route })} />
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
      {actions}
      {only && !locked && !['image', 'drawing'].includes(only.kind) &&
        <Button label={only.kind.endsWith('_card') ? '展开编辑' : '编辑文字'} shortcut="↵" onClick={edit}><Pencil size={15} /></Button>}
      <Button label="置于顶层" disabled={locked} onClick={() => order(true)}><BringToFront size={16} /></Button>
      <Button label="置于底层" disabled={locked} onClick={() => order(false)}><SendToBack size={16} /></Button>
      <Button label="复制副本" shortcut="⌘D" onClick={copy}><Copy size={15} /></Button>
    </>}
    <Button label="删除" disabled={locked} className="cv-remove" shortcut="⌫" onClick={remove}><Trash2 size={15} /></Button>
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
