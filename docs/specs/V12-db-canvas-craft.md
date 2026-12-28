# V1.2 Track 4 — 多维表 × 无限白板核心手感补齐与工程拆包（`feat/v12-db-canvas-craft`）

## 1. 目标与产品定位

把 HJM·NOTE 两大差异化工作台——**多维数据库**与**无限视觉白板**——的基础交互补齐到一线桌面软件肌肉记忆水准，同时在底座阶段完成 Renderer 渲染进程代码拆包瘦身：
1. **多维数据库电子表格级手感**：首列横向滚动冻结、单元格键盘穿梭（`Tab / Shift+Tab / Enter / 方向键`）、多行勾选批量操作（改属性/复制副本/删除）、会话级撤销重做（`⌘Z / ⌘⇧Z`）、以及 UTF-8 BOM CSV 导入导出。
2. **无限白板专业基础操作**：剪贴板复制粘贴（`⌘C / ⌘V`，连同选区内连线一并粘贴）、方向键精准微调（`1px` / `Shift+10px`）、元素锁定防误拖（`⌘⇧L`）、`⇧2` 缩放至所选、以及连线三态路径（曲线 / 直角折线 / 直线）。
3. **Renderer 拆包提速**：优化 `electron.vite.config.ts` 的 `codeSplitting` 规则，消除构建产物单 chunk > 500 kB 警告，降低冷启动解析开销。

---

## 2. 严格文件所有权边界（零合并冲突）

### 允许修改 / 新增的文件
- `src/renderer/features/database/**`（含 `TableView.tsx`、`DatabaseWorkspace.tsx`、`Toolbar.tsx`、`Cell.tsx`、`database.css`、`views.css`、`controls.css`，以及新增 `csv.ts`、`BulkBar.tsx` 等）
- `src/shared/formula/**`（含 `databaseSession.ts` 增加撤销重做与批量行操作）
- `src/shared/contracts/database.ts`（仅当需要可选类型扩展时修改，严格向后兼容）
- `src/renderer/features/canvas/**`（含 `CanvasWorkspace.tsx`、`Edges.tsx`、`Nodes.tsx`、`controls.tsx`、`commands.ts`、`gestures.ts`、`model.ts`、`canvasExport.ts`、`objects.css`、`surfaces.css` 等）
- `src/shared/contracts/canvas.ts`（扩展可选 `locked?: boolean` 与 `route?: 'curve' | 'straight' | 'orthogonal'`，并扩展 `computeSmartAnchorPath` 支持三态连线）
- `electron.vite.config.ts`（优化 renderer 拆包分组，确保主包 < 500 kB 且独立 `capture` 入口保持纯净）
- `tests/unit/v12DbCanvas.test.ts`（新增全面单元测试）

### 严格禁止修改的文件
- ❌ `src/main/*`、`src/preload/*`、`src/shared/types.ts`、`src/shared/ipc.ts`、`src/shared/commands.ts`
- ❌ `src/shared/contracts/{editor,desktop,knowledge,portability,tasks,workbench}.ts`
- ❌ `src/renderer/components/*`、`src/renderer/stores/*`、`src/renderer/App.tsx`
- ❌ `src/renderer/features/{editor,workbench,desktop,knowledge,portability,tasks}/*`

---

## 3. 核心工程规格

### 3.1 多维数据库手感升级
1. **首列（标题列）横向滚动冻结（`TableView.tsx` + `views.css`）**：
   - 表头、数据行与底部汇总行的第一列（含勾选列 + 标题列）使用 `position: sticky; left: 0; z-index` 稳定吸左；
   - 横向滚动超过 `2px` 时给冻结列右边缘施加克制的柔和分隔投影（纯 OKLCH `color-mix`，深浅三主题自适应），未横向滚动时不显多余阴影。
2. **单元格键盘导航（`TableView.tsx`）**：
   - 支持表格内单元格焦点移动：非编辑态下 `ArrowUp / ArrowDown / ArrowLeft / ArrowRight` 在可见行列间穿梭；`Tab` / `Shift+Tab` 顺序切换下一/上一单元格（跨行自动折行）；`Enter` 进入编辑态或确认编辑并平滑下移一行；`Esc` 退出单元格编辑回到格选态；
   - 严格中文 IME 防护：组字期间 `Enter` / 方向键绝不截断输入法。
3. **多行勾选批量操作与行副本（`TableView.tsx` + `BulkBar.tsx`）**：
   - 表格最左侧新增紧凑选择列（表头全选复选框 + 每行悬停或已选时显示的复选框，支持 `Shift+点击` 连选区间）；
   - 选中 ≥ 1 行时底部浮现精致悬浮胶囊条（`motion/react` `SPRING_SNAPPY`）：显示「已选 N 项」、**批量设置属性**（支持 `select` / `multi_select` / `checkbox`）、**复制副本**（克隆所选行的值与标题）、**批量删除**（支持撤销）、取消选择；
   - 行操作菜单也支持单行「复制副本」。
4. **数据库会话级撤销 / 重做（`src/shared/formula/databaseSession.ts` + `DatabaseWorkspace.tsx`）**：
   - 在 `DatabaseSession` 中实现轻量命令逆操作栈（`undoStack` / `redoStack`，上限 50 步，暴露 `canUndo` / `canRedo` / `undo()` / `redo()`）：
     - 覆盖 `updateRow`（单元格值/标题修改）、`createRow`（撤销即 `deleteRow`）、`deleteRow`（撤销即用原值重建行）、`moveRow` 与批量操作（合并为单次原子撤销步！）；
   - 在 `DatabaseWorkspace.tsx` 注册 `⌘Z` / `⌘⇧Z`（仅当焦点不在文本输入框编辑态时触发，避免干扰文字输入自身的撤销）及工具栏/命令面板撤销重做入口。
5. **CSV 导入与导出（`src/renderer/features/database/csv.ts` + `Toolbar.tsx`）**：
   - **纯函数模块 `csv.ts`**（零外部依赖，严格 RFC 4180 转义含逗号、双引号、换行字段，防止 `= / + / - / @` 开头单元格的 CSV 公式注入！）：
     - `exportViewToCsv(properties, rows): string`：带 UTF-8 BOM（`\uFEFF`）确保 macOS Numbers 与 Excel 打开中文零乱码，按当前视图的筛选、排序与可见列导出；
     - `parseCsvForImport(csvText, properties)`：智能按首行表头匹配现有属性列（含标题列），对 `number` / `checkbox` / `select` / `multi_select` / `date` 做安全类型 coercion，返回预览行与未匹配列提示；
   - 在数据库工具栏 `...` 菜单新增「导出当前视图为 CSV」与「导入 CSV 记录…」（文件选择器 + 轻量导入确认提示，批量写入进数据库会话）。

### 3.2 无限白板专业手感升级
1. **契约扩展（`src/shared/contracts/canvas.ts`）**：
   - `canvasNodeDataSchema` 新增可选字段 `locked: z.boolean().optional()`；
   - `canvasEdgeStyleSchema` 新增可选字段 `route: z.enum(['curve', 'straight', 'orthogonal']).optional()`（默认 `'curve'`，完全兼容旧数据）；
   - 升级 `computeSmartAnchorPath(source, target, sourceAnchor, targetAnchor, route = 'curve')`：
     - `'curve'`：保留现有优雅三次贝塞尔曲线；
     - `'straight'`：起止锚点直连线段，标签居中于中点；
     - `'orthogonal'`：带圆角（`r = 8`）的干净正交直角折线路由，适合架构图与流程图，标签定位在主中段中点；
   - 同步更新 `canvasExport.ts`，确保 PNG / SVG 导出精准还原三种连线形态与锁定节点外观！
2. **完整剪贴板（`⌘C / ⌘V`）**：
   - 在 `CanvasWorkspace.tsx` + `model.ts` 中维护内存剪贴板快照（支持序列化到会话内跨粘贴，并附可选 JSON 标记避免污染普通文字复制）：
     - `⌘C` 复制当前选中的全部节点（含画框内子节点）及端点均在选区内的内部连线；
     - `⌘V` 粘贴时自动为所有节点与连线重映射全新 UUIDv7 ID、保持相对位置并智能偏移（连续粘贴递进偏移 `+28px, +28px`），粘贴后自动选中新节点并进入一次撤销步！
3. **方向键精准微调（`↑↓←→`）**：
   - 当存在选中节点且不在文字编辑态时：`ArrowUp / ArrowDown / ArrowLeft / ArrowRight` 移动 `1px`，按住 `Shift` 移动 `10px`；忽略已锁定节点；连续按键合并为单次平滑保存与合理撤销粒度。
4. **元素锁定（`⌘⇧L`）与缩放至所选（`⇧2`）**：
   - 节点样式栏与命令列表新增「锁定 / 解锁（`⌘⇧L`）」：已锁定节点显示低调的小锁角标，禁止鼠标拖拽移动、缩放与 `Delete` 误删（仍可选中并一键解锁）；
   - 新增快捷键与命令 `⇧2`（「缩放至所选内容」）：平滑将视角聚焦适配当前选中的节点包围盒（无选中时回退为适应全板 `⇧1`）。
5. **三态连线切换 UI（`controls.tsx` + `Edges.tsx`）**：
   - 选中连线时在悬浮样式条新增「曲线 / 折线 / 直线」三选一分段图标按钮，即时切换并持久化。

### 3.3 Renderer 工程拆包瘦身（`electron.vite.config.ts`）
- 检查当前构建中 `workspace-*.js` 超过 `500 kB` 的原因，在 `electron.vite.config.ts` 的 `renderer.build.rolldownOptions.output.codeSplitting.groups` 中增补清晰的高内聚业务/依赖分组（如 `mermaid`、`d3`、`canvas-feature`、`database-feature`、`share-card` 等），要求：
  - `pnpm build` 后 **零 `Some chunks are larger than 500 kB` 警告**；
  - 独立 `quick-capture` 入口仍然轻量纯净，不混入 TipTap / Mermaid / Canvas / Database 代码；
  - 全部现有 Vitest 与构建测试 100% 通过。

---

## 4. 验收标准

1. 运行命令前必须先切换 Node 24：
   ```bash
   export PATH="/usr/local/share/nvm/versions/node/v24.19.0/bin:$PATH"
   pnpm typecheck && pnpm test && pnpm build
   ```
2. `pnpm build` 输出中确认不再出现 `chunks are larger than 500 kB` 警告；
3. `tests/unit/v12DbCanvas.test.ts` 全绿，至少覆盖：
   - `DatabaseSession` 撤销/重做（单元格修改、新增行、删除行、移动行、批量修改与批量删除的单步撤销与重做）；
   - `csv.ts`：RFC 4180 特殊字符（逗号/引号/换行/中文）往返一致、UTF-8 BOM、公式注入防御（`=cmd` 转义）、类型解析；
   - `computeSmartAnchorPath` 的 `'curve'` / `'straight'` / `'orthogonal'` 三种连线路径与中点标签计算，以及 `canvasNodeSchema` / `canvasEdgeSchema` 对 `locked` 与 `route` 的向后兼容校验；
   - 白板剪贴板复制粘贴（ID 全量重映射 + 内部连线保留 + 外部断边过滤 + 连续粘贴偏移）、锁定节点防移动/防删除、方向键 `1px / 10px` 微调与 `⇧2` 选区视野适配。
4. 严守 `docs/DESIGN_SYSTEM.md`，零硬编码 Hex、零 `any`、所有动效尊重 `prefers-reduced-motion`。
