# Wave 3 Integration Specification — Final Full-Product Shell Wiring & Release Visual QA (`W3-integration`)

## 1. Mission

All 3 Wave 3 tracks (`W3-canvas`, `W3-portability`, `W3-desktop`) are merged on `main` with **336/336 unit tests passing**.
This is the **final unified integration milestone** that completes **HJM·NOTE V1.0** — connecting the Infinite Whiteboard, Local Version History (Diff/Restore), Obsidian/Notion Import & Portable Export (MD/HTML/PDF), Global `⌘⇧N` Quick Capture Window, Custom CSS Snippets & Plugin API v1, and macOS Preferences Studio directly into the desktop shell, verified by a full Playwright Electron E2E suite + 8 high-DPI Visual QA screenshots!

Read `AGENTS.md`, `docs/DESIGN_SYSTEM.md` (especially Section 6), and inspect the barrel exports of:
- `src/main/features/{canvas,portability,desktop}/index.ts`
- `src/renderer/features/{canvas,portability,desktop}/index.ts`
- `src/shared/contracts/{canvas,portability,desktop}.ts`

---

## 2. Main Process, Global Shortcut, PDF & Typed IPC Wiring

1. **Typed IPC, Zod Validation & Preload (`src/shared/ipc.ts`, `src/shared/validation.ts`, `src/main/ipc/registerHandlers.ts`, `src/preload/index.ts`)**:
   - Extend `IpcContract`, `parseArgs`, `createHandlers`, `HjmNoteApi`, and `preload/index.ts` with all 3 Wave 3 groups:
     - `canvases`: `list`, `get`, `create`, `update`, `delete`, `saveGraph`
     - `history`: `list`, `get`, `create`, `restore`
     - `portability`: `importFolder`, `exportVaultMarkdown`, `exportDocument` (plus `portability:openSaveDialog` or clean native save-file dialog channel if needed by `ImportExportModal` — check exact methods expected by `portability/client.ts` and `desktop/client.ts`!)
     - `desktop`: `quickCapture`, `getPreferences`, `updatePreferences`, `listSnippets`, `saveSnippet`, `toggleSnippet`, `deleteSnippet`, `listPlugins`, `togglePlugin`, `checkVaultHealth`, `runVaultMaintenance`
     - `window`: add `hideQuickCapture` / `openQuickCapture` (matching `DesktopWindowApi` in `src/shared/contracts/desktop.ts`).
   - Compose `withAutomaticSnapshots(manager, ...)` around the shell's synchronous document/editor/row save handlers inside `registerHandlers.ts` so every meaningful edit automatically captures throttled local snapshots!
   - Pass `renderPdf: renderHtmlToPdf` into `createPortabilityHandlers(manager, { renderPdf: renderHtmlToPdf })`.
   - Allow IPC calls from BOTH the main window's `mainFrame` AND the Quick Capture window's `mainFrame` (strictly checking `event.sender === mainContents || event.sender === captureContents` and `event.senderFrame === event.sender.mainFrame`!).
2. **Vault Seeding (`src/main/vault/seed.ts` / `vaultManager.ts`)**:
   - On vault activation (idempotent): call `ensureShowcaseCanvas(manager)` alongside templates & showcase database so every new vault starts with the showcase whiteboard **「知识架构空间板」**.
3. **Desktop Runtime & Global Quick Capture (`src/main/index.ts`)**:
   - Wire `installDesktopRuntime(...)` cleanly so global `⌘⇧N` (configurable, skipped cleanly when `process.env.HJM_DISABLE_GLOBAL_SHORTCUTS === '1'` or E2E isolation if needed, while remaining callable via IPC/menu!) opens the frameless frosted Quick Capture window (`#quick-capture`)!
   - Add native macOS menu items for: `新建白板`, `版本历史`, `导入与导出…`, `闪念速记 (⌘⇧N)`, `偏好设置… (⌘,)`.

---

## 3. Unified Luxury Desktop Shell Wiring (`src/renderer/`)

1. **Standalone Quick Capture Route (`src/renderer/main.tsx` / `App.tsx`)**:
   - If `isQuickCaptureRoute()` (`window.location.hash === '#quick-capture'`), mount `<QuickCaptureSurface standalone />` cleanly inside `<MotionConfig>` without loading the heavy 3-pane shell!
   - In the main window, listen for `BroadcastChannel('hjm-desktop-captured')` to silently refresh the document tree, open daily note / inbox if visible, and vault metadata whenever a Quick Capture is submitted from the standalone window! Also broadcast theme changes over `BroadcastChannel('hjm-desktop-theme')` so the floating Quick Capture window always matches the active OKLCH theme instantly!
2. **Desktop Provider & Live CSS/Plugin Host (`src/renderer/App.tsx`)**:
   - Wrap the workspace in `<DesktopProvider />` (and activate `useStyleInjector()` so enabled custom CSS snippets & enabled plugins apply live and safely!).
   - Mount `<SettingsModal />` (`⌘,`), `<ImportExportModal />`, `<VersionHistoryModal />`, and inline `<QuickCaptureSurface />` modal cleanly when triggered from sidebar / page toolbar / Command Palette / menu!
   - Register plugin-contributed commands (`pluginCommands` / `runPluginCommand`) right into Command Palette (`⌘K`) alongside built-in commands!
3. **Left Sidebar (`src/renderer/components/LeftSidebar.tsx`)**:
   - Add a crisp collapsible **`白板`** section right beside `数据库` listing all vault canvases (starting with seeded `知识架构空间板`) + `+` button to create a new canvas; clicking opens a `kind: 'canvas'` tab in the active split pane!
   - Add clean subtle icon buttons in the bottom sidebar footer (or top/quick rail) for: **偏好设置 (`⌘,`)**, **导入 / 导出**, and **闪念速记** — keeping the sidebar calm, spacious, and uncrowded!
4. **Center Split Workbench (`src/renderer/App.tsx`)**:
   - Support `case 'canvas':` in `renderTabContent(tab, active)` mounting `<CanvasWorkspace canvasId={tab.refId} onOpenDocument={navigate} renderDocumentCard={docId => <RowDocument key={docId} docId={docId} />} />` so expanding ANY live document or block card on the whiteboard opens the **real TipTap BlockEditor** with full bidirectional sync!
5. **Document Toolbar & Right Inspector (`DocumentStage.tsx` & `RightInspector.tsx`)**:
   - Add a 4th clean inspector tab **`历史`** (or quick History clock button in `PageToolbar` + `历史` tab in `RightInspector`) mounting **`VersionHistoryPanel`** so users can browse snapshots, inspect OKLCH Diffs, create named checkpoints, and safely restore!
   - Add `导出文档 (Markdown / HTML / PDF)…` and `查看版本历史` directly inside `PageToolbar`'s `•••` menu!
6. **Command Palette (`⌘K`)**:
   - Register all Wave 3 commands: `新建白板`, `打开白板…`, `版本历史`, `创建版本快照`, `导入 Obsidian / Notion…`, `导出当前文档…`, `导出全库 Markdown 备份…`, `闪念速记`, `偏好设置 / 自定义样式 / 插件`, `知识库健康检查`, plus plugin-contributed commands!

---

## 4. Verification & Final V1.0 Visual QA Deliverables

1. Run with Node 24 PATH: `export PATH="/usr/local/share/nvm/versions/node/v24.19.0/bin:$PATH"`
2. `pnpm typecheck` passes with **0 errors** (zero `any`, zero renderer boundary violations).
3. `pnpm test` passes **100%** (all 336+ unit & integration tests green; update `ipc.test.ts` and `preload.test.ts` to cover all new Wave 3 channels).
4. `pnpm build` succeeds cleanly.
5. Add comprehensive Playwright Electron E2E tests (`tests/e2e/wave3.spec.ts`) covering:
   - Opening the seeded Infinite Whiteboard `知识架构空间板`, creating a sticky note, connecting nodes, expanding a live Document Card into the real TipTap BlockEditor and verifying bidirectional sync back to the document!
   - Creating a manual version snapshot, editing the document, opening Version History Diff view, restoring the snapshot, and verifying `pre_restore` safety backup + restored content!
   - Importing a temp Obsidian/Notion folder (Markdown + image + CSV → Database) AND exporting single-doc `.md` / `.html` / `.pdf` and full Vault Markdown!
   - Opening Quick Capture, submitting a tagged capture to Today's Daily Note, verifying it appends cleanly!
   - Opening Preferences Studio (`⌘,`), creating & toggling a custom CSS snippet (verifying live DOM style injection!), inspecting Plugins & running Vault Health Check / Maintenance!
   - All existing M0 + Wave 2 E2E tests (`app.spec.ts`, `database.spec.ts`, `wave2.spec.ts`) MUST continue passing 100%!
6. Capture **8 high-DPI (`scale: 'device'`) V1.0 visual QA screenshots** in `artifacts/w3/`:
   - `01-canvas-warm.png` — Infinite Whiteboard (`知识架构空间板`) with sticky notes, frame, curved connectors, live document cards, floating bottom dock, and minimap in `warm-paper`
   - `02-canvas-live-card-edit.png` — Live Document Card expanded into floating BlockEditor over the whiteboard
   - `03-canvas-dark.png` — Infinite Whiteboard in `deep-obsidian` dark mode
   - `04-version-history-diff.png` — Version History modal with chronological timeline and side-by-side OKLCH Diff view
   - `05-import-export-modal.png` — Import/Export studio modal
   - `06-quick-capture.png` — Raycast-style frosted Quick Capture composer with target pills & tags
   - `07-settings-appearance.png` — macOS Preferences Studio showing 3 miniature theme previews & typography sample
   - `08-settings-snippets-health.png` — Preferences Studio (Custom CSS Snippets or Vault Health Maintenance) in `deep-obsidian`
7. Do NOT commit to Git — leave clean changes in your worktree branch for Product Lead final code review & pixel-level V1.0 Visual QA!
