# Wave 2 Track 4 Specification — Multi-View Structured Database Engine (`W2-database`)

## 1. Mission

Build HJM·NOTE's **Notion-class Multi-View Relational Database Engine**, where every database row is backed 1:1 by a real rich document (`documents.kind = 'database_row'`), powered by:
1. A pure-TypeScript, zero-`eval` **Formula & Query Engine** (multi-condition `AND/OR` filters, multi-sort, grouping, Relation & Rollup aggregations).
2. Complete SQLite persistence (`databases`, `database_properties`, `database_views`, `database_rows`) + showcase seeded **"产品路线图与任务追踪"** database.
3. All **5 interactive views** (Table, Kanban Board, Calendar, Gallery, List) + Row Side-Peek Drawer + reusable standalone/inline `<DatabaseWorkspace />`.

Read `AGENTS.md` and `docs/DESIGN_SYSTEM.md` first. All required packages (`@tanstack/react-table`, `@dnd-kit/core`, `@dnd-kit/sortable`, `@dnd-kit/utilities`, `@tanstack/react-virtual`, `motion`, `lucide-react`, `zod`, `fractional-indexing`) are **already installed** on `main`.

---

## 2. STRICT Parallel Ownership Boundary (ZERO MERGE CONFLICTS)

You are running in parallel with 3 other Codex Worktree threads.
- **ONLY create/edit files inside these paths**:
  - `src/shared/contracts/database.ts`
  - `src/shared/formula/**`
  - `src/main/features/database/**`
  - `src/renderer/features/database/**`
  - `tests/unit/formula*.test.ts`
  - `tests/unit/database*.test.ts`
- **NEVER touch**: `package.json`, `pnpm-lock.yaml`, `src/main/index.ts`, `src/main/ipc/registerHandlers.ts`, `src/main/vault/vaultManager.ts`, `src/main/db/*`, `src/preload/index.ts`, `src/shared/ipc.ts`, `src/shared/types.ts`, `src/renderer/App.tsx`, `src/renderer/components/*`, or `src/renderer/stores/*`.

---

## 3. Shared Contract (`src/shared/contracts/database.ts`)

Export pure TypeScript domain types and Zod schemas:
- **12 Property Types (`PropertyType`)**:
  `'title' | 'text' | 'number' | 'select' | 'multi_select' | 'status' | 'date' | 'checkbox' | 'url' | 'email' | 'relation' | 'rollup' | 'formula'` (Title maps to the backing document's title!)
- **Property Option & Config Types**:
  - `SelectOption`: `{ id: string; label: string; color: 'gray' | 'terracotta' | 'amber' | 'green' | 'blue' | 'purple' | 'rose' }`
  - `PropertyConfig`: option list (for `select`/`multi_select`/`status`), number format (`number | percent | currency`), relation config (`targetDatabaseId`), rollup config (`relationPropertyId`, `targetPropertyId`, `aggregation: 'count' | 'sum' | 'avg' | 'min' | 'max' | 'percent_checked' | 'show_original'`), formula config (`expression: string`).
- **5 View Types (`DatabaseViewType`)**: `'table' | 'board' | 'calendar' | 'gallery' | 'list'`
- **Query AST Types**:
  - `FilterCondition`: `{ id: string; propertyId: string; operator: 'equals' | 'not_equals' | 'contains' | 'not_contains' | 'gt' | 'gte' | 'lt' | 'lte' | 'is_empty' | 'is_not_empty' | 'before' | 'after' | 'is_checked' | 'is_unchecked'; value?: unknown }`
  - `FilterGroup`: `{ conjunction: 'and' | 'or'; conditions: (FilterCondition | FilterGroup)[] }`
  - `SortRule`: `{ propertyId: string; direction: 'asc' | 'desc' }`
  - `ViewConfig`: `{ filter?: FilterGroup; sorts?: SortRule[]; groupByPropertyId?: string | null; datePropertyId?: string | null; visiblePropertyIds?: string[]; columnWidths?: Record<string, number>; cardSize?: 'sm' | 'md' | 'lg'; summaries?: Record<string, 'none' | 'count' | 'sum' | 'avg' | 'min' | 'max' | 'percent_checked'> }`
- **Database Entities**: `DatabaseSummary`, `DatabaseProperty`, `DatabaseView`, `DatabaseRowRecord` (includes `docId`, `title`, `icon`, `rank`, `values: Record<string, CellValue>`, `computedValues?: Record<string, CellValue>`, `excerpt?: string`), `DatabaseDetail` (database + properties + views + rows).
- **Database IPC Contract (`DatabaseIpcContract`)**:
  - `'databases:list': () => DatabaseSummary[]`
  - `'databases:get': (databaseId: string) => DatabaseDetail | null`
  - `'databases:create': (input: CreateDatabaseInput) => DatabaseDetail`
  - `'databases:update': (databaseId: string, patch: UpdateDatabaseInput) => DatabaseDetail`
  - `'databases:delete': (databaseId: string) => { ok: true }`
  - `'databases:addProperty': (databaseId: string, input: CreatePropertyInput) => DatabaseProperty`
  - `'databases:updateProperty': (propertyId: string, patch: UpdatePropertyInput) => DatabaseProperty`
  - `'databases:deleteProperty': (propertyId: string) => { ok: true }`
  - `'databases:addView': (databaseId: string, input: CreateViewInput) => DatabaseView`
  - `'databases:updateView': (viewId: string, patch: UpdateViewInput) => DatabaseView`
  - `'databases:deleteView': (viewId: string) => { ok: true }`
  - `'databases:createRow': (databaseId: string, input?: CreateRowInput) => DatabaseRowRecord`
  - `'databases:updateRow': (rowId: string, patch: UpdateRowInput) => DatabaseRowRecord`
  - `'databases:moveRow': (rowId: string, input: { beforeRowId?: string | null; afterRowId?: string | null; groupPropertyId?: string; groupValue?: CellValue }) => DatabaseRowRecord`
  - `'databases:deleteRow': (rowId: string) => { ok: true }`
- Export `databaseArgValidators` (Zod schemas).

---

## 4. Pure Formula & Query Engine (`src/shared/formula/`)

1. **`parser.ts` & `evaluator.ts`** (ZERO `eval`, ZERO `new Function`, pure TypeScript!):
   - Tokenizer + recursive-descent AST parser + safe evaluator with step budget (prevents runaway evaluation) and circular formula dependency detection!
   - Supported syntax:
     - Literals: numbers, strings (`"..."` / `'...'`), booleans (`true`/`false`), `null`
     - Property access: `prop("属性名")`
     - Operators: `+ - * / %`, `== != > >= < <=`, `and or not`, unary `-`, parentheses
     - Functions:
       - Logic: `if(cond, thenVal, elseVal)`, `empty(v)`, `coalesce(a, b, ...)`
       - String: `concat(...)`, `length(s)`, `lower(s)`, `upper(s)`, `contains(s, sub)`, `slice(s, start, end?)`, `replace(s, from, to)`
       - Math: `round(n, digits?)`, `floor(n)`, `ceil(n)`, `abs(n)`, `min(...)`, `max(...)`
       - Date: `now()`, `dateBetween(dateA, dateB, unit)`, `formatDate(date, fmt)`
   - Returns `{ ok: true; value: FormulaValue } | { ok: false; error: string }`.
2. **`queryEngine.ts`**:
   - Evaluates **Relation** links, **Rollup** aggregations (`count`, `sum`, `avg`, `min`, `max`, `percent_checked`, `show_original`), and **Formula** properties across rows (in dependency order with cycle guard).
   - Executes nested `AND/OR` **FilterGroup**, multi-key **SortRule[]**, **GroupBy** bucketing (preserving Select/Status option order + "未分组" bucket), and column **Summary** footer metrics!

---

## 5. Main Process Services (`src/main/features/database/`)

1. **`databaseRepo.ts`**:
   - Full CRUD over `databases`, `database_properties`, `database_views`, `database_rows` using `VaultManager` (`manager.db`, `manager.documents`).
   - **Row-as-Document 1:1 Guarantee**:
     - `createRow` atomically creates a backing `documents` row (`kind = 'database_row'`, `title`, `plainText`) AND its linked `database_rows` record with Fractional Index `rank`.
     - Updating a row's title updates the backing `documents.title` (and reindexes FTS5!).
     - Soft-deleting a row soft-deletes both `database_rows` and its backing `documents` row.
   - `ensureShowcaseDatabase(manager: VaultManager)`: Idempotently seeds one flagship showcase database **「产品路线图与任务追踪」** (if no databases exist yet) containing:
     - Properties: 标题 (`title`), 状态 (`status`: 待规划 / 进行中 / 验收中 / 已完成), 优先级 (`select`: P0 / P1 / P2), 模块标签 (`multi_select`), 截止日期 (`date`), 预计工时 (`number`), 完成 (`checkbox`), 进度公式 (`formula`: e.g. `if(prop("完成"), "100%", if(prop("状态") == "进行中", "50%", "0%"))`), 链接 (`url`).
     - 8 realistic HJM·NOTE roadmap rows (each with rich notes in its backing document!).
     - All **5 pre-configured views**: 全部任务（表格）、研发看板（看板按状态分组）、排期日历（日历按截止日期）、功能画廊（画廊）、精简列表（列表）.
2. **`index.ts`**:
   - Exports `DatabaseRepo`, `createDatabaseHandlers(manager: VaultManager)`.

---

## 6. Renderer Feature (`src/renderer/features/database/`)

**CRITICAL VISUAL QUALITY BAR**: Strictly follow `docs/DESIGN_SYSTEM.md` (especially **Section 6: Luxury Craftsmanship & Anti-Slop Rules**). Every view (Table, Kanban, Calendar, Gallery, List), filter/sort popover, inline editor, status/select pill, and Side-Peek drawer must achieve Notion × Linear flagship macOS finish — zero raw `<select>`/`checkbox`/`date` browser widgets, calibrated low-chroma OKLCH pastel/glass pills, hairline horizontal table rules with hover `打开 ↗` glide-in, tactile drag-lift Kanban cards, and `motion/react` spring animations across all 3 themes:

1. **`DatabaseWorkspace.tsx`**:
   - Top header (icon, editable title, description; compact header when `mode="inline"`).
   - View Tabs bar with `motion` `layoutId` spring active indicator + `+ 添加视图` menu (Table / Board / Calendar / Gallery / List).
   - Interactive Toolbar: quick text filter, **Filter Builder popover** (add/remove conditions, AND/OR toggle), **Sort Builder popover**, **Properties Visibility & Manager popover** (add/edit/delete properties, configure Select options / Formula expression with live syntax preview).
   - Renders active view cleanly + **Row Side-Peek Drawer** (`motion` slide-over panel showing all editable row properties + `renderRowDocument?: (docId: string) => ReactNode` slot + "在新标签页打开完整文档" button!).
2. **All 5 Interactive Views (`views/`)**:
   - **`TableView.tsx`** (`@tanstack/react-table`): Inline editors for every property type (text, number, select/status pill picker, multi-select chips, date picker, checkbox with tactile bounce, URL link, relation picker, read-only formatted rollup & formula badge), column header sort/rename/resize, bottom summary bar (`Count / Sum / Avg`), `+ 新建记录` row.
   - **`BoardView.tsx`** (`@dnd-kit`): Columns grouped by Status/Select with colored pill header & item count, smooth cross-column drag-and-drop & vertical reorder (`moveRow`), card preview showing visible properties, `+ 新建` per column.
   - **`CalendarView.tsx`**: Clean monthly grid anchored on chosen Date property, prev/next/today controls, event pills colored by status/select, click pill to peek row, click date cell `+` to create row scheduled for that date, drag-and-drop event pill across days to reschedule!
   - **`GalleryView.tsx`**: Responsive card grid (`sm` / `md` / `lg`), subtle warm/tinted cover preview + document excerpt + clean property chips.
   - **`ListView.tsx`**: Crisp Linear-style single-line rows with icon, title, right-aligned status/priority/date pills, and quick create.
3. **Barrel Export (`src/renderer/features/database/index.ts`)**: Exports `DatabaseWorkspace`, `DatabaseWorkspaceProps`, and CSS.

---

## 7. Verification Checklist (Must All Pass Before Finishing)

1. Run with Node 24 PATH: `export PATH="/usr/local/share/nvm/versions/node/v24.19.0/bin:$PATH"`
2. `pnpm typecheck` passes with **0 errors** (no `any`).
3. Write comprehensive Vitest unit/integration tests:
   - `tests/unit/formula.test.ts`: arithmetic precedence, `prop()`, `if()`, string/math/date functions, syntax errors, division by zero, cycle detection, zero-`eval` safety.
   - `tests/unit/database.test.ts`: `DatabaseRepo` full CRUD, row-as-document 1:1 creation & title sync & FTS5 searchability, Relation + Rollup aggregations (`count`, `sum`, `avg`, `percent_checked`), `DatabaseQueryEngine` nested `AND/OR` filters, multi-sort, grouping, and showcase seeding idempotency.
4. `pnpm test` passes 100% (all existing 41 M0 tests + your new tests).
5. `pnpm build` passes cleanly.
6. Confirm `git status` shows ONLY files within your allowed paths. Do NOT commit.
