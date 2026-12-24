# Wave 2 Track 2 Specification — Split Workbench, Tree Drag-Reorder, Daily Notes & Templates (`W2-workbench`)

## 1. Mission

Elevate HJM·NOTE's desktop shell to full **Obsidian + Craft + Notion** multi-pane productivity:
1. **Arbitrary Recursive Split-Pane Workbench** (horizontal & vertical splits, per-pane tab bars, draggable sashes, cross-pane tab movement, layout persistence).
2. **Drag-and-Drop Document Tree** (`@dnd-kit`, O(1) Fractional Indexing reorder + reparent into sub-pages with cycle protection & insertion beam).
3. **Daily Notes Calendar Widget & Navigation** (mini monthly calendar with activity dots, click-to-jump/create, prev/next day bar).
4. **Templates System & Dedicated Trash/Favorites Manager** (4 crafted built-in Chinese templates, save doc as template, apply template, full Trash restore/purge manager).

Read `AGENTS.md` and `docs/DESIGN_SYSTEM.md` first. All required packages (`@dnd-kit/core`, `@dnd-kit/sortable`, `@dnd-kit/utilities`, `@tanstack/react-virtual`, `motion`, `lucide-react`, `zustand`, `zod`, `fractional-indexing`) are **already installed** on `main`.

---

## 2. STRICT Parallel Ownership Boundary (ZERO MERGE CONFLICTS)

You are running in parallel with 3 other Codex Worktree threads.
- **ONLY create/edit files inside these paths**:
  - `src/shared/contracts/workbench.ts`
  - `src/main/features/workbench/**`
  - `src/renderer/features/workbench/**`
  - `tests/unit/workbench*.test.ts`
- **NEVER touch**: `package.json`, `pnpm-lock.yaml`, `src/main/index.ts`, `src/main/ipc/registerHandlers.ts`, `src/main/vault/vaultManager.ts`, `src/main/db/*`, `src/preload/index.ts`, `src/shared/ipc.ts`, `src/shared/types.ts`, `src/renderer/App.tsx`, `src/renderer/components/*`, or `src/renderer/stores/*`.

---

## 3. Shared Contract (`src/shared/contracts/workbench.ts`)

Export pure TypeScript types, Zod validators, and pure layout algorithms:
- **Split Tree Types**:
  - `PaneTab`: `{ id: string; kind: 'document' | 'database' | 'graph' | 'canvas' | 'trash' | 'templates'; refId: string; title?: string }`
  - `PaneLeaf`: `{ type: 'leaf'; id: string; tabs: PaneTab[]; activeTabId: string | null }`
  - `PaneSplit`: `{ type: 'split'; id: string; direction: 'horizontal' | 'vertical'; ratio: number; first: SplitNode; second: SplitNode }`
  - `SplitNode = PaneLeaf | PaneSplit`
- **Pure Split Tree Reducer Helpers** (100% unit-testable!):
  - `createInitialLayout(initialTab?: PaneTab): PaneLeaf`
  - `openTabInPane(root: SplitNode, paneId: string, tab: PaneTab, replace?: boolean): SplitNode`
  - `closeTabInPane(root: SplitNode, paneId: string, tabId: string): { root: SplitNode; nextActivePaneId: string }` (auto-collapses empty split pane when closing last tab if sibling exists!)
  - `splitPane(root: SplitNode, paneId: string, direction: 'horizontal' | 'vertical', initialTab?: PaneTab): { root: SplitNode; newPaneId: string }`
  - `moveTabBetweenPanes(root: SplitNode, fromPaneId: string, toPaneId: string, tabId: string, targetIndex?: number): SplitNode`
  - `updateSplitRatio(root: SplitNode, splitId: string, ratio: number): SplitNode` (clamped `[0.15, 0.85]`)
  - `findLeaf(root: SplitNode, paneId: string): PaneLeaf | null` / `listLeaves(root: SplitNode): PaneLeaf[]`
- **Tree Reorder & Daily/Template IPC Contract (`WorkbenchIpcContract`)**:
  - `'workbench:moveDocument': (input: MoveDocumentInput) => DocumentSummary[]` (`{ id, parentId: string | null, beforeId?: string | null, afterId?: string | null }`)
  - `'workbench:listDailyDates': (yearMonth: string) => { dailyKey: string; docId: string; wordCount: number }[]` (`YYYY-MM`)
  - `'workbench:openOrCreateDaily': (dailyKey: string) => DocumentDetail`
  - `'workbench:listTemplates': () => DocumentSummary[]`
  - `'workbench:createFromTemplate': (input: { templateId: string; parentId?: string | null; title?: string }) => DocumentDetail`
  - `'workbench:saveAsTemplate': (input: { docId: string; title?: string }) => DocumentDetail`
  - `'workbench:emptyTrash': () => { deletedCount: number }`
- Export `workbenchArgValidators` (Zod tuple schemas).

---

## 4. Main Process Services (`src/main/features/workbench/`)

1. **`treeService.ts`**:
   - `moveDocument(manager: VaultManager, input: MoveDocumentInput)`:
     - Atomic SQLite transaction validating target parent exists & is active, preventing ancestor/self cycles via recursive CTE.
     - Computes new Fractional Index `rank` using `rankBetween(beforeRank, afterRank)` (with automatic sibling rebalance fallback if degenerate keys ever collide).
     - Updates `parent_id`, `rank`, `revision`, `updated_at` and returns fresh `manager.documents.listTree(true)`.
2. **`dailyTemplateService.ts`**:
   - `ensureBuiltInTemplates(db: Connection)`: Idempotently seeds 4 crafted built-in Chinese templates (`kind = 'template'`) if no templates exist yet:
     1. `会议纪要` (Meeting Notes — 参会人 / 议程 / 核心结论 / 行动项)
     2. `每周复盘` (Weekly Review — 本周成就 / 关键指标 / 阻碍与反思 / 下周 Top 3)
     3. `项目方案 Brief` (Project Brief — 背景目标 / 核心范围 / 里程碑 / 风险预案)
     4. `读书笔记` (Reading Notes — 书籍信息 / 一句话核心 / 摘录与思考 / 行动启发)
   - `listDailyDates(db, yearMonth)`: queries active `documents` where `kind = 'daily'` and `daily_key LIKE '<YYYY-MM>-%'`.
   - `openOrCreateDaily(manager, dailyKey)`: idempotently returns existing daily note or creates one (applying user's configured default daily template if one exists, otherwise clean structured daily template with date header).
   - `createFromTemplate(manager, input)` & `saveAsTemplate(manager, input)` & `emptyTrash(manager)`.
3. **`index.ts`**:
   - Exports `TreeService`, `DailyTemplateService`, `createWorkbenchHandlers(manager: VaultManager)`.

---

## 5. Renderer Feature (`src/renderer/features/workbench/`)

**CRITICAL VISUAL QUALITY BAR**: Strictly follow `docs/DESIGN_SYSTEM.md` (especially **Section 6: Luxury Craftsmanship & Anti-Slop Rules**). Every split sash, tab strip, tree insertion beam, mini calendar cell, template preview card, and trash row must achieve Linear × Craft flagship macOS finish — zero raw browser controls, `motion/react` spring transitions (`SPRING_SNAPPY` / `SPRING_PANEL`), calm hairline dividers, `tabular-nums`, and flawless OKLCH contrast across all 3 themes:

1. **`splitStore.ts`**: Zustand store managing `layout: SplitNode`, `activePaneId: string`, with clean actions (`openTab`, `closeTab`, `split`, `moveTab`, `setRatio`, `focusPane`, `serialize`/`hydrate`).
2. **`SplitWorkbench.tsx`**:
   - Recursively renders `SplitNode` trees!
   - Each `PaneLeaf` displays a crisp `34px` Tab Strip (with `layoutId` spring active indicator per pane, subtle active-pane accent border when multiple panes exist, tab close button, split-right `◫` and split-down `⬓` quick actions, and tab context menu: `向右分屏`, `向下分屏`, `关闭其他标签`, `关闭右侧标签`).
   - Draggable Sash Divider between split children (1px hairline that widens & highlights smoothly on hover/drag; double-click resets to 50/50; pointer capture for 60fps smooth dragging).
   - Accepts a `renderTabContent: (tab: PaneTab, isActivePane: boolean) => ReactNode` render prop so `App.tsx` can plug in Documents, Databases, Knowledge Graph, Trash, or Templates seamlessly!
3. **`DraggableDocTree.tsx`**:
   - `@dnd-kit` drag-and-drop nested document tree supporting:
     - Reordering before/after any sibling (renders a crisp 2px `--accent` insertion line with end dot)
     - Dropping onto the middle zone of a row to reparent inside it (subtle accent ring highlight)
     - Smooth drag overlay pill showing page icon & title
     - Virtualized-friendly clean rendering + keyboard expand/collapse.
4. **`DailyCalendarWidget.tsx`**:
   - Compact, ultra-refined monthly calendar for the sidebar (Chinese weekday headers `一 二 三 四 五 六 日`, month switcher, subtle terracotta dot under dates with daily notes, active ring on today, click date to open/create daily note).
   - Also export `<DailyNavigationBar dailyKey={...} onSelectDate={...} />` for the top of daily pages (`← 前一天` · `2026年12月24日 周四` · `后一天 →`).
5. **`TemplatesModal.tsx` & `TrashManagerView.tsx`**:
   - `TemplatesModal`: Browse built-in & custom templates with live preview pane, one-click "使用此模板创建", plus "保存当前文档为模板" trigger.
   - `TrashManagerView`: Dedicated searchable view for soft-deleted documents showing deletion date, one-click Restore, Permanent Delete (with confirm), and Empty Trash.
6. **Barrel Export (`src/renderer/features/workbench/index.ts`)**: Exports all components, store, and CSS.

---

## 6. Verification Checklist (Must All Pass Before Finishing)

1. Run with Node 24 PATH: `export PATH="/usr/local/share/nvm/versions/node/v24.19.0/bin:$PATH"`
2. `pnpm typecheck` passes with **0 errors** (no `any`).
3. Write comprehensive Vitest tests in `tests/unit/workbench.test.ts`:
   - Split tree pure operations (horizontal/vertical split, nested 3-pane split, close collapsing empty leaf, move tab across panes, ratio clamping).
   - `TreeService.moveDocument` sibling reordering, reparenting, Fractional Indexing order verification, and cycle rejection (cannot move parent into own descendant).
   - `DailyTemplateService`: idempotent daily note creation, month calendar date listing, built-in template seeding, create-from-template, save-as-template, empty trash.
4. `pnpm test` passes 100% (all existing 41 M0 tests + your new tests).
5. `pnpm build` passes cleanly.
6. Confirm `git status` shows ONLY files within your allowed paths. Do NOT commit.
