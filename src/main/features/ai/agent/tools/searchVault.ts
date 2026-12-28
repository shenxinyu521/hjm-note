import type { VaultManager } from '../../../../vault/vaultManager'

type Entity = 'doc' | 'daily' | 'database' | 'canvas'
interface Options {
  query: string
  types: Set<Entity>
  folderId?: string
  tagId?: string
  start: number
  limit: number
}
interface Hit {
  id: string
  title: string
  icon: string | null
  entityType: Entity
  updatedAt: number
  snippet: string
  blockId: string | null
}

function quoted(term: string) {
  return '"' + term.replaceAll('"', '""') + '"'
}

const scope = `WITH RECURSIVE subtree(id) AS (
  SELECT id FROM documents WHERE id=? AND kind='folder' AND deleted_at IS NULL
  UNION SELECT d.id FROM documents d JOIN subtree t ON t.id=d.parent_id WHERE d.deleted_at IS NULL
)`

function documents(vault: VaultManager, options: Options): Hit[] {
  const { types, query, folderId, tagId, start, limit } = options
  const kinds = [...types].filter(type => type === 'doc' || type === 'daily')
  if (!kinds.length) return []
  if (!start) {
    return kinds.flatMap(type => vault.search.queryUnified(query, {
      entityType: type === 'doc' ? 'page' : 'daily', folderId, tagId, limit
    }).map(({ id, title, icon, updatedAt, snippet, matchedBlockId }) => ({
      id, title, icon, updatedAt, snippet, blockId: matchedBlockId, entityType: type
    })))
  }

  // Unified search has a hard top-100 cap and no date predicate. For a date scope,
  // intersect the live documents with the same literal FTS phrases *before* LIMIT.
  const matches: string[] = []
  const args: string[] = []
  if (Array.from(query).length >= 3) {
    matches.push('SELECT doc_id,rank AS score FROM documents_fts_trigram WHERE documents_fts_trigram MATCH ?')
    args.push(quoted(query))
  } else {
    matches.push(`SELECT id AS doc_id,0 AS score FROM documents
      WHERE instr(lower(title),lower(?)) OR instr(lower(plain_text),lower(?))`)
    args.push(query, query)
  }
  const terms = query.split(/\s+/u)
  if (terms.every(term => /^[\p{L}\p{N}][\p{L}\p{N}\p{M}]*$/u.test(term))) {
    matches.push('SELECT doc_id,rank AS score FROM documents_fts_unicode WHERE documents_fts_unicode MATCH ?')
    args.push(terms.map(t => quoted(t) + '*').join(' AND '))
  }
  const rows = vault.db.all<Omit<Hit, 'blockId'>>(`${scope}, hits AS (
      SELECT doc_id,min(score) AS score FROM (${matches.join(' UNION ALL ')}) GROUP BY doc_id
    ) SELECT d.id,d.title,d.icon,d.updated_at AS updatedAt,substr(d.plain_text,1,180) AS snippet,
      CASE d.kind WHEN 'page' THEN 'doc' ELSE 'daily' END AS entityType
    FROM hits h JOIN documents d ON d.id=h.doc_id WHERE d.deleted_at IS NULL AND d.updated_at>=?
      AND d.kind IN (SELECT value FROM json_each(?)) AND (? IS NULL OR d.id IN subtree)
      AND (? IS NULL OR d.id IN (SELECT doc_id FROM document_tags WHERE tag_id=?))
    ORDER BY (d.title=? COLLATE NOCASE) DESC,(instr(lower(d.title),lower(?))>0) DESC,h.score,d.updated_at DESC LIMIT ?`,
  folderId ?? null, ...args, start, JSON.stringify(kinds.map(kind => kind === 'doc' ? 'page' : 'daily')),
  folderId ?? null, tagId ?? null, tagId ?? null, query, query, limit)
  const block = vault.db.prepare(`SELECT id,substr(plain_text,max(1,instr(lower(plain_text),lower(?))-60),180) AS snippet
    FROM blocks WHERE deleted_at IS NULL AND doc_id=? AND instr(lower(plain_text),lower(?)) ORDER BY rank LIMIT 1`)
  return rows.map(row => {
    const match = block.get(query, row.id, query) as { id: string; snippet: string } | undefined
    return { ...row, snippet: match?.snippet ?? row.snippet, blockId: match?.id ?? null }
  })
}

function collections(vault: VaultManager, options: Options, type: 'database' | 'canvas'): Hit[] {
  const { query, types, tagId, folderId, start, limit } = options
  if (tagId || !types.has(type)) return []
  const database = type === 'database'
  // A new row in an old database does not bump databases.updated_at.
  const children = database ? `SELECT r.database_id AS owner,max(r.updated_at,d.updated_at) AS changed,
    CASE WHEN instr(lower(d.title),needle) THEN d.title
      WHEN instr(lower(d.plain_text),needle) THEN d.plain_text
      ELSE coalesce(
        (SELECT atom FROM json_tree(r.values_json) WHERE type='text' AND instr(lower(atom),needle) LIMIT 1),
        (SELECT json_extract(opt.value,'$.label') FROM json_each(r.values_json) cell
          JOIN database_properties p ON p.id=cell.key AND p.database_id=r.database_id
          JOIN json_each(p.config_json,'$.options') opt
          WHERE p.deleted_at IS NULL AND p.type IN ('select','status','multi_select')
            AND instr(lower(json_extract(opt.value,'$.label')),needle)
            AND (json_extract(opt.value,'$.id')=cell.atom OR json_extract(opt.value,'$.id') IN
              (SELECT atom FROM json_each(CASE cell.type WHEN 'array' THEN cell.value ELSE '[]' END))) LIMIT 1))
    END AS sample FROM database_rows r JOIN documents d ON d.id=r.doc_id CROSS JOIN search
    WHERE r.deleted_at IS NULL AND d.deleted_at IS NULL` :
    `SELECT canvas_id AS owner,updated_at AS changed,json_extract(data_json,'$.text') AS sample
      FROM canvas_nodes WHERE deleted_at IS NULL`
  return vault.db.all<Hit>(`${scope},search(needle) AS (VALUES (lower(?))), children AS (${children}),
    matching AS (SELECT owner,substr(sample,max(1,instr(lower(sample),needle)-60),180) AS sample,max(changed) AS changed
      FROM children CROSS JOIN search WHERE instr(lower(sample),needle) GROUP BY owner)
    SELECT c.id,c.title,c.icon,'${type}' AS entityType,max(c.updated_at,coalesce(m.changed,0)) AS updatedAt,
      NULL AS blockId,substr(coalesce(m.sample,${database ? "c.description," : ''}''),1,180) AS snippet
    FROM ${database ? 'databases' : 'canvases'} c CROSS JOIN search LEFT JOIN matching m ON m.owner=c.id
    WHERE c.deleted_at IS NULL AND (? IS NULL OR c.${database ? 'doc_id' : 'parent_id'} IN subtree)
      AND (instr(lower(c.title),needle) OR m.owner IS NOT NULL ${database ? 'OR instr(lower(c.description),needle)' : ''})
      AND max(c.updated_at,coalesce(m.changed,0))>=?
    ORDER BY (lower(c.title)=needle) DESC,updatedAt DESC LIMIT ?`, folderId ?? null, query, folderId ?? null, start, limit)
}

export function searchVault(vault: VaultManager, options: Options) {
  const groups = [documents(vault, options), collections(vault, options, 'database'), collections(vault, options, 'canvas')]
  const needle = options.query.toLowerCase()
  const weight = (hit: Hit) => hit.title.toLowerCase() === needle ? 2 : Number(hit.title.toLowerCase().includes(needle))
  return groups.flat().sort((a, b) => weight(b) - weight(a) || b.updatedAt - a.updatedAt).slice(0, options.limit)
}
