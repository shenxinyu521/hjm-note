import { useEffect, useRef, useState, type ClipboardEvent } from 'react'
import { MAX_CAPTURE_IMAGES } from '../../../shared/contracts/desktop'
import { assetExtension, MAX_ASSET_BYTES, saveAssetInputSchema, type SaveAssetInput } from '../../../shared/contracts/editor'
import { uuidv7 } from '../../../shared/ids'

interface CaptureImage {
  id: string
  filename: string
  reader?: FileReader
  url?: string
  input?: SaveAssetInput
}

function clipboardName(file: File) {
  const name = saveAssetInputSchema.shape.filename.safeParse(file.name).data
  if (name && assetExtension(name, file.type)) return name
  // Screenshots can arrive without a filename or with a transcoded extension.
  const fallback = '截图.' + file.type.slice('image/'.length)
  return assetExtension(fallback, file.type) ? fallback : undefined
}

function stopReading(queue: Map<string, CaptureImage>) {
  for (const image of queue.values()) image.reader?.abort()
  queue.clear()
}

export function useCaptureImages(report: (message: string) => void) {
  const queue = useRef(new Map<string, CaptureImage>()).current
  const [images, setImages] = useState<CaptureImage[]>([])
  const refresh = () => setImages([...queue.values()])
  useEffect(() => () => stopReading(queue), [queue])

  function remove(id: string) {
    queue.get(id)?.reader?.abort()
    queue.delete(id)
    refresh()
    report('')
  }

  function paste(event: ClipboardEvent, locked: boolean) {
    const clipboard = event.clipboardData
    const files = Array.from(clipboard.files).filter(file => file.type.startsWith('image/'))
    if (!files.length) {
      for (const item of clipboard.items) {
        const file = item.kind === 'file' && item.type.startsWith('image/') && item.getAsFile()
        if (file) files.push(file)
      }
    }
    if (!files.length) return
    event.preventDefault()
    if (locked) return
    report('')
    for (const file of files) {
      if (queue.size >= MAX_CAPTURE_IMAGES) {
        report('一次最多添加 4 张图片，请先移除一张。')
        break
      }
      if (file.size > MAX_ASSET_BYTES) {
        report('单张图片不能超过 25 MB，请压缩后再粘贴。')
        continue
      }
      const filename = clipboardName(file)
      if (!filename || !file.size) {
        report('请粘贴 PNG、JPEG、WebP、AVIF、GIF 或 BMP 图片。')
        continue
      }
      // Reserve a slot synchronously. Concurrent FileReaders can finish in any order.
      const id = uuidv7()
      const reader = new FileReader()
      queue.set(id, { id, filename, reader })
      const fail = () => {
        if (!queue.delete(id)) return
        refresh()
        report('图片读取失败，请重新粘贴。')
      }
      reader.onerror = fail
      reader.onload = () => {
        if (!queue.has(id)) return
        const url = reader.result
        if (typeof url !== 'string') return fail()
        const input = { filename, mimeType: file.type, base64Data: url.slice(url.indexOf(',') + 1) }
        queue.set(id, { id, filename, url, input })
        refresh()
      }
      try { reader.readAsDataURL(file) } catch { fail() }
    }
    refresh()
  }

  const attachments = images.flatMap(image => image.input ? [image.input] : [])
  return { images, attachments, reading: images.length !== attachments.length, paste, remove,
    clear() { stopReading(queue); refresh() } }
}
