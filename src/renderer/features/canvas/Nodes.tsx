import { memo, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react'
import { AnimatePresence, motion } from 'motion/react'
import { Frame, ImageOff } from 'lucide-react'
import { canvasAnchors, smoothStrokePath, type CanvasNode, type CanvasNodeKind } from '../../../shared/contracts/canvas'
import type { DraftChange } from './session'
import { lockPath } from './model'
import { usePop } from './ui'
import type { Camera } from './camera'
import { LiveCard, type CardOptions } from './LiveCard'

type Finish = (id: string, value?: string) => void
export function InlineText({ id, initial, label, finish, draft, single = false }: {
  id: string; initial: string; label: string; finish: Finish; draft: DraftChange; single?: boolean
}) {
  const ref = useRef<HTMLTextAreaElement>(null)
  const done = useRef(false)
  const complete = (cancel = false) => {
    if (done.current) return
    done.current = true
    finish(id, cancel ? undefined : ref.current?.value)
  }
  useLayoutEffect(() => {
    const field = ref.current!
    field.focus({ preventScroll: true })
    field.select()
  }, [])
  function key(event: KeyboardEvent) {
    event.stopPropagation()
    if (event.nativeEvent.isComposing || event.keyCode === 229) return
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 's') {
      event.preventDefault()
      draft(id, ref.current!.value, true)
      return
    }
    if (event.key === 'Escape' || (event.key === 'Enter' && (single || event.metaKey || event.ctrlKey))) {
      event.preventDefault()
      complete(event.key === 'Escape')
    }
  }
  return <textarea ref={ref} data-cv-input className="cv-inline" aria-label={label} defaultValue={initial}
    rows={single ? 1 : undefined} maxLength={single ? 1024 : 100_000} placeholder={label}
    spellCheck={false} onChange={event => draft(id, event.currentTarget.value)} onKeyDown={key} onBlur={() => complete()} />
}

function LocalImage({ node }: { node: CanvasNode }) {
  const [failed, setFailed] = useState(false)
  if (failed) return <button type="button" data-cv-input className="cv-image-error" onClick={() => setFailed(false)}>
    <ImageOff size={16} />无法读取图片，重试
  </button>
  return <img src={'hjm-asset://' + node.data.assetId} alt={node.data.alt ?? '本地图片'}
    decoding="async" draggable={false} onError={() => setFailed(true)} />
}

function Shape({ node }: { node: CanvasNode }) {
  const { width: w, height: h, data } = node
  return <svg width={w} height={h} className="cv-shape" aria-hidden>
    {data.shape === 'diamond' ? <polygon points={`${w / 2},0 ${w},${h / 2} ${w / 2},${h} 0,${h / 2}`} /> :
      data.shape === 'ellipse' ? <ellipse cx={w / 2} cy={h / 2} rx={w / 2} ry={h / 2} /> :
        <rect width={w} height={h} rx={data.shape === 'rect' ? 0 : Math.min(18, w / 4, h / 4)} />}
  </svg>
}

const Drawing = memo(function Drawing({ node }: { node: CanvasNode }) {
  const path = smoothStrokePath((node.data.points ?? []).map(point => ({
    x: point.x * node.width, y: point.y * node.height
  })))
  return <svg className="cv-ink" width={node.width} height={node.height} aria-hidden>
    <path d={path} stroke="transparent" strokeWidth={14} pointerEvents="stroke" />
    <path d={path} stroke="currentColor" strokeWidth={node.data.strokeWidth ?? 3} />
  </svg>
})

const labels: Record<CanvasNodeKind, string> = {
  sticky: '便签', text: '文本', shape: '形状', drawing: '笔迹', frame: '画框',
  image: '图片', document_card: '文档卡片', block_card: '块卡片'
}

function NodeText({ node }: { node: CanvasNode }) {
  const text = node.data.text
  if (!text) return <span className="cv-placeholder">双击输入文字</span>
  const firstBreak = text.indexOf('\n')
  if (node.kind === 'sticky' && firstBreak > 0 && firstBreak <= 24) {
    return <><strong>{text.slice(0, firstBreak)}</strong>{text.slice(firstBreak + 1)}</>
  }
  return text
}

interface NodeProps extends CardOptions {
  node: CanvasNode
  camera: Camera
  selected: boolean
  single: boolean
  editing: boolean
  magnet: boolean
  edit: (id: string) => void
  finish: Finish
  draft: DraftChange
  focusNode: (id: string) => void
}

export const NodeView = memo(function NodeView({
  node, camera, selected, single, editing, magnet, edit, finish, draft, focusNode, onOpenDocument
}: NodeProps) {
  const { id, kind, x, y, width, height, data } = node
  const title = labels[kind]
  const pop = usePop()
  const text = editing ?
    <InlineText id={id} initial={data.text ?? ''} label={title + '文字'} finish={finish} draft={draft} single={kind === 'frame'} /> :
    <NodeText node={node} />

  return <div className="cv-node" ref={selected || magnet ? camera.trackScale : undefined} data-cv-node={id} data-kind={kind} data-tone={data.tone ?? 'paper'}
    data-locked={data.locked || undefined} data-shape={data.shape} data-selected={selected} data-magnet={magnet} data-editing={editing}
    style={{ width, height, transform: `translate3d(${x}px,${y}px,0)` }}
    onPointerEnter={event => {
      if (!selected && !magnet) event.currentTarget.style.setProperty('--cv-inverse', String(1 / camera.view.zoom))
    }}
    tabIndex={0} role="group" aria-label={title + (data.text ? ' · ' + data.text.slice(0, 64) : '') + (data.locked ? ' · 已锁定' : '')}
    onFocus={event => { if (event.target === event.currentTarget) focusNode(id) }}
    onDoubleClick={event => {
      if (event.target instanceof Element && !event.target.closest('[data-cv-input]')) edit(id)
    }}>
    {kind === 'frame' ? <div className="cv-frame-head"><Frame size={14} />{text}</div> :
      kind === 'drawing' ? <Drawing node={node} /> :
      kind === 'image' ? <LocalImage node={node} /> :
      kind === 'document_card' || kind === 'block_card' ?
        <LiveCard node={node} expand={() => edit(id)} onOpenDocument={onOpenDocument} /> :
        <>
          {kind === 'shape' && <Shape node={node} />}
          <div className="cv-text">{text}</div>
        </>}
    <AnimatePresence>
      {data.locked && <motion.span className="cv-lock" aria-hidden {...pop}>
        <svg viewBox="-9 -9 18 18" width="18" height="18">
          <path d={lockPath} stroke="currentColor" strokeWidth={1.4} strokeLinecap="round" strokeLinejoin="round" fill="none" />
        </svg>
      </motion.span>}
    </AnimatePresence>
    {single && !editing && !data.locked && (['nw', 'ne', 'sw', 'se'] as const).map(corner =>
      <span key={corner} data-cv-corner={corner} aria-hidden />)}
    {!editing && canvasAnchors.map(side => side !== 'auto' &&
      <span key={side} data-cv-port={side} aria-hidden />)}
  </div>
})
