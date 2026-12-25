# V1.1 Track 4 — 今日待办指挥舱、Heptabase 级空间白板与数据库进阶（`feat/v11-spatial-tasks`）

## 1. 目标与产品体验定位

补齐 HJM·NOTE 每天高频打开的三大生产力支柱，让笔记、任务、项目表与空间白板真正打通：
1. **今日与待办指挥舱（`TasksView`）**：自动汇聚全库 `- [ ]` 任务（勾选即原子回写原文档），配今日完成度圆环与 **「昨日未完待办一键顺延至今日日记」**（Things 3 / Capacities 级晨间仪式感）。
2. **Heptabase × Figma 级空间白板**：框选多元素对齐 / 等距分布 / **一键 Tidy Up 智能网格整理**、双击空白处快建便签、**文件夹拖入白板自动成组 Frame**、一键导出 **2x Retina PNG / 矢量 SVG**。
3. **数据库高频进阶**：表格拖拽调列宽、底部汇总栏（计数/求和/均值/完成率）、行模板绑定，以及可嵌入正文的 `EmbeddedDatabaseBlock` 组件。

---

## 2. 严格文件所有权边界（零合并冲突）

### 允许修改 / 新增的文件
- `src/shared/contracts/tasks.ts`（新增：全局待办契约与 Zod 校验器）
- `src/main/features/tasks/*`（新增：`tasksService.ts`, `handlers.ts`, `index.ts`）
- `src/renderer/features/tasks/*`（新增：`TasksView.tsx`, `tasks.css`, `index.ts`）
- `src/shared/contracts/database.ts`（仅向 `viewConfigSchema` 新增可选 `rowTemplateDocId?: string | null`）
- `src/main/features/database/*`（支持 `createRow` 从 `rowTemplateDocId` 复制模板正文）
- `src/renderer/features/database/*`（表格列宽拖拽持久化、底部汇总行 UI、行模板选择器、新增 `EmbeddedDatabaseBlock.tsx` 并从 `index.ts` 导出）
- `src/renderer/features/canvas/*`（多选对齐/分布/Tidy Up 浮动条、双击空白快建便签、外部拖入文档/文件夹成组 Frame 接口、新增 `canvasExport.ts` 实现 2x PNG / SVG 导出）
- `tests/unit/v11Productivity.test.ts`（新增完整单元测试）

### 严格禁止修改的文件（留给其他 Track 或 Integration）
- ❌ `src/main/db/*`、`src/shared/types.ts`、`src/shared/ipc.ts`、`src/shared/validation.ts`、`src/preload/index.ts`、`src/main/ipc/registerHandlers.ts`、`src/main/index.ts`
- ❌ `src/main/features/desktop/*`、`src/renderer/features/desktop/*`、`src/main/features/workbench/*`、`src/renderer/features/workbench/*`、`src/renderer/features/editor/*`
- ❌ `src/renderer/App.tsx`、`src/renderer/components/*`

> 说明：`tasks:*` IPC 路由与 `EmbeddedDatabaseBlock` 斜杠命令的最终壳层注册由 Integration 统一接线；本 Track 提供完整可独立调用的 `createTaskHandlers(manager)`、`taskArgValidators`、`createTasksApi`、`TasksView` 和 `EmbeddedDatabaseBlock`。

---

## 3. 核心工程规格

### 3.1 全局待办指挥舱（`src/shared/contracts/tasks.ts`, `src/main/features/tasks/*`, `src/renderer/features/tasks/*`）
- **零数据库迁移**：直接解析本地 SQLite 中所有未删除文档（排除 `template`）的 `content_json` 里的 `taskItem` 节点；
- **数据结构（Zod 严格校验）**：
  - `TaskItemRecord`: `{ key, docId, docTitle, docKind, dailyKey, blockId, taskIndex, text, checked, tags, updatedAt }`；
  - `TasksOverview`: `{ items, todayCount, todayCompleted, totalOpen, totalCompleted, yesterdayRolloverCount }`；
- **核心操作（全部原子 SQLite 事务）**：
  1. `tasks:list` → 返回 `TasksOverview`（按未完成优先、今日日记优先、最近修改倒序）；
  2. `tasks:toggle`（`{ docId, blockId, taskIndex, checked }`）→ 精确翻转原文档对应 `taskItem` 的 `attrs.checked`，同步更新 `documents.content_json`、`plain_text`、`blocks`、`revision`、`updated_at` 与双 FTS5 索引；
  3. `tasks:quickAdd`（`{ text, docId? }`）→ 默认打开或创建今日日记，在文末追加一条未完成 `taskItem`（支持自动提取 `#标签`）；
  4. **`tasks:rolloverYesterday`** → 查找最近一篇早于今日的日记中的未完成 `taskItem`，与今日日记已有任务文本去重后批量顺延追加到今日日记（重复点击严格幂等不重复追加），返回 `{ rolledOverCount, dailyDocId }`。
- **`TasksView.tsx` 视觉与交互**：
  - 顶部编辑部感 Header：左侧标题「今日与待办」+ 右侧精致 SVG 暖陶完成率圆环（`motion/react` 平滑弧长动画）；
  - 若 `yesterdayRolloverCount > 0`，展示克制的暖陶柔底提示条：**「昨日还有 N 项未完待办」 + 「一键顺延至今日」** 按钮；
  - 顶部快捷输入框（回车立刻记入今日日记）；
  - 分段筛选器（`今日 / 全部未完成 / 已完成 / 按来源文档`）；
  - 每条任务行：弹簧勾选框（非原生 `<input type="checkbox">`）、完成态柔滑删除线、右侧来源文档胶囊（点击跳转原文档）。

### 3.2 白板空间思考升级与高清导出（`src/renderer/features/canvas/*`）
1. **多选智能排版条（`selection.length >= 2` 时浮于选区上方）**：
   - 6 向对齐（左 / 水平居中 / 右 / 顶 / 垂直居中 / 底）；
   - 等距分布（水平等距 / 垂直等距，3 个及以上对象生效）；
   - **Figma 级一键 `Tidy Up` 网格整理**：自动按对象当前相对位置排布为整齐的等间距网格（纯几何算法写入 `layoutTools.ts` 并做单测！）。
2. **顺手交互 + 文件夹拖入自动成组 Frame**：
   - 双击白板空白背景在光标世界坐标直接生成一张便签并自动聚焦编辑；
   - 在 `CanvasWorkspace` 暴露/实现 `dropDocument(docId, worldPoint)` 与 `dropFolder(folderTitle, childDocIds, worldPoint)`：拖入文件夹时自动创建一个带文件夹标题的 `frame` 节点，并将前 N 篇子文档作为实时文档卡片整齐排列在 Frame 内部！
3. **2x Retina PNG & 矢量 SVG 高清导出（`canvasExport.ts`）**：
   - 工具栏导出菜单支持「导出整块白板为 2x PNG」「导出整块白板为 SVG」（若选中了 Frame，还支持「仅导出选中分组 Frame」）；
   - 纯本地离屏生成清晰矢量 SVG 与 2x 高清 Canvas PNG（渲染点阵/纯色底、分组 Frame、形状、便签文字、卡片标题、曲线箭头与自由画笔），100% 离线零外部网络请求。

### 3.3 数据库实用进阶（`src/renderer/features/database/*` + `src/main/features/database/*`）
1. **表格列宽拖拽**：每列表头右侧提供 4px 隐形拖拽手柄（悬停亮起 2px `var(--accent)` 线），拖拽实时调整列宽（`64px–1600px`），松手后通过现有 `updateView` 持久化写入 `config.columnWidths`。
2. **底部统计汇总栏**：表格底部新增优雅的 1px 汇总行，点击每列汇总单元格通过 Radix Popover 选择聚合方式（`不汇总 / 计数 / 求和 / 平均值 / 最小值 / 最大值 / 勾选率%`），按当前筛选后的行集实时计算并持久化至 `config.summaries`。
3. **行模板绑定**：在 `viewConfigSchema` 新增可选 `rowTemplateDocId: z.uuidv7().nullable().optional()`；数据库工具栏提供「默认行模板」选择器；当配置了模板时，新建行自动复制模板文档的正文块作为该行页面初始内容。
4. **文档内嵌数据库组件（`EmbeddedDatabaseBlock.tsx`）**：导出紧凑精致的 `EmbeddedDatabaseBlock({ databaseId, viewId, onOpenFull, onOpenDocument })`，支持直接内嵌在文档正文中浏览/切换表格与看板视图、快捷新增行，右上角提供「完整打开 ↗」按钮。

---

## 4. 验收标准

- `export PATH="/usr/local/share/nvm/versions/node/v24.19.0/bin:$PATH"`
- `pnpm typecheck && pnpm test && pnpm build` 全部通过；
- `tests/unit/v11Productivity.test.ts` 全绿（覆盖全库任务扫描、勾选原子回写、昨日待办幂等顺延、白板对齐/分布/Tidy Up 几何算法与 SVG 生成、数据库列汇总计算与行模板复制）；
- 严守 `docs/DESIGN_SYSTEM.md`，禁止原生 `<select>` / `<checkbox>`，零硬编码 Hex、零 `any`。
