import { useEffect, useLayoutEffect, useMemo, useRef } from 'react'
import { canvasRoutes, canvasShapes, canvasTones, type CanvasRoute, type CanvasShape, type CanvasTone } from '../../../shared/contracts/canvas'
import { layoutOptions, routeOptions, shapes, toneNames, toolList } from './controls'
import type { CanvasExportFormat } from './canvasExport'
import type { LayoutAction } from './layoutTools'
import type { Tool } from './model'
import type { CanvasCommand } from './Picker'

const actions = [
  ['undo', '撤销', '⌘Z'], ['redo', '重做', '⇧⌘Z'], ['fit', '适应画布', '⇧1'],
  ['fitSelection', '缩放至所选内容', '⇧2'], ['lock', '锁定 / 解锁', '⌘⇧L'],
  ['reset', '缩放到 100%', '⇧0'], ['in', '放大', '+'], ['out', '缩小', '−'], ['map', '切换缩略图', 'M'],
  ['selectAll', '全选画布元素', '⌘A'], ['edit', '编辑所选内容', '↵'],
  ['front', '置于顶层', ']'], ['back', '置于底层', '['],
  ['copy', '复制所选内容', '⌘C'], ['paste', '粘贴画布内容', '⌘V'],
  ['duplicate', '复制副本', '⌘D'], ['remove', '删除所选内容', '⌫'], ['save', '保存画布', '⌘S']
] as const
export type Action = Tool | typeof actions[number][0] | 'open'
type Toggle = 'dashed' | 'arrowStart' | 'arrowEnd'
interface Actions {
  run: (action: Action) => void
  tone?: (tone: CanvasTone) => void
  shape?: (shape: CanvasShape) => void
  line?: (property: Toggle) => void
  route?: (route: CanvasRoute) => void
  canOpen: boolean
  arrange: (action: LayoutAction) => void
  targetCount: number
  download: (format: CanvasExportFormat, frameOnly: boolean) => void
  hasFrame: boolean
}

// Leave callbacks stable while dragging. Re-register only when the available actions change.
export function useCommands(id: string, handlers: Actions, register?: (commands: CanvasCommand[]) => void | (() => void)) {
  const current = useRef(handlers)
  useLayoutEffect(() => { current.current = handlers })
  const tone = !!handlers.tone, shape = !!handlers.shape, line = !!handlers.line, open = handlers.canOpen
  const count = Math.min(3, handlers.targetCount)
  const hasFrame = handlers.hasFrame
  const commands = useMemo(() => {
    const items: CanvasCommand[] = []
    function add(key: string, label: string, run: () => void, shortcut?: string) {
      items.push({ id: `canvas.${id}.${key}`, label, shortcut, run })
    }
    for (const tool of toolList) add(tool.id, tool.label, () => current.current.run(tool.id), tool.key)
    for (const [key, label, shortcut] of actions) add(key, label, () => current.current.run(key), shortcut)
    if (open) add('open', '打开原始页面', () => current.current.run('open'), '⌘↵')
    add('png', '导出整块白板为 2x PNG', () => current.current.download('png', false))
    add('svg', '导出整块白板为 SVG', () => current.current.download('svg', false))
    if (hasFrame) {
      add('frame.png', '导出选中画框为 2x PNG', () => current.current.download('png', true))
      add('frame.svg', '导出选中画框为 SVG', () => current.current.download('svg', true))
    }
    for (const { action, label, minimum } of layoutOptions) {
      if (count >= minimum) add('layout.' + action, label, () => current.current.arrange(action))
    }
    if (tone) for (const name of canvasTones) add('tone.' + name, '颜色 · ' + toneNames[name], () => current.current.tone?.(name))
    if (shape) for (const name of canvasShapes) add('shape.' + name, '形状 · ' + shapes[name][0], () => current.current.shape?.(name))
    if (line) {
      for (const route of canvasRoutes) {
        add('route.' + route, '连线路径 · ' + routeOptions[route].label, () => current.current.route?.(route))
      }
      add('dashed', '切换虚线', () => current.current.line?.('dashed'))
      add('arrowStart', '切换起点箭头', () => current.current.line?.('arrowStart'))
      add('arrowEnd', '切换终点箭头', () => current.current.line?.('arrowEnd'))
    }
    return items
  }, [id, tone, shape, line, open, count, hasFrame])
  useEffect(() => register?.(commands), [register, commands])
  return commands
}

export function keyAction(event: { key: string; code: string; metaKey: boolean; ctrlKey: boolean; shiftKey: boolean }): Action | undefined {
  const key = event.key.toLowerCase()
  if (event.metaKey || event.ctrlKey) {
    if (key === 'z') return event.shiftKey ? 'redo' : 'undo'
    if (key === 'y') return 'redo'
    if (key === 's') return 'save'
    if (key === 'l' && event.shiftKey) return 'lock'
    if (key === 'c' && !event.shiftKey) return 'copy'
    if (key === 'v' && !event.shiftKey) return 'paste'
    if (key === 'd') return 'duplicate'
    if (key === 'a') return 'selectAll'
    if (key === 'enter') return 'open'
    if (!['=', '+', '-', '0'].includes(key)) return
  }
  if (event.shiftKey && (key === '@' || key === '2' || event.code === 'Digit2')) return 'fitSelection'
  if (event.shiftKey && (key === '!' || event.code === 'Digit1')) return 'fit'
  if (key === '0' || (event.shiftKey && event.code === 'Digit0')) return 'reset'
  if (key === 'delete' || key === 'backspace') return 'remove'
  if (key === 'enter') return 'edit'
  if (key === '+' || key === '=') return 'in'
  if (key === '-') return 'out'
  if (key === '[') return 'back'
  if (key === ']') return 'front'
  if (key === 'm') return 'map'
  return toolList.find(tool => tool.key === key.toUpperCase())?.id
}
