# Wave 2 Integration Specification — Unified Shell Wiring, Cross-Feature Synergy & Visual QA (`W2-integration`)

## 1. Mission

All 4 Wave 2 tracks (`W2-editor`, `W2-workbench`, `W2-knowledge`, `W2-database`) are merged on `main` with **204/204 unit tests passing**.
This task wires all 4 flagship modules seamlessly into the HJM·NOTE desktop shell so the user experiences one cohesive, luxury Craft × Notion × Obsidian × Linear knowledge studio — AND passes full Playwright Electron E2E verification with high-DPI visual QA screenshots across every major surface.

Read `AGENTS.md`, `docs/DESIGN_SYSTEM.md` (especially Section 6), and inspect the barrel exports of:
- `src/main/features/{editor,workbench,knowledge,database}/index.ts`
- `src/renderer/features/{editor,workbench,knowledge,database}/index.ts`
- `src/shared/contracts/{editor,workbench,knowledge,database}.ts`

---

## 2. Main Process, Protocol & Typed IPC Wiring

1. **Custom Local Asset Protocol (`src/main/index.ts`)**:
   - Call `protocol.registerSchemesAsPrivileged([{ scheme: 'hjm-asset', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: false } }])` BEFORE `app.whenReady()`.
   - After `app.whenReady()`, register `protocol.handle('hjm-asset', request => ...)` using `resolveAssetFilePath(manager, assetId)` and `net.fetch(pathToFileURL(filePath).href)` (returning `404` Response if missing/invalid). Never expose arbitrary paths outside the vault!
2. **Typed IPC & Validation (`src/shared/ipc.ts`, `src/shared/validation.ts`, `src/main/ipc/registerHandlers.ts`, `src/preload/index.ts`)**:
   - Extend `IpcContract`, `parseArgs`, `createHandlers`, `HjmNoteApi`, and `preload/index.ts` cleanly with all 4 feature groups:
     - `editor`: `saveRichContent`
     - `assets`: `save`, `get`, `list`
     - `workbench`: `moveDocument`, `listDailyDates`, `openOrCreateDaily`, `listTemplates`, `createFromTemplate`, `saveAsTemplate`, `emptyTrash` (plus layout preference persistence if used by `workbench/api.ts` — match exact channel names expected by each feature's `api.ts` / `client.ts`!)
     - `knowledge`: `syncDocumentLinks`, `getBacklinks`, `linkMention`, `searchBlocks`, `resolveTransclusion`, `getGraph`
     - `databases`: `list`, `get`, `create`, `update`, `delete`, `addProperty`, `updateProperty`, `deleteProperty`, `addView`, `updateView`, `deleteView`, `createRow`, `updateRow`, `moveRow`, `deleteRow`
   - Ensure `MenuCommand` & `src/shared/commands.ts` include new commands (`splitRight`, `splitDown`, `graph`, `templates`, `newDatabase`, `trashView`) cleanly.
3. **Automatic Vault Seeding & Live Link Sync (`src/main/vault/vaultManager.ts` / `seed.ts` / handlers)**:
   - On vault activation (idempotent): ensure built-in templates (`ensureBuiltInTemplates`), showcase database (`ensureShowcaseDatabase`), and run `syncDocumentLinks` across seeded documents so opening any seeded welcome page immediately shows real Backlinks & a connected Knowledge Graph!
   - Whenever `documents:create`, `documents:update`, or `editor:saveRichContent` succeeds, automatically run `syncDocumentLinks(manager.db, doc.id)` inside or immediately after the mutation so backlinks, unlinked mentions, and Knowledge Graph stay 100% live!

---

## 3. Unified Luxury Desktop Shell Wiring (`src/renderer/`)

1. **Left Sidebar (`src/renderer/components/LeftSidebar.tsx`)**:
   - **Quick Nav**: `全部文档`, `今日日记` (with a sleek collapsible inline toggle to expand/collapse **`DailyCalendarWidget`** cleanly without crowding the sidebar!), `知识图谱` (`⌘G`), `模板库`, `收藏夹`, `回收站` (clicking opens the dedicated `TrashManagerView` tab in the active split pane!).
   - **Document Tree**: Replace the static M0 tree with **`DraggableDocTree`** (`@dnd-kit` drag-reorder & reparent), preserving the exact hover `+` (new child) and `•••` (favorite / save as template / trash) actions and filtering out `kind === 'template'` and `kind === 'database_row'` from the main page tree!
   - **Databases Section (`数据库`)**: Add a crisp collapsible section between 文档 and 标签 listing all vault databases (starting with seeded `产品路线图与任务追踪`) plus a `+` button to create a new database; clicking opens a `kind: 'database'` tab in the active split pane.
   - Keep the sidebar calm, spacious, and scannable — never cluttered!

2. **Center Stage: Split-Pane Workbench (`src/renderer/App.tsx` & `Titlebar.tsx`)**:
   - Integrate **`SplitWorkbench`** as the primary multi-pane center stage!
   - Preserve macOS `hiddenInset` chrome & traffic-light clearance (`78px` left padding on the top-left pane's tab strip when left sidebar is collapsed; keep Focus Mode `⌘⇧\` and Right Inspector toggle `⌘I` cleanly accessible on the top-right rail!).
   - Support rendering all 4 tab kinds cleanly inside `renderTabContent(tab, isActivePane)`:
     - `kind: 'document'` → `<DocumentStage docId={tab.refId} ... />`
     - `kind: 'database'` → `<DatabaseWorkspace databaseId={tab.refId} renderRowDocument={...} onOpenDocument={...} />`
     - `kind: 'graph'` → `<KnowledgeGraphView activeDocId={activeDocId} onOpenDocument={...} />`
     - `kind: 'trash'` → `<TrashManagerView ... />`
   - Keep `workspaceStore` synchronized with the active pane's active document ID so Right Inspector, Command Palette, Titlebar buttons, and keyboard shortcuts (`⌘N`, `⌘⇧N`, `⌘W`, `⌘⇧[`, `⌘⇧]`, `⌘K`, `⌘O`, `⌘⇧F`, `⌘\`, `⌘I`, `⌘⇧\`) all work harmoniously!
   - Keep existing M0 keyboard shortcuts & behaviors working without regressions.

3. **Document Stage Upgrade (`src/renderer/components/DocumentStage.tsx`)**:
   - Replace M0's `<EditorSurface />` textarea with **`BlockEditor`** (`W2-editor`) configured with:
     - `extraExtensions={knowledgeExtensions}` from **`createKnowledgeExtensions(...)`** (`W2-knowledge`), enabling `[[WikiLinks]]`, `((BlockRefs))`, and `!((TransclusionCard))` live right inside every document!
     - `onSaveRichContent` saving via `window.hjmnote.editor.saveRichContent`, updating `workspaceStore` optimistically & notifying knowledge listeners (`notifyKnowledgeChanged()`).
     - `onUploadAsset` wired to `window.hjmnote.assets.save`.
     - `onOutlineChange` & `onActiveHeadingChange` feeding the Right Inspector `大纲` tab live; clicking an outline heading smoothly scrolls via `scrollToBlockId`!
     - `onGuideAction` preserving the 4 clickable quick-start actions in the Welcome document.
   - When `page.kind === 'daily'` and `page.dailyKey` is present, render **`DailyNavigationBar`** subtly above the page title!
   - On empty documents, show a calm, whisper-quiet `"使用模板"` subtle pill below the editor placeholder to open `TemplatesModal`.
   - Inside `DatabaseWorkspace`'s `renderRowDocument(docId)`: render a compact embedded **`BlockEditor`** (with `createKnowledgeExtensions`) so editing a database row's body inside the 520px Side-Peek drawer saves live to the real backing document!

4. **Right Inspector Upgrade (`src/renderer/components/RightInspector.tsx`)**:
   - `大纲` tab: displays live `OutlineHeading[]` from `BlockEditor` with active indicator + smooth click-to-scroll + sub-pages list.
   - `连接` tab: mounts **`BacklinksPanel`** (`W2-knowledge`) featuring the collapsible **Local Graph** (1-hop/2-hop + "打开全局图谱" button), **反向链接**, and **未链接提及** (one-click `转为双链`)!
   - `信息` tab: preserves full page stats, UUIDv7, and Vault stats.

5. **Command Palette (`⌘K`) & Modals**:
   - Register all Wave 2 actions in `CommandPalette`: `向右分屏`, `向下分屏`, `打开知识图谱`, `打开模板库`, `将当前文档存为模板`, `新建数据库`, `打开回收站`, plus jumping directly to any Database alongside Documents!
   - Mount `TemplatesModal` cleanly when triggered from sidebar, empty page, or Command Palette.

---

## 4. Mandatory Frontend Luxury Polish Tweaks (From Design Director Audit)

Fix these two subtle polish items discovered during Track 1 & Track 2 reviews:
1. **`src/renderer/features/workbench/workbench.css`**: Do NOT dim `.wb-content` text (`--text-primary`) on inactive split panes — keep reading text crisp in both panes when comparing notes side-by-side! Only subtly recede the inactive pane's `.wb-strip` tab bar.
2. **`src/renderer/features/editor/components/SelectionBubbleToolbar.tsx` & `surfaces.css`**: Refine the selection bubble toolbar into a sleek, compact single-row frosted pill (~38px tall) like Craft/Notion — remove the stacked `20px` top micro-label rows (`块` / `文字` / `标注`), keeping thin hairline vertical group dividers (`1px solid var(--border-subtle)`) and hover shortcut tooltips (`kbd`) so it feels razor-sharp and unobtrusive over text!

---

## 5. Verification & Visual QA Deliverables

1. Run with Node 24 PATH: `export PATH="/usr/local/share/nvm/versions/node/v24.19.0/bin:$PATH"`
2. `pnpm typecheck` passes with **0 errors** (zero `any`, zero renderer boundary violations).
3. `pnpm test` passes **100%** (all 204+ unit & integration tests green; update/add IPC contract tests to cover all new channels).
4. `pnpm build` succeeds cleanly.
5. Update & expand Playwright Electron E2E (`tests/e2e/`) so all M0 core regression flows + full Wave 2 end-to-end flows pass against an isolated temp vault, AND capture high-DPI (`scale: 'device'`) verification screenshots in `artifacts/w2/`:
   - `01-editor-rich-warm.png` — Rich TipTap document in `warm-paper` (headings, callout, toggle, code block with highlight, KaTeX math, task list, `[[WikiLink]]`, live `TransclusionCard`)
   - `02-slash-menu.png` — Frosted `/` Slash Command Menu open over document
   - `03-bubble-toolbar.png` — Sleek single-row Selection Bubble Toolbar over selected text
   - `04-split-workbench-daily.png` — Horizontal side-by-side Split Panes + Daily Calendar expanded in sidebar + Daily Navigation bar
   - `05-knowledge-graph-warm.png` — Global 60fps Knowledge Graph + Right Inspector Backlinks/Local Graph in `warm-paper`
   - `06-knowledge-graph-dark.png` — Global Knowledge Graph in `deep-obsidian`
   - `07-database-table.png` — Multi-View Database Table View (`产品路线图与任务追踪`) with OKLCH pills, formulas, and summary footer
   - `08-database-board-peek.png` — Kanban Board View with 520px spring Side-Peek Drawer open showing editable properties & live BlockEditor
   - `09-database-calendar-dark.png` — Database Calendar View in `deep-obsidian`
   - `10-templates-modal.png` — Templates Modal with live preview
6. Do NOT commit to Git — leave clean changes on `main` for Product Lead final code review & pixel-level visual QA!
