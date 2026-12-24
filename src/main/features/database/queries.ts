import {
  cellValuesSchema, propertyConfigSchema, viewConfigSchema, type DatabaseDetail, type DatabaseProperty,
  type DatabaseRowRecord, type DatabaseSummary, type DatabaseView
} from '../../../shared/contracts/database'
import { computeRows } from '../../../shared/formula'
import { rankBetween } from '../../../shared/ids'
import type { Connection } from '../../db/connection'

const metadata = 'created_at AS createdAt, updated_at AS updatedAt, deleted_at AS deletedAt, revision'
const summaries = `SELECT id, title, icon, description, doc_id AS docId, ${metadata},
  (SELECT count(*) FROM database_rows r JOIN documents d ON d.id=r.doc_id
   WHERE r.database_id=databases.id AND r.deleted_at IS NULL AND d.deleted_at IS NULL) AS rowCount
  FROM databases WHERE deleted_at IS NULL`
const fields = `id, database_id AS databaseId, rank, name, type, config_json AS json, ${metadata}`
const records = `SELECT r.id, r.database_id AS databaseId, r.doc_id AS docId, r.rank,
  r.values_json AS json, r.created_at AS createdAt, r.updated_at AS updatedAt,
  r.deleted_at AS deletedAt, r.revision, d.title, d.icon, substr(d.plain_text, 1, 240) AS excerpt
  FROM database_rows r JOIN documents d ON d.id=r.doc_id
  JOIN databases db ON db.id=r.database_id
  WHERE r.deleted_at IS NULL AND d.deleted_at IS NULL AND db.deleted_at IS NULL`

type Stored<T> = Omit<T, 'config' | 'values'> & { json: string }

function property({ json, ...p }: Stored<DatabaseProperty>): DatabaseProperty {
  return { ...p, config: propertyConfigSchema.parse(JSON.parse(json)) }
}
function view({ json, ...v }: Stored<DatabaseView>): DatabaseView {
  return { ...v, config: viewConfigSchema.parse(JSON.parse(json)) }
}
function row({ json, excerpt, ...r }: Stored<DatabaseRowRecord>): DatabaseRowRecord {
  return { ...r, values: cellValuesSchema.parse(JSON.parse(json)),
    excerpt: excerpt?.trim().split(/\n\s*\n/, 1)[0]?.replace(/^#{1,6}\s+/gm, '').replace(/\s+/g, ' ').slice(0, 180) }
}

export function listDatabases(db: Connection) {
  return db.all<DatabaseSummary>(summaries + ' ORDER BY updated_at DESC, id DESC')
}

export function requireDatabase(db: Connection, id: string) {
  const item = db.get<DatabaseSummary>(summaries + ' AND id=?', id)
  if (!item) throw new Error('数据库不存在或已移入回收站')
  return item
}

export function properties(db: Connection, databaseId: string) {
  return db.all<Stored<DatabaseProperty>>(`SELECT ${fields} FROM database_properties
    WHERE database_id=? AND deleted_at IS NULL ORDER BY rank`, databaseId).map(property)
}

export function requireProperty(db: Connection, id: string) {
  const item = db.get<Stored<DatabaseProperty>>(`SELECT ${fields} FROM database_properties
    WHERE id=? AND deleted_at IS NULL`, id)
  if (!item) throw new Error('属性不存在')
  return property(item)
}

export function views(db: Connection, databaseId: string) {
  return db.all<Stored<DatabaseView>>(`SELECT ${fields} FROM database_views
    WHERE database_id=? AND deleted_at IS NULL ORDER BY rank`, databaseId).map(view)
}

export function requireView(db: Connection, id: string) {
  const item = db.get<Stored<DatabaseView>>(`SELECT ${fields} FROM database_views
    WHERE id=? AND deleted_at IS NULL`, id)
  if (!item) throw new Error('视图不存在')
  return view(item)
}

export function requireRow(db: Connection, id: string) {
  const item = db.get<Stored<DatabaseRowRecord>>(records + ' AND r.id=?', id)
  if (!item) throw new Error('记录不存在或已移入回收站')
  return row(item)
}

function snapshot(db: Connection, id: string): DatabaseDetail | null {
  const database = db.get<DatabaseSummary>(summaries + ' AND id=?', id)
  if (!database) return null
  const rows = db.all<Stored<DatabaseRowRecord>>(records + ' AND r.database_id=? ORDER BY r.rank', id).map(row)
  return { database, properties: properties(db, id), views: views(db, id), rows }
}

export function readDetail(db: Connection, id: string): DatabaseDetail | null {
  const root = snapshot(db, id)
  if (!root) return null
  // Visit only reachable databases, once each, even for self-relations or a back edge.
  const seen = new Set([id])
  const sources = [root]
  for (const detail of sources) {
    for (const field of detail.properties) {
      const target = field.type === 'relation' && field.config.targetDatabaseId
      if (!target || seen.has(target)) continue
      seen.add(target)
      const related = snapshot(db, target)
      if (related) sources.push(related)
    }
  }
  return { ...root, rows: computeRows(root, sources.slice(1)) }
}

export function nextRank(db: Connection, table: 'database_rows' | 'database_views' | 'database_properties', id: string) {
  const last = db.get<{ rank: string | null }>(`SELECT max(rank) AS rank FROM ${table} WHERE database_id=?`, id)
  return rankBetween(last?.rank ?? null)
}
