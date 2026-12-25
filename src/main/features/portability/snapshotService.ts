import { generateNKeysBetween } from 'fractional-indexing'
import { z } from 'zod'
import { richBlockDocSchema } from '../../../shared/contracts/editor'
import { isRecord } from '../../../shared/contracts/knowledge'
import type { CreateSnapshotInput, SnapshotDetail, SnapshotSummary } from '../../../shared/contracts/portability'
import { uuidv7 } from '../../../shared/ids'
import { parseLine, wordCount } from '../../../shared/text'
import type { DocumentDetail } from '../../../shared/types'
import type { VaultManager } from '../../vault/vaultManager'
import { saveRichContent } from '../editor/richDocumentService'
import { pageLookup, syncDocumentLinks } from '../knowledge/linkRepo'

type CaptureInput = Omit<CreateSnapshotInput, 'reason'> & { reason?: SnapshotSummary['reason'] }
type StoredSnapshot = Omit<SnapshotSummary, 'wordCount'> & { json: string; plainText: string }
const throttleMs = 3 * 60_000
const autoLimit = 60
const newest = 'ORDER BY created_at DESC, rowid DESC'
const legacyIds = z.array(z.uuidv7())

/** The existing table has no label, count or block-ID columns. Keep metadata in a
 * versioned envelope, while snapshots.title remains the actual document title.
 * Also read bare document JSON written by older vaults. */
function readSnapshot(manager: VaultManager, snapshotId: string) {
  const row = manager.db.get<StoredSnapshot>(`SELECT id, doc_id AS docId, title, reason, created_at AS createdAt,
    plain_text AS plainText, content_json AS json FROM snapshots WHERE id=? AND deleted_at IS NULL`, snapshotId)
  if (!row) return null
  const { json, ...snapshot } = row
  let parsed: unknown
  try { parsed = JSON.parse(json) } catch { throw new Error('此快照数据已损坏，请选择其他版本') }
  const meta = isRecord(parsed) && parsed.version === 1 ? parsed : undefined
  const label = typeof meta?.label === 'string' ? meta.label : ''
  const detail: SnapshotDetail = {
    ...snapshot,
    ...(label && { title: label, documentTitle: row.title }),
    wordCount: typeof meta?.wordCount === 'number' ? meta.wordCount : wordCount(row.plainText),
    content: meta ? meta.content : parsed
  }
  return { detail, lineIds: meta?.lineIds }
}

export function listSnapshots(manager: VaultManager, docId: string): SnapshotSummary[] {
  // One damaged snapshot must not hide the rest of the timeline. Only fetch
  // a body for older records that did not store their count in the envelope.
  const rows = manager.db.all<Omit<SnapshotSummary, 'wordCount'> & { metadata: string | null }>(`
    SELECT id, doc_id AS docId, title, reason, created_at AS createdAt,
      CASE WHEN json_valid(content_json) THEN json_extract(content_json,'$.label','$.wordCount') END AS metadata
    FROM snapshots WHERE doc_id=? AND deleted_at IS NULL ${newest}`, docId)
  return rows.map(({ metadata, ...row }) => {
    const [label, count]: unknown[] = metadata ? JSON.parse(metadata) : []
    const title = typeof label === 'string' && label ? label : row.title
    if (typeof count === 'number') return { ...row, title, wordCount: count }
    const legacy = manager.db.get<{ text: string }>('SELECT plain_text AS text FROM snapshots WHERE id=?', row.id)
    return { ...row, title, wordCount: wordCount(legacy?.text ?? '') }
  })
}

export function getSnapshot(manager: VaultManager, snapshotId: string): SnapshotDetail | null {
  return readSnapshot(manager, snapshotId)?.detail ?? null
}

export function captureSnapshot(manager: VaultManager, input: CaptureInput): SnapshotSummary | null {
  const { docId, reason = 'manual' } = input
  const { db } = manager
  return db.transaction(() => {
    const now = Date.now()
    if (reason === 'auto') {
      const recent = db.get(`SELECT 1 FROM snapshots WHERE doc_id=? AND reason='auto'
        AND deleted_at IS NULL AND created_at>? LIMIT 1`, docId, now - throttleMs)
      if (recent) return null
      const duplicate = db.get(`SELECT 1 FROM documents d JOIN (
        SELECT title,plain_text FROM snapshots WHERE doc_id=? AND deleted_at IS NULL ${newest} LIMIT 1
      ) s ON s.title=d.title AND s.plain_text=d.plain_text WHERE d.id=? AND d.deleted_at IS NULL`, docId, docId)
      if (duplicate) return null
    }
    const doc = manager.documents.get(docId)
    if (!doc || doc.deletedAt !== null) throw new Error('文档不存在或已移入回收站')
    const id = uuidv7()
    const label = reason === 'manual' ? input.label?.trim() || undefined : undefined
    const legacy = doc.content.content?.some(node => typeof node.text === 'string')
    // TipTap already stores stable IDs. Legacy line nodes do not.
    const lineIds = legacy ? doc.blocks.map(block => block.id) : undefined
    if (reason === 'pre_restore') {
      // Refuse to overwrite the live document if its backup could not be restored.
      if (legacy) validateLines(doc.plainText, doc.content, lineIds)
      else if (!richBlockDocSchema.safeParse(doc.content).success) throw new Error('当前版本内容异常，无法安全备份')
    }
    const json = JSON.stringify({ version: 1, label, wordCount: doc.wordCount, content: doc.content, lineIds })
    db.run(`INSERT INTO snapshots(id, doc_id, title, content_json, plain_text, reason, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)`, id, docId, doc.title, json, doc.plainText, reason, now, now)
    if (reason === 'auto') {
      // Keep tombstones for sync, but release expired bodies and original titles.
      db.run(`UPDATE snapshots SET deleted_at=?, updated_at=?, revision=revision+1, title='', plain_text='', content_json='{}'
        WHERE id IN (SELECT id FROM snapshots WHERE doc_id=? AND reason='auto' AND deleted_at IS NULL
          ${newest} LIMIT -1 OFFSET ?)`, now, now, docId, autoLimit)
    }
    return { id, docId, title: label ?? doc.title, reason, wordCount: doc.wordCount, createdAt: now }
  })
}

// M0 content is one Markdown block per line. A text-only update would reuse the
// wrong identities after a deletion or a switch between Markdown and TipTap.
function validateLines(plainText: string, content: unknown, ids: unknown) {
  const lines = plainText.split('\n')
  const nodes = lines.map(parseLine)
  const blocks = isRecord(content) && Array.isArray(content.content) ? content.content : []
  if (!isRecord(content) || content.type !== 'doc' || blocks.length !== nodes.length ||
    !nodes.every((node, index) => {
      const saved: unknown = blocks[index]
      return isRecord(saved) && saved.type === node.type && saved.level === node.level && saved.text === node.text
    })) throw new Error('快照正文与内容块不一致')
  const lineIds = ids === undefined ? lines.map(() => uuidv7()) : legacyIds.parse(ids)
  if (lineIds.length !== lines.length || new Set(lineIds).size !== lines.length) throw new Error('快照内容块无效')
  return { lines, nodes, lineIds }
}

function restoreLines(manager: VaultManager, snapshot: SnapshotDetail, ids: unknown) {
  const { db } = manager
  const { docId, plainText, content } = snapshot
  const { lines, nodes, lineIds } = validateLines(plainText, content, ids)
  const now = Date.now()
  const ranks = generateNKeysBetween(null, null, lines.length)
  db.run(`UPDATE blocks SET deleted_at=?, updated_at=?, revision=revision+1 WHERE doc_id=? AND deleted_at IS NULL
    AND id NOT IN (SELECT value FROM json_each(?))`, now, now, docId, JSON.stringify(lineIds))
  const put = db.prepare(`INSERT INTO blocks (id,doc_id,type,rank,content_json,plain_text,created_at,updated_at)
    VALUES (?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET type=excluded.type,rank=excluded.rank,
    content_json=excluded.content_json,plain_text=excluded.plain_text,updated_at=excluded.updated_at,
    revision=blocks.revision+1,deleted_at=NULL WHERE blocks.doc_id=excluded.doc_id AND blocks.parent_block_id IS NULL`)
  nodes.forEach((node, i) => {
    if (!put.run(lineIds[i]!, docId, node.type, ranks[i]!, JSON.stringify(node), lines[i]!, now, now).changes) {
      throw new Error('快照引用了其他文档的内容块')
    }
  })
  db.run('UPDATE documents SET plain_text=?, word_count=?, content_json=? WHERE id=?',
    plainText, wordCount(plainText), JSON.stringify(content), docId)
  // DocumentRepo owns revision, timestamps and both full-text indexes.
  manager.documents.update(docId, { title: snapshot.documentTitle ?? snapshot.title })
}

export function restoreSnapshot(manager: VaultManager, snapshotId: string): DocumentDetail {
  const { db } = manager
  return db.transaction(() => {
    const stored = readSnapshot(manager, snapshotId)
    if (!stored) throw new Error('找不到该历史版本')
    const { detail, lineIds } = stored
    const { docId, plainText } = detail
    if (!captureSnapshot(manager, { docId, reason: 'pre_restore' })) throw new Error('无法创建恢复前备份')
    const rich = richBlockDocSchema.safeParse(detail.content)
    if (rich.success) {
      db.run('UPDATE documents SET title=? WHERE id=?', detail.documentTitle ?? detail.title, docId)
      saveRichContent(manager, { docId, content: rich.data, plainText })
    } else restoreLines(manager, detail, lineIds)

    // Revived blocks and title changes can also re-activate other pages' references.
    const pages = db.all<{ id: string; title: string }>('SELECT id,title FROM documents WHERE deleted_at IS NULL ORDER BY id')
    const lookup = pageLookup(pages)
    syncDocumentLinks(db, docId, lookup)
    const sources = db.all<{ id: string }>(`SELECT id FROM documents WHERE deleted_at IS NULL AND id<>? AND
      (instr(plain_text,'[[') OR instr(plain_text,'((') OR instr(content_json,'"targetBlockId"')
      OR instr(content_json,'"targetTitle"') OR id IN (SELECT source_doc_id FROM links WHERE target_doc_id=?))`, docId, docId)
    for (const source of sources) syncDocumentLinks(db, source.id, lookup)
    return manager.documents.get(docId)!
  })
}

export class SnapshotService {
  constructor(private readonly manager: VaultManager) {}
  list(docId: string) { return listSnapshots(this.manager, docId) }
  get(snapshotId: string) { return getSnapshot(this.manager, snapshotId) }
  create(input: CaptureInput) { return captureSnapshot(this.manager, input) }
  restore(snapshotId: string) { return restoreSnapshot(this.manager, snapshotId) }
}
