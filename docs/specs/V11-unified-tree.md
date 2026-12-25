# V1.1 Polish Track B — 统一「知识目录」树、侧边栏减法与目录总览统一（`feat/v11-unified-tree`）

## 1. 背景与目标

基于真机实测与设计评审，将左侧边栏从割裂的「文档 / 数据库 / 白板」三段式，升级为 **Craft / Notion / Linear 风格的统一「知识目录」树**，并彻底清理低频视觉噪点：

1. **文件夹一等公民化（统一知识树）**：一个文件夹下可以同时容纳 **子文件夹、文档、数据库、白板**，并支持拖拽移入/移出文件夹、右键/按钮原地新建四类资源，彻底消除「数据库和白板无法放进目录」的割裂感。
2. **合并重复新建按钮**：移除「文档」标题旁并排的 `📁+` 与 `+` 两个图标，统一收敛为「知识目录」旁的**单一 `+` 下拉菜单**（`新建文档 / 新建文件夹 / 新建数据库 / 新建白板`）。
3. **侧边栏克制减法**：
   - 顶部快捷访问从 7 行收敛为 **4 个高频入口**（`今日日记` + 展开日历、`今日与待办`、`知识图谱`、`收藏夹`）；将 `模板库` 与 `回收站` 收纳至目录下方紧凑次级区域，把黄金纵向空间留给「知识目录」。
   - 彻底移除左下角底栏 3 个低价值/语义模糊图标（`⇄ 导入导出`、`🪶 闪念速记`、`🌅 切换主题`），左下角仅保留 **偏好设置齿轮（`⌘,`）+ 有更新时的强调提示图标** 与右侧 **`● 本地已保存`** 状态。
4. **文件夹总览页 & 右侧检查器统一升级**：
   - `FolderOverviewView` 同屏呈现该目录下的子文件夹、文档、数据库与白板实体卡片，提供类型筛选（`全部 / 文档 / 数据库 / 白板`）与统一 `+ 新建` 下拉菜单；
   - 选中文件夹时，右侧检查器渲染专属的 **「文件夹概览」**（子文件夹/文档/数据库/白板数量、总字数、创建与修改时间、快速新建入口），彻底消除空大纲分割线。

---

## 2. 架构与零迁移约束（CRITICAL）

- **禁止新增 SQLite schema migration（保持 `v2`，不要升级到 `v3`）**：
  - 现有 `src/main/db/migrations.ts` 已原生定义：
    - `databases.doc_id TEXT REFERENCES documents(id) ON DELETE SET NULL`
    - `canvases.parent_id TEXT REFERENCES documents(id) ON DELETE SET NULL`
  - 直接复用这两个现有外键字段表达数据库与白板的所属目录/上级节点，`null` 表示根目录。
- **严守设计规范**：阅读并严格遵守 `docs/DESIGN_SYSTEM.md` 与 `AGENTS.md`：
  - 严禁硬编码 hex 颜色，全部使用 OKLCH 语义 CSS 变量；
  - 交互动画使用 `motion/react` 弹簧（`SPRING_SNAPPY` / `SPRING_PANEL`），尊重 `prefers-reduced-motion`；
  - 严禁使用原生 `<select>` / `<checkbox>`，下拉菜单统一使用 `@radix-ui/react-dropdown-menu`；
  - 严禁改动 Track A 已完成的 Quick Capture（`src/main/features/desktop/quickCaptureWindow.ts`, `src/renderer/features/desktop/QuickCaptureSurface.tsx`, `capture.css`）和排版设置（`src/shared/types.ts`, `tokens.css`, `AppearancePanel.tsx`, `HealthPanel.tsx`, `TasksView.tsx`）。

---

## 3. 允许修改 / 新增的文件范围

### 后端与状态层
- `src/main/features/database/databaseRepo.ts`
- `src/main/features/canvas/canvasRepo.ts`
- `src/renderer/stores/workspaceStore.ts`

### 统一树与文件夹视图 / 检查器 / 侧边栏
- `src/renderer/features/workbench/treeModel.ts`
- `src/renderer/features/workbench/DraggableDocTree.tsx`
- `src/renderer/features/workbench/tree.css`
- `src/renderer/features/workbench/FolderOverviewView.tsx`
- `src/renderer/features/workbench/folder.css`
- `src/renderer/features/workbench/index.ts`
- `src/renderer/components/LeftSidebar.tsx`
- `src/renderer/components/DocumentStage.tsx`（仅调整 `FolderStage` 透传 `databases` / `canvases` 与回调，不要修改 `PageToolbar` 或 `PageCanvas`！）
- `src/renderer/components/RightInspector.tsx`
- `src/renderer/styles/workspace.css`

### 测试
- `tests/unit/v11UnifiedTree.test.ts`（新增）
- `tests/e2e/app.spec.ts`
- `tests/e2e/wave3.spec.ts`
- `tests/e2e/v11.spec.ts`

---

## 4. 详细工程规格

### 4.1 后端父节点校验加固
1. **`src/main/features/database/databaseRepo.ts`**：
   - 新增 `checkParent(db, docId)`：当 `docId` 非 `null` 且非 `undefined` 时，校验 `SELECT 1 FROM documents WHERE id=? AND deleted_at IS NULL AND kind IN ('page','daily','folder')`；否则抛出清晰中文错误 `'上级目录不存在或已移入回收站'`。
   - 在 `create()` 和 `update()` 中（当 `patch.docId !== undefined` 时）调用 `checkParent`。
2. **`src/main/features/canvas/canvasRepo.ts`**：
   - 加固 `checkParent(db, id)` 查询条件为 `SELECT 1 FROM documents WHERE id=? AND deleted_at IS NULL AND kind IN ('page','daily','folder')`，禁止将白板挂在 `template` 或 `database_row` 下。

### 4.2 Workspace Store 扩展（`src/renderer/stores/workspaceStore.ts`）
1. 扩展 `createDatabase(docId?: string | null)` 与 `createCanvas(parentId?: string | null)`：
   - 透传 `docId: docId ?? null` / `parentId: parentId ?? null` 给乐观占位记录与 `api.databases.create` / `api.canvases.create`；
   - `run('newDatabase')` / `run('newCanvas')` 保持默认创建在根目录（`null`）；
   - 将 `createDatabase` 与 `createCanvas` 暴露在 `useWorkspace` 状态接口上，供侧边栏和文件夹总览页原地创建使用。
2. 新增 `moveDatabase(id: string, docId: string | null): Promise<void>` 与 `moveCanvas(id: string, parentId: string | null): Promise<void>`：
   - 乐观更新 `databases` / `canvases` 中的 `docId` / `parentId`；
   - 若对应对象有活跃编辑会话先 `flush()`（或直接调用 `api.databases.update(id, { docId })` / `api.canvases.update(id, { parentId })` 并用返回摘要同步）；
   - 失败时精准回滚并设置 `error`。
3. 新增 `deleteDatabase(id: string): Promise<void>` 与 `deleteCanvas(id: string): Promise<void>`：
   - 调用 `api.databases.delete(id)` / `api.canvases.delete(id)` 后同步刷新 `databases` / `canvases` 与受影响的 `docs`（删除数据库时其 `database_row` 文档会进回收站，刷新 `listTree(true)`）。
4. `refreshLibrary(capturedId?)` 同步拉取 `api.canvases.list()`，确保导入或跨窗口变更后 `canvases` 与 `databases`、`docs` 保持一致。

### 4.3 统一树数据模型（`src/renderer/features/workbench/treeModel.ts`）
**必须 100% 保留原有导出与行为**（`isTreeKind`, `treeTitle`, `indexTree`, `visibleRows`, `folderDocumentCounts`, `dropInput`, `keyboardMove`），确保现有 `workbenchRenderer.test.ts` 与 `v11Folders.test.ts` 零破坏！

在此基础上新增纯函数统一树层：
- `export type UnifiedEntityType = 'document' | 'database' | 'canvas'`
- `export interface UnifiedTreeItem`:
  - `{ entityType: 'document'; id: string; parentId: string | null; title: string; doc: DocumentSummary }`
  - `{ entityType: 'database'; id: string; parentId: string | null; title: string; database: DatabaseSummary }`
  - `{ entityType: 'canvas'; id: string; parentId: string | null; title: string; canvas: CanvasSummary }`
- `export interface UnifiedTreeRow`: `{ item: UnifiedTreeItem; depth: number; position: number; count: number; childCount: number; hasChildren: boolean }`
- `indexUnifiedTree(docs, databases = [], canvases = [], pendingMove?)`：
  - 所有可见文档（`deletedAt === null && isTreeKind(kind)`）组成 `docById`；
  - 数据库（`deletedAt === null`）的 `parentId` 为 `db.docId && docById.has(db.docId) ? db.docId : null`（**若父文件夹已进回收站或不存在，自动回退到根目录，严禁静默丢失！**）；
  - 白板（`deletedAt === null`）的 `parentId` 为 `c.parentId && docById.has(c.parentId) ? c.parentId : null`；
  - 同一父级下：先排文档/文件夹（按 `(rank, id)`），再排数据库与白板（按 `updatedAt DESC, id DESC`）；
  - 文件夹的 `childCount` 计算其下**所有直属子项数量**（子文件夹 + 文档 + 数据库 + 白板）；
  - 提供 `folderItemCounts(docs, databases, canvases)` 统计每个文件夹下所有递归非文件夹项目数（或分类统计 `folders`, `docs`, `databases`, `canvases`）。
- 导出 `unifiedCollectionParentForDrop(tree, targetItem, zone)`：
  - 当拖动的是 `database` 或 `canvas` 时：
    - 若目标为 `document`（文件夹或页面）且 `zone === 'inside'` → 目标父 ID 为 `targetItem.id`；
    - 若 `zone === 'before' | 'after'` → 目标父 ID 为 `targetItem.parentId`（可拖到根级行的上方/下方，实现移回根目录！）；
    - 若目标本身是 `database` 或 `canvas` → 仅允许 `before`/`after` 归入 `targetItem.parentId`（禁止 `inside`，数据库和白板不能做容器）；
    - 若目标父 ID 与当前 `parentId` 相同 → 返回 `null`（无操作）。

### 4.4 统一树交互组件（`DraggableDocTree.tsx` & `tree.css`）
向后兼容扩展 `DraggableDocTreeProps`：
- 新增可选 props：
  - `databases?: DatabaseSummary[]`
  - `canvases?: CanvasSummary[]`
  - `activeItem?: { kind: 'document' | 'database' | 'canvas'; id: string } | null`（未传时兼容 `activeId`）
  - `onOpenDatabase?: (id: string) => void`
  - `onOpenCanvas?: (id: string) => void`
  - `onMoveDatabase?: (id: string, docId: string | null) => Promise<void>`
  - `onMoveCanvas?: (id: string, parentId: string | null) => Promise<void>`
  - `renderCollectionActions?: (item: Extract<UnifiedTreeItem, { entityType: 'database' | 'canvas' }>) => ReactNode`
  - `onCollectionContextMenu?: (item: Extract<UnifiedTreeItem, { entityType: 'database' | 'canvas' }>, event: MouseEvent<HTMLDivElement>) => void`
- 视觉与交互要求：
  - 每行 `button[role="treeitem"]` 携带 `data-entity={item.entityType}`（`'document' | 'database' | 'canvas'`），数据库用 `<Table2 size={15} />`，白板用 `<PanelsTopLeft size={15} />`，文件夹用 `<Folder>` / `<FolderOpen>`；
  - **严格保留文档/文件夹拖往白板的原生 HTML5 拖拽**：当拖拽文档/文件夹时继续写入 `DOCUMENT_MIME` / `FOLDER_MIME`，`v11.spec.ts` 白板拖拽测试必须无缝通过；
  - 数据库与白板支持通过 `dnd-kit`（及原生拖拽回退，若树启用了 `onExportDrag`）拖入任意文件夹或拖到根级项边缘移回根目录；
  - 当选中的活跃数据库或白板位于已折叠文件夹内时，自动展开其祖先路径；
  - 文件夹/文档在拖拽悬停时维持 `wb-beam` 落点线与 `data-zone="inside"` 强调态高亮。

### 4.5 侧边栏重构（`LeftSidebar.tsx` & `workspace.css`）
1. **顶部快捷访问（`.quick-nav`）收敛为 4 项**：
   - `今日日记`（保留可展开 `DailyCalendarWidget` 的小箭头）
   - `今日与待办`（保留未完成数微标）
   - `知识图谱`（保留 `⌘G`）
   - `收藏夹`
   - （移除 `全部文档` 按钮；将 `模板库` 与 `回收站` 移至目录下方独立次级导航组）
2. **统一「知识目录」区块**：
   - 移除独立的 `CollectionSection kind="database"` 与 `CollectionSection kind="canvas"`；
   - 标题栏改为 **`知识目录`**（可折叠）+ 右侧**单一 `+` 下拉触发按钮**（`aria-label="新建内容"`，始终轻柔可见或悬停加强，不再隐藏到找不到！）：
     - `新建文档` (`FilePlus2`, hotkey `new`)
     - `新建文件夹` (`FolderPlus`, hotkey `newFolder`)
     - `新建数据库` (`Table2`, hotkey `newDatabase`)
     - `新建白板` (`PanelsTopLeft`, hotkey `newCanvas`)
   - 目录项悬停/右键菜单：
     - 文件夹/文档行：
       - 行内 `+` 按钮点击打开紧凑下拉菜单（或直接悬停 `⋯` 菜单内含）：`新建子文档`、`新建子文件夹`、`新建数据库`、`新建白板`，分隔线后为 `收藏`、`存为模板`（非文件夹）、`移入回收站`；
       - 保留 `aria-label={'在 ' + title + ' 下新建子页面'}` 的快速新建子文档按钮或清晰映射，注意兼顾 `tests/e2e/wave2.spec.ts` line 242 (`getByRole('button', { name: '在 灵感收集箱 下新建子页面' })`) 和 line 247 (`getByRole('button', { name: '更多操作 灵感收集箱' })`)！
     - 数据库/白板行：
       - 悬停 `⋯` 与右键菜单：`打开`、`移出到根目录`（仅当 `parentId !== null` 时显示）、分隔线、`删除数据库` / `删除白板`（danger 样式）。
3. **次级工具入口（位于标签区下方、底栏上方，轻盈分隔线）**：
   - `模板库`（`LayoutTemplate`）
   - `回收站`（`Trash2`，带 `count` 微标）
4. **极简左下角 `.sidebar-foot`**：
   - **彻底移除** `导入与导出`、`闪念速记`、`切换主题` 三个图标按钮；
   - 仅保留：`偏好设置`（`Settings`, `⌘,`）+ 有更新时的 `ArrowUpCircle` 提示按钮 + 右侧 `<SavedStatus />`（`● 本地已保存`）。

### 4.6 统一 `FolderOverviewView.tsx` 与专属 `FolderInspector`（`RightInspector.tsx`）
1. **`FolderOverviewView.tsx` & `folder.css` & `DocumentStage.tsx`**：
   - 向后兼容扩展 props：`databases?: DatabaseSummary[]`, `canvases?: CanvasSummary[]`, `onOpenDatabase?: (id: string) => void`, `onOpenCanvas?: (id: string) => void`, `onCreateDatabase?: (parentId: string) => void`, `onCreateCanvas?: (parentId: string) => void`。
   - 聚合当前文件夹下所有直属项目（子文件夹、文档、数据库、白板），并在标题副标显示总数（如 `4 个项目`）。
   - 工具条增加类型筛选分段（`全部` / `文档` / `数据库` / `白板`，使用 `motion.span layoutId` 弹簧滑块），配合关键词过滤和 `网格 / 列表` 视图切换。
   - 卡片与列表行完整渲染 4 类项目：
     - 子文件夹：`Folder` 图标 + `文件夹` 徽标 + 下含项目总数；
     - 文档：`MiniCover`（网格态）+ `PageIcon` + 标签条 + 字数与更新时间；
     - 数据库：`Table2` 强调图标 + `数据库` 徽标 + `${rowCount} 条记录` + 更新时间；
     - 白板：`PanelsTopLeft` 强调图标 + `白板` 徽标 + `${nodeCount} 个元素` + 更新时间。
   - 右上角新建区收敛为**单一主按钮 `+ 新建 ▾`**（Radix DropdownMenu，含 `新建文档 / 新建子文件夹 / 新建数据库 / 新建白板`），空文件夹状态下同样提供清晰的四类快速创建入口。
   - 文件夹标题 `.wb-folder-name input` 改用 `var(--font-editorial-heading)`，与正文的编辑部刊物风格统一。
2. **`RightInspector.tsx`**：
   - 当当前标签页是文档且 `page.kind === 'folder'` 时，不渲染空白的 4-tab `DocumentInspector`，而是渲染专属的 **`FolderInspector`**：
     - 头部：`<FolderOpen size={15} /> {treeTitle(page)}`；
     - **目录统计 (`facts`)**：子文件夹、文档、数据库、白板数量、总字数、创建时间、修改时间；
     - **快速新建**：`新建子文档`、`新建子文件夹`、`新建数据库`、`新建白板`；
     - **知识库信息**：`<VaultFacts />`。

---

## 5. 测试与验收标准（全部通过方可交付）

1. **新增单元测试 `tests/unit/v11UnifiedTree.test.ts`**：
   - 验证 `DatabaseRepo` & `CanvasRepo` 的 `docId`/`parentId` 创建、移动至文件夹、移回根目录，以及对已删除文档/模板/数据库行的拒绝校验；
   - 验证 `indexUnifiedTree`、`visibleUnifiedRows`、`folderItemCounts`、`unifiedCollectionParentForDrop`（含父文件夹被删除后的孤儿自动回退到根目录，绝不丢失数据）。
2. **同步更新既有 E2E 测试并新增统一目录树 E2E**：
   - `tests/e2e/app.spec.ts`：主题切换改用命令面板（`极简白` / `深邃暗黑` / `纸感浅色`）或快捷键，不再依赖已移除的左下角按钮；
   - `tests/e2e/wave3.spec.ts`：
     - `导入与导出` 改由偏好设置 → `知识库健康` → `导入知识库` 或命令面板触发；
     - `闪念速记` 改由命令面板触发；
     - 数据库与白板存在性断言改为校验统一树中的 `treeitem`（`[role=tree] [data-entity="database"]` / `[data-entity="canvas"]`）；
   - `tests/e2e/v11.spec.ts`：
     - `fileInbox` 改由「新建内容」下拉菜单点击 `新建文件夹`；
     - 第 9 个测试的「闪念速记」改由命令面板触发；
     - **新增统一目录树端到端测试**：通过统一 `+` 菜单新建文件夹 → 在该文件夹下新建数据库与白板 → 将根级文档/数据库拖入该文件夹 → 验证侧边栏树、文件夹总览页（含类型筛选）与右侧「文件夹概览」检查器全部准确呈现 → 重载后数据与层级 100% 持久化。
3. **最终验证命令（必须全绿）**：
   ```bash
   export PATH="/usr/local/share/nvm/versions/node/v24.19.0/bin:$PATH"
   pnpm typecheck
   pnpm test
   pnpm build
   pnpm test:e2e tests/e2e/app.spec.ts tests/e2e/wave2.spec.ts tests/e2e/wave3.spec.ts tests/e2e/v11.spec.ts tests/e2e/database.spec.ts
   ```
