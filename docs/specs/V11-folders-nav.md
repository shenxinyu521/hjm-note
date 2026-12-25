# V1.1 Track 1 — 杂志级目录体系、悬浮刻度目录与双链悬停预览（`feat/v11-folders-nav`）

## 1. 目标与产品体验定位

打造融合 **Obsidian 清晰文件夹归档 + Craft 杂志实体卡片目录 + Notion 无打断阅读导航** 的目录与穿行体验：
1. **真正的「文件夹 / 目录」节点**：既保留现有「文档直接嵌套子页面」（Notion 习惯），也支持创建独立的「文件夹」归类文档与子文件夹；点击文件夹不再是空白页，而是展示 Craft 风格的高级实体卡片总览页。
2. **右侧阅读刻度条 & 滚动联动（Scrollspy）**：阅读长文时右侧大纲随滚动高亮当前章节；收起检查器时页面右缘自动浮现极简水平刻度线，悬停弹簧展开浮动目录。
3. **双链悬停预览卡（Page Hover Preview）**：悬停 `[[双链]]` 260ms 浮现可滚动的毛玻璃预览卡片，无需跳走即可查阅背景知识；按住 `⌘` 点击直接在右侧分屏对照打开。

---

## 2. 严格文件所有权边界（零合并冲突）

### 允许修改 / 新增的文件
- `src/shared/types.ts`（仅扩展 `documentKinds` 加入 `'folder'`）
- `src/main/db/migrations.ts`（新增 `v2` 迁移支持 `'folder'`）
- `src/main/db/repositories/documentRepo.ts`（适配 `'folder'` 创建、排序、检索排除空文件夹或按标题索引）
- `src/main/features/workbench/*`（树移动规则、文件夹便捷接口）
- `src/main/features/portability/exporter.ts`（导出 Markdown Vault 时将 `kind === 'folder'` 导出为真实磁盘子目录）
- `src/renderer/features/workbench/*`（`DraggableDocTree.tsx`, `treeModel.ts`, `tree.css`, 新增 `FolderOverviewView.tsx`, `FloatingTocRail.tsx`, `LinkHoverPreview.tsx`, `useHeadingScrollspy.ts`, `folder.css`, `index.ts`）
- `tests/unit/v11Folders.test.ts`（新增完整单元与迁移集成测试）

### 严格禁止修改的文件（留给其他 Track 或 Integration）
- ❌ `src/main/features/desktop/*`、`src/renderer/features/desktop/*`、`src/shared/contracts/desktop.ts`
- ❌ `src/renderer/features/editor/*`、`src/renderer/features/database/*`、`src/renderer/features/canvas/*`
- ❌ `src/renderer/App.tsx`、`src/renderer/components/LeftSidebar.tsx`、`src/renderer/components/DocumentStage.tsx`、`src/renderer/components/RightInspector.tsx`、`src/main/index.ts`、`src/shared/ipc.ts`、`src/preload/index.ts`

---

## 3. 核心工程规格

### 3.1 SQLite `v2` 原子迁移（CRITICAL — 严防外键级联误删）
在 `src/main/db/migrations.ts` 中新增 `v2` 迁移，将 `documents.kind` 的 `CHECK` 约束扩展为：
`CHECK(kind IN ('page','daily','database_row','template','folder'))`。

**关键 SQLite 约束**：
- SQLite 中 `PRAGMA foreign_keys = OFF` **在事务内部是无效空操作（no-op）**！
- 如果开启着 `foreign_keys = ON` 直接 `DROP TABLE documents`，所有依赖 `documents(id) ON DELETE CASCADE` 的表（`blocks`, `document_tags`, `links`, `database_rows`, `snapshots`）会被瞬间清空！
- 因此 `migrate(db)` 在执行 `v2` 迁移前必须：
  1. 在事务**外部**临时执行 `PRAGMA foreign_keys = OFF`（用 `try ... finally { db.exec('PRAGMA foreign_keys = ON') }` 严密包裹）；
  2. 在单个事务内：建 `documents_v2`（含新 `CHECK`）→ `INSERT INTO documents_v2 SELECT ... FROM documents`（保留每一列包括 `search_rowid` 与 `trash_batch`）→ `DROP TABLE documents` → `ALTER TABLE documents_v2 RENAME TO documents` → 重建原有 3 个索引（`document_tree`, `document_trash`, `daily_document`）→ 写入 `schema_migrations(2, ...)`；
  3. 事务提交前/后执行 `PRAGMA foreign_key_check`，若有任意外键违例立刻抛错回滚。
- 必须在 `tests/unit/v11Folders.test.ts` 中构造一个包含真实文档、块、标签、双链、数据库行、白板、快照的 `v1` 数据库，跑通 `v1 → v2` 升级并断言**零数据丢失**且 `kind = 'folder'` 插入成功、非法 `kind` 仍被拦截。

### 3.2 文件夹树与 Markdown 目录导出
- `src/renderer/features/workbench/treeModel.ts` & `DraggableDocTree.tsx`：
  - 将 `kind === 'folder'` 视为树的一等节点（`isTreeKind` 包含 `'page' | 'daily' | 'folder'`）；
  - 文件夹行使用清晰的 `Folder` / `FolderOpen` 图标（展开态切换），支持显示子项数量微标，支持「新建子文档」「新建子文件夹」和拖拽任意文档/子文件夹落入其内（保持防循环嵌套校验）；
  - 导出时（`src/main/features/portability/exporter.ts`）：若节点 `kind === 'folder'`，直接创建对应名称的磁盘目录，不生成多余空 `.md` 正文文件，其所有子页面递归写入该目录中（若文件夹本身含子文件夹，依次递归嵌套）。

### 3.3 Craft 风格文件夹总览页（`FolderOverviewView.tsx`）
从 `src/renderer/features/workbench/index.ts` 导出独立可用组件 `FolderOverviewView`：
- Props：`folder: DocumentSummary`、`childrenDocs: DocumentSummary[]`、`allDocs: DocumentSummary[]`、`onOpen: (id: string) => void`、`onCreatePage: (parentId: string) => void`、`onCreateFolder: (parentId: string) => void`、`onRename: (id: string, title: string) => void`。
- 视觉与交互要求（严守 `docs/DESIGN_SYSTEM.md` OKLCH 令牌）：
  - 顶部大标题支持原地点击编辑文件夹名称，右侧提供「网格 / 列表」弹簧分段切换 + 文件夹内关键词过滤框 + 「新建文档」「新建子文件夹」按钮；
  - **网格卡片视图**：响应式 2–3 列实体卡片（`var(--bg-elevated)` + `1px solid var(--border-subtle)` + 轻微悬停抬升弹簧动画），顶部若有封面显示精致微型封面条（无封面保持干净纸面），展示图标、标题、前两行标签胶囊、字数与相对更新时间；子文件夹卡片显示「文件夹」徽标与内含文档数；
  - **空文件夹状态**：优雅的编辑部空状态引导，提供一键新建子文档或子文件夹。

### 3.4 文章滚动高亮 Hook（`useHeadingScrollspy.ts`）与悬浮刻度目录条（`FloatingTocRail.tsx`）
- `useHeadingScrollspy(containerRef, headings)`：基于滚动容器 `scrollTop` + `requestAnimationFrame` 节流（零高频重渲染），精确计算当前视野最顶部已过线的标题 `blockId`；
- `FloatingTocRail`：
  - 当右侧检查器收起（`visible` prop 为 true）且 `headings.length >= 2` 时，吸附于阅读区右侧边缘；
  - 静息态仅显示一组精致极细水平刻度短线（H1 宽 16px / H2 宽 11px / H3 宽 7px，当前高亮章节亮起 `var(--accent)` 暖陶色，其他为 `var(--border-strong)`）；
  - 鼠标悬停或键盘聚焦时，通过 `motion/react` `SPRING_SNAPPY` 展开为毛玻璃浮动目录卡片（点击平滑滚动至对应标题，尊重 `prefers-reduced-motion`）。

### 3.5 双链悬停毛玻璃预览卡（`LinkHoverPreview.tsx`）
- 导出可独立复用的 `LinkHoverPreview` 与 `useLinkHoverPreview` Hook：
  - 接收 `loadPreview: (docId: string) => Promise<DocumentPreviewData | null>`（可加载标题、图标、封面、前 400 字正文摘录、标签、字数、更新时间）与 `onOpen: (docId: string, split?: boolean) => void`；
  - 悬停触发延迟 **260ms**（快速划过绝不闪烁弹窗），移入预览卡内部自动保活不消失，移出 140ms 后轻盈退场，`Esc` 立即关闭；
  - 浮窗使用 `@floating-ui/react`（`offset` + `flip` + `shift` 自动防出屏），纯 OKLCH 毛玻璃卡片，底部提示「点击打开 · ⌘ 点击分屏对照」。

---

## 4. 验收标准

- `export PATH="/usr/local/share/nvm/versions/node/v24.19.0/bin:$PATH"`
- `pnpm typecheck && pnpm test && pnpm build` 全部通过；
- `tests/unit/v11Folders.test.ts` 全绿（覆盖 v1→v2 无损迁移、文件夹树操作、Markdown 目录导出、Scrollspy 定位计算、Hover Preview 状态机）；
- 零硬编码 Hex、零 `any`、零渲染进程 Node/Electron 导入。
