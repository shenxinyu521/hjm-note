import { useRef, useState, type ClipboardEvent, type DragEvent } from 'react'
import { ImagePlus, X } from 'lucide-react'
import { motion } from 'motion/react'
import {
  feedbackImageUploadSchema, MAX_FEEDBACK_ATTACHMENTS, MAX_FEEDBACK_IMAGE_BYTES,
  type CommunityApi, type FeedbackImageUpload, type PickedFeedbackImage
} from '../../../shared/contracts/community'
import { Button, useCommunityMotion } from './ui'

function readFile(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onerror = reader.onabort = () => reject(new Error('截图读取失败，请重新选择'))
    reader.onload = () => {
      if (typeof reader.result === 'string') resolve(reader.result.slice(reader.result.indexOf(',') + 1))
      else reject(new Error('截图读取失败，请重新选择'))
    }
    reader.readAsDataURL(file)
  })
}

async function prepareImage(source: File | PickedFeedbackImage): Promise<FeedbackImageUpload> {
  const local = source instanceof File
  const size = local ? source.size : source.sizeBytes
  const mime = feedbackImageUploadSchema.shape.mimeType.safeParse(local ? source.type : source.mimeType)
  if (!mime.success) throw new Error('仅支持 PNG、JPEG 或 WebP 格式的截图')
  if (size <= 0) throw new Error('截图文件为空，请重新选择')
  if (size > MAX_FEEDBACK_IMAGE_BYTES) throw new Error('单张截图不能超过 5 MB')
  const filename = (local ? source.name : source.filename) || '截图.' + mime.data.slice(6)
  const image = feedbackImageUploadSchema.safeParse({
    filename, mimeType: mime.data, dataBase64: local ? await readFile(source) : source.dataBase64
  })
  if (!image.success) throw new Error('截图或文件名无效，请重新选择')
  return image.data
}

export function useFeedbackImages(api: CommunityApi, disabled: boolean) {
  const [attachments, setAttachments] = useState<FeedbackImageUpload[]>([])
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [dragging, setDragging] = useState(false)
  const reading = useRef(false)

  async function add(files?: File[]) {
    if (disabled || reading.current) return
    const available = MAX_FEEDBACK_ATTACHMENTS - attachments.length
    const limit = '最多添加 3 张截图，请先移除一张'
    if (!available) return setError(limit)
    reading.current = true
    setBusy(true)
    setError('')
    try {
      const sources = files ?? await api.pickFeedbackImages()
      const images = await Promise.all(sources.slice(0, available).map(prepareImage))
      setAttachments(current => [...current, ...images])
      if (sources.length > available) setError(limit)
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '截图读取失败，请重新选择')
    } finally {
      reading.current = false
      setBusy(false)
    }
  }

  function onPaste(event: ClipboardEvent) {
    const clipboard = event.clipboardData
    const files = Array.from(clipboard.files).filter(file => file.type.startsWith('image/'))
    if (!files.length) {
      for (const item of clipboard.items) {
        if (item.kind !== 'file' || !item.type.startsWith('image/')) continue
        const file = item.getAsFile()
        if (file) files.push(file)
      }
    }
    if (!files.length) return
    event.preventDefault()
    void add(files)
  }

  function onDragOver(event: DragEvent) {
    if (!event.dataTransfer.types.includes('Files')) return
    event.preventDefault()
    event.dataTransfer.dropEffect = disabled ? 'none' : 'copy'
    setDragging(!disabled)
  }

  function onDrop(event: DragEvent) {
    setDragging(false)
    if (!event.dataTransfer.files.length) return
    event.preventDefault()
    void add(Array.from(event.dataTransfer.files))
  }

  function onDragLeave(event: DragEvent) {
    if (!(event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget))) setDragging(false)
  }

  function remove(index: number) {
    setAttachments(current => current.filter((_, i) => i !== index))
    setError('')
  }

  return {
    attachments, busy, dragging, error, remove, disabled, pick: () => void add(),
    events: { onPaste, onDragOver, onDragLeave, onDrop },
    clear() { setAttachments([]); setError(''); setDragging(false) }
  }
}

export function FeedbackImages({ images }: { images: ReturnType<typeof useFeedbackImages> }) {
  const { attachments, busy, dragging, disabled, pick, remove, error } = images
  const { initial, visible, snappy } = useCommunityMotion()
  return <div className="cm-images">
    <div className="cm-dropzone" data-dragging={dragging}>
      {attachments.map(({ filename, mimeType, dataBase64 }, index) =>
        <motion.div key={index} className="cm-thumb" initial={initial} animate={visible} transition={snappy}>
          <img alt={filename} src={'data:' + mimeType + ';base64,' + dataBase64} />
          <Button className="cm-remove" disabled={disabled || busy} aria-label={'移除截图 ' + filename}
            onClick={() => remove(index)}><X size={12} /></Button>
        </motion.div>)}
      {attachments.length < MAX_FEEDBACK_ATTACHMENTS && <Button className="cm-add" onClick={pick}
        disabled={disabled || busy} aria-label="添加截图">
        <ImagePlus size={17} />
        {busy ? '正在读取…' : dragging ? '松开添加截图' : '添加截图'}
      </Button>}
      {!attachments.length && <span className="cm-caption">也可拖入图片或按 <kbd>⌘V</kbd> 粘贴</span>}
    </div>
    <div className="cm-field-caption">
      <span>PNG、JPEG 或 WebP，每张不超过 5 MB</span>
      <span aria-live="polite">{attachments.length} / {MAX_FEEDBACK_ATTACHMENTS} 张</span>
    </div>
    {error && <p className="cm-error" role="alert">{error}</p>}
  </div>
}
