import { useId, useLayoutEffect, useRef } from 'react'
import { useReducedMotion } from 'motion/react'
import { Maximize, Minus, Plus } from 'lucide-react'
import type { GraphData, GraphNode } from '../../../shared/contracts/knowledge'
import { GraphEngine } from './graphEngine'
import { defaultForces, type Forces } from './layout'
import { Action } from './ui'

interface Props {
  data?: GraphData
  activeId?: string
  local?: boolean
  forces?: Forces
  onOpen: (node: GraphNode) => void
}

export function GraphCanvas({ data, activeId, local = false, forces = defaultForces, onOpen }: Props) {
  const reduced = !!useReducedMotion()
  const canvas = useRef<HTMLCanvasElement>(null)
  const zoom = useRef<HTMLOutputElement>(null)
  const current = useRef<HTMLSpanElement>(null)
  const engine = useRef<GraphEngine | null>(null)
  const open = useRef(onOpen)
  const help = useId()
  useLayoutEffect(() => { open.current = onOpen }, [onOpen])
  useLayoutEffect(() => {
    const graph = new GraphEngine(canvas.current!, local, reduced, {
      open: node => open.current(node),
      focus: node => {
        if (current.current) current.current.textContent = node ? node.label + '，' + node.degree + ' 个相邻节点' : ''
      },
      zoom: percent => { if (zoom.current) zoom.current.value = percent + '%' }
    })
    engine.current = graph
    return () => {
      graph.destroy()
      engine.current = null
    }
  }, [local, reduced])
  useLayoutEffect(() => {
    engine.current?.configure(forces)
  }, [forces, local, reduced])
  useLayoutEffect(() => {
    if (data) engine.current?.data(data, activeId)
  }, [data, activeId, local, reduced])

  return <>
    <canvas ref={canvas} className="kn-canvas" role="application" tabIndex={0}
      aria-label={local ? '局部知识图谱' : '全局知识图谱'} aria-describedby={help} />
    <span id={help} className="kn-sr">方向键选择，回车打开，空格固定或释放。加减号缩放，0 适应视图。拖动节点固定，按住 Alt 点按释放。</span>
    <span className="kn-sr" aria-live="polite" ref={current} />
    <div className={'kn-zoom kn-glass' + (local ? ' kn-secondary' : '')} role="group" aria-label="图谱缩放">
      <Action label="缩小" onClick={() => engine.current?.zoom(.8)}><Minus size={15} /></Action>
      {!local && <output aria-live="off" ref={zoom}>100%</output>}
      <Action label="放大" onClick={() => engine.current?.zoom(1.25)}><Plus size={15} /></Action>
      <span className="kn-divider" />
      <Action label="适应视图" onClick={() => engine.current?.fit()}><Maximize size={14} /></Action>
    </div>
  </>
}
