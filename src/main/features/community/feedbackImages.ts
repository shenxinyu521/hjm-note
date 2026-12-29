import { constants } from 'node:fs'
import { open } from 'node:fs/promises'
import { basename, extname } from 'node:path'
import { buffer } from 'node:stream/consumers'
import {
  FEEDBACK_ALLOWED_MIME_TYPES, MAX_FEEDBACK_ATTACHMENTS, MAX_FEEDBACK_IMAGE_BYTES, pickedFeedbackImageSchema,
  type FeedbackImageUpload, type PickedFeedbackImage
} from '../../../shared/contracts/community'
import { electron } from '../desktop/electron'

const png = Buffer.from('89504e470d0a1a0a', 'hex')
const jpeg = Buffer.from('ffd8ff', 'hex')
const invalidImage = '截图格式无效，仅支持 PNG、JPEG 或 WebP 图片'
const tooLarge = '每张截图不能超过 5 MB'
const maxDownloadBytes = 6 * 1024 * 1024

function imageType(bytes: Buffer): FeedbackImageUpload['mimeType'] | undefined {
  if (bytes.subarray(0, png.length).equals(png)) return 'image/png'
  if (bytes.subarray(0, jpeg.length).equals(jpeg)) return 'image/jpeg'
  if (bytes.toString('latin1', 0, 4) === 'RIFF' && bytes.toString('latin1', 8, 12) === 'WEBP') return 'image/webp'
}

// Clipboard and dropped files do not pass through the native picker.
export function validateUpload(image: FeedbackImageUpload) {
  const bytes = Buffer.from(image.dataBase64, 'base64')
  if (bytes.length > MAX_FEEDBACK_IMAGE_BYTES) throw new Error(tooLarge)
  if (imageType(bytes) !== image.mimeType || bytes.toString('base64') !== image.dataBase64 ||
    /[/\\]/.test(image.filename)) throw new Error(invalidImage)
}

async function readLocalImage(path: string) {
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const stat = await file.stat()
    if (!stat.isFile()) throw new Error(invalidImage)
    if (stat.size > MAX_FEEDBACK_IMAGE_BYTES) return null
    // The inclusive end bounds the read even if the file grows after stat().
    return await buffer(file.createReadStream({ end: MAX_FEEDBACK_IMAGE_BYTES, autoClose: false }))
  } finally {
    await file.close()
  }
}

export async function pickLocalImages(): Promise<PickedFeedbackImage[]> {
  const result = await electron().dialog.showOpenDialog({
    title: '选择反馈截图',
    properties: ['openFile', 'multiSelections'],
    filters: [{ name: '图片', extensions: ['png', 'jpg', 'jpeg', 'webp'] }]
  })
  if (result.canceled) return []
  if (result.filePaths.length > MAX_FEEDBACK_ATTACHMENTS) throw new Error('最多选择 3 张截图')
  const images: PickedFeedbackImage[] = []
  for (const path of result.filePaths) {
    const filename = basename(path)
    const extension = extname(filename).slice(1).toLowerCase()
    const bytes = await readLocalImage(path).catch(() => { throw new Error('无法读取截图，请重新选择本地图片') })
    if (!bytes || bytes.length > MAX_FEEDBACK_IMAGE_BYTES) throw new Error(tooLarge)
    const mimeType = imageType(bytes)
    if (!mimeType || mimeType !== 'image/' + (extension === 'jpg' ? 'jpeg' : extension)) throw new Error(invalidImage)
    const image = pickedFeedbackImageSchema.safeParse({
      filename, mimeType, sizeBytes: bytes.length, dataBase64: bytes.toString('base64')
    })
    if (!image.success) throw new Error('截图文件名无效，请重命名后重试')
    images.push(image.data)
  }
  return images
}

export async function attachmentDataUrl(response: Response): Promise<string> {
  const mime = response.headers.get('Content-Type')?.split(';')[0]?.trim().toLowerCase()
  const overLimit = '反馈截图超过 6 MB，无法预览'
  const tooBig = Number(response.headers.get('Content-Length')) > maxDownloadBytes
  if (tooBig || !FEEDBACK_ALLOWED_MIME_TYPES.some(type => type === mime)) {
    await response.body?.cancel().catch(() => {})
    throw new Error(tooBig ? overLimit : invalidImage)
  }
  const reader = response.body?.getReader()
  if (!reader) throw new Error('反馈截图为空')
  const chunks: Uint8Array[] = []
  let size = 0
  for (;;) {
    const part = await reader.read().catch(() => { throw new Error('无法读取反馈截图，请稍后重试') })
    if (part.done) break
    size += part.value.byteLength
    if (size > maxDownloadBytes) {
      await reader.cancel().catch(() => {})
      throw new Error(overLimit)
    }
    chunks.push(part.value)
  }
  if (!size) throw new Error('反馈截图为空')
  return 'data:' + mime + ';base64,' + Buffer.concat(chunks, size).toString('base64')
}
