# Wave 3 Track 2 Specification — Local Version History & Zero-Lock-In Import/Export (`W3-portability`)

## 1. Mission

Deliver HJM·NOTE's **Local-First Data Sovereignty & Safety Net**:
1. **Local Version History (`snapshots`)**: Automatic throttled snapshots + manual named checkpoints, pure-TypeScript line Diff engine, side-by-side/unified visual Diff viewer, and safe one-click Restore (which snapshots current state first so you can never lose work!).
2. **Obsidian & Notion Migration Importer**: Import an entire local folder of Markdown files (Obsidian Vault or Notion Markdown + CSV export) — preserving folder hierarchy as nested documents, parsing YAML frontmatter & `#tags`, copying local image attachments into SHA-256 `assets/` (rewriting links to `hjm-asset://`), converting `.csv` files into real Multi-View Databases, and rebuilding FTS5 + bidirectional links!
3. **Zero-Lock-In Exporters**:
   - **Full Vault Portable Markdown Export** (YAML frontmatter, clean `.md` tree, standard `[[WikiLinks]]`, relative `assets/` copies).
   - **Single Document Export** to **Markdown (`.md`)**, **Standalone Styled Editorial HTML (`.html`)**, and **Print-Grade PDF (`.pdf`)** (via Electron `BrowserWindow.webContents.printToPDF` helper cleanly injected in main).

Read `AGENTS.md` and `docs/DESIGN_SYSTEM.md` (especially Section 6). No new npm dependencies required — pure TypeScript + Node built-ins + existing deps (`zod`, `motion`, `lucide-react`, `@radix-ui/react-dialog`).

---

## 2. STRICT Parallel Ownership Boundary (ZERO MERGE CONFLICTS)

You are running in parallel with 2 other Wave 3 Codex Worktree threads.
- **ONLY create/edit files inside these paths**:
  - `src/shared/contracts/portability.ts`
  - `src/main/features/portability/**`
  - `src/renderer/features/portability/**`
  - `tests/unit/portability*.test.ts`
- **NEVER touch**: `package.json`, `pnpm-lock.yaml`, `src/main/index.ts`, `src/main/ipc/registerHandlers.ts`, `src/main/vault/*`, `src/main/db/*`, `src/preload/index.ts`, `src/shared/ipc.ts`, `src/shared/types.ts`, `src/renderer/App.tsx`, `src/renderer/components/*`, or `src/renderer/stores/*`.

---

## 3. Shared Contract (`src/shared/contracts/portability.ts`)

Export pure TypeScript types, Zod validators, and pure conversion/diff engines:
- **Version History Types**:
  - `SnapshotSummary`: `{ id: string; docId: string; title: string; reason: 'auto' | 'manual' | 'pre_restore' | 'import'; wordCount: number; createdAt: number }`
  - `SnapshotDetail`: `SnapshotSummary & { plainText: string; content: unknown }`
  - `DiffLine`: `{ kind: 'equal' | 'add' | 'remove'; text: string; oldLine?: number; newLine?: number }`
  - `DiffResult`: `{ lines: DiffLine[]; addedCount: number; removedCount: number }`
  - Pure **`computeLineDiff(before: string, after: string): DiffResult`** (efficient LCS/Myers line diff with bounded matrix safety for huge files!).
- **Markdown / Frontmatter / CSV / HTML Pure Converters**:
  - `richDocToMarkdown(doc: unknown, fallbackPlainText: string, assetPathMap?: Map<string, string>): string` — converts TipTap rich JSON (headings, lists, tasks, callouts, toggles, columns, code blocks, math, mermaid, tables, images, wikilinks, block refs, transclusions) cleanly into standard readable Markdown!
  - `parseFrontmatter(raw: string): { attributes: Record<string, string | string[]>; body: string }`
  - `parseCsvTable(csv: string): { headers: string[]; rows: string[][] }` (RFC 4180 compliant: quoted fields, escaped quotes, embedded commas/newlines, UTF-8 BOM stripping!).
  - `renderStandaloneHtml(input: { title: string; markdown: string; tags: string[]; updatedAt: number; theme?: 'warm-paper' | 'crisp-light' }): string` (strict HTML escaping, zero XSS, gorgeous print-ready editorial typography CSS embedded!).
- **Portability IPC Contract (`PortabilityIpcContract`)**:
  - `'history:list': (docId: string) => SnapshotSummary[]`
  - `'history:get': (snapshotId: string) => SnapshotDetail | null`
  - `'history:create': (input: { docId: string; reason?: 'auto' | 'manual'; label?: string }) => SnapshotSummary | null`
  - `'history:restore': (snapshotId: string) => DocumentDetail`
  - `'portability:importFolder': (input: { sourceDir: string; mode?: 'auto' | 'obsidian' | 'notion' }) => ImportReport` (`{ importedDocs, importedDatabases, importedAssets, skippedFiles, warnings }`)
  - `'portability:exportVaultMarkdown': (input: { targetDir: string }) => ExportReport` (`{ exportedDocs, exportedAssets, targetDir }`)
  - `'portability:exportDocument': (input: { docId: string; format: 'markdown' | 'html' | 'pdf'; targetPath: string }) => { filePath: string; bytes: number }`
- Export `portabilityArgValidators` (Zod schemas).

---

## 4. Main Process Services (`src/main/features/portability/`)

1. **`snapshotService.ts`**:
   - Uses existing `snapshots` table via `VaultManager` (`manager.db`, `manager.documents`).
   - `captureSnapshot(manager, input)`: skips creating duplicate `auto` snapshot if `plain_text` + `title` match latest snapshot OR if an `auto` snapshot was already captured within the last 3 minutes (throttling prevents bloat!), while `manual` / `pre_restore` always persist; prunes oldest `auto` snapshots beyond 60 per document while preserving `manual` checkpoints.
   - `restoreSnapshot(manager, snapshotId)`: atomically captures a `pre_restore` safety snapshot of current doc state first, restores title/content/plainText/blocks + FTS5 + `syncDocumentLinks`, and returns fresh `DocumentDetail`!
2. **`importExportService.ts`**:
   - **`importFolder(manager, input)`**:
     - Safely walks `sourceDir` (ignoring `.git`, `.obsidian`, `.hjmnote`, `.DS_Store`, `node_modules`, never following symlinks outside `sourceDir`).
     - Strips Notion's trailing 32-hex ID suffix from folder/file names in `notion`/`auto` mode when appropriate, builds nested parent-child `documents` matching directory tree, parses YAML frontmatter & inline `#tags`, imports referenced local image files via `AssetService` (SHA-256 deduplicated!) and rewrites `![alt](relative.png)` / `![[image.png]]` to `hjm-asset://<id>`, imports `.csv` tables via `DatabaseRepo` into real Multi-View Databases, and runs `syncDocumentLinks` across all imported docs!
   - **`exportVaultMarkdown(manager, input)`**:
     - Exports all active documents into clean sanitized folder/file hierarchy with YAML frontmatter (`id`, `title`, `tags`, `created`, `updated`), converts rich JSON via `richDocToMarkdown`, copies referenced vault assets into `<targetDir>/assets/` with relative Markdown image paths, and handles filename collisions cleanly.
   - **`exportDocument(manager, input, renderPdf?)`**:
     - Supports `'markdown'`, `'html'`, and `'pdf'` (injectable `renderPdf(html: string) => Promise<Buffer>` callback so unit tests run cleanly in pure Node while Electron main passes a hidden offscreen `BrowserWindow` + `webContents.printToPDF({ printBackground: true, margins: { ... } })` helper!).
3. **`index.ts`**: Exports `SnapshotService`, `ImportExportService`, `renderHtmlToPdf`, `createPortabilityHandlers(manager, deps)`.

---

## 5. Renderer Feature (`src/renderer/features/portability/`)

**CRITICAL VISUAL QUALITY BAR**: Strictly follow `docs/DESIGN_SYSTEM.md` Section 6 — achieve **Craft × Linear** editorial clarity:
1. **`VersionHistoryPanel.tsx`** (mounts inside Right Inspector or Modal):
   - Chronological timeline list with subtle vertical connector line, badge differentiating `自动快照` vs `手动里程碑` vs `恢复前备份`, relative & exact timestamps (`tabular-nums`), word count delta, and a crisp `"创建快照"` button.
   - Clicking any snapshot opens a clean **Visual Diff Preview** (calm low-chroma OKLCH green/rose additions & removals — never harsh neon red/green!) with `"对比当前版本"` toggle and `"恢复到此版本"` confirmation action!
2. **`ImportExportModal.tsx`** (`Radix Dialog` + `motion` `SPRING_MODAL` + frosted backdrop):
   - Segmented tabs (`导入知识库` / `导出当前文档` / `导出全库备份`) with `layoutId` spring indicator.
   - **Import tab**: Choose source format (`自动识别` / `Obsidian Vault` / `Notion 导出包`), folder picker trigger (using injected `pickDirectory`), clean summary cards showing imported documents / databases / assets / warnings.
   - **Export Document tab**: 3 visual format cards (**Markdown `.md`** / **精美网页 `.html`** / **印刷级 `.pdf`**) + save path trigger + instant completion toast.
   - **Full Vault Export tab**: One-click export of entire local Vault to portable Markdown + assets folder with clear "零数据锁定" reassurance copy.
3. **Zero raw browser controls, zero hardcoded hex colors, flawless OKLCH contrast in all 3 themes.**

---

## 6. Verification Checklist

1. `export PATH="/usr/local/share/nvm/versions/node/v24.19.0/bin:$PATH"`
2. `pnpm typecheck` passes with **0 errors** (zero `any`, zero renderer boundary violations).
3. Comprehensive Vitest tests in `tests/unit/portability.test.ts`:
   - `computeLineDiff`: insertions, deletions, modifications, identical text, Chinese text.
   - `parseFrontmatter`, `parseCsvTable` (quoted commas, escaped quotes, multiline cells, BOM), `richDocToMarkdown` (headings, callouts, code blocks, math, task lists, tables, wikilinks, images), `renderStandaloneHtml` (XSS escaping!).
   - `SnapshotService`: auto throttling, manual checkpoints, pruning, safe `pre_restore` backup + full restore with FTS5 reindex.
   - `ImportExportService`: end-to-end Obsidian/Notion folder import (nested folders + frontmatter + tags + local PNG asset deduplication + CSV → Database + WikiLinks synced) AND full Vault Markdown export round-trip + single-doc Markdown/HTML/PDF export!
4. `pnpm test` passes 100% (all 214 existing tests + your new tests).
5. `pnpm build` passes cleanly.
6. Confirm `git status` shows ONLY files within your allowed paths. Do NOT commit.
