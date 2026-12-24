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
}
