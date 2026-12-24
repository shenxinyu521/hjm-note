import {
  titleKey, type BacklinkItem, type BacklinkResult, type BlockSearchHit, type LinkKind,
  type LinkMentionInput, type TransclusionInput, type TransclusionPayload, type UnlinkedMention
} from '../../../shared/contracts/knowledge'
import { uuidv7 } from '../../../shared/ids'
import type { Connection } from '../../db/connection'
import type { VaultManager } from '../../vault/vaultManager'
import { backlinkContext, decode, firstMention, mentionPattern, outgoing, readSource, writeRichMention } from './source'

// All three readers must agree after trash, restore, or deletion of an individual block.
export const liveLinks = `FROM links l
  JOIN documents s ON s.id=l.source_doc_id AND s.deleted_at IS NULL
  JOIN documents t ON t.id=l.target_doc_id AND t.deleted_at IS NULL
  LEFT JOIN blocks sb ON sb.id=l.source_block_id AND sb.doc_id=s.id AND sb.deleted_at IS NULL
  LEFT JOIN blocks tb ON tb.id=l.target_block_id AND tb.doc_id=t.id AND tb.deleted_at IS NULL
  WHERE l.deleted_at IS NULL AND (l.source_block_id IS NULL OR sb.id IS NOT NULL)
    AND (l.target_block_id IS NULL OR tb.id IS NOT NULL)`

interface Edge {
  sourceId: string | null
  targetId: string
  blockId: string | null
  kind: LinkKind
}

function edgeKey(edge: Edge) {
  return [edge.sourceId, edge.targetId, edge.blockId, edge.kind].join('/')
}

interface Page { id: string; title: string }

export function pageLookup(pages: Page[]) {
  const ids = new Set(pages.map(page => page.id))
  const titles = new Map<string, string>()
  for (const page of pages) {
    const key = titleKey(page.title)
    if (key && !titles.has(key)) titles.set(key, page.id)
  }
  return (title: string, stableId?: string) => {
    if (stableId) return ids.has(stableId) ? stableId : undefined
    return ids.has(title) ? title : titles.get(titleKey(title))
  }
}

function pagesIn(db: Connection) {
  return pageLookup(db.all<Page>('SELECT id, title FROM documents WHERE deleted_at IS NULL ORDER BY id'))
}

/** Reconcile by source block + destination + kind. Retained links keep their UUID and revision. */
export function syncDocumentLinks(db: Connection, docId: string, lookup?: ReturnType<typeof pageLookup>,
  references?: Set<string>) {
  return db.transaction(() => {
    const source = readSource(db, docId)
    const desired = new Map<string, Edge>()
    const blockOwner = db.prepare(`SELECT b.doc_id AS id FROM blocks b JOIN documents d ON d.id=b.doc_id
      WHERE b.id=? AND b.deleted_at IS NULL AND d.deleted_at IS NULL`)
    if (source) {
      for (const occurrence of outgoing(source)) {
        const { link, sourceId } = occurrence
        const blockId = link.targetBlockId ?? null
        references?.add(blockId ?? occurrence.targetId ?? titleKey(link.targetTitle ?? ''))
        const targetId = blockId ? (blockOwner.get(blockId) as { id: string } | undefined)?.id
          : (lookup ??= pagesIn(db))(link.targetTitle ?? '', occurrence.targetId)
        if (!targetId || (targetId === docId && (!blockId || blockId === sourceId))) continue
        const edge = { sourceId, targetId, blockId, kind: link.kind }
        desired.set(edgeKey(edge), edge)
      }
    }
    const syncedCount = desired.size
    const now = Date.now()
    const remove = db.prepare('UPDATE links SET deleted_at=?, updated_at=?, revision=revision+1 WHERE id=?')
    const existing = db.all<Edge & { id: string }>(`SELECT id, source_block_id AS sourceId, target_doc_id AS targetId,
      target_block_id AS blockId, kind FROM links WHERE source_doc_id=? AND deleted_at IS NULL`, docId)
    for (const row of existing) {
      if (!desired.delete(edgeKey(row))) remove.run(now, now, row.id)
    }
    const insert = db.prepare(`INSERT INTO links(id, source_doc_id, source_block_id, target_doc_id,
      target_block_id, kind, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
    for (const edge of desired.values()) {
      insert.run(uuidv7(), docId, edge.sourceId, edge.targetId, edge.blockId, edge.kind, now, now)
    }
    return { syncedCount }
  })
}

function unlinkedMentions(db: Connection, docId: string, title: string) {
  const pattern = mentionPattern(title)
  if (!pattern) return []
  const mentions: UnlinkedMention[] = []
  const candidates = db.all<Pick<UnlinkedMention, 'sourceDocId' | 'sourceTitle' | 'sourceIcon'>>(`
    SELECT id AS sourceDocId, title AS sourceTitle, icon AS sourceIcon FROM documents
    WHERE id<>? AND deleted_at IS NULL AND instr(lower(plain_text),lower(?))>0
    ORDER BY updated_at DESC, id`, docId, title)
  for (const page of candidates) {
    const source = readSource(db, page.sourceDocId)
    const match = source && firstMention(source, pattern)
    if (match) {
      const { blockId, matchText, snippet, matchStart } = match
      mentions.push({ ...page, blockId, matchText, snippet, ...(matchStart === undefined ? {} : { matchStart }) })
    }
  }
  return mentions
}

export function getBacklinks(db: Connection, docId: string): BacklinkResult {
  const title = db.get<{ title: string }>('SELECT title FROM documents WHERE id=? AND deleted_at IS NULL', docId)?.title.trim()
  const result: BacklinkResult = { backlinks: [], unlinkedMentions: [], blockBacklinkCounts: {} }
  if (title === undefined) return result
  type Row = Omit<BacklinkItem, 'snippet'> & { text: string; json: string; blockId: string | null }
  const rows = db.all<Row>(`SELECT l.id AS linkId, l.kind, s.id AS sourceDocId, s.title AS sourceTitle,
    s.icon AS sourceIcon, sb.id AS sourceBlockId, tb.id AS blockId, s.updated_at AS updatedAt,
    coalesce(sb.plain_text, s.plain_text) AS text, coalesce(sb.content_json, s.content_json) AS json
    ${liveLinks} AND l.target_doc_id=? ORDER BY s.updated_at DESC, s.id, sb.rank, l.id`, docId)
  for (const { text, json, blockId, ...item } of rows) {
    if (blockId) result.blockBacklinkCounts[blockId] = (result.blockBacklinkCounts[blockId] ?? 0) + 1
    result.backlinks.push({ ...item, ...backlinkContext(text, json, item.kind, title, docId, blockId) })
  }
  result.unlinkedMentions = unlinkedMentions(db, docId, title)
  return result
}

export function linkMention(manager: Pick<VaultManager, 'db' | 'documents'>, input: LinkMentionInput) {
  const { db } = manager
  const { sourceDocId, targetDocId, targetTitle } = input
  return db.transaction(() => {
    const title = db.get<Page>('SELECT id, title FROM documents WHERE id=? AND deleted_at IS NULL', targetDocId)?.title.trim()
    if (!title || sourceDocId === targetDocId || titleKey(targetTitle) !== titleKey(title)) return { updated: false }
    const pattern = mentionPattern(title)
    const source = readSource(db, sourceDocId)
    const match = source && pattern && firstMention(source, pattern)
    if (!match || !source) return { updated: false }
    // Disambiguate duplicate titles with the stable ID + a human-readable alias.
    const lookup = pagesIn(db)
    const opener = lookup(title) === targetDocId ? '[[' : '[[' + targetDocId + '|'
    if (match.section.node) {
      if (!writeRichMention(db, source, match, title, opener)) return { updated: false }
    } else {
      if (source.text !== match.run.text) return { updated: false }
      const plainText = source.text.slice(0, match.start) + opener + title + ']]' +
        source.text.slice(match.start + match.matchText.length)
      manager.documents.update(sourceDocId, { plainText })
    }
    syncDocumentLinks(db, sourceDocId, lookup)
    return { updated: true }
  })
}

export function searchBlocks(db: Connection, query: string, limit = 20): BlockSearchHit[] {
  const term = query.trim()
  const count = Math.max(1, Math.min(100, Math.trunc(limit)))
  // For longer terms use the document trigram index to avoid a full blocks scan.
  // Always verify the actual block. Quotes, % and _ remain literal.
  const trigram = Array.from(term).length >= 3
  const filter = trigram ? 'AND b.doc_id IN (SELECT doc_id FROM documents_fts_trigram WHERE plain_text MATCH ?)' : ''
  const args = trigram ? ['"' + term.replaceAll('"', '""') + '"'] : []
  return db.all<BlockSearchHit>(`SELECT b.id AS blockId, d.id AS docId, d.title AS docTitle, d.icon AS docIcon,
      b.type AS blockType, b.plain_text AS plainText
    FROM blocks b JOIN documents d ON d.id=b.doc_id
    WHERE b.deleted_at IS NULL AND d.deleted_at IS NULL AND trim(b.plain_text)<>'' ${filter}
      AND instr(lower(b.plain_text), lower(?))>0
    ORDER BY (lower(b.plain_text)=lower(?)) DESC, (instr(lower(b.plain_text),lower(?))=1) DESC,
      b.updated_at DESC, d.id, b.rank LIMIT ?`, ...args, term, term, term, count)
}

export function resolveTransclusion(db: Connection, input: TransclusionInput): TransclusionPayload {
  const { docId, blockId } = input
  type Row = Pick<TransclusionPayload, 'docId' | 'docTitle' | 'docIcon' | 'plainText' | 'blockType'> & { json: string }
  const row = blockId ? db.get<Row>(`SELECT d.id AS docId, d.title AS docTitle, d.icon AS docIcon,
      b.type AS blockType, b.content_json AS json, b.plain_text AS plainText FROM blocks b
      JOIN documents d ON d.id=b.doc_id WHERE b.id=? AND b.deleted_at IS NULL AND d.deleted_at IS NULL
      AND (? IS NULL OR d.id=?)`, blockId, docId ?? null, docId ?? null)
    : db.get<Row>(`SELECT id AS docId, title AS docTitle, icon AS docIcon,
      content_json AS json, substr(plain_text,1,512) AS plainText FROM documents
      WHERE id=? AND deleted_at IS NULL`, docId ?? null)
  if (!row) return { found: false, ...input, docId: docId ?? '', docTitle: '', docIcon: null, plainText: '', backlinkCount: 0 }
  const { json, ...data } = row
  const { count } = db.get<{ count: number }>(`SELECT count(*) AS count ${liveLinks}
    AND l.target_doc_id=? AND (? IS NULL OR l.target_block_id=?)`, data.docId, blockId ?? null, blockId ?? null)!
  return { found: true, ...data, ...(blockId ? { blockId } : {}), contentJson: decode(json), backlinkCount: count }
}

export const LinkRepo = { syncDocumentLinks, getBacklinks, linkMention, searchBlocks, resolveTransclusion }
