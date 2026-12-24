import type { Connection } from './connection'

const metadata = `
  revision INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  deleted_at INTEGER`

const v1 = `
  CREATE TABLE documents (
    id TEXT PRIMARY KEY,
    -- Stable even across VACUUM. Both FTS tables share this internal numeric key.
    search_rowid INTEGER NOT NULL UNIQUE,
    parent_id TEXT REFERENCES documents(id) ON DELETE SET NULL,
    kind TEXT NOT NULL DEFAULT 'page' CHECK(kind IN ('page','daily','database_row','template')),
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
  );
  CREATE INDEX document_tree ON documents(parent_id, deleted_at, rank);
  CREATE INDEX document_trash ON documents(deleted_at);
  CREATE UNIQUE INDEX daily_document ON documents(daily_key)
    WHERE daily_key IS NOT NULL AND deleted_at IS NULL;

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

const migrations = [v1]

export function migrate(db: Connection) {
  db.transaction(() => {
    db.exec('CREATE TABLE IF NOT EXISTS schema_migrations(version INTEGER PRIMARY KEY, applied_at INTEGER NOT NULL)')
    const applied = db.all<{ version: number }>('SELECT version FROM schema_migrations ORDER BY version')
    if (applied.length > migrations.length || applied.some((entry, i) => entry.version !== i + 1)) {
      throw new Error('知识库版本不受支持，请使用兼容的 HJM·NOTE 版本打开')
    }
    for (const [index, sql] of migrations.entries()) {
      if (index < applied.length) continue
      db.exec(sql)
      db.run('INSERT INTO schema_migrations VALUES (?, ?)', index + 1, Date.now())
    }
  })
}
