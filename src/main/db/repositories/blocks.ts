import { generateNKeysBetween } from 'fractional-indexing'
import { uuidv7 } from '../../../shared/ids'
import { parseLine } from '../../../shared/text'
import type { Block, Document } from '../../../shared/types'
import type { Connection } from '../connection'

export function readBlocks(db: Connection, docId: string): Block[] {
  const rows = db.all<Omit<Block, 'content'> & { json: string }>(`
    SELECT id, doc_id AS docId, parent_block_id AS parentBlockId, type, rank,
           plain_text AS plainText, content_json AS json, created_at AS createdAt,
           updated_at AS updatedAt, deleted_at AS deletedAt, revision
    FROM blocks WHERE doc_id = ? AND deleted_at IS NULL ORDER BY rank`, docId)
  return rows.map(({ json, ...row }) => ({ ...row, content: JSON.parse(json) }))
}

type StoredLine = Pick<Block, 'id' | 'rank' | 'plainText'>
interface Line { block?: StoredLine; text: string }

// Keep identities on either side of an edit, including when lines are inserted above them.
export function reconcileLines(previous: StoredLine[], plainText: string): Line[] {
  const lines = plainText.split('\n')
  const overlap = Math.min(lines.length, previous.length)
  let head = 0
  let tail = 0
  while (head < overlap && previous[head]!.plainText === lines[head]) head++
  while (tail < overlap - head && previous.at(-1 - tail)!.plainText === lines.at(-1 - tail)) tail++
  return lines.map((text, i) => {
    if (i >= lines.length - tail) return { block: previous[i + previous.length - lines.length], text }
    return { block: i < overlap - tail ? previous[i] : undefined, text }
  })
}

export type BlockChange =
  | { type: 'insert'; text: string; afterId?: string }
  | { type: 'update'; id: string; text: string }
  | { type: 'delete'; id: string }

export function editLines(blocks: StoredLine[], change: BlockChange): Line[] {
  const lines: Line[] = blocks.map(block => ({ block, text: block.plainText }))
  const id = change.type === 'insert' ? change.afterId : change.id
  const index = id === undefined ? lines.length - 1 : blocks.findIndex(block => block.id === id)
  if (id !== undefined && index < 0) throw new Error('段落不存在')
  if ('text' in change && /[\r\n]/.test(change.text)) throw new Error('单个段落不能包含换行')
  if (change.type === 'insert') lines.splice(index + 1, 0, { text: change.text })
  if (change.type === 'update') lines[index]!.text = change.text
  if (change.type === 'delete') lines.splice(index, 1)
  return lines.length ? lines : [{ text: '' }]
}

export function writeBlocks(db: Connection, docId: string, previous: StoredLine[], lines: Line[], now: number) {
  const retained = new Set(lines.map(line => line.block?.id))
  const remove = db.prepare('UPDATE blocks SET deleted_at=?, updated_at=?, revision=revision+1 WHERE id=?')
  for (const block of previous) {
    if (!retained.has(block.id)) remove.run(now, now, block.id)
  }

  const insert = db.prepare(`INSERT INTO blocks
    (id, doc_id, type, rank, content_json, plain_text, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
  const update = db.prepare(`UPDATE blocks SET type=?, content_json=?, plain_text=?, updated_at=?,
    revision=revision+1 WHERE id=?`)
  const content: Document['content'] = { type: 'doc', content: [] }
  let newRanks: string[] = []
  for (const [i, { block, text }] of lines.entries()) {
    const parsed = parseLine(text)
    content.content.push(parsed)
    if (block) {
      if (block.plainText !== text) update.run(parsed.type, JSON.stringify(parsed), text, now, block.id)
    } else {
      if (!newRanks.length) {
        let end = i + 1
        while (end < lines.length && !lines[end]?.block) end++
        const before = lines[i - 1]?.block?.rank ?? null
        const after = lines[end]?.block?.rank ?? null
        newRanks = generateNKeysBetween(before, after, end - i).reverse()
      }
      insert.run(uuidv7(), docId, parsed.type, newRanks.pop()!, JSON.stringify(parsed), text, now, now)
    }
  }
  return { plainText: lines.map(line => line.text).join('\n'), json: JSON.stringify(content) }
}
