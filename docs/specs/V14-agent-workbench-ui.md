# V1.4 Track 5 — HJM·Agent 工作台 UI、审批卡片与多模态交互（`feat/v14-agent-workbench-ui`）

## 1. 目标与定位

打造 HJM·NOTE 旗舰级右侧 **`HJM·Agent` 知识代理工作台（`⌘⇧A`）**，严格遵循 `docs/DESIGN_SYSTEM.md`（Warm Paper Light / Crisp Light / Deep Obsidian Dark OKLCH 语义令牌 + `motion/react` 物理弹簧动效 + 极致编辑部审美克制，**零紫蓝 AI 模板渐变、零硬编码 hex 颜色**）。

所有共享契约已锁定于 `src/shared/contracts/agent.ts` 与 `src/shared/contracts/ai.ts`，**禁止修改契约文件**。

---

## 2. 严格文件所有权边界（零合并冲突）

### 允许新增 / 修改的文件
- `src/renderer/features/ai/agent/**/*`（全部组件、子组件、样式 CSS、状态钩子与 `index.ts` 出口）
- `tests/unit/v14AgentWorkbenchUi.test.tsx`（新建，全面覆盖核心交互组件渲染与交互逻辑）

### 严格禁止修改的文件
- ❌ `src/renderer/features/ai/settings/**`、`src/renderer/features/ai/inline/**`（Track 6 独占）
- ❌ `src/renderer/features/ai/assistant/**`（留待主会话最终接线整合）
- ❌ `src/main/**`、`src/preload/**`、`src/shared/**`、`src/renderer/stores/**`、`src/renderer/App.tsx`
- ❌ `package.json`、`pnpm-lock.yaml`

---

## 3. 设计质量与工程规范

- 严格阅读并遵守 `docs/DESIGN_SYSTEM.md`：使用 `--bg-surface`、`--bg-elevated`、`--bg-subtle`、`--text-primary`、`--text-secondary`、`--text-muted`、`--border-subtle`、`--accent`、`--accent-soft` 等语义变量；红绿 Diff 使用语义化柔和 OKLCH 增删底色（三主题均具备高可读对比度）。
- 使用 `motion/react` 弹簧过渡（面板宽窄平滑切换、步骤轨展开、审批卡片入场、按钮按压反馈），并严格尊重 `useReducedMotion()`。
- **渲染进程绝对禁止导入 Electron、Node `fs`/`path` 等模块**，全部数据通过 props 注入的 `AgentApi` 与回调完成。

---

## 4. 核心工程规格

### 4.1 主入口组件契约（`AgentWorkbenchDrawer.tsx` & `index.ts`）
导出 `AgentWorkbenchDrawer`、`AgentWorkbenchCommands`（供 `⌘K` 命令面板注册）以及清晰 Props 类型：
```ts
export interface AgentContextCandidate {
  documents: Array<{ id: string; title: string; icon?: string | null; kind?: string }>
  folders: Array<{ id: string; title: string }>
  databases: Array<{ id: string; title: string }>
  tags: Array<{ id: string; name: string }>
  todayDailyKey: string
}

export interface AgentWorkbenchDrawerProps {
  vaultId?: string
  open: boolean
  onOpenChange: (open: boolean) => void
  api: AgentApi
  onStreamEvent: (listener: (event: AgentStreamEvent) => void) => () => void
  aiEnabled: boolean
  providerLabel: string                // 如 "HJM·Cloud · deepseek-chat" 或 "BYOK · claude-3-5-sonnet"
  quota: AiCloudQuota | null
  activeDoc: { id: string; title: string; icon?: string | null } | null
  activeFolder: { id: string; title: string } | null
  candidates: AgentContextCandidate    // 供 @ 上下文模糊联想选择
  pendingHandoff?: {                   // 来自编辑器 ⌘J「转交 Agent 深挖」的预填交接载荷
    id: string
    prompt?: string
    context?: AgentContextRef
  } | null
  onConsumeHandoff?: (id: string) => void
  onOpenCitation: (citation: { docId: string; blockId?: string | null }) => void
  onOpenEntity?: (target: { kind: 'document' | 'database' | 'canvas'; id: string }) => void
  onVaultMutated?: (touched: { docIds: string[]; databaseIds: string[]; canvasIds: string[] }) => void
  onOpenSettings?: () => void
}
```

### 4.2 顶栏与多轮会话管理（`SessionHeader.tsx`）
- **形态切换**：支持标准抽屉宽（`440px`）与宽屏工作台（`680px`）一键切换（键盘快捷键或顶栏图标）；
- **会话下拉/面板**：
  - 展示全部持久化会话列表（标题、消息数、累计 Token、待审批暖琥珀圆点标识、最近时间）；
  - 支持关键词搜索历史会话、点击「+ 新会话」、原地重命名会话、删除会话（二次行内确认，**严禁使用 `window.confirm`**）；
- **顶部精简状态**：显示当前模型档位微胶囊（点击可跳转 AI 设置）与剩余 Token 微标。

### 4.3 对话消息流、透明执行轨迹与溯源回答（`MessageList.tsx`、`ToolStepsTrail.tsx`、`AgentMarkdown.tsx`）
1. **可折叠执行步骤轨（`ToolStepsTrail.tsx`）**：
   - 运行中默认展开实时跳动的精致步骤列表（图标区分只读/写入/网页/MCP），完成后自动折叠为单行优雅摘要（如 *「已执行 4 步 · 检索知识库、读取 2 篇文档、抓取网页」*），点击可展开查看每步工具名、参数预览、耗时与结果摘要。
2. **溯源回答渲染（`AgentMarkdown.tsx`）**：
   - 渲染标题、列表、代码块（含复制按钮）、表格、加粗/行内代码；
   - 自动解析回答中的 `[1]` / `[2]` 编号与 `[[文档标题]]`，渲染为精致可点击的 `[[原文双链]]` 微胶囊，点击触发 `onOpenCitation` 定位原文块；
   - 每条已完成回复底部显示克制小灰字 Token 脚标（如 `3.8K tokens`），悬停/展开显示 `输入 X · 输出 Y`（若为兜底估算附轻量 `≈` 标记），并附复制与「存为新文档」快捷动作。

### 4.4 交互式 Plan 审批卡 & 写入 Diff 审批卡片（`PlanApprovalCard.tsx`、`WriteApprovalCard.tsx`）
1. **`PlanApprovalCard.tsx`（当触发 `plan_interrupt` 或加载含待决 Plan 的会话时）**：
   - 展示规划摘要与编号步骤清单（每步含标题、具体动作、涉及工具徽标）；
   - 操作区：「**按计划执行**」主按钮 + 「**提出修改意见**」输入框（提交 `decision: 'reject'` 与 `feedback` 让 Agent 修订计划）。
2. **`WriteApprovalCard.tsx`（当触发 `approval_interrupt` 或加载含待决变更的会话时）**：
   - 顶部汇总本次变更条数与全选/反选；
   - 每条 `AgentProposalAction` 配独立复选框与清晰预览：
     - `edit_document`：内嵌可展开的**红绿行级 Diff 视图**（直接复用 `computeLineDiff` from `src/shared/contracts/portability`）；
     - `create_document`：展示目标目录、标签胶囊与可展开的正文预览；
     - `organize_doc`：展示移动目录、增删标签与新增双链清单；
     - `cleanup_inbox`：按分组展示归档目标与条目数；
     - `manage_tasks`：列出新增/勾选/顺延待办；
     - `database_action`：展示新建/更新的表名、字段列胶囊与行预览；
     - `canvas_nodes`：展示白板名、分组数、卡片与连线数；
     - `mcp_tool_call`：高亮展示外部 MCP 服务名、工具名与格式化参数 JSON；
   - 操作区：「**批准已选（N 项）**」主按钮 + 「**拒绝并补充意见**」行内输入框；
   - **执行结果与一键撤回条**：执行成功后展示「已应用 N 项变更（执行前已自动保存版本快照）」，列出受影响文档/数据库/白板的可点击直达标签（触发 `onOpenEntity` 并通知 `onVaultMutated`），并提供醒目但克制的「**一键撤回**」按钮调用 `api.rollbackExecution(executionId)`（撤回后变为「已撤回」只读状态）。

### 4.5 旗舰级 Composer 输入区（`AgentComposer.tsx`、`SkillManagerModal.tsx`）
- **`Agent / Plan` 双态切换胶囊**：位于输入区左下角，清晰区分「直接调研并执行（Agent）」与「先出计划再执行（Plan）」；
- **`@` 上下文挂载弹窗**：输入 `@` 或点击 `@` 按钮弹出分组联想列表（文档 / 文件夹 / 多维表 / 标签 / 今日日记），选中后以可移除微胶囊贴在输入框上方；
- **`/` 技能选择器与自定义管理**：输入 `/` 或点击 `/` 按钮弹出技能列表（内置 6 技能 + 用户自定义技能），选中可立即填充或带入对应默认模式；提供轻量内嵌弹窗支持新建、编辑、删除自定义技能（内置技能只读可复制）；
- **多模态图片粘贴/拖拽/选择**：支持 `Cmd+V` 粘贴截图、拖放图片文件或点击图片图标选择（校验 PNG/JPEG/WebP/GIF、单张 ≤ 4MB、单次最多 4 张），在输入框上方展示精致缩略图预览与移除按钮；
- **流式运行中**：发送按钮变为「停止」按钮调用 `api.abortRun(sessionId)`；支持 `Enter` 发送、`Shift+Enter` 换行、中文输入法组合态（`isComposing`）防误发。

---

## 5. 验收与测试要求

运行前务必 `export PATH="/usr/local/share/nvm/versions/node/v24.19.0/bin:$PATH"`：
1. `pnpm typecheck` 零报错；
2. 静态检查 `src/renderer/features/ai/agent/` 无硬编码 hex 颜色、无 `any`、无 Electron/Node 导入、无原生 `window.alert/confirm/prompt`；
3. `npx vitest run tests/unit/v14AgentWorkbenchUi.test.tsx` 全部通过，覆盖：
   - 会话列表加载/切换/新建/搜索、标准与宽屏模式切换；
   - `Agent / Plan` 模式切换、`@` 上下文挂载、`/` 技能选择与自定义技能保存；
   - 多模态图片校验（合法格式通过、超 4MB 或超 4 张拒绝提示）；
   - `ToolStepsTrail` 折叠与展开、`AgentMarkdown` 双链与 Token 脚标渲染；
   - `PlanApprovalCard` 批准/带意见拒绝、`WriteApprovalCard` 红绿 Diff 渲染 + 勾选部分批准 + 执行后点击「一键撤回」；
   - 流式事件订阅与 `pendingHandoff` 接收入口。
