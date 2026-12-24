import type { CanvasEdge, CanvasNode, CanvasNodeData, CanvasRect } from '../../../shared/contracts/canvas'
import { uuidv7 } from '../../../shared/ids'
import type { Connection } from '../../db/connection'
import type { CanvasRepo } from './canvasRepo'

export function seedShowcase(repo: CanvasRepo, db: Connection) {
  const { canvas } = repo.create({ title: '知识架构空间板', icon: 'layers' })
  const nodes: CanvasNode[] = [], edges: CanvasEdge[] = []
  function add(kind: CanvasNode['kind'], bounds: CanvasRect, data: CanvasNodeData, refDocId: string | null = null) {
    const node: CanvasNode = {
      id: uuidv7(), canvasId: canvas.id, kind, ...bounds, zIndex: nodes.length, data,
      refDocId, refBlockId: null, updatedAt: canvas.createdAt
    }
    nodes.push(node)
    return node.id
  }
  function link(sourceNodeId: string, targetNodeId: string, label: string) {
    edges.push({
      id: uuidv7(), canvasId: canvas.id, sourceNodeId, targetNodeId, label, updatedAt: canvas.createdAt,
      style: { arrowEnd: true, tone: 'paper' }
    })
  }

  add('frame', { x: 0, y: 0, width: 276, height: 452 }, { text: '核心理念', tone: 'paper' })
  const local = add('sticky', { x: 24, y: 56, width: 228, height: 172 }, {
    tone: 'amber', text: '本地优先\n笔记留在自己的文件夹里。离线时，也能继续写作。'
  })
  const block = add('sticky', { x: 24, y: 252, width: 228, height: 172 }, {
    tone: 'sage', text: '块级引用\n把一段话放进不同的上下文。只改一次，每一处引用都同步更新。'
  })
  const hub = add('shape', { x: 400, y: 190, width: 152, height: 84 }, {
    tone: 'terracotta', text: '知识网络', shape: 'rounded'
  })
  link(local, hub, '积累')
  link(block, hub, '关联')
  const page = db.prepare(`SELECT id FROM documents WHERE title=? AND kind='page'
    AND parent_id IS NULL AND deleted_at IS NULL ORDER BY id LIMIT 1`)
  function embed(title: string, y: number, label: string) {
    const record = page.get(title) as { id: string } | undefined
    if (!record) return
    const card = add('document_card', { x: 704, y, width: 312, height: 200 }, {}, record.id)
    link(hub, card, label)
  }
  embed('欢迎使用 HJM·NOTE', 12, '从这里开始')
  embed('知识库架构', 252, '深入了解')
  return repo.saveGraph({ canvasId: canvas.id, nodes, edges })
}
