import type { AiReviewPeriod, AiVaultScope, VaultCitation } from '../../../../shared/contracts/ai'
import { parseLinksFromText } from '../../../../shared/contracts/knowledge'
import { richDocToMarkdown } from '../../../../shared/contracts/portability'
import { displayTitle, localDateKey } from '../../../../shared/text'
import type { Connection } from '../../../db/connection'
import { liveLinks, pageLookup } from '../../knowledge/linkRepo'
import { decode } from '../../knowledge/source'

export interface VaultQuery {
  question: string
  scope?: AiVaultScope
  scopeId?: string
  limit?: number
}

export interface OrganizeContext {
  docId: string
  title: string
  body: string
  currentTags: string[]
  tags: { id: string; name: string }[]
  candidates: VaultCitation[]
}

interface Page {
  id: string
  title: string
  icon: string | null
  updatedAt: number
  fallback: string
}

interface Hit extends Page {
  relevance: number
  inbound: number
  tags: string | null
}

interface Passage {
  id: string | null
  text: string
  updatedAt: number
}

const englishStops = new Set(('a an and are as at about be been but by can could did do does for from ' +
  'had has have how i in into is it its last me my of on or our please should tell that the their this ' +
  'to up us was we were what when where which who why will with would you your notes').split(' '))
const chineseStops = new Set(('的 了 吗 呢 和 与 是 在 我 我们 我在 有 请 请问 告诉我 帮我 一下 之前 最近 上周 本周 今天 昨天 ' +
  '关于 有关 什么 哪些 为什么 怎么样 如何 怎样 是否 哪里 能不能 有没有').split(' '))
const segmenter = new Intl.Segmenter('zh-CN', { granularity: 'word' })
const fold = (value: string) => value.toLowerCase().normalize('NFD').replace(/\p{M}/gu, '')

/** Keep frequent phrases ahead of one-off windows in long notes. Never pass FTS syntax through. */
export function extractKeywords(input: string, limit = 32): string[] {
  const counts = new Map<string, number>()
  function add(term: string) {
    counts.set(term, (counts.get(term) ?? 0) + 1)
  }
  function windows(phrase: string) {
    const chars = Array.from(phrase)
    for (let width = 4; width >= 2; width--) {
      for (let i = 0; i <= chars.length - width; i++) add(chars.slice(i, i + width).join(''))
    }
  }
  const text = input.normalize('NFKC').toLowerCase()
  for (const [word] of text.matchAll(/\p{Script=Han}+|[[\p{L}\p{N}\p{M}]--\p{Script=Han}]+/gv)) {
    if (!/\p{Script=Han}/u.test(word)) {
      if (word.length >= 2 && word.length <= 64 && /[\p{L}\p{N}]/u.test(word) && !englishStops.has(word)) add(word)
      continue
    }
    // Remove complete words, not the 请 in 请求 or the 和 in 和谐. Keep
    // windows across adjacent content words (云 + 同步 + 架构).
    let phrase = ''
    for (const { segment } of segmenter.segment(word)) {
      if (chineseStops.has(segment)) {
        windows(phrase)
        phrase = ''
      } else phrase += segment
    }
    windows(phrase)
  }
  return [...counts.keys()].sort((a, b) => counts.get(b)! - counts.get(a)!).slice(0, limit)
}

const live = "d.deleted_at IS NULL AND d.kind NOT IN ('template','folder')"
const tagNames = `(SELECT group_concat(t.name, char(10)) FROM document_tags dt JOIN tags t ON dt.tag_id=t.id
  WHERE dt.doc_id=d.id AND t.deleted_at IS NULL)`
const fields = `d.id, d.title, d.icon, d.updated_at AS updatedAt,
  CASE WHEN NOT EXISTS (SELECT 1 FROM blocks WHERE doc_id=d.id) THEN d.plain_text ELSE '' END AS fallback`
const subtree = `subtree(id) AS (
  SELECT id FROM documents WHERE id=? AND deleted_at IS NULL AND kind='folder'
  UNION
  SELECT child.id FROM documents child JOIN subtree parent ON child.parent_id=parent.id
  WHERE child.deleted_at IS NULL AND child.kind<>'template'
)`

function recall(db: Connection, terms: string[], folder: string | undefined, excluded: string[]) {
  const args: string[] = folder ? [folder] : []
  const sources: string[] = []
  const long = terms.filter(term => Array.from(term).length >= 3)
  function indexed(table: 'documents_fts_trigram' | 'documents_fts_unicode', words: string[]) {
    if (!words.length) return
    sources.push(`SELECT doc_id, -rank AS relevance FROM ${table}
      WHERE ${table} MATCH ? AND rank MATCH 'bm25(0, 5, 1)'`)
    const suffix = table === 'documents_fts_unicode' ? '*' : ''
    args.push(words.map(word => '"' + word.replaceAll('"', '""') + '"' + suffix).join(' OR '))
  }
  indexed('documents_fts_trigram', long)
  indexed('documents_fts_unicode', terms)
  sources.push(`SELECT dt.doc_id, 0 AS relevance FROM tags t JOIN document_tags dt ON dt.tag_id=t.id
    WHERE t.deleted_at IS NULL AND EXISTS (SELECT 1 FROM json_each(?) WHERE instr(lower(t.name), value))`)
  args.push(JSON.stringify(terms))

  // unicode61 groups adjacent Han characters. A standalone two-character term can
  // occur inside a longer word and cannot be represented by a trigram.
  const short = terms.filter(term => /\p{Script=Han}/u.test(term) && Array.from(term).length === 2)
  const isolated = short.filter(term => !long.some(word => word.includes(term)))
  function search(pairs: string[]) {
    const routes = [...sources]
    const params = [...args]
    if (pairs.length) {
      routes.push(`SELECT d.id, 0 FROM documents d WHERE ${live} ${folder ? 'AND d.id IN subtree' : ''}
        AND EXISTS (SELECT 1 FROM json_each(?) WHERE instr(d.title, value) OR instr(d.plain_text, value))`)
      params.push(JSON.stringify(pairs))
    }
    return db.all<Hit>(`WITH RECURSIVE ${folder ? subtree + ',' : ''}
      hits AS (${routes.join(' UNION ALL ')}),
      ranked AS (
        SELECT d.id, max(h.relevance) AS relevance FROM hits h JOIN documents d ON d.id=h.doc_id
        WHERE ${live} ${folder ? 'AND d.id IN subtree' : ''}
          AND d.id NOT IN (SELECT value FROM json_each(?))
        GROUP BY d.id ORDER BY relevance DESC, d.updated_at DESC, d.id LIMIT 64
      )
      SELECT ${fields}, r.relevance,
        (SELECT count(DISTINCT l.source_doc_id) ${liveLinks} AND l.target_doc_id=d.id AND s.kind<>'template') AS inbound,
        ${tagNames} AS tags
      FROM ranked r JOIN documents d ON d.id=r.id`, ...params, JSON.stringify(excluded))
  }
  const hits = search(isolated)
  return hits.length || isolated.length === short.length ? hits : search(short)
}

function passages(db: Connection, pages: Page[]) {
  const rows = db.all<Passage & { docId: string; tasks: string | null }>(`
    SELECT id, doc_id AS docId, plain_text AS text, updated_at AS updatedAt,
      CASE WHEN instr(content_json, '"taskItem"') THEN content_json END AS tasks
    FROM blocks WHERE deleted_at IS NULL AND doc_id IN (SELECT value FROM json_each(?))
    ORDER BY doc_id, rank`, JSON.stringify(pages.map(page => page.id)))
  const byPage = new Map<string, Passage[]>()
  for (const row of rows) {
    if (!row.text.trim()) continue
    // The plain text projection of a TipTap taskList drops the checked attribute.
    const text = row.tasks
      ? richDocToMarkdown({ type: 'doc', content: [decode(row.tasks)] }, row.text) || row.text
      : row.text
    const list = byPage.get(row.docId) ?? []
    list.push({ id: row.id, text: text.trim(), updatedAt: row.updatedAt })
    byPage.set(row.docId, list)
  }
  return (page: Page): Passage[] => byPage.get(page.id) ??
    (page.fallback ? [{ id: null, text: page.fallback, updatedAt: page.updatedAt }] : [])
}

function excerpt(text: string, size: number, focus = 0) {
  if (text.length <= size) return text
  let start = Math.max(0, Math.min(focus - Math.floor(size / 3), text.length - size + 2))
  let end = start + size - 2
  if (/[\uDC00-\uDFFF]/.test(text.charAt(start))) start++
  if (/[\uD800-\uDBFF]/.test(text.charAt(end - 1))) end--
  return (start ? '…' : '') + text.slice(start, end) + (end < text.length ? '…' : '')
}

interface Source {
  page: Page
  score: number
  blockId: string | null
  snippet: (size: number) => string
}

function citations(sources: Source[]): VaultCitation[] {
  if (!sources.length) return []
  const budget = Math.floor(8000 / sources.length)
  return sources.map(({ page, blockId, score, snippet }, index) => ({
    index: index + 1, docId: page.id, title: page.title, icon: page.icon, blockId, score,
    snippet: snippet(budget - Math.min(180, displayTitle(page.title).length) - 16)
  }))
}

function rank(page: Hit, blocks: Passage[], keywords: string[], now: number, single: boolean): Source | undefined {
  const terms = keywords.map(fold)
  const weight = (term: string) => Math.min(4, term.length) / 2
  const sum = (matches: Iterable<string>) => Array.from(matches).reduce((total, term) => total + weight(term), 0)
  const matches = (text: string) => {
    const normalized = fold(text)
    return terms.filter(term => normalized.includes(term))
  }
  const title = sum(matches(page.title))
  const tags = (page.tags?.split('\n') ?? []).filter(tag => matches(tag).length)
  const tagScore = sum(matches(tags.join('\n')))
  const body = new Set<string>()
  let best = 0
  let peak = 0
  let anchor = ''
  blocks.forEach((block, index) => {
    const found = matches(block.text)
    for (const term of found) body.add(term)
    const value = sum(found)
    if (value > peak) {
      best = index
      peak = value
      anchor = found.sort((a, b) => b.length - a.length)[0]!
    }
  })
  // Even a stale FTS row cannot resurrect a tombstoned block.
  if (!single && !title && !tagScore && !body.size) return
  const age = Math.max(0, now - page.updatedAt) / 86_400_000
  const score = title * 3 + tagScore * 2 + sum(body) + peak * 0.65 +
    Math.min(0.6, Math.log1p(page.relevance) / 6) + 0.5 * Math.max(0, 1 - age / 30) +
    Math.min(0.35, Math.log1p(page.inbound) / 10)
  const block = blocks[best]
  return {
    page, score, blockId: block?.id ?? null,
    snippet(size) {
      const prefix = tags.length ? excerpt(tags.map(tag => '#' + tag).join(' '), 96) + '\n' : ''
      if (!block) return prefix.trimEnd()
      const room = size - prefix.length
      const text = block.text
      if (single && text.length < room) {
        // General requests like “概括一下” have no lexical hit. Include the
        // whole page when it fits, expanding around the best block otherwise.
        let context = text
        for (let step = 1; context.length < room; step++) {
          const left = blocks[best - step]?.text
          const right = blocks[best + step]?.text
          if (!left && !right) break
          const extra = room - context.length
          if (left && extra > 4) context = excerpt(left, extra - 1, left.length) + '\n' + context
          if (right && room - context.length > 4) context += '\n' + excerpt(right, room - context.length - 1)
          if (room - context.length <= 4) break
        }
        return prefix + context
      }
      if (text.length >= room) return prefix + excerpt(text, room, fold(text).indexOf(anchor))
      const before = blocks[best - 1]?.text
      const after = blocks[best + 1]?.text
      const side = Math.floor((room - text.length - 2) / 2)
      return prefix + [before && side > 4 && excerpt(before, side, before.length), text,
        after && side > 4 && excerpt(after, side)].filter(Boolean).join('\n')
    }
  }
}

function reviewSource(page: Page & { dailyKey: string | null }, blocks: Passage[], start: number, end: number): Source {
  const priority = (block: Passage) => Number(block.updatedAt >= start && block.updatedAt < end) +
    (/(?:^|\n)\s*(?:[-*]\s+)?(?:\[[ xX]\]|\*{0,2}\d\d:\d\d)/u.test(block.text) ? 2 : 0)
  const ordered = blocks.map((block, index) => ({ block, index, priority: priority(block) }))
    .sort((a, b) => b.priority - a.priority || b.block.updatedAt - a.block.updatedAt)
  const date = page.dailyKey || localDateKey(new Date(page.updatedAt))
  return {
    page, blockId: ordered[0]?.block.id ?? null, score: page.updatedAt,
    snippet(size) {
      const header = date + (page.dailyKey ? ' · 日记' : ' · 文档') + '\n'
      const selected: { index: number; text: string }[] = []
      let remaining = size - header.length
      for (const { index, block } of ordered) {
        if (remaining < 12) break
        const text = excerpt(block.text, remaining, block.text.length)
        selected.push({ index, text })
        remaining -= text.length + 1
      }
      return header + selected.sort((a, b) => a.index - b.index).map(entry => entry.text).join('\n')
    }
  }
}

export class VaultRetriever {
  constructor(private readonly db: Connection) {}

  retrieve({ question, scope = 'vault', scopeId, limit = 6 }: VaultQuery): VaultCitation[] {
    const terms = extractKeywords(question)
    if (scope === 'document') {
      if (!scopeId) return []
      const page = this.db.get<Hit>(`SELECT ${fields}, 0 AS relevance, 0 AS inbound, ${tagNames} AS tags
        FROM documents d WHERE d.id=? AND ${live}`, scopeId)
      if (!page) return []
      return citations([rank(page, passages(this.db, [page])(page), terms, Date.now(), true)!])
    }
    if (scope === 'folder' && !scopeId) return []
    return this.search(terms, scope === 'folder' ? scopeId : undefined, [], limit)
  }

  private search(terms: string[], folder: string | undefined, excluded: string[], limit: number) {
    if (!terms.length || limit <= 0) return []
    const pages = recall(this.db, terms, folder, excluded)
    const blocksFor = passages(this.db, pages)
    const now = Date.now()
    const sources: Source[] = []
    for (const page of pages) {
      const source = rank(page, blocksFor(page), terms, now, false)
      if (source) sources.push(source)
    }
    sources.sort((a, b) => b.score - a.score || b.page.updatedAt - a.page.updatedAt || a.page.id.localeCompare(b.page.id))
    return citations(sources.slice(0, Math.min(limit, 10)))
  }

  collectReview(period: AiReviewPeriod, dailyKey = localDateKey()): VaultCitation[] {
    // Use local calendar boundaries, including 23/25-hour days at DST transitions.
    const date = new Date(dailyKey + 'T00:00:00')
    if (localDateKey(date) !== dailyKey) throw new Error('复盘日期无效')
    const end = new Date(date).setDate(date.getDate() + 1)
    if (period === 'week') date.setDate(date.getDate() - 6)
    const start = date.getTime()
    const pages = this.db.all<Page & { dailyKey: string | null }>(`
      SELECT ${fields}, d.daily_key AS dailyKey FROM documents d
      WHERE ${live} AND (
        (d.kind='daily' AND d.daily_key BETWEEN ? AND ?) OR
        (d.kind<>'daily' AND ((d.updated_at>=? AND d.updated_at<?) OR
          (?='today' AND d.created_at>=? AND d.created_at<?)))
      )
      ORDER BY CASE WHEN d.daily_key=? THEN 1 ELSE 0 END DESC,
        d.updated_at DESC, d.word_count DESC, d.id LIMIT 10`,
    localDateKey(date), dailyKey, start, end, period, start, end, dailyKey)
    const blocksFor = passages(this.db, pages)
    return citations(pages.map(page => reviewSource(page, blocksFor(page), start, end)))
  }

  private organizeSource(docId: string) {
    const page = this.db.get<Page>(`SELECT ${fields} FROM documents d WHERE d.id=? AND ${live}`, docId)
    if (!page) throw new Error('找不到可整理的文档，请重新打开后再试')
    const body = passages(this.db, [page])(page).map(block => block.text).join('\n')
    const tags = this.db.all<{ id: string; name: string; applied: number }>(`
      SELECT t.id, t.name, dt.doc_id IS NOT NULL AS applied FROM tags t
      LEFT JOIN document_tags dt ON t.id=dt.tag_id AND dt.doc_id=? WHERE t.deleted_at IS NULL ORDER BY t.name`, docId)
    const currentTags = tags.filter(tag => tag.applied).map(tag => tag.name)
    const linked = this.db.all<{ id: string }>(`SELECT t.id ${liveLinks} AND s.id=?
      UNION SELECT s.id ${liveLinks} AND t.id=?`, docId, docId)
    const excluded = new Set([docId, ...linked.map(row => row.id)])
    // A Markdown import can precede the next link-index refresh. Resolve its
    // literal wiki links read-only, with the same rules as the knowledge graph.
    const lookup = pageLookup(this.db.all<{ id: string; title: string }>(
      'SELECT id, title FROM documents WHERE deleted_at IS NULL ORDER BY id'))
    for (const link of parseLinksFromText(body)) {
      const target = link.targetTitle && lookup(link.targetTitle)
      if (target) excluded.add(target)
    }
    return { title: page.title, body, tags, currentTags, excluded, lookup }
  }

  organizeContext(docId: string): OrganizeContext {
    const { title, body, tags, currentTags, excluded } = this.organizeSource(docId)
    const terms = [...new Set([...extractKeywords(title, 12), ...extractKeywords(body.slice(0, 16_000), 24)])]
    const candidates = this.search(terms, undefined, [...excluded], 8)
    return { docId, title, body, currentTags, tags, candidates }
  }

  // Re-read identities after generation. A plain [[title]] must still resolve
  // to the exact candidate, even after a rename, duplicate, deletion or new link.
  verifyCatalog(context: OrganizeContext) {
    const { docId } = context
    const { excluded, lookup, tags, currentTags } = this.organizeSource(docId)
    const pages = this.db.all<{ id: string; title: string; icon: string | null }>(`
      SELECT d.id, d.title, d.icon FROM documents d WHERE ${live} AND d.id IN (SELECT value FROM json_each(?))`,
    JSON.stringify(context.candidates.map(candidate => candidate.docId)))
    const candidates = pages.filter(page => !excluded.has(page.id) && page.title.trim() &&
      !/[\[\]|\r\n]/u.test(page.title) && lookup(page.title) === page.id)
      .map(({ id, title, icon }) => ({ docId: id, title, icon }))
    return { docId, candidates, tags, currentTags }
  }
}
