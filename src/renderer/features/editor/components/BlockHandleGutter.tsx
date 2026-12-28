import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react'
import type { Editor } from '@tiptap/react'
import type { Node as PMNode } from '@tiptap/pm/model'
import { NodeSelection, Selection, TextSelection } from '@tiptap/pm/state'
import { AnimatePresence, motion, useReducedMotion } from 'motion/react'
import { ArrowDown, ArrowUp, Copy, FileCode2, GripVertical, Link2, Plus, RefreshCw, Trash2 } from 'lucide-react'
import { duplicateBlock } from '../blockActions'
import { panelRequest } from '../commands'
import { serializeBlockToMarkdown } from '../clipboard'
import { tonedBlocks } from '../extensions/ToneExtensions'
import { CopyButton } from './CopyButton'
import { TonePalette } from './TonePalette'
import { SPRING_SNAPPY } from '../../../motion'
import { isComposing, MenuItem, Popover, ToolButton } from './Popover'
import { TurnIntoMenu } from './SelectionBubbleToolbar'

interface Block { node: PMNode; pos: number; element: Element }
interface Target { id: string; top: number }
interface Drop { pos: number; top: number }
interface Drag { start: number; block: Block; moving: boolean; drop?: Drop }

function wrapOnly(node: PMNode) {
  return node.isAtom || ['columns', 'table'].includes(node.type.name)
}

function blocks(editor: Editor) {
  const list: Block[] = []
  const children = editor.view.dom.children
  const simple = children.length === editor.state.doc.childCount
  editor.state.doc.forEach((node, pos, index) => {
    const element = simple ? children[index] : editor.view.nodeDOM(pos)
    if (element instanceof Element) list.push({ node, pos, element })
  })
  return list
}

function insertion(list: Block[], y: number, top: number): Drop {
  const after = list.find(block => {
    const rect = block.element.getBoundingClientRect()
    return y < rect.top + rect.height / 2
  })
  if (after) return { pos: after.pos, top: after.element.getBoundingClientRect().top - top - 2 }
  const last = list.at(-1)!
  return { pos: last.pos + last.node.nodeSize, top: last.element.getBoundingClientRect().bottom - top + 2 }
}

function moveBlock(editor: Editor, block: Block, target: number) {
  const { node, pos } = block
  if (target >= pos && target <= pos + node.nodeSize) return
  const { tr } = editor.state
  const to = target > pos ? target - node.nodeSize : target
  tr.delete(pos, pos + node.nodeSize).insert(to, node)
  tr.setSelection(Selection.near(tr.doc.resolve(to + 1)))
  editor.view.dispatch(tr.scrollIntoView())
  editor.view.focus()
}

function firstLineCenter(element: Element): number {
  const rect = element.getBoundingClientRect()
  if (element.matches('hr')) return rect.height / 2
  if (element.matches('p, h1, h2, h3, h4, h5, h6, ul, ol, blockquote')) {
    const probe = element.matches('ul, ol, blockquote')
      ? (element.querySelector('p, li') ?? element)
      : element
    const probeRect = probe.getBoundingClientRect()
    const style = getComputedStyle(probe)
    const fontSize = parseFloat(style.fontSize) || 14.5
    const parsedLine = parseFloat(style.lineHeight)
    const lineHeight = Number.isFinite(parsedLine) ? parsedLine : fontSize * 1.5
    const padTop = parseFloat(style.paddingTop) || 0
    return (probeRect.top - rect.top) + padTop + Math.min(Math.max(probeRect.height - padTop, 0), lineHeight) / 2
  }
  return Math.min(rect.height / 2, 16)
}

function reveal(block: Block, parent: HTMLElement, gutterHeight: number, setTarget: (fn: (old?: Target) => Target) => void) {
  const id: string = block.node.attrs.blockId
  const rect = block.element.getBoundingClientRect()
  const parentTop = parent.getBoundingClientRect().top
  const center = firstLineCenter(block.element)
  const top = Math.round((rect.top - parentTop + center - gutterHeight / 2) * 2) / 2
  setTarget(old => old?.id === id && old.top === top ? old : { id, top })
}

function nudge(editor: Editor, block: Block, direction: number) {
  const list = blocks(editor)
  const neighbor = list[list.findIndex(item => item.pos === block.pos) + direction]
  if (neighbor) moveBlock(editor, block, neighbor.pos + (direction === 1 ? neighbor.node.nodeSize : 0))
}

export function BlockHandleGutter({ editor }: { editor: Editor }) {
  const [target, setTarget] = useState<Target>()
  const [menu, setMenu] = useState<HTMLElement | null>(null)
  const [converting, setConverting] = useState(false)
  const [focusTone, setFocusTone] = useState(false)
  const [beam, setBeam] = useState<Drop>()
  const reduced = useReducedMotion()
  const drag = useRef<Drag | null>(null)
  const handle = useRef<HTMLButtonElement>(null)
  const root = () => editor.view.dom.closest<HTMLElement>('.hjm-editor')!
  const current = () => blocks(editor).find(block => block.node.attrs.blockId === target?.id)
  function close() {
    setMenu(null)
    if (!root()?.matches(':hover, :focus-within')) setTarget(undefined)
    setConverting(false)
    setFocusTone(false)
  }
  function align(block: Block, parent: HTMLElement) {
    const height = handle.current?.parentElement?.getBoundingClientRect().height || 24
    reveal(block, parent, height, setTarget)
  }

  useEffect(() => {
    const parent = root()
    if (!parent) return
    const dom = editor.view.dom
    function hover(event: PointerEvent) {
      if (menu || drag.current || event.buttons || editor.view.composing || handle.current?.parentElement?.contains(event.target as Node)) return
      const direct = event.target instanceof Element ? event.target.closest('.ed-content > *') : null
      if (direct && dom.contains(direct)) {
        const pos = editor.view.posAtDOM(direct, 0)
        const resolved = editor.state.doc.resolve(pos)
        const node = resolved.depth ? resolved.node(1) : resolved.nodeAfter
        if (node) align({ node, pos, element: direct }, parent)
        return
      }
      const list = blocks(editor)
      let lo = 0
      let hi = list.length
      while (lo < hi) {
        const mid = (lo + hi) >>> 1
        if (list[mid]!.element.getBoundingClientRect().bottom + 3 < event.clientY) lo = mid + 1
        else hi = mid
      }
      const block = list[lo]
      if (block && block.element.getBoundingClientRect().top <= event.clientY + 12) align(block, parent)
      else setTarget(undefined)
    }
    function leave() {
      if (!menu && !drag.current && !handle.current?.parentElement?.matches(':focus-within')) setTarget(undefined)
    }
    function key(event: KeyboardEvent) {
      if (isComposing(event) || editor.view.composing || !event.altKey) return
      const { $from, empty } = editor.state.selection
      const block = blocks(editor)[$from.index(0)]
      if (!block) return
      if (event.key === 'F10' && empty && !editor.isActive('table')) {
        event.preventDefault()
        event.stopPropagation()
        align(block, parent)
        setMenu(handle.current)
      } else if (event.shiftKey && ['ArrowUp', 'ArrowDown'].includes(event.key)) {
        event.preventDefault()
        event.stopPropagation()
        nudge(editor, block, event.key === 'ArrowUp' ? -1 : 1)
      }
    }
    function panel(event: Event) {
      if (!(event instanceof CustomEvent) || event.detail !== 'blockTone') return
      const block = blocks(editor)[editor.state.selection.$from.index(0)]
      if (!block || editor.view.composing) return
      align(block, parent)
      setFocusTone(true)
      setMenu(handle.current)
    }
    function cancel(event: KeyboardEvent) {
      if (event.key === 'Escape' && drag.current && !isComposing(event)) {
        drag.current = null
        setBeam(undefined)
      }
    }
    function update() {
      if (!target) return
      const block = current()
      if (block) align(block, parent)
      else { setTarget(undefined); close() }
    }
    parent.addEventListener('pointermove', hover)
    parent.addEventListener('pointerleave', leave)
    dom.addEventListener('keydown', key, true)
    dom.addEventListener(panelRequest, panel)
    document.addEventListener('keydown', cancel)
    editor.on('update', update)
    editor.on('selectionUpdate', update)
    return () => {
      parent.removeEventListener('pointermove', hover)
      parent.removeEventListener('pointerleave', leave)
      dom.removeEventListener('keydown', key, true)
      dom.removeEventListener(panelRequest, panel)
      document.removeEventListener('keydown', cancel)
      editor.off('update', update)
      editor.off('selectionUpdate', update)
    }
  }, [editor, menu, target])

  function start(event: ReactPointerEvent<HTMLButtonElement>) {
    if (event.button !== 0 || editor.view.composing) return
    const block = current()
    if (!block) return
    event.preventDefault()
    event.currentTarget.setPointerCapture(event.pointerId)
    drag.current = { start: event.clientY, block, moving: false }
  }
  function move(event: ReactPointerEvent<HTMLButtonElement>) {
    const state = drag.current
    if (!state || (!state.moving && Math.abs(event.clientY - state.start) < 4)) return
    state.moving = true
    const scroller = root().closest('.stage-scroll')
    if (scroller) {
      const rect = scroller.getBoundingClientRect()
      if (event.clientY < rect.top + 32) scroller.scrollBy(0, -16)
      if (event.clientY > rect.bottom - 32) scroller.scrollBy(0, 16)
    }
    state.drop = insertion(blocks(editor), event.clientY, root().getBoundingClientRect().top)
    setBeam(state.drop)
  }
  function finish() {
    const state = drag.current
    drag.current = null
    setBeam(undefined)
    if (!state) return
    if (!state.moving) {
      if (menu) close()
      else setMenu(handle.current)
    } else if (state.drop && editor.state.doc.nodeAt(state.block.pos) === state.block.node) {
      moveBlock(editor, state.block, state.drop.pos)
      setTarget(undefined)
    }
  }
  function insert() {
    const block = current()
    if (!block || editor.view.composing) return
    const start = block.pos + block.node.nodeSize
    const { tr, schema } = editor.state
    tr.insert(start, schema.nodes.paragraph!.create(null, schema.text('/')))
    editor.view.dispatch(tr.setSelection(TextSelection.create(tr.doc, start + 2)).scrollIntoView())
    editor.view.focus()
    close()
  }
  function action(name: 'turn' | 'duplicate' | 'delete' | 'up' | 'down') {
    const block = current()
    if (!block || editor.view.composing) return
    const { node, pos } = block
    const { tr } = editor.state
    const end = pos + node.nodeSize
    if (name === 'turn') {
      const container = ['blockquote', 'callout', 'toggleBlock'].includes(node.type.name)
      tr.setSelection(wrapOnly(node) || container ? NodeSelection.create(tr.doc, pos)
        : TextSelection.between(tr.doc.resolve(pos + 1), tr.doc.resolve(end - 1)))
      editor.view.dispatch(tr)
      setConverting(true)
      return
    }
    if (name === 'up' || name === 'down') nudge(editor, block, name === 'up' ? -1 : 1)
    else if (name === 'duplicate') duplicateBlock(editor, pos)
    else {
      tr.delete(pos, end)
      editor.view.dispatch(tr.scrollIntoView())
      editor.view.focus()
    }
    close()
    setTarget(undefined)
  }
  const selected = menu && current()
  return <>
    <div className="ed-gutter" style={{ top: target?.top ?? 0 }} data-visible={!!target && !beam}
      aria-hidden={!target} inert={!target}>
      <ToolButton label="在下方插入块" icon={Plus} onMouseDown={event => event.preventDefault()} onClick={insert} />
      <ToolButton ref={handle} label="块操作与拖动" shortcut="⌥F10" icon={GripVertical} className="ed-grip"
        aria-expanded={!!menu} onPointerDown={start} onPointerMove={move} onPointerUp={finish}
        onPointerCancel={() => { drag.current = null; setBeam(undefined) }}
        onClick={event => { if (!event.detail) setMenu(event.currentTarget) }} />
    </div>
    <AnimatePresence>
      {beam && <motion.div className="ed-beam" initial={{ opacity: 0 }} animate={{ opacity: 1, top: beam.top }}
        style={{ top: beam.top }} exit={{ opacity: 0 }} transition={reduced ? { duration: 0 } : SPRING_SNAPPY} />}
    </AnimatePresence>
    <Popover anchor={menu} label="块操作" role="menu" onDismiss={close} className="ed-block-menu"
      focusFirst={focusTone ? '.ed-swatch[aria-pressed="true"]' : true} returnFocus={editor.view.dom}>
      {converting ? <TurnIntoMenu editor={editor} onDone={close} autoFocus
        wrapOnly={!!selected && wrapOnly(selected.node)} /> : <>
        <div className="ed-micro">块操作</div>
        <MenuItem icon={RefreshCw} label="转换为" shortcut="›" onClick={() => action('turn')} />
        <MenuItem icon={Copy} label="创建副本" shortcut="⌘D" onClick={() => action('duplicate')} />
        {selected && <>
          <CopyButton menu icon={FileCode2} label="复制为 Markdown"
            text={() => serializeBlockToMarkdown(selected.node.toJSON())} />
          <CopyButton menu icon={Link2} label="复制块引用" text={'((' + selected.node.attrs.blockId + '))'} />
          {tonedBlocks.includes(selected.node.type.name) &&
            <TonePalette kind="block" active={selected.node.attrs.bgTone} onPick={tone => {
              const block = current()
              if (!block || !editor.isEditable || editor.view.composing) return
              editor.view.dispatch(editor.state.tr.setNodeAttribute(block.pos, 'bgTone', tone))
              close()
              editor.view.focus()
            }} />}
        </>}
        <MenuItem icon={ArrowUp} label="向上移动" shortcut="⌥⇧↑" disabled={!selected?.pos} onClick={() => action('up')} />
        <MenuItem icon={ArrowDown} label="向下移动" shortcut="⌥⇧↓"
          disabled={!!selected && selected.pos + selected.node.nodeSize === editor.state.doc.content.size}
          onClick={() => action('down')} />
        <MenuItem icon={Trash2} label="删除" className="ed-danger" onClick={() => action('delete')} />
      </>}
    </Popover>
  </>
}
