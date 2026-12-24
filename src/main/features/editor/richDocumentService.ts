import { generateNKeysBetween } from 'fractional-indexing'
import { extractNodeText, saveRichDocumentInputSchema, type SaveRichDocumentInput } from '../../../shared/contracts/editor'
import { wordCount } from '../../../shared/text'
import type { DocumentDetail } from '../../../shared/types'
import type { Connection } from '../../db/connection'
import type { VaultManager } from '../../vault/vaultManager'

type Stored = { id: string; rank: string; json: string; deleted: number | null }

// Preserve a longest increasing subsequence of existing ranks. A single drag
// across a long document must not rewrite the blocks it passes over.
function reconcileRanks(stored: (Stored | undefined)[]): string[] {
  const previous = stored.map(row => row?.deleted === null ? row.rank : undefined)
  const tails: number[] = []
  const links: number[] = []
  previous.forEach((rank, index) => {
    if (!rank) return
    let low = 0
    let high = tails.length
    while (low < high) {
      const mid = (low + high) >>> 1
      if (previous[tails[mid]!]! < rank) low = mid + 1
      else high = mid
    }
    links[index] = tails[low - 1] ?? -1
    tails[low] = index
  })
  const ranks: string[] = []
  for (let j = tails.at(-1) ?? -1; j >= 0; j = links[j]!) ranks[j] = previous[j]!
  // After an undo a deleted block's rank may have been reused. Only restore
  // it inside a free interval, never at the expense of a live neighbour.
  let left: string | undefined
  for (let i = 0; i < stored.length;) {
    let end = i
    while (end < stored.length && !ranks[end]) end++
    const right = ranks[end]
    for (; i < end; i++) {
      const row = stored[i]
      if (row && row.deleted !== null && (!left || left < row.rank) && (!right || row.rank < right)) {
        ranks[i] = left = row.rank
      }
    }
    left = right
    i++
  }
  let start = 0
  for (let i = 0; i <= previous.length; i++) {
    if (i < previous.length && !ranks[i]) continue
    if (start < i) {
      const keys = generateNKeysBetween(ranks[start - 1] ?? null, ranks[i] ?? null, i - start)
      keys.forEach((key, offset) => { ranks[start + offset] = key })
    }
    start = i + 1
  }
  return ranks
}

function syncBlocks(db: Connection, { docId, content }: SaveRichDocumentInput, now: number) {
  const nodes = content.content ?? []
  const ids = nodes.map(node => node.attrs!.blockId as string) // validated before the transaction
  const previous = db.all<Stored>(`SELECT id, rank, content_json AS json, deleted_at AS deleted
    FROM blocks WHERE doc_id=? AND parent_block_id IS NULL
    AND (deleted_at IS NULL OR id IN (SELECT value FROM json_each(?)))`, docId, JSON.stringify(ids))
  const rows = new Map(previous.map(row => [row.id, row]))
  const ranks = reconcileRanks(ids.map(id => rows.get(id)))
  const retained = new Set(ids)
  const remove = db.prepare('UPDATE blocks SET deleted_at=?, updated_at=?, revision=revision+1 WHERE id=?')
  for (const row of previous) {
    if (row.deleted === null && !retained.has(row.id)) remove.run(now, now, row.id)
  }
  const insert = db.prepare(`INSERT INTO blocks
    (id, doc_id, type, rank, content_json, plain_text, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
  const update = db.prepare(`UPDATE blocks SET type=?, rank=?, content_json=?, plain_text=?,
    updated_at=?, deleted_at=NULL, revision=revision+1 WHERE id=?`)
  nodes.forEach((node, index) => {
    const id = ids[index]!
    const old = rows.get(id)
    const rank = ranks[index]!
    const json = JSON.stringify(node)
    if (!old) {
      // The primary key rejects IDs owned by another document, including tombstones.
      insert.run(id, docId, node.type, rank, json, extractNodeText(node), now, now)
    } else if (old.deleted !== null || old.rank !== rank || old.json !== json) {
      update.run(node.type, rank, json, extractNodeText(node), now, id)
    }
  })
}

export function saveRichContent(manager: VaultManager, input: SaveRichDocumentInput): DocumentDetail {
  const validated = saveRichDocumentInputSchema.parse(input)
  const { docId, content, plainText } = validated
  const { db } = manager
  return db.transaction(() => {
    const now = Date.now()
    const result = db.run(`UPDATE documents SET content_json=?, plain_text=?, word_count=?,
      revision=revision+1, updated_at=? WHERE id=? AND deleted_at IS NULL`,
      JSON.stringify(content), plainText, wordCount(plainText), now, docId)
    if (!result.changes) throw new Error('文档不存在或已移入回收站')
    syncBlocks(db, validated, now)
    for (const table of ['documents_fts_trigram', 'documents_fts_unicode']) {
      db.run(`INSERT OR REPLACE INTO ${table}(rowid, doc_id, title, plain_text)
        SELECT search_rowid, id, title, plain_text FROM documents WHERE id=?`, docId)
    }
    return manager.documents.get(docId)!
  })
}

export class RichDocumentService {
  constructor(private readonly manager: VaultManager) {}

  saveRichContent(input: SaveRichDocumentInput) {
    return saveRichContent(this.manager, input)
  }
}
