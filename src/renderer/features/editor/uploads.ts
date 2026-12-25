import type { Editor, EditorEvents } from '@tiptap/react'
import { assetExtension, MAX_ASSET_BYTES, type AssetRecord, type SaveAssetInput } from '../../../shared/contracts/editor'

export type UploadAsset = (input: SaveAssetInput) => Promise<AssetRecord>

export const imageTypes = 'image/png,image/jpeg,image/webp,image/avif,image/gif,image/bmp'

export function readImage(file: File): Promise<SaveAssetInput> {
  if (file.size > MAX_ASSET_BYTES) throw new Error('图片不能超过 25 MB')
  if (!file.size || !imageTypes.split(',').includes(file.type) || !assetExtension(file.name, file.type)) {
    throw new Error('请使用 PNG、JPG、WebP、AVIF、GIF 或 BMP 图片')
  }
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => {
      const value = String(reader.result)
      resolve({ filename: file.name, mimeType: file.type, base64Data: value.slice(value.indexOf(',') + 1) })
    }
    reader.onerror = () => reject(new Error('无法读取图片，请重新选择'))
    reader.readAsDataURL(file)
  })
}

/** Keep the user's insertion point mapped through edits during file I/O. */
export async function uploadImages(editor: Editor, files: File[], upload: UploadAsset | undefined,
  notify: (message: string | null) => void, dropPos?: number) {
  if (!editor.isEditable || !files.length) return
  if (!upload) return notify('当前知识库暂不支持上传图片')
  let from = dropPos ?? editor.state.selection.from
  let to = dropPos ?? editor.state.selection.to
  function remap({ transaction, appendedTransactions }: EditorEvents['transaction']) {
    for (const change of [transaction, ...appendedTransactions]) {
      from = change.mapping.map(from, -1)
      to = Math.max(from, change.mapping.map(to, -1))
    }
  }
  editor.on('transaction', remap)
  notify('正在保存图片…')
  try {
    const nodes = []
    for (const file of files) {
      const input = await readImage(file)
      if (editor.isDestroyed) return
      const asset = await upload(input)
      nodes.push({ type: 'imageBlock', attrs: { src: asset.url, alt: asset.filename } })
    }
    if (editor.isDestroyed || !editor.isEditable) return
    const updateSelection = dropPos !== undefined || editor.state.selection.from === from
    editor.commands.insertContentAt({ from, to }, nodes, { updateSelection })
    notify(null)
  } catch (error) {
    notify(error instanceof Error ? error.message : '保存图片失败，请重试')
  } finally {
    editor.off('transaction', remap)
  }
}
