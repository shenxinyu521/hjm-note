import { z } from 'zod'
import { computeBoundingBox, type CanvasNode, type CanvasPoint } from '../../../shared/contracts/canvas'
import { tidyUp } from './layoutTools'
import { makeNode } from './model'

export const DOCUMENT_MIME = 'application/x-hjmnote-document'
export const FOLDER_MIME = 'application/x-hjmnote-folder'
export const MAX_FOLDER_CARDS = 12

export interface CanvasWorkspaceHandle {
  dropDocument(docId: string, worldPoint: CanvasPoint): void
  dropFolder(folderTitle: string, childDocIds: readonly string[], worldPoint: CanvasPoint): void
}

const id = z.uuidv7()
const folder = z.object({ folderTitle: z.string(), childDocIds: z.array(id) })

function validatePoint({ x, y }: CanvasPoint) {
  if (!Number.isFinite(x) || !Number.isFinite(y)) throw new Error('白板位置无效')
}

export function readCanvasDrop(data: Pick<DataTransfer, 'types' | 'getData'>) {
  try {
    if (data.types.includes(FOLDER_MIME)) {
      return folder.parse(JSON.parse(data.getData(FOLDER_MIME)))
    }
    if (data.types.includes(DOCUMENT_MIME)) {
      const raw = data.getData(DOCUMENT_MIME).trim()
      return raw.startsWith('{') ? z.object({ docId: id }).parse(JSON.parse(raw)) : { docId: id.parse(raw) }
    }
  } catch { throw new Error('无法识别拖入的文档或文件夹') }
}

export function documentCard(canvasId: string, nodes: CanvasNode[], docId: string, at: CanvasPoint) {
  validatePoint(at)
  if (!id.safeParse(docId).success) throw new Error('文档标识无效')
  return makeNode(canvasId, 'document_card', at, nodes, { docId })
}

/** The drop point is the centre of the frame, matching single-node insertion. */
export function folderNodes(canvasId: string, nodes: CanvasNode[], title: string,
  childDocIds: readonly string[], at: CanvasPoint): CanvasNode[] {
  validatePoint(at)
  const ids = [...new Set(childDocIds)].slice(0, MAX_FOLDER_CARDS)
  const frame = makeNode(canvasId, 'frame', at, nodes, {
    data: { text: title.replaceAll('\0', '').trim().slice(0, 1024) || '未命名文件夹' }
  })
  if (!ids.length) return [frame]
  const origin = { x: 0, y: 0 }
  const cards = ids.map((docId, index) => ({
    ...documentCard(canvasId, [], docId, origin), zIndex: frame.zIndex + 1 + index, ...origin
  }))
  const grid = tidyUp(cards, 24, Math.min(3, Math.ceil(Math.sqrt(cards.length))))
  const box = computeBoundingBox(grid)!
  frame.width = box.width + 48
  frame.height = box.height + 72
  frame.x = at.x - frame.width / 2
  frame.y = at.y - frame.height / 2
  return [frame, ...grid.map(card => ({ ...card, x: frame.x + 24 + card.x, y: frame.y + 48 + card.y }))]
}
