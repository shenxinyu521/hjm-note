# V1.4 Track 4 — 16 个知识库原生读写工具、零配置网页读取与快照事务执行器（`feat/v14-agent-tools`）

## 1. 目标与定位

交付 HJM·NOTE Agent 的全套**「知识库感官与双手」**（运行在 Electron 主进程，直接操作本地 `VaultManager` 与现有服务）：
1. **9 个只读调研工具**（覆盖知识全景、全实体检索、完整文档深读、正反向双链、全局待办、多维数据库、无限白板、近期日记/速记、以及带 SSRF 防护的零配置网页正文抓取）；
2. **7 个受控写入提案工具**（建文档、块级精修含 Diff、归档整理打标补链、收集箱主题拆解归档、待办批量管理、自动建多维表与写行及嵌入、白板自动生成分组卡片与连线）——全部只做防幻觉 ID 校验与结构化 `AgentProposalAction` 生成，**绝不在工具调用期直接改库**；
3. **`ProposalExecutor` 事务执行器与一键回滚引擎**：在用户审批通过后，执行前自动调用现有 `SnapshotService.captureSnapshot` 为受影响的现有文档拍快照，按事务安全落库，并记录回滚句柄支持一键恢复旧文档与清理本次新建的实体。

共享契约已锁定于 `src/shared/contracts/agent.ts` 与 `src/shared/contracts/ai.ts`，**禁止修改契约文件**。

---

## 2. 严格文件所有权边界（零合并冲突）

### 允许新增 / 修改的文件
- `src/main/features/ai/agent/tools/**/*`
- `src/main/features/ai/agent/executor/**/*`
- `tests/unit/v14AgentTools.test.ts`（新建，基于真实临时 `VaultManager` 端到端测试全部 16 个工具、SSRF 防护、防幻觉校验、执行落库与一键回滚）

### 严格禁止修改的文件
- ❌ `src/main/features/ai/agent/runtime/**`、`storage/**`、`mcp/**`（Track 3 独占）
- ❌ `src/main/features/ai/providers/**`、`rag/**`
- ❌ `src/renderer/**`、`src/shared/**`、`src/preload/**`、`src/main/ipc/**`、`server/**`
- ❌ `package.json`、`pnpm-lock.yaml`

---

## 3. 核心工程规格

### 3.1 与 Track 3 零耦合的导出契约（`tools/index.ts`、`executor/index.ts`）
- `src/main/features/ai/agent/tools/index.ts` 导出：
  - `createVaultAgentTools(deps: VaultAgentToolDeps): VaultAgentToolBundle`
  - `VaultAgentToolDeps` 接受 `{ vault: VaultManager; fetchImpl?: typeof fetch }`；
  - `VaultAgentToolBundle` 返回：
    ```ts
    {
      readTools: StructuredToolInterface[]   // 9 个只读工具（@langchain/core/tools 的 tool() 创建）
      writeTools: StructuredToolInterface[]  // 7 个写入提案工具
      collectCitations(): VaultCitation[]    // 汇总本轮被读/检索命中的真实文档引用，按 index 1..N 编号
      drainProposals(): AgentProposalAction[] // 取出并清空本步收集到的写入提案列表
      resetTurn(): void                      // 新一轮用户提问开始时重置引用与提案缓冲
    }
    ```
- `src/main/features/ai/agent/executor/index.ts` 导出：
  - `ProposalExecutor` 类，构造参数 `{ vault: VaultManager; rollbackDbPath?: string }`（默认可将回滚句柄存放在内存中并可选持久化到 `${vaultRoot}/.hjmnote/agent-rollbacks.json` 或独立 SQLite 表，确保跨次查询可靠回滚）；
  - `executeProposal(proposal: AgentWriteProposal, decision: { approvedActionIds: string[] }, invokeMcpTool?: ...): Promise<AgentExecutionResult>`；
  - `rollback(executionId: string): Promise<{ ok: true; restoredDocIds: string[]; removedIds: string[] }>`。

### 3.2 9 个只读调研工具规格（`tools/readTools.ts`、`tools/webFetchTool.ts`）
所有工具均使用 `@langchain/core/tools` 的 `tool(fn, { name, description, schema })` 与 `Zod v4` 严格校验，输出简洁结构化 JSON/Markdown 文本并严格控制单次返回长度（避免撑爆模型上下文）：
1. **`get_vault_overview`**：返回目录树（文件夹与文档层级，限制最多 200 个核心节点附总数统计）、全部标签（名称与文档数）、全部多维数据库（ID、标题、行数）及无限白板清单（ID、标题、节点数）。
2. **`search_vault`**：参数 `{ query, entityTypes?: ('doc'|'daily'|'database'|'canvas')[], folderId?, tag?, days?, limit? }`。复用 SQLite FTS5 (`documents_fts_trigram` / `documents_fts_unicode`)、数据库行标题与属性文本、以及白板节点文本进行跨实体检索，命中文档自动登记到本轮 `citations`。
3. **`read_document`**：参数 `{ docId, offsetChars?, maxChars? }`（默认 `maxChars = 8000`）。读取完整文档标题、路径、标签、更新时间、以及带 `[block:<id>]` 标记的 Markdown 正文（复用 `richDocToMarkdown`），大文档返回 `hasMore` 与 `nextOffset` 支持分段续读，并自动登记引用。
4. **`get_links`**：参数 `{ docId }`。调用 `LinkRepo.getBacklinks` 与正向出链查询，返回关联文档 ID、标题与上下文片段，供 Agent 顺藤摸瓜深读。
5. **`list_tasks`**：参数 `{ status?: 'open'|'done'|'all', docId?, query?, limit? }`。调用 `TasksService` 聚合全库待办，返回来源文档、块 ID、状态与正文。
6. **`query_database`**：参数 `{ databaseId, query?, limit? }`。调用 `DatabaseRepo` 读取多维数据库的全部属性列（名称、类型、选项）与筛选后的行记录（含行 ID、标题、各列值）。
7. **`read_canvas`**：参数 `{ canvasId }`。调用 `CanvasRepo` 读取无限白板的分组 Frame、便签/文本/文档卡片节点及连线关系摘要。
8. **`list_recent_activity`**：参数 `{ days?: number, includeDaily?: boolean }`（默认 `days = 7`）。拉取指定天数内的日记（按 `daily_key` 倒序）与近期修改的活跃文档摘要及速记列表，自动登记引用。
9. **`fetch_webpage`（`tools/webFetchTool.ts`）**：参数 `{ url, maxChars? }`。
   - **严格 SSRF 安全校验**：仅允许 `http:` / `https:`，**强制拦截** `localhost`、`127.0.0.0/8`、`10.0.0.0/8`、`172.16.0.0/12`、`192.168.0.0/16`、`169.254.0.0/16`、`::1`、`fc00::/7`、`fe80::/10` 及 `.local` / `.internal` 主机名（并对 DNS 解析结果做私网 IP 校验，测试时可注入 `fetchImpl` 与 `resolveHost`）；
   - 带 `12s` 超时与 `2 MB` 响应体上限；仅接收 `text/html`、`text/plain`、`text/markdown`、`application/json`；
   - 使用零外部依赖的轻量 HTML 正文提取器（剔除 `<script>`/`<style>`/`<nav>`/`<footer>`/`<aside>`，保留标题、段落、列表、代码块、表格与链接转为干净 Markdown，截断至 `maxChars` 默认 `8000` 字）。

### 3.3 7 个受控写入提案工具规格（`tools/writeTools.ts`）
每个写入工具在被模型调用时：**不修改任何数据库**，而是执行**防幻觉校验**（校验 `docId` / `parentId` / `databaseId` / `canvasId` / `targetDocId` 均真实存在且未软删除；若不存在立即返回清晰纠错信息让模型自我修正），然后构造对应的 `AgentProposalAction` 推入提案缓冲区，返回「已生成变更提案（等待用户审批）」：
1. **`propose_create_document`**：校验可选 `parentId` 为真实文件夹或文档，生成 `kind: 'create_document'`（`autoApplyEligible: true`）。
2. **`propose_edit_document`**：支持 `replace_block`（校验 `targetBlockId` 存在）、`append_section`（按标题定位小节或在文末追加）、`replace_full`；真实读取当前文档生成准确的 `beforeMarkdown` 与 `afterMarkdown`（供前端直接渲染红绿 Diff），生成 `kind: 'edit_document'`（`autoApplyEligible: false`）。
3. **`propose_organize_doc`**：校验目标文档、目标目录与 `addLinks` 中的目标文档均存在，生成 `kind: 'organize_doc'`（`autoApplyEligible: true`）。
4. **`propose_cleanup_inbox`**：校验源收集箱/日记文档及每组已存在的 `targetDocId`，生成 `kind: 'cleanup_inbox'`（`autoApplyEligible: false`）。
5. **`propose_manage_tasks`**：校验每条 `add`/`toggle`/`defer_to_today` 目标，生成 `kind: 'manage_tasks'`（`autoApplyEligible: false`）。
6. **`propose_database_action`**：支持 `create_database`（含列定义与初始行）、`upsert_rows`（校验已有 `databaseId`）、`embed_in_doc`（校验 `databaseId` 与 `embedDocId`），生成 `kind: 'database_action'`（`autoApplyEligible: false`）。
7. **`propose_canvas_nodes`**：支持向已有白板或新建白板批量布局分组 Frame、便签/文本/文档卡片节点（防重叠自动网格坐标排布）与连线，生成 `kind: 'canvas_nodes'`（`autoApplyEligible: false`）。

### 3.4 安全事务执行器与一键回滚（`executor/proposalExecutor.ts`、`markdownToRich.ts`）
1. **Markdown → TipTap 富文本转换器（`markdownToRich.ts`）**：
   - 将 Agent 产出的标准 Markdown（标题 H1–H3、段落、无序/有序列表、任务列表 `- [ ]` / `- [x]`、引用块、代码块、分割线、行内加粗/斜体/代码/链接、`[[双向链接]]`）稳定转换为 HJM·NOTE 兼容的 TipTap ProseMirror JSON，调用 `RichDocumentService.saveRichContent` 落库并同步刷新 FTS5 索引与 `LinkRepo.syncDocumentLinks`！
2. **执行前自动拍快照**：
   - 对每一项即将修改的**已有文档**（含 `edit_document`、`organize_doc`、`cleanup_inbox` 的源与目标文档、`manage_tasks` 涉及文档、`database_action` 的 `embedDocId`），在落库前自动调用 `captureSnapshot(vault, { docId, reason: 'agent', label: 'Agent 变更前自动快照' })`（若 `captureSnapshot` 的 `reason` 枚举有约束，使用其合法值并在 label 注明 Agent 变更），收集全部 `snapshotIds`。
3. **原子执行与单项容错**：
   - 仅执行 `approvedActionIds` 中的动作，记录 `rejectedActionIds`、`touchedDocIds`、`touchedDatabaseIds`、`touchedCanvasIds`、以及新建实体的 `createdDocIds / createdDatabaseIds / createdCanvasIds`；
   - 遇到 `mcp_tool_call` 时通过传入的 `invokeMcpTool` 执行。
4. **一键回滚（`rollback(executionId)`）**：
   - 对 `snapshotIds` 逐一调用 `restoreSnapshot(vault, snapshotId)` 恢复文档至变更前状态；
   - 对本次新建的 `createdDocIds`、`createdDatabaseIds`、`createdCanvasIds` 执行软删除（`deleted_at` 置当前时间戳）并同步清理相关状态；
   - 标记该 `executionId` 为已回滚，防止重复回滚，返回 `{ ok: true, restoredDocIds, removedIds }`。

---

## 4. 验收与测试要求

运行前务必 `export PATH="/usr/local/share/nvm/versions/node/v24.19.0/bin:$PATH"`：
1. `pnpm typecheck` 零报错；
2. `npx vitest run tests/unit/v14AgentTools.test.ts` 全部通过，且在真实临时 `VaultManager` 上验证：
   - 9 个只读工具全部返回准确数据且 `collectCitations()` 产出有效去重引用；
   - `fetch_webpage` 拦截全部私网/回环地址（SSRF 必测）并正确提取模拟 HTML 正文为干净 Markdown；
   - 7 个写入提案工具对不存在的假 ID 拒绝生成提案（防幻觉校验），对合法输入产出精确提案与 Diff；
   - `ProposalExecutor` 端到端落地建文档、块级修改（同步更新 FTS5 与双链）、整理标签与目录、收集箱拆解归档、待办操作、自动新建多维表与写行及嵌入文档、自动生成白板分组卡片与连线；
   - 执行后调用 `rollback(executionId)`：**被修改的旧文档 100% 恢复原内容，本次新建的文档/多维表/白板被干净撤回**。
