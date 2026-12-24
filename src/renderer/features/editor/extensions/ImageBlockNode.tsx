import { useState } from 'react'
import { Node, NodeViewWrapper, ReactNodeViewRenderer, useEditorState, type ReactNodeViewProps } from '@tiptap/react'
import { ImageOff, Maximize2 } from 'lucide-react'
import { z } from 'zod'
import { ImageLightbox } from '../components/ImageLightbox'
import { isComposing } from '../components/Popover'

function ImageBlock({ editor, node, updateAttributes }: ReactNodeViewProps) {
  const { src, alt, caption, width } = node.attrs
  const [open, setOpen] = useState(false)
  const [failed, setFailed] = useState(false)
  const [resize, setResize] = useState<number>()
  const editable = useEditorState({ editor, selector: ({ editor }) => editor.isEditable })
  const url = typeof src === 'string' && src.startsWith('hjm-asset://') &&
    z.uuidv7().safeParse(src.slice('hjm-asset://'.length)).success ? src : null
  const percent = Math.max(20, Math.min(100, resize ?? (Number(width) || 100)))
  return <NodeViewWrapper as="figure" className="ed-image" contentEditable={false}>
    <div className="ed-image-frame" style={{ width: percent + '%' }}>
      {url && !failed ? <button className="ed-zoom" type="button" aria-label="放大图片" onClick={() => setOpen(true)}>
        <img src={url} alt={alt} draggable={false} onError={() => setFailed(true)} />
        <span className="ed-reveal"><Maximize2 size={15} /></span>
      </button> : <div className="ed-image-missing"><ImageOff size={18} /> 无法读取本地图片</div>}
      {editable && <label className="ed-image-resize ed-reveal">
        <input type="range" min="20" max="100" step="1" value={percent} aria-label="图片宽度"
          onChange={event => setResize(event.target.valueAsNumber)}
          onPointerUp={event => { updateAttributes({ width: event.currentTarget.valueAsNumber }); setResize(undefined) }}
          onKeyUp={event => { if (!isComposing(event.nativeEvent)) updateAttributes({ width: event.currentTarget.valueAsNumber }) }}
          onBlur={event => {
            if (resize !== undefined) updateAttributes({ width: event.currentTarget.valueAsNumber })
            setResize(undefined)
          }} />
        <span>{percent}%</span>
      </label>}
    </div>
    {editable ? <input aria-label="图片说明" className="ed-caption" placeholder="添加图片说明" value={caption}
      onChange={event => updateAttributes({ caption: event.target.value })}
      onKeyDown={event => {
        event.stopPropagation()
        if (event.key === 'Enter' && !isComposing(event.nativeEvent)) editor.commands.focus()
      }} /> : caption && <figcaption className="ed-caption">{caption}</figcaption>}
    {url && <ImageLightbox src={url} alt={alt} caption={caption} open={open} onClose={() => setOpen(false)} />}
  </NodeViewWrapper>
}

export const ImageBlockNode = Node.create({
  name: 'imageBlock', group: 'block', atom: true,
  addAttributes: () => ({
    src: { default: '' }, alt: { default: '' }, caption: { default: '' },
    width: { default: 100, parseHTML: el => Number(el.getAttribute('width')) || 100 }
  }),
  parseHTML: () => [{ tag: 'figure[data-local-image]' }],
  renderHTML: ({ HTMLAttributes }) => ['figure', { ...HTMLAttributes, 'data-local-image': '' }],
  renderText: ({ node }) => node.attrs.caption || node.attrs.alt,
  addNodeView: () => ReactNodeViewRenderer(ImageBlock)
})
