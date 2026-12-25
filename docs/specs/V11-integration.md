# V1.1 Integration — 整壳接线、内测缺陷修复与全量 E2E 验收（`feat/v11-integration`）

## 1. 目标

Track 1–4 均已以 0 冲突合入 `main`（30 组单测全部通过）。本阶段在独立 worktree（`feat/v11-integration`）内将 4 条 Track 完整接入 HJM·NOTE 桌面应用主壳层，顺手根治内测发现的「今日速记落入明日计划」缺陷，并补全 `v1.1.0` 更新日志与 Playwright E2E 端到端测试。

---

## 2. 必须完成的 10 项整壳接线与修复

### 2.1 IPC、预加载与菜单栏全量注册
- `src/shared/contracts/workbench.ts`：`paneTabSchema.kind` 增加 `'tasks'`；
- `src/shared/ipc.ts`、`src/shared/validation.ts`、`src/preload/index.ts`、`src/main/ipc/registerHandlers.ts`：
  - 注册 Track 4 的 `TasksIpcContract`（`tasks:list`、`tasks:toggle`、`tasks:quickAdd`、`tasks:rolloverYesterday`），并在 `window.hjmnote.tasks` 暴露具名方法；
  - 将 `tasks:list`、`tasks:toggle` 加入 `captureChannels` 白名单（仅用于速记浮窗「今日脉搏」微视图勾选今日待办，仍严守最小权限）；
  - 更新 `tests/unit/ipc.test.ts` 与 `tests/unit/preload.test.ts` 的路由计数与校验断言。
- `src/main/index.ts`：
  - 将 `TrayService` 回调钩子传入 `installDesktopRuntime`：`onOpenMainWindow: showWindow`、`onOpenDaily: () => sendCommand('daily')`、`onOpenUpdates: openUpdatesPanel`、`onQuit: () => { quitting = true; app.quit() }`；
  - 菜单栏「文件」新增「新建文件夹」入口，菜单栏「视图」新增「今日与待办」与「打字机聚焦模式」入口（保持 `commands.ts` 快捷键唯一性）。

### 2.2 根治内测反馈：今日日记模板统一 + 闪念速记精准插入「今日记录」
1. **统一单一日记模板**（`src/shared/text.ts` 与 `src/main/features/workbench/dailyTemplateService.ts`）：
   - 两者使用完全一致的默认日记正文结构，**去掉正文首行重复的 `# ${dailyKey}` H1 标题**（因为页面顶部已展示大号日期标题）：
     ```markdown
     ## 今日记录


     ## 想法与灵感


     ## 明日计划
     ```
2. **智能定位小节插入 + 相邻列表无缝合并**（`src/main/features/desktop/quickCaptureService.ts`）：
   - 当 `target === 'daily'` 写入今日日记时，优先在文档顶层节点中查找文本为 `今日记录` 的 `heading` 节点，将新速记条目**精准插入到该小节末尾**（即下一个同级或更高级 `heading` 之前，如 `## 想法与灵感` 之前），**绝不再掉进末尾的 `明日计划` 下面**；
   - 若紧邻插入点之前已经是一个 `bulletList`（且新增节点也是 `bulletList`），将新的 `listItem` 无缝合并到该 `bulletList` 中，消除连续速记之间的多余空行；
   - 若用户手动删改了日记结构找不到 `今日记录`，则优雅回退到文末追加；
   - 补齐对应单测（验证连续速记落在 `今日记录` 之下且位于 `想法与灵感` 与 `明日计划` 之前，且相邻条目合并为同一列表）。

### 2.3 文件夹目录体系接线（Track 1）
- `src/renderer/stores/workspaceLayout.ts`：`isTreePage` 包含 `doc.kind === 'folder'`；`reconcileLayout` 支持 `case 'tasks': title = '今日与待办'; break`；首次初始化选中的默认打开文档仍优先选普通 `page`（跳过 `folder`）。
- `src/renderer/components/LeftSidebar.tsx`：
  - 在「文档」分组标题右侧同时提供「新建文件夹」（`FolderPlus`）与「新建文档」（`Plus`）两个轻盈图标按钮；
  - 文档树右键/更多操作菜单支持在文件夹或页面下「新建子文档」「新建子文件夹」；
  - 为文档树节点挂载 HTML5 拖拽荷载（`DOCUMENT_MIME` / `FOLDER_MIME`，复用 `src/renderer/features/canvas/drops.ts`），支持直接从侧边栏拖文档或文件夹到打开的无限白板上自动生成实时卡片或分组 Frame！
- `src/renderer/components/DocumentStage.tsx`：
  - 当 `page.kind === 'folder'` 时，直接渲染 `FolderOverviewView`（Craft 风格网格/列表卡片总览页，支持原地重命名、过滤、新建子文档/子文件夹与点击打开）；
  - 当 `page.kind !== 'folder'` 时，继续渲染编辑器页面并接入下方 2.4 与 2.5。

### 2.4 封面工作室、悬浮刻度目录、双链悬停预览与分享卡片（Track 1 + Track 2 + Track 3）
- `src/renderer/components/DocumentStage.tsx`：
  - 将旧 `<MountainCover />` 替换为 Track 3 的 `<CoverBanner cover={page.cover} onChange={...} onUploadAsset={window.hjmnote.assets.save} />`，并在工具栏「更多操作」及无封面时的页面顶部支持打开 `<CoverStudio />`（8 套 OKLCH 艺术封面 + 本地上传 + 拖拽调焦）；
  - 在页面元信息条展示 `estimateReadingMinutes(page.wordCount)`（「约 X 分钟阅读」）；
  - 页面工具栏增加「打字机聚焦模式」切换按钮（传入 `StudioEditor` → `BlockEditor typewriterMode`）与「生成精美分享卡片」入口（打开 Track 2 的 `<ShareCardModal />`）；
  - 接入 `useHeadingScrollspy(scroller, headings)` 同步更新右侧检查器大纲高亮，并在右侧检查器收起（`!showInspector`）时渲染 `<FloatingTocRail />` 极简悬浮刻度目录条！
- `src/renderer/features/knowledge/KnowledgeNodes.tsx`（或 `EditorSurface.tsx`）：
  - 为正文内的 `[[WikiLink]]` 接入 Track 1 的 `LinkHoverPreview`（悬停 260ms 弹出毛玻璃预览卡，`⌘` 点击在右侧分屏打开对照阅读，通过 `window.hjmnote.documents.get(id)` 读取并缓存预览数据）。

### 2.5 今日待办指挥舱、顶栏今日脉搏与正文 `/database` 内嵌视图（Track 2 + Track 4）
- `src/renderer/components/LeftSidebar.tsx` + `src/renderer/App.tsx` + `src/renderer/stores/workspaceStore.ts`：
  - 左侧快捷访问区新增「今日与待办」（`CheckSquare` 图标 + 未完成任务数量微标），点击在工作台打开 `kind: 'tasks'` 标签页渲染 `<TasksView />`（支持跳转原文、勾选同步刷新文档状态与今日待办计数）；
  - 在独立速记浮窗（`QuickCaptureSurface`）接入 `todayPulse`（读取 `window.hjmnote.tasks.list()` 与勾选 `window.hjmnote.tasks.toggle(...)`），让 macOS 顶部状态栏点开就能直接切换查看与勾选今日待办！
- `src/renderer/components/EditorSurface.tsx` + `src/renderer/features/editor/`（新增 `EmbeddedDatabaseExtension.tsx`）：
  - 注册 `/database`（「嵌入数据库」）斜杠命令，插入带唯一 UUIDv7 `blockId` 的 `embeddedDatabase` 节点，节点内渲染数据库选择器或 Track 4 的 `<EmbeddedDatabaseBlock />`，支持切换视图与右上角「完整打开 ↗」跳转。
- `src/renderer/components/CommandPalette.tsx`：
  - 在 `⌘K` 命令面板注册所有新动作：「新建文件夹」「打开今日与待办」「页内查找（⌘F）」「切换打字机聚焦模式」「生成精美分享卡片…」「查看更新日志…」。

### 2.6 版本号与更新日志同步（`v1.1.0`）
- `package.json`：`version` 升级为 `"1.1.0"`；
- `CHANGELOG.md` 与 `src/shared/changelog.ts`：顶部新增完整的 **`v1.1.0`**（`2026-12-25`）更新日志（涵盖文件夹与悬浮目录、macOS 顶栏灵动速记、精美卡片长图分享、页内查找/封面工作室/图片调宽/打字机聚焦、今日待办指挥舱与昨日顺延、白板 Tidy Up 与 PNG/SVG 导出、数据库汇总与 `/database` 内嵌、以及今日速记精准插入「今日记录」修复）。

### 2.7 端到端 Playwright E2E 验证（`tests/e2e/v11.spec.ts`）
新增 `tests/e2e/v11.spec.ts`（确保所有已有 E2E 与新增 E2E 全部通过）：
1. 创建文件夹 → 拖入文档 → 点击文件夹进入 Craft 风格卡片总览页并切换网格/列表视图；
2. 收起右侧检查器 → 验证极简悬浮目录刻度条出现并悬停展开跳转；
3. 打开文档按 `⌘F` 唤起页内查找替换浮条并完成搜索与替换；切换封面工作室预设；打开「生成精美分享卡片」弹窗切换模板；
4. 在文档写入 `- [ ]` 待办 → 打开左侧「今日与待办」指挥舱验证聚合与勾选回写原文档；
5. 打开无限白板验证双击新建便签、框选对齐与导出菜单；打开数据库验证底部汇总栏；
6. 触发闪念速记存入今日日记，验证新条目精准落在「今日记录」之下而非「明日计划」之下；
7. 保持零 console error、零 page error。

---

## 3. 验收标准

- `export PATH="/usr/local/share/nvm/versions/node/v24.19.0/bin:$PATH"`
- `pnpm typecheck` 零错误
- `pnpm test` 全部单元测试全绿
- `pnpm build` 通过
- `pnpm test:e2e tests/e2e/v11.spec.ts` 通过（且不破坏现有 `tests/e2e/` 套件）
- 严守 `docs/DESIGN_SYSTEM.md`（纯 OKLCH 令牌、零硬编码 Hex、三套主题高质感、尊重 `prefers-reduced-motion`）
