import { randomUUIDv7 } from 'node:crypto'
import { closeSync, constants, fstatSync, lstatSync, mkdirSync, openSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { z } from 'zod'
import {
  createFeedbackInputSchema, FEEDBACK_ALLOWED_MIME_TYPES, MAX_FEEDBACK_IMAGE_BYTES,
  type CreateFeedbackInput, type FeedbackImageUpload
} from '../../../src/shared/contracts/community.js'
import { ApiError } from '../middleware/http.js'

const extensions = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp' }
const png = Buffer.from('89504e470d0a1a0a', 'hex')
const jpeg = Buffer.from('ffd8ff', 'hex')
const riff = Buffer.from('RIFF')
const webp = Buffer.from('WEBP')
const invalidImage = () => new ApiError(400, '截图格式无效，仅支持 PNG、JPEG 或 WebP 图片')
const missing = () => new ApiError(404, '未找到该截图')

export function validateSubmission(input: unknown): CreateFeedbackInput {
  const result = createFeedbackInputSchema.safeParse(input)
  if (result.success) return result.data
  for (const issue of result.error.issues) {
    if (issue.path[0] !== 'attachments') continue
    if (issue.path[2] === 'mimeType' || issue.path[2] === 'dataBase64') throw invalidImage()
    if (issue.path.length === 1 && issue.code === 'too_big') throw new ApiError(400, issue.message)
  }
  throw new ApiError(400, '请求参数无效，请检查输入内容')
}

function matches(bytes: Buffer, mime: FeedbackImageUpload['mimeType']): boolean {
  switch (mime) {
    case 'image/png': return bytes.subarray(0, 8).equals(png)
    case 'image/jpeg': return bytes.subarray(0, 3).equals(jpeg)
    case 'image/webp': return bytes.subarray(0, 4).equals(riff) && bytes.subarray(8, 12).equals(webp)
  }
}

export function decodeImage({ dataBase64, filename, mimeType }: FeedbackImageUpload) {
  const bytes = Buffer.from(dataBase64, 'base64')
  // Buffer.from tolerates invalid characters and trailing data. Only accept canonical Base64.
  if (!bytes.length || bytes.length > MAX_FEEDBACK_IMAGE_BYTES || !matches(bytes, mimeType) ||
      bytes.toString('base64') !== dataBase64) throw invalidImage()
  const id = randomUUIDv7()
  const storageName = id + '.' + extensions[mimeType]
  const name = filename.split(/[/\\]/).at(-1)!.trim().replace(/^[. ]+/, '').replace(/[:<>|"*?]/g, '_')
  return { id, storageName, filename: name || storageName, mimeType, bytes }
}

export function writeImage(dir: string, image: ReturnType<typeof decodeImage>, created: string[]): void {
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  if (!lstatSync(dir).isDirectory()) throw new ApiError(500, '截图存储目录不可用')
  const file = join(dir, image.storageName)
  const fd = openSync(file, 'wx', 0o600)
  // Track ownership before writing so a partial write is cleaned up, but never unlink an existing file.
  created.push(file)
  try {
    writeFileSync(fd, image.bytes)
  } finally {
    closeSync(fd)
  }
}

export function readImage(dir: string, id: string, storageName: string, type: unknown, size: number) {
  const mime = z.enum(FEEDBACK_ALLOWED_MIME_TYPES).safeParse(type)
  if (!mime.success || !z.uuidv7().safeParse(id).success || storageName !== id + '.' + extensions[mime.data] ||
      size < 1 || size > MAX_FEEDBACK_IMAGE_BYTES || !lstatSync(dir, { throwIfNoEntry: false })?.isDirectory()) {
    throw missing()
  }
  let fd: number
  try {
    fd = openSync(join(dir, storageName), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  } catch (error) {
    if (error instanceof Error && 'code' in error && (error.code === 'ENOENT' || error.code === 'ELOOP')) throw missing()
    throw error
  }
  try {
    const info = fstatSync(fd)
    if (!info.isFile() || info.size !== size) throw missing()
    const bytes = readFileSync(fd)
    if (bytes.length !== size || !matches(bytes, mime.data)) throw missing()
    return { bytes, mimeType: mime.data }
  } finally {
    closeSync(fd)
  }
}
