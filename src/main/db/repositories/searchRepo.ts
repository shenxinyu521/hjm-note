import {
  unifiedSearchOptionsSchema, type UnifiedSearchHit, type UnifiedSearchOptions
} from '../../../shared/contracts/search'
import type { SearchHit, SearchOptions, SearchSegment } from '../../../shared/types'
import type { Connection } from '../connection'

type MatchRow = Pick<SearchHit, 'id' | 'title' | 'icon' | 'updatedAt'> & { body: string }

function quote(term: string) { return '"' + term.replaceAll('"', '""') + '"' }
function like(term: string) { return '%' + term.replace(/[!%_]/g, '!$&') + '%' }

function highlight(text: string, pattern: RegExp): SearchSegment[] {
  let offset = 0
  const parts: SearchSegment[] = []
  for (const match of text.matchAll(pattern)) {
    if (offset < match.index) parts.push({ text: text.slice(offset, match.index), match: false })
    parts.push({ text: match[0], match: true })
    offset = match.index + match[0].length
  }
  if (offset < text.length) parts.push({ text: text.slice(offset), match: false })
  return parts
}

function clip(source: string, pattern: RegExp): string {
  const text = source.replace(/\s+/gu, ' ').trim()
  const match = text.matchAll(pattern).next().value
  const index = match?.index ?? 0
  let start = Math.max(0, index - 30)
  let end = Math.min(text.length, Math.max(start + 92, index + (match?.[0].length ?? 0)))
  // RegExp indices are UTF-16 offsets. Never split an emoji or supplementary ideograph.
  if (/[\uDC00-\uDFFF]/.test(text.charAt(start))) start--
  if (/[\uDC00-\uDFFF]/.test(text.charAt(end))) end++
  return (start ? '…' : '') + text.slice(start, end) + (end < text.length ? '…' : '')
}

function excerpt(body: string, pattern: RegExp): string {
  // Stop at the first matching paragraph. A title-only hit needs just the beginning of the page.
  let preview = ''
  for (const raw of body.split('\n')) {
    const line = raw.replace(/^(?:#{1,6}|-)\s+/, '')
      .replace(/\[([^\]]+)\]\(action:[a-z]+\)/g, '$1')
      .replace(/\[\[([^\]]+)\]\]/g, '$1')
      .replace(/\*\*(.+?)\*\*/g, '$1')
      .replace(/\x60(.+?)\x60/g, '$1')
      .trim()
    if (!line) continue
    if (line.search(pattern) !== -1) return clip(line, pattern)
    if (preview.length <= 92) preview += (preview ? ' · ' : '') + line
  }
  return clip(body.search(pattern) !== -1 ? body : preview, pattern)
}

function hit({ body, ...row }: MatchRow, pattern: RegExp): SearchHit {
  const snippet = excerpt(body, pattern)
  return { ...row, snippet, titleSegments: highlight(row.title, pattern), snippetSegments: highlight(snippet, pattern) }
}

type Candidate = Pick<UnifiedSearchHit, 'id' | 'entityType' | 'title' | 'icon' | 'updatedAt'> & {
  parentId: string | null
  detail: string | null
  childMatch: number
  rowDocId: string | null
  literalBody: number
}

// A single bound pattern covers every LIKE, including text extracted from JSON.
const contains = "LIKE (SELECT pattern FROM needle) ESCAPE '!'"
const subtree = `subtree(id) AS (
  SELECT id FROM documents WHERE id=? AND kind='folder' AND deleted_at IS NULL
  UNION
  SELECT d.id FROM documents d JOIN subtree s ON d.parent_id=s.id
  WHERE d.deleted_at IS NULL AND d.kind IN ('page','daily','folder')
)`

function documentMatches(q: string, terms: string[], titleOnly: boolean, args: string[]) {
  const matches: string[] = []
  function indexed(table: 'documents_fts_trigram' | 'documents_fts_unicode', phrase: string) {
    // A column MATCH keeps all terms in the title, even for unicode61 prefix queries.
    matches.push(`SELECT doc_id, rank AS score FROM ${table}
      WHERE ${titleOnly ? 'title' : table} MATCH ? AND rank MATCH 'bm25(0, 6, 1)'`)
    args.push(phrase)
  }
  if (Array.from(q).length >= 3) indexed('documents_fts_trigram', quote(q))
  else matches.push(`SELECT id AS doc_id, 0 AS score FROM documents WHERE deleted_at IS NULL
    AND (title ${contains}${titleOnly ? '' : ' OR plain_text ' + contains})`)
  // unicode61 drops punctuation. Keep "C++", "100%" and "x_" literal.
  if (terms.every(term => /^[\p{L}\p{N}][\p{L}\p{N}\p{M}]*$/u.test(term))) {
    indexed('documents_fts_unicode', terms.map(term => quote(term) + '*').join(' AND '))
  }
  return `SELECT doc_id, min(score) AS score FROM (${matches.join(' UNION ALL ')}) GROUP BY doc_id`
}

// Search cell values, never JSON keys, formatting or arbitrary canvas metadata.
const matchingRows = `SELECT r.database_id AS owner, r.rank AS position, r.id,
  CASE WHEN d.title ${contains} THEN d.title
       WHEN r.values_json <> '{}' AND json_valid(r.values_json) THEN
         (SELECT atom FROM json_tree(r.values_json) WHERE type='text' AND atom ${contains} LIMIT 1)
  END AS sample,
  CASE WHEN d.plain_text ${contains} THEN r.doc_id END AS rowDocId
  FROM database_rows r CROSS JOIN documents d ON d.id=r.doc_id
  WHERE r.deleted_at IS NULL AND d.deleted_at IS NULL`

const matchingNodes = `SELECT canvas_id AS owner, z_index AS position, id, NULL AS rowDocId,
  CASE WHEN json_valid(data_json) THEN json_extract(data_json, '$.text') END AS sample
  FROM canvas_nodes WHERE deleted_at IS NULL`

function collectionCandidates(type: 'database' | 'canvas', titleOnly: boolean, scoped: boolean) {
  const database = type === 'database'
  const table = database ? 'databases' : 'canvases'
  const parent = database ? 'c.doc_id' : 'c.parent_id'
  const select = `SELECT c.id, '${type}' AS entityType, c.title, c.icon, c.updated_at AS updatedAt,
    ${parent} AS parentId, 0 AS score,`
  const live = `c.deleted_at IS NULL${scoped ? ' AND ' + parent + ' IN subtree' : ''}`
  if (titleOnly) return `${select} NULL AS detail, 0 AS childMatch, NULL AS rowDocId FROM ${table} c
    WHERE ${live} AND c.title ${contains}`

  const inScope = scoped ? ` AND ${database ? 'r.database_id' : 'canvas_id'} IN
    (SELECT c.id FROM ${table} c WHERE ${live})` : ''
  // Rank siblings before joining their owner. Hundreds of matching rows still count as one hit.
  return `${select} ${database ? 'coalesce(child.sample, c.description)' : 'child.sample'} AS detail,
      child.owner IS NOT NULL AS childMatch, CASE WHEN child.sample IS NULL THEN child.rowDocId END AS rowDocId
    FROM ${table} c LEFT JOIN (
      SELECT owner, sample, rowDocId, row_number() OVER (PARTITION BY owner ORDER BY position, id) AS n
      FROM (${database ? matchingRows : matchingNodes}${inScope})
      WHERE ${database ? 'sample IS NOT NULL OR rowDocId IS NOT NULL' : "typeof(sample)='text' AND sample " + contains}
    ) child ON child.owner=c.id AND child.n=1
    WHERE ${live} AND (c.title ${contains} OR child.owner IS NOT NULL
      ${database ? 'OR c.description ' + contains : ''})`
}

interface TextBlock { id: string; text: string }

function termPattern(terms: string[]) {
  return new RegExp(terms.map(term => term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|'), 'giu')
}

// unicode61 can match a prefix without its accents. Highlight the original spelling,
// keeping the offsets in the original string (normalization can change its length).
function prefixPattern(text: string, terms: string[], literal: RegExp) {
  if (text.search(literal) >= 0) return literal
  const fold = (word: string) => word.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()
  const prefixes = terms.map(fold).filter(Boolean)
  for (const [word] of text.matchAll(/[\p{L}\p{N}\p{M}]+/gu)) {
    const folded = fold(word)
    const prefix = prefixes.find(value => folded.startsWith(value))
    if (!prefix) continue
    let length = 0
    let end = 0
    for (const letter of word) {
      const size = fold(letter).length
      if (size && length >= prefix.length) break
      length += size
      end += letter.length
    }
    return termPattern([word.slice(0, end)])
  }
  return literal
}

function matchingBlock(db: Connection, row: Candidate, q: string, terms: string[], literal: RegExp,
  titleMatch: boolean) {
  const id = row.rowDocId ?? row.id
  if (row.literalBody || row.rowDocId) {
    const block = db.get<TextBlock>(`SELECT id, plain_text AS text FROM blocks WHERE doc_id=?
      AND deleted_at IS NULL AND plain_text LIKE ? ESCAPE '!' ORDER BY rank LIMIT 1`, id, like(q))
    if (block) return { ...block, pattern: literal }
    // The document projection joins top-level blocks with newlines.
    if (!/[\r\n]/.test(q)) return
  }
  if (terms.length === 1 && titleMatch) return
  // Prefix AND terms may span several paragraphs. Only this fallback needs multiple blocks.
  const blocks = db.all<TextBlock>(`SELECT id, plain_text AS text FROM blocks
    WHERE doc_id=? AND deleted_at IS NULL ORDER BY rank`, id)
  for (const block of blocks) {
    const pattern = prefixPattern(block.text, terms, literal)
    if (block.text.search(pattern) >= 0) return { ...block, pattern }
  }
}

interface Parent { parentId: string | null; title: string; kind: string }

function breadcrumbs(db: Connection) {
  // Shared paths need only one indexed lookup per ancestor, bounded to the final page of results.
  const cache = new Map<string, Parent | undefined>()
  return (id: string | null) => {
    const path: string[] = []
    while (id && path.length < 3) {
      if (!cache.has(id)) cache.set(id, db.get<Parent>(`SELECT parent_id AS parentId, title, kind
        FROM documents WHERE id=? AND deleted_at IS NULL AND kind IN ('page','daily','folder')`, id))
      const parent = cache.get(id)
      if (!parent) break
      path.unshift(parent.title.trim() || (parent.kind === 'folder' ? '未命名文件夹' : '未命名文档'))
      id = parent.parentId
    }
    return path
  }
}

export class SearchRepo {
  constructor(private readonly db: Connection) {}

  query(input: string, options: SearchOptions = {}): SearchHit[] {
    const q = input.trim()
    if (!q) return []
    const terms = q.split(/\s+/u)
    // Both MATCH operands are literal phrases. Even quotes, operators and wildcards are user text.
    const queries: string[] = []
    const args: string[] = []
    if (Array.from(q).length >= 3) {
      queries.push(`SELECT doc_id, rank AS score FROM documents_fts_trigram
        WHERE documents_fts_trigram MATCH ? AND rank MATCH 'bm25(0, 6, 1)'`)
      args.push(quote(q))
    } else {
      // Trigrams cannot represent 1–2 characters. Escape LIKE metacharacters explicitly.
      queries.push(`SELECT id AS doc_id, 0 AS score FROM documents WHERE deleted_at IS NULL
        AND (title LIKE ? ESCAPE '!' OR plain_text LIKE ? ESCAPE '!')`)
      args.push(like(q), like(q))
    }
    if (terms.every(term => /[\p{L}\p{N}]/u.test(term))) {
      queries.push(`SELECT doc_id, rank AS score FROM documents_fts_unicode
        WHERE documents_fts_unicode MATCH ? AND rank MATCH 'bm25(0, 6, 1)'`)
      args.push(terms.map(term => quote(term) + '*').join(' AND '))
    }
    const rows = this.db.all<MatchRow>(`
      WITH matches AS (${queries.join(' UNION ALL ')}),
           best AS (SELECT doc_id, min(score) AS score FROM matches GROUP BY doc_id)
      SELECT d.id, d.title, d.icon, d.plain_text AS body, d.updated_at AS updatedAt
      FROM best JOIN documents d ON d.id=best.doc_id
      WHERE d.deleted_at IS NULL AND (? IS NULL OR d.id IN (SELECT doc_id FROM document_tags WHERE tag_id=?))
      ORDER BY (d.title = ? COLLATE NOCASE) DESC, (d.title LIKE ? ESCAPE '!') DESC,
               best.score, d.updated_at DESC, d.id DESC LIMIT ?`,
      ...args, options.tagId ?? null, options.tagId ?? null, q, like(q), options.limit ?? 40)
    // Return structured runs. Snippets never become trusted markup in the renderer.
    const pattern = new RegExp(terms.map(term => term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|'), 'giu')
    return rows.map(row => hit(row, pattern))
  }

  queryUnified(input: string, options: UnifiedSearchOptions = {}): UnifiedSearchHit[] {
    const q = input.trim()
    if (!q) return []
    const { entityType, titleOnly, folderId, tagId, limit } = unifiedSearchOptionsSchema.parse(options)
    const terms = q.split(/\s+/u)
    const args = folderId ? [folderId, like(q)] : [like(q)]
    const sources: string[] = []
    if (entityType !== 'database' && entityType !== 'canvas') {
      const matches = documentMatches(q, terms, titleOnly, args)
      const filters = ['d.deleted_at IS NULL', "d.kind IN ('page','daily','folder')"]
      if (entityType !== 'all') {
        filters.push('d.kind=?')
        args.push(entityType)
      }
      if (folderId) filters.push('d.id IN subtree')
      if (tagId) {
        filters.push(`d.id IN (SELECT dt.doc_id FROM document_tags dt JOIN tags t ON t.id=dt.tag_id
          WHERE t.id=? AND t.deleted_at IS NULL)`)
        args.push(tagId)
      }
      sources.push(`SELECT d.id, d.kind AS entityType, d.title, d.icon, d.updated_at AS updatedAt,
          d.parent_id AS parentId, m.score, NULL AS detail, 0 AS childMatch, NULL AS rowDocId
        FROM (${matches}) m CROSS JOIN documents d ON d.id=m.doc_id WHERE ${filters.join(' AND ')}`)
    }
    if (!tagId) {
      for (const type of ['database', 'canvas'] as const) {
        if (entityType === 'all' || entityType === type) sources.push(collectionCandidates(type, titleOnly, !!folderId))
      }
    }
    if (!sources.length) return []

    // Apply one global limit before reading document bodies, paths or individual blocks.
    const rows = this.db.all<Candidate>(`
      WITH RECURSIVE ${folderId ? subtree + ',' : ''} needle(pattern) AS (VALUES (?)),
      candidates AS (${sources.join(' UNION ALL ')}),
      ranked AS (
        SELECT * FROM candidates
        ORDER BY (title = ? COLLATE NOCASE) DESC, (title ${contains}) DESC,
          score, updatedAt DESC, id DESC, entityType LIMIT ?
      )
      SELECT ranked.*, ${titleOnly ? '0' : `CASE WHEN entityType IN ('page','daily') THEN
        (SELECT plain_text ${contains} FROM documents WHERE id=ranked.id) ELSE 0 END`} AS literalBody
      FROM ranked`, ...args, q, limit)

    const literal = termPattern(terms)
    const pathFor = breadcrumbs(this.db)
    const hits: UnifiedSearchHit[] = []
    for (const row of rows) {
      const { id, entityType, title, icon, updatedAt, parentId, detail, rowDocId } = row
      const titlePattern = prefixPattern(title, terms, literal)
      let body = detail ?? ''
      let pattern = literal
      let matchedBlockId: string | null = null
      let childMatch = row.childMatch
      if (rowDocId || (!titleOnly && (entityType === 'page' || entityType === 'daily'))) {
        const titleMatch = title.search(titlePattern) >= 0
        const block = matchingBlock(this.db, row, q, terms, literal, titleMatch)
        // The index may lag a tombstone. Only live blocks may supply text or a jump target.
        if (!block) {
          if (!titleMatch && body.search(literal) < 0) continue
          childMatch = 0
        } else {
          if (!rowDocId) matchedBlockId = block.id
          body = block.text
          pattern = block.pattern
        }
      }
      const prefix = childMatch ? (entityType === 'database' ? '匹配记录：' : '白板节点：') : ''
      const sample = excerpt(body, pattern)
      const snippet = prefix + sample
      const snippetSegments = highlight(sample, pattern)
      if (prefix) snippetSegments.unshift({ text: prefix, match: false })
      hits.push({
        id, entityType, title, icon, updatedAt, matchedBlockId, breadcrumb: pathFor(parentId), snippet,
        titleSegments: highlight(title, titlePattern), snippetSegments
      })
    }
    return hits
  }
}
