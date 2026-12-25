import { useLayoutEffect, useRef, useState, type PointerEvent } from 'react'
import { Node, NodeViewWrapper, ReactNodeViewRenderer, useEditorState, type ReactNodeViewProps } from '@tiptap/react'
import { AlignCenter, AlignLeft, Captions, ImageOff, Maximize2, StretchHorizontal } from 'lucide-react'
import { z } from 'zod'
import { ImageLightbox } from '../components/ImageLightbox'
import { isComposing, ToolButton } from '../components/Popover'

const alignments = [
  ['left', '左对齐', AlignLeft], ['center', '居中', AlignCenter], ['full', '宽幅', StretchHorizontal]
] as const
type Alignment = typeof alignments[number][0]

export function imageWidth(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null
  return Math.min(100, Math.max(30, Math.round(value)))
}

export function snapImageWidth(value: number) {
  const width = imageWidth(value) ?? 100
  return [50, 75, 100].find(stop => Math.abs(stop - width) <= 2) ?? width
}

function alignment(value: unknown): Alignment {
  return value === 'left' || value === 'full' ? value : 'center'
}

interface Resize {
  id: number
  start: number
  width: number
  percentPerPixel: number
  preview: number
}

function ImageBlock({ editor, node, updateAttributes, selected }: ReactNodeViewProps) {
  const { src, alt, caption, width } = node.attrs
  const align = alignment(node.attrs.align)
  const [open, setOpen] = useState(false)
  const [failed, setFailed] = useState<string>()
  const [resize, setResize] = useState<number>()
  const [writing, setWriting] = useState(false)
  const drag = useRef<Resize | null>(null)
  const field = useRef<HTMLInputElement>(null)
  const editable = useEditorState({ editor, selector: ({ editor }) => editor.isEditable })
  const url = typeof src === 'string' && src.startsWith('hjm-asset://') &&
    z.uuidv7().safeParse(src.slice('hjm-asset://'.length)).success ? src : null
  const percent = resize ?? (align === 'full' ? 100 : imageWidth(width) ?? 100)

  useLayoutEffect(() => {
    if (writing) field.current?.focus({ preventScroll: true })
  }, [writing])

  function commit(value: number) {
    if (!editor.isEditable) return
    const width = imageWidth(value)
    updateAttributes({ width, align: align === 'full' && width !== 100 ? 'center' : align })
  }
  function start(event: PointerEvent<HTMLButtonElement>, side: 'left' | 'right') {
    const container = event.currentTarget.closest('figure')
    if (!container || event.button !== 0 || !editor.isEditable || drag.current) return
    event.preventDefault()
    event.currentTarget.setPointerCapture(event.pointerId)
    const direction = side === 'right' ? 1 : -1
    const percentPerPixel = direction * (align === 'left' ? 100 : 200) / container.getBoundingClientRect().width
    drag.current = { id: event.pointerId, start: event.clientX, width: percent, percentPerPixel, preview: percent }
    setResize(percent)
  }
  function move(event: PointerEvent<HTMLButtonElement>) {
    const current = drag.current
    if (current?.id !== event.pointerId) return
    current.preview = snapImageWidth(current.width + (event.clientX - current.start) * current.percentPerPixel)
    setResize(current.preview)
  }
  function finish(event: PointerEvent<HTMLButtonElement>, save: boolean) {
    const current = drag.current
    if (current?.id !== event.pointerId) return
    drag.current = null
    setResize(undefined)
    if (save && current.preview !== current.width) commit(current.preview)
  }

  const available = url && failed !== url
  return <NodeViewWrapper as="figure" className="ed-image" contentEditable={false} data-align={align}
    data-selected={selected} data-resizing={resize !== undefined}>
    <div className="ed-image-frame" style={{ width: percent + '%' }}>
      {available ? <button className="ed-zoom" type="button" aria-label="预览图片" onClick={() => setOpen(true)}>
        <img src={url} alt={alt} draggable={false} onError={() => setFailed(url)} />
      </button> : <div className="ed-image-missing"><ImageOff size={18} /> 无法读取本地图片</div>}
      {editable && (['left', 'right'] as const).map(side =>
        <button type="button" key={side} className="ed-image-handle" data-side={side} role="slider"
          aria-label={side === 'left' ? '图片宽度（左侧）' : '图片宽度（右侧）'} aria-valuenow={percent}
          aria-valuemin={30} aria-valuemax={100} aria-valuetext={percent + '%'}
          onPointerDown={event => start(event, side)} onPointerMove={move}
          onPointerUp={event => finish(event, true)} onPointerCancel={event => finish(event, false)}
          onLostPointerCapture={event => finish(event, false)}
          onKeyDown={event => {
            if (isComposing(event.nativeEvent)) return
            const step = event.shiftKey ? 5 : 1
            const values: Record<string, number> = { Home: 30, End: 100, ArrowLeft: percent - step,
              ArrowDown: percent - step, ArrowRight: percent + step, ArrowUp: percent + step }
            const value = values[event.key]
            if (value === undefined) return
            event.preventDefault()
            event.stopPropagation()
            if (imageWidth(value) !== percent) commit(value)
          }} />)}
      {resize !== undefined && <span className="ed-image-percent">{percent}%</span>}
      {(editable || available) && <div className="ed-image-tools" role="group" aria-label="图片操作">
        {editable && <>
          {alignments.map(([key, label, icon]) => <ToolButton key={key} icon={icon} label={label}
            aria-pressed={align === key} onClick={() => { if (align !== key) updateAttributes({ align: key }) }} />)}
          <ToolButton icon={Captions} label="编辑题注" onClick={() => { setWriting(true); field.current?.focus() }} />
        </>}
        {available && <ToolButton icon={Maximize2} label="放大图片" onClick={() => setOpen(true)} />}
      </div>}
    </div>
    {editable ? (caption || selected || writing) && <input ref={field} aria-label="图片说明" className="ed-caption"
      style={{ width: percent + '%' }} placeholder="添加图片说明" value={caption}
      onChange={event => updateAttributes({ caption: event.target.value })} onBlur={() => setWriting(false)}
      onKeyDown={event => {
        event.stopPropagation()
        if (isComposing(event.nativeEvent) || !['Enter', 'Escape'].includes(event.key)) return
        event.preventDefault()
        editor.view.focus()
      }} /> : caption && <figcaption style={{ width: percent + '%' }} className="ed-caption">{caption}</figcaption>}
    {url && <ImageLightbox src={url} alt={alt} caption={caption} open={open} onClose={() => setOpen(false)} />}
  </NodeViewWrapper>
}

export const ImageBlockNode = Node.create({
  name: 'imageBlock', group: 'block', atom: true,
  addAttributes: () => ({
    src: { default: '' }, alt: { default: '' }, caption: { default: '' },
    align: { default: 'center', parseHTML: element => alignment(element.getAttribute('align')) },
    width: { default: null, parseHTML: element => {
      const width = element.getAttribute('width')
      return width ? imageWidth(Number(width)) : null
    } }
  }),
  parseHTML: () => [{ tag: 'figure[data-local-image]' }],
  renderHTML: ({ HTMLAttributes }) => ['figure', { ...HTMLAttributes, 'data-local-image': '' }],
  renderText: ({ node }) => node.attrs.caption || node.attrs.alt,
  addNodeView: () => ReactNodeViewRenderer(ImageBlock)
})
