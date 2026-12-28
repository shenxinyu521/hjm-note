import { tool, type StructuredToolInterface } from '@langchain/core/tools'
import { z } from 'zod'
import type { VaultCitation } from '../../../../../shared/contracts/ai'
import { getNodesInsideFrame } from '../../../../../shared/contracts/canvas'
import type { CellValue, DatabaseDetail, DatabaseRowRecord } from '../../../../../shared/contracts/database'
import { richDocToMarkdown } from '../../../../../shared/contracts/portability'
import { localDateKey } from '../../../../../shared/text'
import type { DocumentDetail } from '../../../../../shared/types'
import type { VaultManager } from '../../../../vault/vaultManager'
import { CanvasRepo } from '../../../canvas/canvasRepo'
import { DatabaseRepo } from '../../../database/databaseRepo'
import { getBacklinks, liveLinks } from '../../../knowledge/linkRepo'
import { backlinkContext, decode } from '../../../knowledge/source'
import { TasksService } from '../../../tasks/tasksService'
import { searchVault } from './searchVault'
import { identifier, maxChars, message, name, requireCanvas, requireDatabase, requireDocument, text } from './vaultAccess'

type Cite = (citation: Omit<VaultCitation, 'index'>) => number
const days = z.int().min(1).max(3650).optional()
const limit = z.int().min(1).max(100).optional()
const query = text.trim().min(1).max(512)
const searchSchema = z.strictObject({
  query, entityTypes: z.array(z.enum(['doc', 'daily', 'database', 'canvas'])).min(1).max(4).optional(),
  folderId: identifier.optional(), tag: name.optional(), days, limit
})
const taskSchema = z.strictObject({
  status: z.enum(['open', 'done', 'all']).optional(), docId: identifier.optional(), query: query.optional(), limit
})

// Delay citation numbering until we know that a result fits in this tool message.
class CitedItem {
  constructor(readonly fields: Record<string, unknown>, readonly register: () => number) {}
}

// Budget the serialized elements, never slice arbitrary JSON or drop every list after a big one.
function json(fields: Record<string, unknown>, lists: Record<string, unknown[]>) {
  const output: Record<string, unknown[]> = {}
  let remaining = 48_000 - JSON.stringify(fields).length
  const pending = new Map(Object.entries(lists))
  for (const key of pending.keys()) output[key] = []
  let truncated = false
  for (let i = 0; pending.size; i++) {
    for (const [key, list] of pending) {
      if (i === list.length) { pending.delete(key); continue }
      const item = list[i]
      const size = item instanceof CitedItem ? JSON.stringify(item.fields).length + 24 : JSON.stringify(item).length + 1
      if (size > remaining) {
        truncated = true
        pending.delete(key)
      } else {
        remaining -= size
        output[key]!.push(item instanceof CitedItem ? { ...item.fields, citation: item.register() } : item)
      }
    }
  }
  return JSON.stringify({ ...fields, ...output, ...(truncated && { truncated }) })
}

function overview(vault: VaultManager) {
  const tree = vault.documents.listTree().filter(doc => ['folder', 'page', 'daily'].includes(doc.kind))
  const tags = vault.documents.listTags(true).map(({ id, name, count }) => ({ id, name, count }))
  const databases = new DatabaseRepo(vault).list().map(({ id, title, rowCount }) => ({ id, title, rowCount }))
  const canvases = new CanvasRepo(vault).list().map(({ id, title, nodeCount }) => ({ id, title, nodeCount }))
  return json({
    totalNodes: tree.length, totalTags: tags.length, totalDatabases: databases.length, totalCanvases: canvases.length,
    hasMore: tree.length > 200
  }, { tree: tree.slice(0, 200).map(({ id, parentId, title, kind }) => ({ id, parentId, title, kind })),
    tags, databases, canvases })
}

function since(days: number) {
  const start = new Date()
  start.setHours(0, 0, 0, 0)
  start.setDate(start.getDate() - days + 1)
  return start
}

function search(vault: VaultManager, input: z.infer<typeof searchSchema>, cite: Cite) {
  const { query, folderId, tag, days, limit = 20 } = input
  const tagId = tag && vault.db.get<{ id: string }>(`SELECT id FROM tags WHERE deleted_at IS NULL AND
    (id=? OR name=? COLLATE NOCASE) ORDER BY (id=?) DESC LIMIT 1`, tag, tag.replace(/^#/, ''), tag)?.id
  if (tag && !tagId) return json({}, { results: [] })
  const start = days ? since(days).getTime() : 0
  const types = new Set(input.entityTypes ?? ['doc', 'daily', 'database', 'canvas'] as const)
  const results = searchVault(vault, { types, query, folderId, tagId, start, limit }).map(hit => {
    const { id, title, icon, snippet, blockId, updatedAt, entityType } = hit
    const fields = { id, entityType, title, snippet, updatedAt }
    if (entityType === 'doc' || entityType === 'daily') {
      return new CitedItem({ ...fields, docId: id, blockId }, () => cite({ docId: id, title, icon, snippet, blockId, score: 1 }))
    }
    return entityType === 'database' ? { ...fields, databaseId: id } : { ...fields, canvasId: id }
  })
  return json({}, { results })
}

function readDocument(vault: VaultManager, doc: DocumentDetail, offsetChars: number, length: number, cite: Cite) {
  const path = vault.db.all<{ title: string }>(`WITH RECURSIVE path(id,title,parent_id,depth) AS (
    SELECT id,title,parent_id,0 FROM documents WHERE id=? UNION ALL
    SELECT d.id,d.title,d.parent_id,p.depth+1 FROM documents d JOIN path p ON p.parent_id=d.id
      WHERE d.deleted_at IS NULL AND p.depth<100
    ) SELECT title FROM path ORDER BY depth DESC`, doc.id).map(p => p.title).join(' / ')
  let cursor = 0
  let markdown = ''
  let blockId: string | null = null
  for (const block of doc.blocks) {
    if (block.parentBlockId) continue
    const body = richDocToMarkdown({ type: 'doc', content: [block.content] }, block.plainText)
    const part = (cursor ? '\n\n' : '') + '[block:' + block.id + ']\n' + body
    if (cursor + part.length > offsetChars) {
      blockId ??= block.id
      markdown += part.slice(Math.max(0, offsetChars - cursor), offsetChars + length - cursor)
    }
    cursor += part.length
    if (cursor > offsetChars + length) break
  }
  // JSON escaping of control characters must also fit the cloud message limit.
  while (JSON.stringify(markdown).length > 48_000) markdown = markdown.slice(0, Math.floor(markdown.length * 0.8))
  const next = offsetChars + markdown.length
  const citation = cite({ docId: doc.id, title: doc.title, icon: doc.icon, blockId, score: 1,
    snippet: markdown.replace(/\[block:[^\]]+\]\n/g, '').slice(0, 240) })
  return json({ docId: doc.id, title: doc.title, path: path.slice(-4096), updatedAt: doc.updatedAt,
    markdown, hasMore: cursor > next, nextOffset: cursor > next ? next : null, citation },
  { tags: doc.tags.map(t => t.name) })
}

function links(vault: VaultManager, docId: string) {
  requireDocument(vault, docId)
  const { backlinks } = getBacklinks(vault.db, docId)
  const outgoing = vault.db.all<{
    targetDocId: string; targetTitle: string; sourceBlockId: string | null; targetBlockId: string | null
    kind: 'wikilink' | 'block_ref' | 'embed_doc' | 'embed_block'; text: string; json: string
  }>(`SELECT t.id AS targetDocId,t.title AS targetTitle,l.kind,sb.id AS sourceBlockId,tb.id AS targetBlockId,
    coalesce(sb.plain_text,s.plain_text) AS text,coalesce(sb.content_json,s.content_json) AS json
    ${liveLinks} AND s.id=? ORDER BY sb.rank,l.id LIMIT 100`, docId).map(({ text, json, ...item }) => ({
    ...item, ...backlinkContext(text, json, item.kind, item.targetTitle, item.targetDocId, item.targetBlockId)
  }))
  return json({ docId }, { backlinks: backlinks.slice(0, 100), outgoing })
}

function tasks(vault: VaultManager, input: z.infer<typeof taskSchema>) {
  const { docId, status = 'open', limit = 30 } = input
  if (docId) requireDocument(vault, docId)
  const needle = input.query?.toLowerCase()
  const items = new TasksService(vault).list().items.filter(item => (!docId || item.docId === docId) &&
    (status === 'all' || item.checked === (status === 'done')) &&
    (!needle || (item.docTitle + ' ' + item.text).toLowerCase().includes(needle)))
  return json({ total: items.length }, { tasks: items.slice(0, limit).map(
    ({ docId, docTitle, blockId, taskIndex, text, checked }) =>
      ({ docId, docTitle, blockId, taskIndex, text: text.slice(0, 2000), checked, status: checked ? 'done' : 'open' })
  ) })
}

function cells(database: DatabaseDetail, row: DatabaseRowRecord, needle?: string) {
  const source = { ...row.values, ...row.computedValues }
  let matched = !needle || row.title.toLowerCase().includes(needle) || row.excerpt?.toLowerCase().includes(needle)
  const values = Object.fromEntries(database.properties.filter(p => p.type !== 'title').map(p => {
    const val = source[p.id] ?? null
    const display = (v: CellValue) => {
      const value = p.config.options?.find(opt => opt.id === v)?.label ?? v
      const at = needle ? String(value ?? '').toLowerCase().indexOf(needle) : -1
      if (at >= 0) matched = true
      const start = Math.max(0, at - 100)
      return typeof value === 'string' ? value.slice(start, start + 2000) : value
    }
    return [p.name, Array.isArray(val) ? val.map(display).slice(0, 100) : display(val)]
  }))
  return matched ? values : null
}

function database(vault: VaultManager, databaseId: string, query?: string, limit = 30) {
  const detail = requireDatabase(vault, databaseId)
  const properties = detail.properties.map(({ id, name, type, config }) => ({ id, name, type, options: config.options }))
  const rows = []
  const needle = query?.toLowerCase()
  for (const row of detail.rows) {
    const values = cells(detail, row, needle)
    if (!values) continue
    rows.push({ rowId: row.id, docId: row.docId, title: row.title, values })
    if (rows.length === limit) break
  }
  return json({ databaseId, title: detail.database.title, rowCount: detail.database.rowCount }, { properties, rows })
}

function canvas(vault: VaultManager, canvasId: string) {
  const detail = requireCanvas(vault, canvasId)
  const nodes = detail.nodes.filter(n => n.kind !== 'frame')
  const frames = detail.nodes.filter(n => n.kind === 'frame').map(frame => ({
    id: frame.id, title: frame.data.text, nodeIds: getNodesInsideFrame(frame, nodes).map(n => n.id)
  }))
  return json({ canvasId, title: detail.canvas.title, nodeCount: detail.canvas.nodeCount }, {
    frames,
    nodes: nodes.map(({ id, kind, data, refDocId, refBlockId }) => ({
      id, kind, text: data.text?.slice(0, 1000), docId: refDocId, blockId: refBlockId
    })),
    edges: detail.edges.map(({ sourceNodeId, targetNodeId, label }) => ({ sourceNodeId, targetNodeId, label }))
  })
}

interface RecentDoc {
  id: string
  title: string
  icon: string | null
  updatedAt: number
  dailyKey: string | null
  snippet: string
}

function recent(vault: VaultManager, days: number, includeDaily: boolean, cite: Cite) {
  const start = since(days)
  const fields = `SELECT id,title,icon,updated_at AS updatedAt,daily_key AS dailyKey,
    substr(plain_text,1,240) AS snippet FROM documents WHERE deleted_at IS NULL`
  const daily = includeDaily ? vault.db.all<RecentDoc>(fields + ` AND kind='daily'
    AND daily_key BETWEEN ? AND ? ORDER BY daily_key DESC LIMIT 100`, localDateKey(start), localDateKey()) : []
  const active = vault.db.all<RecentDoc>(fields + ` AND kind='page' AND updated_at>=?
    ORDER BY updated_at DESC,id DESC LIMIT 40`, start.getTime())
  // Daily blocks are dated by journal key. In the long-lived inbox, date each
  // individual capture by its block, not the last edit to the entire page.
  const blocks = vault.db.all<{
    id: string; title: string; icon: string | null; dailyKey: string | null; blockId: string; json: string; text: string
  }>(`SELECT d.id,d.title,d.icon,d.daily_key AS dailyKey,b.id AS blockId,b.content_json AS json,b.plain_text AS text
    FROM documents d JOIN blocks b ON b.doc_id=d.id
    WHERE d.deleted_at IS NULL AND b.deleted_at IS NULL AND b.type IN ('paragraph','bulletList')
      AND instr(b.plain_text,':') AND ((? AND d.kind='daily' AND d.daily_key BETWEEN ? AND ?)
        OR (d.kind='page' AND d.title='灵感收集箱' AND b.created_at>=?))
    ORDER BY b.created_at DESC,b.rank DESC LIMIT 200`,
  Number(includeDaily), localDateKey(start), localDateKey(), start.getTime())
  const captures: CitedItem[] = []
  for (const { id, title, icon, dailyKey, blockId, json, text } of blocks) {
    const markdown = richDocToMarkdown({ type: 'doc', content: [decode(json)] }, text)
    const matches = markdown.matchAll(/^- (?:\*\*)?((?:[01]\d|2[0-3]):[0-5]\d)(?:\*\*)?(?:[ \t]+(.*))?$/gm)
    for (const match of [...matches].reverse()) {
      const snippet = (match[2] ?? '').slice(0, 500)
      captures.push(new CitedItem({ docId: id, dailyKey, blockId, time: match[1], text: snippet },
        () => cite({ docId: id, title, icon, snippet, score: 1, blockId })))
    }
  }
  function summary({ id, title, icon, snippet, updatedAt, dailyKey }: RecentDoc) {
    return new CitedItem({ docId: id, title, dailyKey, updatedAt, snippet },
      () => cite({ docId: id, title, icon, snippet, score: 1, blockId: null }))
  }
  return json({ days }, { daily: daily.map(summary), active: active.map(summary), quickCaptures: captures })
}

export function createReadTools(vault: VaultManager, cite: Cite): StructuredToolInterface[] {
  function read(operation: () => string) {
    try { return operation() } catch (error) { return JSON.stringify({ error: message(error) }) }
  }
  return [
    tool(() => read(() => overview(vault)), {
      name: 'get_vault_overview', description: '查看知识库目录（parentId 指向父节点）、标签、数据库与白板清单。', schema: z.strictObject({})
    }),
    tool(input => read(() => search(vault, input, cite)), {
      name: 'search_vault', description: '按关键词检索文档、日记、数据库记录和白板。可限定目录、标签和最近天数。', schema: searchSchema
    }),
    tool(({ docId, offsetChars, maxChars }) => read(() => readDocument(vault, requireDocument(vault, docId),
      offsetChars ?? 0, maxChars ?? 8000, cite)), {
      name: 'read_document', description: '读取带 [block:ID] 的 Markdown。hasMore 时用 nextOffset 继续读取。',
      schema: z.strictObject({ docId: identifier, offsetChars: z.int().nonnegative().optional(), maxChars })
    }),
    tool(({ docId }) => read(() => links(vault, docId)), {
      name: 'get_links', description: '获取文档的入链、出链和上下文。', schema: z.strictObject({ docId: identifier })
    }),
    tool(input => read(() => tasks(vault, input)), {
      name: 'list_tasks', description: '查看全库或文档待办，默认只返回未完成项。保留块 ID 与任务原文供后续操作。', schema: taskSchema
    }),
    tool(({ databaseId, query, limit }) => read(() => database(vault, databaseId, query, limit)), {
      name: 'query_database', description: '查看数据库字段、选项和匹配行。values 使用列名和可读选项。',
      schema: z.strictObject({ databaseId: identifier, query: query.optional(), limit })
    }),
    tool(({ canvasId }) => read(() => canvas(vault, canvasId)), {
      name: 'read_canvas', description: '查看白板分组、卡片和连线。', schema: z.strictObject({ canvasId: identifier })
    }),
    tool(({ days, includeDaily }) => read(() => recent(vault, days ?? 7, includeDaily ?? true, cite)), {
      name: 'list_recent_activity', description: '汇总近期日记、活跃文档和时间轴速记，默认最近 7 个自然日。',
      schema: z.strictObject({ days, includeDaily: z.boolean().optional() })
    })
  ]
}
