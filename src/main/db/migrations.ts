import type { Connection } from './connection'

const metadata = `
  revision INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  deleted_at INTEGER`

const documents = (table: 'documents' | 'documents_v2', kinds: string) => `
  CREATE TABLE ${table} (
    id TEXT PRIMARY KEY,
    -- Stable even across VACUUM. Both FTS tables share this internal numeric key.
    search_rowid INTEGER NOT NULL UNIQUE,
    parent_id TEXT REFERENCES documents(id) ON DELETE SET NULL,
    kind TEXT NOT NULL DEFAULT 'page' CHECK(kind IN (${kinds})),
    daily_key TEXT,
    title TEXT NOT NULL DEFAULT '',
    icon TEXT, cover TEXT, rank TEXT NOT NULL,
    font_family TEXT, full_width INTEGER,
    is_favorite INTEGER NOT NULL DEFAULT 0,
    is_pinned INTEGER NOT NULL DEFAULT 0,
    word_count INTEGER NOT NULL DEFAULT 0,
    plain_text TEXT NOT NULL DEFAULT '',
    content_json TEXT NOT NULL DEFAULT '{}',
    trash_batch TEXT,
    ${metadata}
  );`

const documentIndexes = `
  CREATE INDEX document_tree ON documents(parent_id, deleted_at, rank);
  CREATE INDEX document_trash ON documents(deleted_at);
  CREATE UNIQUE INDEX daily_document ON documents(daily_key)
    WHERE daily_key IS NOT NULL AND deleted_at IS NULL;`

const v1 = `
  ${documents('documents', "'page','daily','database_row','template'")}
  ${documentIndexes}

  CREATE TABLE blocks (
    id TEXT PRIMARY KEY,
    doc_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
    parent_block_id TEXT, type TEXT NOT NULL, rank TEXT NOT NULL,
    content_json TEXT NOT NULL, plain_text TEXT NOT NULL DEFAULT '',
    ${metadata}
  );
  CREATE INDEX block_order ON blocks(doc_id, deleted_at, rank);

  CREATE TABLE tags (
    id TEXT PRIMARY KEY, name TEXT NOT NULL UNIQUE, color TEXT,
    ${metadata}
  );
  CREATE TABLE document_tags (
    doc_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
    tag_id TEXT NOT NULL REFERENCES tags(id) ON DELETE CASCADE,
    PRIMARY KEY (doc_id, tag_id)
  );
  CREATE INDEX tag_documents ON document_tags(tag_id, doc_id);
  CREATE TABLE links (
    id TEXT PRIMARY KEY,
    source_doc_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
    source_block_id TEXT,
    target_doc_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
    target_block_id TEXT,
    kind TEXT NOT NULL DEFAULT 'wikilink',
    ${metadata}
  );
  CREATE INDEX incoming_links ON links(target_doc_id, deleted_at);
  CREATE INDEX outgoing_links ON links(source_doc_id, deleted_at);

  CREATE TABLE databases (
    id TEXT PRIMARY KEY, doc_id TEXT REFERENCES documents(id) ON DELETE SET NULL,
    title TEXT NOT NULL, icon TEXT, description TEXT, ${metadata}
  );
  CREATE TABLE database_properties (
    id TEXT PRIMARY KEY, database_id TEXT NOT NULL REFERENCES databases(id) ON DELETE CASCADE,
    name TEXT NOT NULL, type TEXT NOT NULL, config_json TEXT NOT NULL DEFAULT '{}',
    rank TEXT NOT NULL, ${metadata}
  );
  CREATE TABLE database_views (
    id TEXT PRIMARY KEY, database_id TEXT NOT NULL REFERENCES databases(id) ON DELETE CASCADE,
    name TEXT NOT NULL, type TEXT NOT NULL, config_json TEXT NOT NULL DEFAULT '{}',
    rank TEXT NOT NULL, ${metadata}
  );
  CREATE TABLE database_rows (
    id TEXT PRIMARY KEY, database_id TEXT NOT NULL REFERENCES databases(id) ON DELETE CASCADE,
    doc_id TEXT NOT NULL UNIQUE REFERENCES documents(id) ON DELETE CASCADE,
    rank TEXT NOT NULL, values_json TEXT NOT NULL DEFAULT '{}', ${metadata}
  );

  CREATE TABLE canvases (
    id TEXT PRIMARY KEY, parent_id TEXT REFERENCES documents(id) ON DELETE SET NULL,
    title TEXT NOT NULL, icon TEXT, viewport_json TEXT NOT NULL DEFAULT '{}', ${metadata}
  );
  CREATE TABLE canvas_nodes (
    id TEXT PRIMARY KEY, canvas_id TEXT NOT NULL REFERENCES canvases(id) ON DELETE CASCADE,
    kind TEXT NOT NULL, x REAL NOT NULL, y REAL NOT NULL, width REAL NOT NULL, height REAL NOT NULL,
    z_index INTEGER NOT NULL DEFAULT 0, ref_doc_id TEXT, ref_block_id TEXT,
    data_json TEXT NOT NULL DEFAULT '{}', ${metadata}
  );
  CREATE TABLE canvas_edges (
    id TEXT PRIMARY KEY, canvas_id TEXT NOT NULL REFERENCES canvases(id) ON DELETE CASCADE,
    source_node_id TEXT NOT NULL, target_node_id TEXT NOT NULL, label TEXT,
    style_json TEXT NOT NULL DEFAULT '{}', ${metadata}
  );
  CREATE TABLE assets (
    id TEXT PRIMARY KEY, sha256 TEXT NOT NULL UNIQUE, filename TEXT NOT NULL,
    mime_type TEXT NOT NULL, size_bytes INTEGER NOT NULL, rel_path TEXT NOT NULL, ${metadata}
  );
  CREATE TABLE snapshots (
    id TEXT PRIMARY KEY, doc_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
    title TEXT NOT NULL, content_json TEXT NOT NULL, plain_text TEXT NOT NULL,
    reason TEXT NOT NULL DEFAULT 'auto', ${metadata}
  );
  CREATE TABLE vault_settings (
    id TEXT PRIMARY KEY, settings_json TEXT NOT NULL DEFAULT '{}', seeded INTEGER NOT NULL DEFAULT 0,
    ${metadata}
  );
  CREATE VIRTUAL TABLE documents_fts_trigram USING fts5(
    doc_id UNINDEXED, title, plain_text, tokenize='trigram'
  );
  CREATE VIRTUAL TABLE documents_fts_unicode USING fts5(
    doc_id UNINDEXED, title, plain_text, tokenize='unicode61'
  );
`

const columns = `rowid, id, search_rowid, parent_id, kind, daily_key, title, icon, cover, rank,
  font_family, full_width, is_favorite, is_pinned, word_count, plain_text, content_json,
  trash_batch, revision, created_at, updated_at, deleted_at`

const v2 = `
  ${documents('documents_v2', "'page','daily','database_row','template','folder'")}
  INSERT INTO documents_v2 (${columns}) SELECT ${columns} FROM documents;
  DROP TABLE documents;
  ALTER TABLE documents_v2 RENAME TO documents;
  ${documentIndexes}
`

export const migrations = [v1, v2] as const

function schemaVersion(db: Connection) {
  const applied = db.all<{ version: number }>('SELECT version FROM schema_migrations ORDER BY version')
  if (applied.length > migrations.length || applied.some((entry, i) => entry.version !== i + 1)) {
    throw new Error('知识库版本不受支持，请使用兼容的 HJM·NOTE 版本打开')
  }
  return applied.length
}

export function migrate(db: Connection) {
  if (db.get("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='schema_migrations'") &&
    schemaVersion(db) === migrations.length) return

  // DROP TABLE would otherwise cascade through the vault. SQLite silently ignores
  // changes to foreign_keys inside a transaction, so verify it before BEGIN.
  try {
    db.exec('PRAGMA foreign_keys = OFF')
    if (db.get<{ foreign_keys: number }>('PRAGMA foreign_keys')?.foreign_keys !== 0) {
      throw new Error('知识库升级必须在事务外启动')
    }
    db.transaction(() => {
      db.exec('CREATE TABLE IF NOT EXISTS schema_migrations(version INTEGER PRIMARY KEY, applied_at INTEGER NOT NULL)')
      // Another opener may have upgraded the vault while we waited for the write lock.
      const version = schemaVersion(db)
      for (const [index, sql] of migrations.entries()) {
        if (index < version) continue
        db.exec(sql)
        db.run('INSERT INTO schema_migrations VALUES (?, ?)', index + 1, Date.now())
      }
      if (db.get('PRAGMA foreign_key_check')) throw new Error('知识库外键校验失败，已取消升级')
    })
  } finally {
    db.exec('PRAGMA foreign_keys = ON')
  }
}
