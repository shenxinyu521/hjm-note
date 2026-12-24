# Milestone 0 Specification — Engineering Foundation & Desktop Shell

## 1. Goal

Build the rock-solid engineering foundation and a genuinely Tier-1 macOS desktop application shell for **HJM·NOTE**:
- Electron + `electron-vite` + React 19 + TypeScript strict + Tailwind CSS v4 + `motion` + Radix UI + `cmdk` + Zustand.
- Complete **Local-First Vault** lifecycle (default vault auto-initialized on first launch + switch/create vault directory) with **SQLite WAL + FTS5** schema ready for M0–M5.
- Seeded rich welcome content so first launch immediately showcases HJM·NOTE's refined typography, document hierarchy, tags, and instant search.
- Adaptive 3-pane desktop workbench with multi-tab bar, collapsible left sidebar & right inspector (spring-animated), `⌘K` Command Palette, `⌘O` Quick Switcher, instant FTS5 search modal (`⌘⇧F`), Theme Switcher (`warm-paper` / `crisp-light` / `deep-obsidian`), Focus Mode (`⌘⇧\`), and basic live document creation / title & body editing (which M1 will upgrade to the full TipTap block editor).
- Full automated verification: Vitest unit/integration suite + Playwright Electron E2E smoke test.

---

## 2. Exact Project Layout

```text
HJM·NOTE/
├── AGENTS.md
├── package.json
├── tsconfig.json
├── tsconfig.node.json
├── tsconfig.web.json
├── electron.vite.config.ts
├── vitest.config.ts
├── playwright.config.ts
├── docs/
│   ├── DESIGN_SYSTEM.md
│   └── specs/
│       └── M0-foundation.md
├── src/
│   ├── shared/
│   │   ├── ids.ts               # UUIDv7 generator + fractional indexing helper
│   │   ├── types.ts             # Domain types: Vault, Document, Block, Tag, Link, Database, Canvas, Snapshot, SearchResult, AppSettings
│   │   └── ipc.ts               # Strongly-typed IPC channel names, request/response contracts, HjmNoteApi interface
│   ├── main/
│   │   ├── index.ts             # Electron app lifecycle, BrowserWindow (hiddenInset macOS chrome), menu, single instance
│   │   ├── vault/
│   │   │   ├── vaultManager.ts  # Vault init, switch, recent vaults persisted in app userData, config.json, assets/ dir
│   │   │   └── seed.ts          # Idempotent welcome vault seeder (Welcome guide, Architecture note, Daily note, nested subpages, tags)
│   │   ├── db/
│   │   │   ├── connection.ts    # node:sqlite DatabaseSync wrapper (WAL, foreign_keys, busy_timeout, transaction helper)
│   │   │   ├── migrations.ts    # Versioned SQL migrations (v1 full M0-M5 backbone + FTS5 trigram & unicode61 virtual tables)
│   │   │   └── repositories/
│   │   │       ├── documentRepo.ts # Document + Block CRUD, tree ordering, soft delete/restore, favorites, FTS5 indexing
│   │   │       └── searchRepo.ts   # Hybrid FTS5 (trigram + unicode61) + short-CJK LIKE search with highlighted snippets
│   │   └── ipc/
│   │       └── registerHandlers.ts # Register all typed ipcMain handlers cleanly
│   ├── preload/
│   │   └── index.ts             # contextBridge.exposeInMainWorld('hjmnote', api)
│   └── renderer/
│       ├── index.html
│       ├── main.tsx
│       ├── App.tsx
│       ├── styles/
│       │   ├── tokens.css       # OKLCH semantic tokens for warm-paper, crisp-light, deep-obsidian
│       │   └── globals.css      # Tailwind v4 import, typography, drag-region utilities, custom scrollbars
│       ├── stores/
│       │   └── workspaceStore.ts # Zustand store: vault info, document tree, open tabs, active tab, sidebar/inspector/focus state, theme, modals
│       └── components/
│           ├── Titlebar.tsx         # 38px macOS-aware chrome, traffic light clearance, tabs, pane actions
│           ├── LeftSidebar.tsx      # Vault header, Quick nav (Search/Daily/Favorites/Trash), collapsible nested document tree, tags, theme toggle
│           ├── RightInspector.tsx   # Contextual panel: Page Info, Outline preview, Backlinks placeholder, Vault DB Stats
│           ├── DocumentStage.tsx    # Editorial page surface (cover/icon header, title input, clean M0 content editor with auto-save + status badge)
│           ├── CommandPalette.tsx   # cmdk-powered ⌘K Command Palette & ⌘O Quick Switcher
│           ├── SearchModal.tsx      # ⌘⇧F Instant FTS5 Search dialog with snippet highlighting & keyboard nav
│           └── VaultSwitcherModal.tsx # Create/Open/Switch local Vault dialog
└── tests/
    ├── unit/
    │   ├── ids.test.ts
    │   ├── vaultAndDb.test.ts   # Vault init, migrations, seed idempotency, doc/block CRUD, trash/restore, favorites
    │   └── search.test.ts       # English, multi-char Chinese (trigram), and 1-2 char Chinese fallback search
    └── e2e/
        └── app.spec.ts          # Electron launch, window visible, seed docs rendered, create doc, search Chinese/English, theme toggle, capture screenshots
```

---

## 3. SQLite Schema Backbone (Migration v1)

Implemented via Node's built-in `node:sqlite` (`DatabaseSync`), pragmas:
```sql
PRAGMA journal_mode = WAL;
PRAGMA synchronous = NORMAL;
PRAGMA foreign_keys = ON;
PRAGMA busy_timeout = 5000;
```

Core tables to create in Migration v1 (so M1–M5 build directly on top without destructive churn):
1. `schema_migrations(version INTEGER PRIMARY KEY, applied_at INTEGER NOT NULL)`
2. `documents`:
   - `id TEXT PRIMARY KEY` (UUIDv7)
   - `parent_id TEXT REFERENCES documents(id) ON DELETE SET NULL`
   - `kind TEXT NOT NULL DEFAULT 'page'` (`'page' | 'daily' | 'database_row' | 'template'`)
   - `title TEXT NOT NULL DEFAULT ''`
   - `icon TEXT` (emoji or icon token)
   - `cover TEXT` (optional cover token/asset path)
   - `rank TEXT NOT NULL` (fractional index for sibling ordering)
   - `is_favorite INTEGER NOT NULL DEFAULT 0`
   - `is_pinned INTEGER NOT NULL DEFAULT 0`
   - `word_count INTEGER NOT NULL DEFAULT 0`
   - `plain_text TEXT NOT NULL DEFAULT ''`
   - `content_json TEXT NOT NULL DEFAULT '{}'` (ProseMirror/Block AST JSON; M0 stores clean structured paragraph blocks)
   - `revision INTEGER NOT NULL DEFAULT 1`
   - `created_at INTEGER NOT NULL`
   - `updated_at INTEGER NOT NULL`
   - `deleted_at INTEGER` (NULL = active; timestamp = in trash)
3. `blocks`:
   - `id TEXT PRIMARY KEY` (UUIDv7)
   - `doc_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE`
   - `parent_block_id TEXT`
   - `type TEXT NOT NULL`
   - `rank TEXT NOT NULL`
   - `content_json TEXT NOT NULL`
   - `plain_text TEXT NOT NULL DEFAULT ''`
   - `revision INTEGER NOT NULL DEFAULT 1`
   - `created_at INTEGER NOT NULL`
   - `updated_at INTEGER NOT NULL`
   - `deleted_at INTEGER`
4. `tags(id TEXT PRIMARY KEY, name TEXT NOT NULL UNIQUE, color TEXT, created_at INTEGER NOT NULL)`
5. `document_tags(doc_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE, tag_id TEXT NOT NULL REFERENCES tags(id) ON DELETE CASCADE, PRIMARY KEY (doc_id, tag_id))`
6. `links(id TEXT PRIMARY KEY, source_doc_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE, source_block_id TEXT, target_doc_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE, target_block_id TEXT, kind TEXT NOT NULL DEFAULT 'wikilink', created_at INTEGER NOT NULL)`
7. `databases(id TEXT PRIMARY KEY, doc_id TEXT REFERENCES documents(id) ON DELETE SET NULL, title TEXT NOT NULL, icon TEXT, description TEXT, revision INTEGER NOT NULL DEFAULT 1, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, deleted_at INTEGER)`
8. `database_properties(id TEXT PRIMARY KEY, database_id TEXT NOT NULL REFERENCES databases(id) ON DELETE CASCADE, name TEXT NOT NULL, type TEXT NOT NULL, config_json TEXT NOT NULL DEFAULT '{}', rank TEXT NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL)`
9. `database_views(id TEXT PRIMARY KEY, database_id TEXT NOT NULL REFERENCES databases(id) ON DELETE CASCADE, name TEXT NOT NULL, type TEXT NOT NULL, config_json TEXT NOT NULL DEFAULT '{}', rank TEXT NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL)`
10. `database_rows(id TEXT PRIMARY KEY, database_id TEXT NOT NULL REFERENCES databases(id) ON DELETE CASCADE, doc_id TEXT NOT NULL UNIQUE REFERENCES documents(id) ON DELETE CASCADE, rank TEXT NOT NULL, values_json TEXT NOT NULL DEFAULT '{}', created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, deleted_at INTEGER)`
11. `canvases(id TEXT PRIMARY KEY, parent_id TEXT REFERENCES documents(id) ON DELETE SET NULL, title TEXT NOT NULL, icon TEXT, viewport_json TEXT NOT NULL DEFAULT '{}', revision INTEGER NOT NULL DEFAULT 1, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, deleted_at INTEGER)`
12. `canvas_nodes(id TEXT PRIMARY KEY, canvas_id TEXT NOT NULL REFERENCES canvases(id) ON DELETE CASCADE, kind TEXT NOT NULL, x REAL NOT NULL, y REAL NOT NULL, width REAL NOT NULL, height REAL NOT NULL, z_index INTEGER NOT NULL DEFAULT 0, ref_doc_id TEXT, ref_block_id TEXT, data_json TEXT NOT NULL DEFAULT '{}', updated_at INTEGER NOT NULL)`
13. `canvas_edges(id TEXT PRIMARY KEY, canvas_id TEXT NOT NULL REFERENCES canvases(id) ON DELETE CASCADE, source_node_id TEXT NOT NULL, target_node_id TEXT NOT NULL, label TEXT, style_json TEXT NOT NULL DEFAULT '{}', updated_at INTEGER NOT NULL)`
14. `assets(id TEXT PRIMARY KEY, sha256 TEXT NOT NULL UNIQUE, filename TEXT NOT NULL, mime_type TEXT NOT NULL, size_bytes INTEGER NOT NULL, rel_path TEXT NOT NULL, created_at INTEGER NOT NULL)`
15. `snapshots(id TEXT PRIMARY KEY, doc_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE, title TEXT NOT NULL, content_json TEXT NOT NULL, plain_text TEXT NOT NULL, reason TEXT NOT NULL DEFAULT 'auto', created_at INTEGER NOT NULL)`
16. **Full-Text Search Virtual Tables**:
    - `documents_fts_trigram USING fts5(doc_id UNINDEXED, title, plain_text, tokenize='trigram')`
    - `documents_fts_unicode USING fts5(doc_id UNINDEXED, title, plain_text, tokenize='unicode61')`
    - Maintained transactionally inside `documentRepo` whenever a document is created, updated, soft-deleted, or restored.

---

## 4. Typed IPC Contract (`window.hjmnote`)

Expose via `preload/index.ts` (never raw `ipcRenderer`):
- `vault.getStatus()` → `{ activeVault, recentVaults, stats: { documentCount, blockCount, tagCount, dbSizeBytes } }`
- `vault.openDirectoryDialog()` → `string | null`
- `vault.switchVault(vaultPath: string)` → `VaultStatus`
- `vault.createVault(vaultPath: string, name?: string)` → `VaultStatus`
- `documents.listTree(includeTrash?: boolean)` → `DocumentSummary[]`
- `documents.get(id: string)` → `DocumentDetail | null`
- `documents.create(input: CreateDocumentInput)` → `DocumentDetail`
- `documents.update(id: string, patch: UpdateDocumentInput)` → `DocumentDetail`
- `documents.softDelete(id: string)` → `{ ok: true }`
- `documents.restore(id: string)` → `DocumentDetail`
- `documents.permanentDelete(id: string)` → `{ ok: true }`
- `tags.list()` → `TagWithCount[]`
- `search.query(q: string, options?: SearchOptions)` → `SearchHit[]`
- `settings.get()` / `settings.update(patch)` → `AppSettings` (theme, fontFamily, fullWidth, sidebarWidth, inspectorOpen)
- `window.getPlatform()` → `{ platform, isMac }`

---

## 5. M0 Desktop UI Requirements (Tier-1 Craft)

1. **Window & Chrome**:
   - `width: 1360, height: 860, minWidth: 960, minHeight: 620`
   - macOS: `titleBarStyle: 'hiddenInset'`, `trafficLightPosition: { x: 15, y: 12 }`, `vibrancy: 'sidebar'` (with clean opaque/translucent token styling).
   - Allow Playwright E2E to pass `HJM_VAULT_DIR` env var so E2E tests always use an isolated temp Vault directory without touching user data!
2. **Three-Pane Adaptive Workspace**:
   - **Left Sidebar (`256px` default, spring collapse via `⌘\`)**:
     - Top Vault selector pill (shows Vault name + subtle local indicator, opens `VaultSwitcherModal`) + quick New Page button (`⌘N`).
     - Search trigger bar (`搜索文档与内容…` with `⌘⇧F` kbd chip).
     - Compact Quick Links: `欢迎总览 / 全部文档`, `今日日记`, `收藏夹`, `回收站` (with badge count).
     - Nested collapsible Document Tree with expand chevrons, page icons, hover `+` (create child page) & `•••` menu (favorite / delete), active warm highlight.
     - Tags section showing clickable tags with counts (filtering/highlighting).
     - Bottom minimal bar: Theme quick-cycle button (`纸感浅色` / `极简白` / `深邃暗黑`) + Vault status indicator (`本地已保存`).
   - **Center Stage**:
     - Multi-Tab Bar (`38px` height, draggable background, smooth `layoutId` active tab underline/pill, close tab button, `+` new tab button, right-side Focus Mode `⌘⇧\` & Right Inspector toggle buttons).
     - Editorial Document Canvas (`max-w-[740px]` centered, generous breathing room, page breadcrumb, emoji icon picker pill, title input with editorial H0 scale, tags strip, clean M0 auto-saving markdown/block textarea preview with live word count, updated timestamp, and "Saved locally" micro-indicator — cleanly architected as a swappable `<EditorSurface />` ready for M1's TipTap upgrade).
   - **Right Contextual Inspector (`280px`, spring collapsible)**:
     - Tabs: `大纲` (auto-extracted Markdown headings from current doc), `连接` (backlinks preview + M2 roadmap hook), `信息` (word count, char count, creation/update times, document UUIDv7, revision, local Vault DB stats).
3. **Command Palette (`⌘K`) & Quick Switcher (`⌘O`)**:
   - Built with `cmdk` + `motion` spring modal entrance + frosted backdrop.
   - Instant actions: New Document, New Sub-page, Toggle Sidebar, Toggle Inspector, Toggle Focus Mode, Switch Theme (Warm Paper / Crisp Light / Deep Obsidian), Switch Vault, Open Search, Jump to any Document.
4. **Instant Global Search (`⌘⇧F`)**:
   - Debounced (`60ms`) query against `window.hjmnote.search.query`, displaying matched title, highlighted snippet, keyboard Up/Down + Enter to open in active tab.

---

## 6. Acceptance Criteria

1. `pnpm typecheck` passes with zero errors (`tsc --noEmit`).
2. `pnpm test` (Vitest) passes 100%, testing:
   - UUIDv7 monotonicity & fractional indexing
   - Vault directory creation (`.hjmnote/vault.db`, `assets/`, `config.json`) & idempotent welcome seeding
   - Document CRUD, nested parent-child tree, favorites, soft delete & restore
   - Hybrid FTS5 search: English words, multi-char Chinese (`双链`, `本地优先`, `多维数据库`), and 1-2 char Chinese fallback (`块`, `笔记`)
3. `pnpm build` (`electron-vite build`) produces clean main, preload, and renderer bundles with zero warnings/errors.
4. Playwright Electron E2E test launches the real built desktop app against a temp vault (`HJM_VAULT_DIR`), verifies seeded documents load, creates a new note, searches in Chinese & English, toggles theme (`warm-paper` and `deep-obsidian`), opens Command Palette (`⌘K`), and saves high-DPI verification screenshots to `artifacts/m0/` (gitignored) for visual QA.
