# Wave 3 Track 3 Specification — Global Quick Capture, Custom CSS/Plugins v1, Vault Health & Packaging (`W3-desktop`)

## 1. Mission

Complete HJM·NOTE's **Flagship Native macOS Desktop Ecosystem & Extensibility**:
1. **Global Quick Capture (`⌘⇧N` / Configurable)**: Standalone frameless frosted-glass capture window (Raycast / Spotlight feel) — capture fleeting ideas from anywhere on macOS and append straight to Today's Daily Note, Inbox (`灵感收集箱`), or a new document with tags!
2. **Custom CSS Snippets & Plugin System (v1)**: Local `<Vault>/.hjmnote/snippets/*.css` live theme/style snippets + `<Vault>/.hjmnote/plugins/<id>/manifest.json` sandboxed plugin registry (allowing declarative themes, custom Command Palette actions, and status badges with toggle enable/disable and error isolation).
3. **Settings & Appearance Center (`AppearancePluginsModal`)**: Unified luxury Preferences studio covering Appearance (3 themes, font family, full width, custom CSS snippets toggle & live editor), Plugins management, Quick Capture shortcut & default target, and **Vault Maintenance / Health** (FTS5 rebuild, link graph re-sync, SQLite `VACUUM` + integrity check).
4. **macOS Packaging Blueprint**: Clean `electron-builder` configuration template (`build/electron-builder.yml` or module helper) and packaging documentation ready for final release `.dmg` builds (without touching `package.json` in this parallel worktree).

Read `AGENTS.md` and `docs/DESIGN_SYSTEM.md` (especially Section 6). No new npm dependencies required.

---

## 2. STRICT Parallel Ownership Boundary (ZERO MERGE CONFLICTS)

You are running in parallel with 2 other Wave 3 Codex Worktree threads.
- **ONLY create/edit files inside these paths**:
  - `src/shared/contracts/desktop.ts`
  - `src/main/features/desktop/**`
  - `src/renderer/features/desktop/**`
  - `tests/unit/desktop*.test.ts`
- **NEVER touch**: `package.json`, `pnpm-lock.yaml`, `src/main/index.ts`, `src/main/ipc/registerHandlers.ts`, `src/main/vault/*`, `src/main/db/*`, `src/preload/index.ts`, `src/shared/ipc.ts`, `src/shared/types.ts`, `src/renderer/App.tsx`, `src/renderer/components/*`, or `src/renderer/stores/*`.

---

## 3. Shared Contract (`src/shared/contracts/desktop.ts`)

Export pure TypeScript types and Zod validators:
- **Quick Capture Types**:
  - `CaptureTarget = 'daily' | 'inbox' | 'new_page'`
  - `QuickCaptureInput`: `{ content: string; title?: string; target: CaptureTarget; tagNames?: string[] }`
  - `QuickCaptureResult`: `{ docId: string; title: string; target: CaptureTarget; appendedAt: number }`
- **CSS Snippets & Plugins v1 Types**:
  - `CssSnippet`: `{ id: string; name: string; filename: string; enabled: boolean; css: string; updatedAt: number }`
  - `PluginCommandContribution`: `{ id: string; label: string; description?: string; action: { type: 'insert_text' | 'create_note' | 'open_daily' | 'toggle_theme'; payload?: string } }`
  - `PluginManifest`: `{ id: string; name: string; version: string; author?: string; description?: string; styles?: string; commands?: PluginCommandContribution[] }`
  - `InstalledPlugin`: `{ manifest: PluginManifest; enabled: boolean; css?: string; error?: string; dirPath: string }`
- **Vault Health & Preferences**:
  - `DesktopPreferences`: `{ quickCaptureShortcut: string; defaultCaptureTarget: CaptureTarget; enabledSnippets: string[]; enabledPlugins: string[] }`
  - `VaultHealthReport`: `{ integrityOk: boolean; sqliteEngine: string; documentCount: number; blockCount: number; linkCount: number; assetCount: number; orphanedAssets: number; dbSizeBytes: number; checkedAt: number }`
  - `VaultMaintenanceResult`: `{ rebuiltFtsDocs: number; resyncedLinkDocs: number; reclaimedBytes: number; health: VaultHealthReport }`
- **Desktop IPC Contract (`DesktopIpcContract`)**:
  - `'desktop:quickCapture': (input: QuickCaptureInput) => QuickCaptureResult`
  - `'desktop:getPreferences': () => DesktopPreferences`
  - `'desktop:updatePreferences': (patch: Partial<DesktopPreferences>) => DesktopPreferences`
  - `'desktop:listSnippets': () => CssSnippet[]`
  - `'desktop:saveSnippet': (input: { name: string; css: string; enabled?: boolean }) => CssSnippet`
  - `'desktop:toggleSnippet': (input: { id: string; enabled: boolean }) => CssSnippet[]`
  - `'desktop:deleteSnippet': (id: string) => CssSnippet[]`
  - `'desktop:listPlugins': () => InstalledPlugin[]`
  - `'desktop:togglePlugin': (input: { id: string; enabled: boolean }) => InstalledPlugin[]`
  - `'desktop:checkVaultHealth': () => VaultHealthReport`
  - `'desktop:runVaultMaintenance': () => VaultMaintenanceResult`
- Export `desktopArgValidators` (Zod schemas) + `sanitizeCustomCss(css: string): string` (strips `@import` external network leaks / `url(http...)` so local CSS snippets remain offline-safe and sandboxed!).

---

## 4. Main Process Services (`src/main/features/desktop/`)

1. **`quickCaptureService.ts`**:
   - `submitQuickCapture(manager: VaultManager, input: QuickCaptureInput)`:
     - `'daily'`: uses `openOrCreateDaily(manager, localDateKey())` and cleanly appends `- **HH:mm** <content>` (plus tags if provided) in an atomic transaction + reindexes FTS5 & links!
     - `'inbox'`: finds active document titled `灵感收集箱` (or creates it cleanly if absent) and appends the timestamped capture note!
     - `'new_page'`: creates a fresh document with title/content/tags.
   - Exports `createQuickCaptureWindow(options)` helper (frameless, transparent/vibrancy, alwaysOnTop, `width: 580, height: 260`, loads `#quick-capture` hash route, hides smoothly on blur/Esc) + `registerQuickCaptureShortcut(shortcut, toggleFn)` helper so `src/main/index.ts` wires global `⌘⇧N` in 3 lines during integration!
2. **`extensionsService.ts`**:
   - Manages `<Vault>/.hjmnote/snippets/*.css` (with strict safe filename validation — zero path traversal, max 100 KB per snippet, `sanitizeCustomCss` applied) and `<Vault>/.hjmnote/plugins/<dir>/manifest.json` (validating schema via Zod; invalid plugins never crash — they surface a clean `error` message in `InstalledPlugin`!).
   - Persists `DesktopPreferences` cleanly inside `vault_settings` or `<Vault>/.hjmnote/desktop-prefs.json` atomically.
   - Provides 1 built-in starter CSS snippet template option (e.g., `"极简专注居中排版"` / `"暖金引用强调"`) users can create in 1 click from Settings.
3. **`healthService.ts`**:
   - `checkVaultHealth(manager)`: runs `PRAGMA integrity_check`, counts documents/blocks/links/assets, checks for orphaned asset files, reports exact DB size & engine.
   - `runVaultMaintenance(manager)`: rebuilds BOTH FTS5 virtual tables (`documents_fts_trigram` & `documents_fts_unicode`) for all active documents, re-syncs all document links via `syncDocumentLinks`, checkpoints WAL (`PRAGMA wal_checkpoint(TRUNCATE)`), runs `VACUUM`, and returns reclaimed bytes + fresh health report!
4. **`index.ts`**: Exports `QuickCaptureService`, `ExtensionsService`, `HealthService`, `createQuickCaptureWindow`, `registerQuickCaptureShortcut`, `createDesktopHandlers(manager)`.

---

## 5. Renderer Feature (`src/renderer/features/desktop/`)

**CRITICAL VISUAL QUALITY BAR**: Strictly follow `docs/DESIGN_SYSTEM.md` Section 6 — achieve **Raycast × macOS Settings × Craft** craftsmanship:
1. **`QuickCaptureSurface.tsx`**:
   - Ultra-clean Spotlight/Raycast-style floating capture composer (`560px` wide, frosted elevated surface, auto-focused textarea with `⌘↵` instant submit, segmented pill target selector: `今日日记` / `灵感收集箱` / `新建文档`, quick `#标签` chips, subtle `已保存至今日日记 ✓` confirmation micro-animation via `motion/react` `SPRING_SNAPPY`!).
   - Works BOTH inside the standalone `#quick-capture` Electron window AND as an inline modal inside the main app (so E2E & users can invoke it seamlessly either way!).
2. **`SettingsModal.tsx`** (`Appearance & Extensions Studio`):
   - Crisp two-column macOS Preferences layout (`200px` left nav rail + spacious right panel) with `motion` `SPRING_MODAL` entrance & frosted backdrop:
     - **外观与排版**：3 套主题视觉卡片预览（`纸感浅色` / `极简白` / `深邃暗黑`）、字体切换（无衬线/衬线/等宽）、全宽阅读开关。
     - **自定义样式（CSS 片段）**：列表启停开关（自定义弹簧 Toggle，零原生 checkbox）、新建/编辑/删除 CSS 片段（等宽代码编辑器 + 实时生效注入 `<style data-hjm-snippets>` + 安全性提示）。
     - **扩展插件（v1）**：展示已安装插件清单（名称、版本、描述、注册命令数量、启停开关、异常隔离提示）以及如何编写本地插件的简洁说明卡片。
     - **速记与快捷键**：默认捕获目标设置、全局快捷键展示与说明。
     - **知识库健康与维护**：展示 SQLite 引擎、完整性状态徽章、文档/块/双链/附件统计与体积，提供一键 **「重建索引与压缩优化」** 按钮（带执行进度与释放空间反馈）。
3. **`useStyleInjector.ts`**: React hook that cleanly mounts/updates `<style id="hjm-custom-styles">` from enabled CSS snippets & enabled plugins (sanitized!).
4. **Zero raw browser controls, zero hardcoded hex colors, flawless OKLCH contrast across all 3 themes.**

---

## 6. Verification Checklist

1. `export PATH="/usr/local/share/nvm/versions/node/v24.19.0/bin:$PATH"`
2. `pnpm typecheck` passes with **0 errors** (zero `any`, zero renderer boundary violations).
3. Comprehensive Vitest tests in `tests/unit/desktop.test.ts`:
   - `sanitizeCustomCss`: strips external `@import` and `url(http...)`, preserves safe OKLCH/var rules.
   - `QuickCaptureService`: appending to today's daily note (idempotent), appending to Inbox (creates if absent), creating new page with tags, verifying FTS5 search finds captured text!
   - `ExtensionsService`: save/list/toggle/delete CSS snippets, path-traversal rejection, valid & malformed plugin manifest loading (fault isolation!).
   - `HealthService`: `checkVaultHealth` integrity check + `runVaultMaintenance` rebuilding FTS5 + resyncing links + VACUUM cleanly.
4. `pnpm test` passes 100% (all 214 existing tests + your new tests).
5. `pnpm build` passes cleanly.
6. Confirm `git status` shows ONLY files within your allowed paths. Do NOT commit.
