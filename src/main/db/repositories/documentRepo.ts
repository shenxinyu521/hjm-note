import { rankBetween, uuidv7 } from '../../../shared/ids'
import { localDateKey, wordCount } from '../../../shared/text'
import type {
  CreateDocumentInput, DocumentDetail, DocumentKind, DocumentSummary, TagWithCount, UpdateDocumentInput
} from '../../../shared/types'
import type { Connection } from '../connection'
import { editLines, readBlocks, reconcileLines, writeBlocks, type BlockChange } from './blocks'

const projection = `
  d.id, d.parent_id AS parentId, d.kind, d.daily_key AS dailyKey, d.title, d.icon, d.cover, d.rank,
  d.font_family AS fontFamily, d.full_width AS fullWidth,
  d.is_favorite AS isFavorite, d.is_pinned AS isPinned, d.word_count AS wordCount,
  d.created_at AS createdAt, d.updated_at AS updatedAt, d.deleted_at AS deletedAt, d.revision,
  (SELECT json_group_array(json_object('id', t.id, 'name', t.name, 'color', t.color,
    'createdAt', t.created_at, 'updatedAt', t.updated_at, 'deletedAt', t.deleted_at, 'revision', t.revision))
    FROM document_tags dt JOIN tags t ON dt.tag_id=t.id WHERE dt.doc_id=d.id AND t.deleted_at IS NULL) AS tagJson`

type Row = Omit<DocumentSummary, 'isFavorite' | 'isPinned' | 'tags' | 'fullWidth'> & {
  isFavorite: number; isPinned: number; tagJson: string; fullWidth: number | null
}

function summary({ isFavorite, isPinned, tagJson, fullWidth, ...row }: Row): DocumentSummary {
  return { ...row, isFavorite: !!isFavorite, isPinned: !!isPinned, tags: JSON.parse(tagJson),
    fullWidth: fullWidth === null ? null : !!fullWidth }
}

const indexes = ['documents_fts_trigram', 'documents_fts_unicode'] as const

export class DocumentRepo {
  constructor(private readonly db: Connection) {}

  listTree(includeTrash = false): DocumentSummary[] {
    const rows = this.db.all<Row>(`
      WITH RECURSIVE tree(id, path) AS (
        SELECT id, rank || '/' || id FROM documents WHERE parent_id IS NULL
        UNION ALL
        SELECT d.id, tree.path || '/' || d.rank || '/' || d.id
        FROM documents d JOIN tree ON d.parent_id = tree.id
      )
      SELECT ${projection} FROM tree JOIN documents d ON d.id=tree.id
      WHERE ? OR d.deleted_at IS NULL ORDER BY tree.path`, Number(includeTrash))
    return rows.map(summary)
  }

  get(id: string): DocumentDetail | null {
    const doc = this.db.get<Row & { plainText: string; json: string }>(`
      SELECT ${projection}, d.plain_text AS plainText, d.content_json AS json
      FROM documents d WHERE d.id=?`, id)
    if (!doc) return null
    const { plainText, json, ...row } = doc
    const backlinks = this.db.all<DocumentDetail['backlinks'][number]>(`
      SELECT DISTINCT d.id, d.title, d.icon FROM links l JOIN documents d ON d.id=l.source_doc_id
      WHERE l.target_doc_id=? AND l.deleted_at IS NULL AND d.deleted_at IS NULL ORDER BY d.updated_at DESC`, id)
    return {
      ...summary(row), plainText, content: JSON.parse(json),
      blocks: readBlocks(this.db, id), backlinks
    }
  }

  private requireDoc(id: string, trashed = false) {
    const doc = this.get(id)
    if (!doc || (doc.deletedAt !== null) !== trashed) {
      throw new Error(trashed ? '文档不在回收站中' : '文档不存在或已移入回收站')
    }
    return doc
  }

  private nextRank(parentId: string | null, id: string) {
    if (parentId !== null) {
      if (!this.db.get('SELECT id FROM documents WHERE id=? AND deleted_at IS NULL', parentId)) {
        throw new Error('找不到上级文档')
      }
      const cycle = this.db.get(`WITH RECURSIVE ancestors(id, parent_id) AS (
        SELECT id, parent_id FROM documents WHERE id=?
        UNION SELECT d.id, d.parent_id FROM documents d JOIN ancestors a ON d.id=a.parent_id
      ) SELECT id FROM ancestors WHERE id=?`, parentId, id)
      if (cycle) throw new Error('上级文档不能是文档自身或其子页面')
    }
    const last = this.db.get<{ rank: string }>(
      'SELECT rank FROM documents WHERE parent_id IS ? ORDER BY rank DESC LIMIT 1', parentId)
    return rankBetween(last?.rank ?? null)
  }

  private reindex(id: string, active: boolean) {
    for (const table of indexes) {
      if (active) {
        this.db.run(`INSERT OR REPLACE INTO ${table}(rowid, doc_id, title, plain_text)
          SELECT search_rowid, id, title, plain_text FROM documents WHERE id=? AND deleted_at IS NULL`, id)
      } else {
        this.db.run(`DELETE FROM ${table} WHERE rowid=(SELECT search_rowid FROM documents WHERE id=?)`, id)
      }
    }
  }

  create(input: CreateDocumentInput = {}): DocumentDetail {
    return this.db.transaction(() => {
      const now = Date.now()
      const id = input.id ?? uuidv7()
      const parentId = input.parentId ?? null
      const kind = input.kind ?? 'page'
      const dailyKey = kind === 'daily' ? input.dailyKey ?? localDateKey() : null
      if (dailyKey) {
        const daily = this.db.get<{ id: string }>(
          'SELECT id FROM documents WHERE daily_key=? AND deleted_at IS NULL', dailyKey)
        if (daily) return this.requireDoc(daily.id)
      }
      const text = (input.plainText ?? '').replace(/\r\n?/g, '\n')
      if (kind === 'folder' && text) throw new Error('文件夹不能包含正文，请新建子文档')
      this.db.run(`INSERT INTO documents
        (id, parent_id, kind, daily_key, title, icon, cover, rank, is_favorite, is_pinned,
         word_count, plain_text, created_at, updated_at, font_family, full_width, search_rowid)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?,
           (SELECT coalesce(max(search_rowid), 0) + 1 FROM documents))`,
        id, parentId, kind, dailyKey, input.title ?? '', input.icon ?? null, input.cover ?? null,
        this.nextRank(parentId, id), Number(!!input.isFavorite), Number(!!input.isPinned), wordCount(text), text, now, now,
        input.fontFamily ?? null, input.fullWidth == null ? null : Number(input.fullWidth))
      // A folder has a title in both search indexes, but no placeholder paragraph.
      const { json } = writeBlocks(this.db, id, [], kind === 'folder' ? [] : reconcileLines([], text), now)
      this.db.run('UPDATE documents SET content_json=? WHERE id=?', json, id)
      if (input.tagNames) this.setTags(id, input.tagNames, now)
      this.reindex(id, true)
      return this.requireDoc(id)
    })
  }

  update(id: string, patch: UpdateDocumentInput): DocumentDetail {
    return this.write(id, patch)
  }

  editBlock(docId: string, change: BlockChange): DocumentDetail {
    return this.write(docId, {}, change)
  }

  private write(id: string, patch: UpdateDocumentInput, change?: BlockChange): DocumentDetail {
    return this.db.transaction(() => {
      const doc = this.db.get<{
        kind: DocumentKind
        parentId: string | null; rank: string; title: string; icon: string | null; cover: string | null
        isFavorite: number; isPinned: number; wordCount: number; plainText: string
        fontFamily: string | null; fullWidth: number | null
      }>(`SELECT kind, parent_id AS parentId, rank, title, icon, cover, is_favorite AS isFavorite, is_pinned AS isPinned,
        word_count AS wordCount, plain_text AS plainText, font_family AS fontFamily, full_width AS fullWidth
        FROM documents WHERE id=? AND deleted_at IS NULL`, id)
      if (!doc) throw new Error('文档不存在或已移入回收站')
      const now = Date.now()
      const parentId = patch.parentId === undefined ? doc.parentId : patch.parentId
      const rank = parentId === doc.parentId ? doc.rank : this.nextRank(parentId, id)
      const text = patch.plainText?.replace(/\r\n?/g, '\n') ?? doc.plainText
      const fullWidth = patch.fullWidth === undefined ? doc.fullWidth : patch.fullWidth
      let body
      if (change || text !== doc.plainText) {
        if (doc.kind === 'folder') throw new Error('文件夹不能包含正文，请新建子文档')
        const previous = this.db.all<{ id: string; rank: string; plainText: string }>(`
          SELECT id, rank, plain_text AS plainText FROM blocks
          WHERE doc_id=? AND deleted_at IS NULL ORDER BY rank`, id)
        const lines = change ? editLines(previous, change) : reconcileLines(previous, text)
        body = writeBlocks(this.db, id, previous, lines, now)
      }
      this.db.run(`UPDATE documents SET parent_id=?, rank=?, title=?, icon=?, cover=?, is_favorite=?,
          is_pinned=?, word_count=?, plain_text=?, content_json=coalesce(?, content_json),
          font_family=?, full_width=?, revision=revision+1, updated_at=? WHERE id=?`,
        parentId, rank, patch.title ?? doc.title, patch.icon === undefined ? doc.icon : patch.icon,
        patch.cover === undefined ? doc.cover : patch.cover, Number(patch.isFavorite ?? doc.isFavorite),
        Number(patch.isPinned ?? doc.isPinned), body ? wordCount(body.plainText) : doc.wordCount,
        body?.plainText ?? doc.plainText, body?.json ?? null,
        patch.fontFamily === undefined ? doc.fontFamily : patch.fontFamily,
        fullWidth === null ? null : Number(fullWidth), now, id)
      if (patch.tagNames) this.setTags(id, patch.tagNames, now)
      if (body || patch.title !== undefined) this.reindex(id, true)
      return this.requireDoc(id)
    })
  }

  softDelete(id: string) {
    this.db.transaction(() => {
      this.requireDoc(id)
      const now = Date.now()
      // One batch per user action. A previously trashed child stays in its own batch.
      const rows = this.db.all<{ id: string; kind: string }>(`WITH RECURSIVE branch(id) AS (
        SELECT id FROM documents WHERE id=?
        UNION ALL SELECT d.id FROM documents d JOIN branch b ON d.parent_id=b.id WHERE d.deleted_at IS NULL
      ) UPDATE documents SET deleted_at=?, updated_at=?, trash_batch=?, revision=revision+1
        WHERE id IN branch RETURNING id, kind`, id, now, now, uuidv7())
      for (const item of rows) {
        // The same row may be trashed from the board or its full document tab.
        if (item.kind === 'database_row') {
          this.db.run(`UPDATE database_rows SET deleted_at=?, updated_at=?, revision=revision+1
            WHERE doc_id=? AND deleted_at IS NULL`, now, now, item.id)
        }
        this.reindex(item.id, false)
      }
    })
    return { ok: true } as const
  }

  private trashBranch(id: string) {
    return this.db.all<{ id: string; dailyKey: string | null; kind: string }>(`
      WITH RECURSIVE branch(id, trash_batch, daily_key, kind) AS (
        SELECT id, trash_batch, daily_key, kind FROM documents WHERE id=?
        UNION ALL SELECT d.id, d.trash_batch, d.daily_key, d.kind FROM documents d JOIN branch b
          ON d.parent_id=b.id AND d.trash_batch=b.trash_batch
      ) SELECT id, daily_key AS dailyKey, kind FROM branch`, id)
  }

  restore(id: string): DocumentDetail {
    return this.db.transaction(() => {
      const doc = this.requireDoc(id, true)
      if (doc.parentId && !this.db.get('SELECT id FROM documents WHERE id=? AND deleted_at IS NULL', doc.parentId)) {
        this.db.run('UPDATE documents SET parent_id=NULL, rank=? WHERE id=?', this.nextRank(null, id), id)
      }
      const now = Date.now()
      for (const item of this.trashBranch(id)) {
        // Keep a replacement daily note intact. Recover an older copy as a regular page.
        if (item.dailyKey && this.db.get('SELECT id FROM documents WHERE daily_key=? AND deleted_at IS NULL', item.dailyKey)) {
          this.db.run("UPDATE documents SET daily_key=NULL, kind='page' WHERE id=?", item.id)
        }
        if (item.kind === 'database_row') {
          const row = this.db.get(`UPDATE database_rows SET deleted_at=NULL, updated_at=?, revision=revision+1
            WHERE doc_id=? AND database_id IN (SELECT id FROM databases WHERE deleted_at IS NULL)
            RETURNING id`, now, item.id)
          // A deleted parent database cannot display rows. Keep the recovered content discoverable.
          if (!row) this.db.run("UPDATE documents SET kind='page' WHERE id=?", item.id)
        }
        this.db.run(`UPDATE documents SET deleted_at=NULL, trash_batch=NULL, updated_at=?,
          revision=revision+1 WHERE id=?`, now, item.id)
        this.reindex(item.id, true)
      }
      return this.requireDoc(id)
    })
  }

  permanentDelete(id: string) {
    this.db.transaction(() => {
      this.requireDoc(id, true)
      for (const item of this.trashBranch(id).reverse()) {
        this.db.run('DELETE FROM documents WHERE id=? AND deleted_at IS NOT NULL', item.id)
      }
    })
    return { ok: true } as const
  }

  private setTags(id: string, names: string[], now: number) {
    this.db.run('DELETE FROM document_tags WHERE doc_id=?', id)
    for (const name of new Set(names.map(item => item.trim()).filter(Boolean))) {
      this.db.run(`INSERT INTO tags(id, name, created_at, updated_at) VALUES (?, ?, ?, ?)
        ON CONFLICT(name) DO NOTHING`, uuidv7(), name, now, now)
      this.db.run('INSERT INTO document_tags SELECT ?, id FROM tags WHERE name=?', id, name)
    }
  }

  listTags(): TagWithCount[] {
    return this.db.all(`
      SELECT t.id, t.name, t.color, t.created_at AS createdAt, t.updated_at AS updatedAt,
        t.deleted_at AS deletedAt, t.revision, count(*) AS count
      FROM tags t JOIN document_tags dt ON t.id=dt.tag_id JOIN documents d ON dt.doc_id=d.id
      WHERE d.deleted_at IS NULL AND t.deleted_at IS NULL
      GROUP BY t.id ORDER BY count DESC, t.id`)
  }
}
