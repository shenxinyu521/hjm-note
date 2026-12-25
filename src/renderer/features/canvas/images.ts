import { MAX_ASSET_BYTES, saveAssetInputSchema, type AssetRecord, type SaveAssetInput } from '../../../shared/contracts/editor'
import type { CanvasPoint, CanvasViewport } from '../../../shared/contracts/canvas'
import { makeNode, placeInView, type Size } from './model'
import type { CanvasSession } from './session'

// The asset protocol is display-only in Electron. Keep the original File
// handles with the open session for export, never persist a second image.
const originals = new WeakMap<CanvasSession, Map<string, File>>()

export function imageFiles(session: CanvasSession): ReadonlyMap<string, File> | undefined {
  return originals.get(session)
}

export function dataUrl(blob: Blob) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result))
    reader.onerror = () => reject(new Error('无法读取图片文件'))
    reader.readAsDataURL(blob)
  })
}

async function prepare(file: File) {
  if (file.size > MAX_ASSET_BYTES) throw new Error('图片不能超过 25 MB')
  const bitmap = await createImageBitmap(file).catch(() => { throw new Error('无法读取这张图片') })
  const scale = Math.min(1, 400 / bitmap.width, 320 / bitmap.height)
  const size = { width: bitmap.width * scale, height: bitmap.height * scale }
  bitmap.close()
  const data = (await dataUrl(file)).split(',')[1] ?? ''
  const parsed = saveAssetInputSchema.safeParse({ filename: file.name, mimeType: file.type, base64Data: data })
  if (!parsed.success) throw new Error('请使用 PNG、JPG、WebP、AVIF、GIF 或 BMP 格式的本地图片')
  return { input: parsed.data, size }
}

export async function insertImages(files: File[], center: CanvasPoint, session: CanvasSession,
  upload: ((input: SaveAssetInput) => Promise<AssetRecord>) | undefined, signal: AbortSignal,
  auto?: { view: CanvasViewport; size: Size }) {
  if (!upload) throw new Error('尚未连接知识库附件服务')
  const items = []
  for (const file of files) {
    const { input, size } = await prepare(file)
    if (signal.aborted) return []
    const asset = await upload(input)
    if (signal.aborted) return []
    items.push({ file, size, data: { assetId: asset.id, alt: asset.filename } })
  }
  const { nodes, edges } = session.snapshot().detail!
  const next = [...nodes]
  const handles = originals.get(session) ?? new Map<string, File>()
  for (const [i, item] of items.entries()) {
    handles.set(item.data.assetId, item.file)
    const at = { x: center.x + 28 * i, y: center.y + 28 * i }
    const node = makeNode(session.id, 'image', at, next, { size: item.size, data: item.data })
    next.push(auto ? placeInView(node, { nodes: next, edges }, auto.view, auto.size) : node)
  }
  originals.set(session, handles)
  session.commit({ nodes: next, edges })
  return next.slice(nodes.length).map(node => node.id)
}
