# V1.2 Track 2 — 全实体统一检索与浏览历史导航（`feat/v12-search-nav`）

## 1. 目标与产品定位

彻底补齐「知识检索」与「知识穿行」两根核心支柱：
1. **全实体统一检索引擎**：`⌘⇧F` 一次检索全库 **文档、日记、文件夹、多维数据库（名称/描述/行内容）与无限白板（标题/节点文本）**，告别搜不到数据库和白板的盲区。
2. **多维即时筛选与搜索历史**：支持按实体类型胶囊筛选（`全部 / 文档 / 日记 / 数据库 / 白板`）、按标签筛选、`仅搜标题` 开关，以及本地持久化的最近搜索历史（一键回填 / 一键清空）。
3. **命中段落精准直达（`matchedBlockId`）**：搜索结果附带命中的具体内容块 ID（`matchedBlockId`），打开文档后自动平滑滚动至对应段落并触发 1.2 秒暖陶脉冲高亮。
4. **工作台浏览历史栈（`← / →` · `⌘[` / `⌘]`）**：为每个分屏面板维护独立的前进/后退历史栈，顺着双链、文件夹、日记、数据库与白板自由穿行后可随时一步回退。

---

## 2. 严格文件所有权边界（零合并冲突）

### 允许修改 / 新增的文件
- `src/shared/contracts/search.ts`（新增：统一检索类型、筛选参数 Zod 校验器、IPC 契约定义）
- `src/main/db/repositories/searchRepo.ts`（保留既有 `query(input, options)` 100% 向后兼容，新增 `queryUnified(input, options)` 与块级定位能力）
- `src/renderer/features/workbench/historyStore.ts`（新增：按分屏面板独立维护的前进/后退浏览历史栈纯状态与工具函数）
- `src/renderer/features/workbench/UnifiedSearchModal.tsx`（新增：新一代全实体统一搜索弹窗组件，供 Integration 替换 `SearchModal`）
- `src/renderer/features/workbench/search.css`（新增：统一搜索弹窗与导航历史按钮样式，纯 OKLCH 令牌）
- `tests/unit/v12SearchNav.test.ts`（新增：完整单元与 SQLite 集成测试）

### 严格禁止修改的文件
- ❌ `src/shared/types.ts`、`src/shared/ipc.ts`、`src/shared/commands.ts`
- ❌ `src/main/db/migrations.ts`、`src/main/db/repositories/documentRepo.ts`、`src/main/ipc/*`、`src/preload/*`
- ❌ `src/renderer/components/*`、`src/renderer/stores/*`、`src/renderer/App.tsx`
- ❌ `src/renderer/features/{editor,desktop,database,canvas}/*`
- ❌ `src/renderer/features/workbench/{DraggableDocTree.tsx,FolderOverviewView.tsx,treeModel.ts,index.ts}`

---

## 3. 核心工程规格

### 3.1 统一检索契约（`src/shared/contracts/search.ts`）
零 Node/Electron/DOM 依赖，可在 main / preload / renderer / Vitest 无缝导入：
- `searchEntityTypes = ['all', 'page', 'daily', 'folder', 'database', 'canvas'] as const`
- `unifiedSearchOptionsSchema`（Zod strictObject）：
  - `entityType?: 'all' | 'page' | 'daily' | 'folder' | 'database' | 'canvas'`（默认 `'all'`）
  - `tagId?: string`（UUIDv7，仅作用于带标签文档/日记/文件夹）
  - `folderId?: string`（UUIDv7，限定在指定文件夹及其子孙目录下检索）
  - `titleOnly?: boolean`（默认 `false`）
  - `limit?: number`（1–100，默认 `40`）
- `UnifiedSearchHit` 结构：
  - `id: string`（文档 / 数据库 / 白板 ID）
  - `entityType: 'page' | 'daily' | 'folder' | 'database' | 'canvas'`
  - `title: string`
  - `icon: string | null`
  - `snippet: string`
  - `titleSegments: SearchSegment[]`
  - `snippetSegments: SearchSegment[]`
  - `breadcrumb: string[]`（上级目录路径名称数组，如 `['产品规划', 'Q4']`，最多 3 层）
  - `matchedBlockId: string | null`（文档/日记正文首次命中块的 UUIDv7，供编辑器直达滚动与脉冲高亮；数据库/白板或仅标题命中为 `null`）
  - `updatedAt: number`
- 定义 `UnifiedSearchIpcContract` 与 `unifiedSearchArgValidators`：
  - `'search:queryUnified': (query: string, options?: UnifiedSearchOptions) => UnifiedSearchHit[]`

### 3.2 全实体检索引擎（`src/main/db/repositories/searchRepo.ts`）
- **严格向后兼容**：现有 `query(input, options)` 签名、返回值与行为保持 100% 不变（所有现有 `vaultAndDb.test.ts` 等测试直接全绿）。
- **新增 `queryUnified(input: string, options?: UnifiedSearchOptions): UnifiedSearchHit[]`**：
  1. **文档 / 日记 / 文件夹检索**：
     - 复用 FTS5 `documents_fts_trigram`（≥ 3 字）+ `documents_fts_unicode` + 短词（1–2 字）转义 `LIKE`；
     - 过滤 `deleted_at IS NULL` 且排除 `kind IN ('database_row', 'template')`；
     - 若传入 `folderId`，使用递归 CTE（`WITH RECURSIVE subtree`）收集该文件夹下所有子孙节点 ID（同时支持过滤挂在该子树下的数据库与白板！）；
     - 若 `titleOnly: true`，仅匹配标题；
     - **块级精准定位（`matchedBlockId`）**：对正文命中且非 `titleOnly` 的文档，查询 `blocks` 表（`WHERE doc_id=? AND deleted_at IS NULL ORDER BY rank`），找出首个包含检索词的 block，将其 `id` 作为 `matchedBlockId` 返回（轻量高效，仅对最终 Top-K 命中执行）。
  2. **多维数据库检索**（当 `entityType` 为 `'all'` 或 `'database'`，且未指定 `tagId`）：
     - 检索 `databases` 表（`deleted_at IS NULL`）的 `title`、`description`，以及非 `titleOnly` 时关联查询其 `database_rows` 对应 `documents.title` / `documents.plain_text`（或 `values_json` 中的文本值）；
     - 命中行内容时生成清晰的 `snippet`（例如 `匹配记录：产品里程碑…`）并用同一高亮分段函数标亮关键词；
     - 通过 `databases.doc_id` 解析所属目录 `breadcrumb`。
  3. **无限白板检索**（当 `entityType` 为 `'all'` 或 `'canvas'`，且未指定 `tagId`）：
     - 检索 `canvases` 表（`deleted_at IS NULL`）的 `title`，以及非 `titleOnly` 时检索 `canvas_nodes`（`deleted_at IS NULL`）里 `data_json` 的 `text` 字段；
     - 命中节点文本时生成带高亮片段的 `snippet`；通过 `canvases.parent_id` 解析所属目录 `breadcrumb`。
  4. **统一排序与去重**：按「标题完全匹配 > 标题包含匹配 > 相关性得分 > 最近更新时间」稳定排序并截断至 `limit`。

### 3.3 统一搜索弹窗 UI（`src/renderer/features/workbench/UnifiedSearchModal.tsx` + `search.css`）
- 导出组件 `UnifiedSearchModal`，接收清晰的 props（便于 Integration 无缝挂载并支持独立单测）：
  - `open: boolean` / `onClose: () => void`
  - `queryUnified: (q: string, options?: UnifiedSearchOptions) => Promise<UnifiedSearchHit[]>`
  - `onFlush?: () => Promise<void>`
  - `tags: TagWithCount[]`
  - `folders: Pick<DocumentSummary, 'id' | 'title' | 'parentId'>[]`
  - `recentItems: Array<{ id: string; entityType: UnifiedSearchHit['entityType']; title: string; icon: string | null; updatedAt: number }>`
  - `onSelectHit: (hit: Pick<UnifiedSearchHit, 'id' | 'entityType' | 'matchedBlockId'>) => void`
- **视觉与交互工艺（严守 `docs/DESIGN_SYSTEM.md`）**：
  - 顶部大号无框搜索输入框 + `Esc` 键帽；
  - 输入框下方一行极简胶囊筛选栏：
    - 实体类型分段胶囊：`全部` / `文档` / `日记` / `数据库` / `白板`（`motion/react` `layoutId` 顺滑指示器）；
    - 右侧紧凑切换：`仅标题` 开关 + 可选标签下拉筛选（有标签时显示）；
  - 空查询状态：展示「最近搜索」可点击历史胶囊（存 `localStorage`，最多保留 8 条，支持单条移除与一键清空）+「最近更新」快捷列表；
  - 搜索结果行：左侧清晰类型图标（文档/日记/文件夹/数据库/白板）、标题高亮、路径面包屑（如 `知识库架构 / 设计`）、两行截断的高亮摘要片段，支持纯键盘 `↑ / ↓ / Enter` 流畅操作与 Tab 切换类型筛选；
  - 中文 IME 防护：组字期间不误提交。

### 3.4 分屏浏览历史栈（`src/renderer/features/workbench/historyStore.ts`）
- 纯 TypeScript 状态管理与不可变操作函数（无 DOM 依赖，便于直接单元测试 + 供 `workspaceStore` / `SplitWorkbench` 在 Integration 接入）：
  - 定义 `NavigationEntry`: `{ kind: 'document' | 'database' | 'canvas' | 'graph' | 'tasks' | 'trash'; refId: string; blockId?: string | null; title?: string }`
  - 定义 `PaneHistoryState`: `{ entries: NavigationEntry[]; index: number }`（每个分屏 `paneId` 独立维护，单栈上限 50 条）
  - 导出核心纯函数与 Zustand / 轻量 Store：
    - `pushNavigation(state, entry)`：去重连续相同目标（相同 `kind` + `refId` 时更新元数据不重复压栈）；若当前不在栈顶则截断前向分支后压入新条目；
    - `canGoBack(state)` / `canGoForward(state)`
    - `goBack(state)` / `goForward(state)` → 返回 `{ state, entry }`（导航过程中标记 `navigating` 避免回写重复压栈）
    - `pruneHistory(state, isValid)`：清理已被删除或不存在的条目并自动修正 `index`；
    - `removePaneHistory(map, paneId)` / `clonePaneHistory(map, fromPaneId, toPaneId)`（分屏拆分时继承历史！）。

---

## 4. 验收标准

1. 运行命令前必须先切换 Node 24：
   ```bash
   export PATH="/usr/local/share/nvm/versions/node/v24.19.0/bin:$PATH"
   pnpm typecheck && pnpm test && pnpm build
   ```
2. `tests/unit/v12SearchNav.test.ts` 全绿，至少覆盖：
   - `SearchRepo.queryUnified`：中英文/单字/长词混合搜索文档、日记、文件夹、数据库（表名与行内容）、白板（标题与节点文本）；
   - `entityType` / `tagId` / `folderId`（含多层嵌套子文件夹及其中数据库/白板）/ `titleOnly` 筛选组合与 `breadcrumb` 准确性；
   - `matchedBlockId` 准确命中正文对应块 UUIDv7（且已删除块/已删除文档/白板/数据库永不泄露）；
   - `historyStore`：压栈去重、后退、前进、栈中跳转截断前向历史、容量上限 50、分屏继承与失效项清理。
3. 严守 `docs/DESIGN_SYSTEM.md`，零硬编码 Hex、零 `any`、所有动效尊重 `prefers-reduced-motion`。
