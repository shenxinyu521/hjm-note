# V1.4 Track 3 — LangGraph.js v1 引擎、SQLite 检查点、模型层去 Ollama 与 MCP 管理器（`feat/v14-agent-runtime`）

## 1. 目标与定位

交付 HJM·NOTE 长期演进的全功能 Agent 核心底座（全部运行于 Electron 主进程 Node 24，零 C++ 原生编译依赖）：
1. **模型层彻底移除本地 Ollama 并升级计量能力**（`src/main/features/ai/providers/`）：聚焦 **`HJM·Cloud`** 与 **`BYOK`** 两档，旧版存过 `'ollama'` 配置自动静默回落，全链路支持真实 Token `usage` 统计与内联预设/轻信任配置；
2. **基于 `node:sqlite` 的 LangGraph v1 `SqliteCheckpointSaver` 与持久化会话存储**（`src/main/features/ai/agent/storage/`）：存于独立侧车库 `.hjmnote/agent-sessions.db`，支持多轮会话、技能预设、本机 Token 用量统计与中断断点持久化（重启软件后仍可 `resume`）；
3. **基于 `@langchain/langgraph@1.8` 的 `StateGraph` 引擎与 `HjmCloudChatModel` 适配器**（`src/main/features/ai/agent/runtime/`）：支持 `Agent` 直行与 `Plan` 先规划双态、原生 `interrupt()` 人工审批暂停与 `Command({ resume })` 恢复、多模态图像输入、上下文窗口动态裁剪与 `AbortSignal` 瞬时中止；
4. **基于 `@langchain/mcp-adapters@2.0` 的外部 MCP Server 管理器**（`src/main/features/ai/agent/mcp/`）：管理 `stdio` / `http` MCP Server 连接、测试发现工具、并将外部工具包装为受审批保护的 LangChain 工具接入 Agent。

共享契约已锁定于 `src/shared/contracts/ai.ts` 与 `src/shared/contracts/agent.ts`，**禁止修改契约文件**。

---

## 2. 严格文件所有权边界（零合并冲突）

### 允许新增 / 修改的文件
- `src/main/features/ai/providers/**/*`
- `src/main/features/ai/agent/runtime/**/*`
- `src/main/features/ai/agent/storage/**/*`
- `src/main/features/ai/agent/mcp/**/*`
- `tests/unit/v13AiInline.test.ts`（仅清理已退役的 Ollama 单元测试用例，替换为 Ollama 配置自动迁移验证，并保持组件烟雾测试通过）
- `tests/unit/v14AgentRuntime.test.ts`（新建，全面测试 LangGraph 状态图、Plan/Write interrupt 恢复、SQLite Checkpointer 跨重启恢复、HjmCloudChatModel、Token 统计与 MCP 管理器）

### 严格禁止修改的文件
- ❌ `src/main/features/ai/agent/tools/**`、`src/main/features/ai/agent/executor/**`（Track 4 独占）
- ❌ `src/main/features/ai/rag/**`（留待主会话整合时统一收口）
- ❌ `src/renderer/**`、`src/shared/**`、`src/preload/**`、`src/main/ipc/**`、`server/**`
- ❌ `package.json`、`pnpm-lock.yaml`

---

## 3. 核心工程规格

### 3.1 模型供给层升级与彻底移除 Ollama（`src/main/features/ai/providers/`）
1. **彻底移除 Ollama 执行路径**：
   - 从 `streamProviders.ts`、`sseParser.ts`、`aiRuntime.ts` 移除 Ollama 请求与流式解析；
   - `aiSettingsStore.ts` 读取历史 `ai-settings.json` 时，若发现 `provider === 'ollama'`：当已配置 BYOK API Key 时自动回落为 `'byok'`，否则自动回落为 `'cloud'`（同时忽略旧 `ollamaBaseUrl` / `ollamaModel`）；更新设置时若传入 `provider: 'ollama'` 抛出明确中文错误「已取消本地 Ollama 支持，请选择 HJM·Cloud 或自带 API Key」；
   - 保留 `aiSettingsStore` 对新增字段 `trustMode`（默认 `'strict'`）、`maxStepsPerRun`（默认 `12`）、`customInlinePresets`（默认 `[]`）、`mcpServers`（默认 `[]`）的读写与持久化；
   - 为了保证主分支过渡期 `registerHandlers.ts` 编译不报错，`AiRuntime` 暂时保留方法签名 `listOllamaModels()` 返回 `[]`（标注 `@deprecated`，主会话接线时一并移除 IPC 通道）。
2. **Token 真实采集与 `AiStreamEvent.done.usage`**：
   - `streamOpenAiCompatible` 请求体加上 `stream_options: { include_usage: true }`，解析尾帧 `usage`；
   - `streamAnthropic` 解析 `message_start.message.usage.input_tokens` 与 `message_delta.usage.output_tokens`；
   - `streamCloudProxy` 解析服务端下发的 `{ done: true, usage, quota }` 以及 `{ toolCallDelta }`；
   - `parseAiStream` 返回值扩展为 `{ quota?: AiCloudQuota; usage?: AiTokenUsage }`，`AiRuntime.runInline` 在 `done` 事件中携带 `usage` 并回调可选的 `onUsageRecorded(usage)` 以便记录到本机用量账本。
3. **新增统一 LangChain `BaseChatModel` 工厂（`src/main/features/ai/agent/runtime/modelFactory.ts`）**：
   - **Cloud 模式**：实现 `HjmCloudChatModel extends BaseChatModel`（接入 `@langchain/core/language_models/chat_models`），支持 `bindTools(tools, kwargs)`、`_generate`、`_streamResponseChunks`，将 LangChain `BaseMessage[]`（含 `SystemMessage` / `HumanMessage` 多模态图片块 / `AIMessage` 含 `tool_calls` / `ToolMessage`）转换为 `CloudAiStreamRequest` 发送至 `POST ${serverUrl}/api/v1/ai/chat/stream`（携带 `runId` 与递进 `stepIndex`），实时解析 `delta`、`toolCallDelta`、`usage`、`quota` 并映射为 `ChatGenerationChunk`（含 `AIMessageChunk.tool_call_chunks` 与 `usage_metadata`）；
   - **BYOK 模式**：
     - `preset === 'anthropic'` → 实例化 `@langchain/anthropic` 的 `ChatAnthropic`（传入 Keychain 解密后的 `apiKey`、`model`、`clientOptions: { baseURL }`）；
     - 其余 OpenAI 兼容预设 → 实例化 `@langchain/openai` 的 `ChatOpenAI`（传入 `apiKey`、`model`、`configuration: { baseURL }`、`streamUsage: true`）。

### 3.2 侧车 SQLite 检查点与会话存储（`src/main/features/ai/agent/storage/`）
独立数据库路径：`${vaultRoot}/.hjmnote/agent-sessions.db`（`PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;`），完全不修改 `vault.db`：
1. **`SqliteCheckpointSaver extends BaseCheckpointSaver`（`checkpointSaver.ts`）**：
   - 实现 `@langchain/langgraph-checkpoint` 的 `getTuple`、`list`、`put`、`putWrites`、`deleteThread` 全部标准接口；
   - 使用 `this.serde.dumpsTyped` / `this.serde.loadsTyped` 序列化 checkpoint、metadata 与 pending writes（存入 `lg_checkpoints` 与 `lg_writes` 两张 `STRICT` 表，含 `BLOB` 数据列）；
   - 必须保证：触发 `interrupt()` 挂起后，**关闭数据库并新建一个 `SqliteCheckpointSaver` + 重新编译 `StateGraph` 实例**，用同一 `thread_id` 调用 `Command({ resume })` 能 100% 从断点继续执行！
2. **`AgentSessionStore`（`sessionStore.ts`）**：
   - 管理 4 张表（全部含 `id`, `created_at`, `updated_at`, `deleted_at`, `revision`）：
     - `agent_sessions`：会话元数据、当前模式、状态、总 Token 数、是否存在待决中断；
     - `agent_messages`：消息正文、上下文引用 JSON、图片元数据（可存缩略图或安全大小以内 dataUrl）、步骤轨 JSON、引用 JSON、Plan/Write 提案 JSON、执行结果 JSON、Token usage JSON；
     - `agent_skills`：用户自定义技能（`listSkills()` 自动合并 `BUILTIN_AGENT_SKILLS` 与自定义技能，禁止删除内置技能）；
     - `ai_local_usage_daily`：按本机自然日统计 `input_tokens / output_tokens / total_tokens / request_count`，提供 `recordUsage(usage)` 与 `getUsageStats(): AiLocalUsageStats`。

### 3.3 LangGraph.js v1 状态图与 `AgentService`（`src/main/features/ai/agent/runtime/`）
1. **依赖注入解耦契约（零跨轨道文件导入！）**：
   在 `src/main/features/ai/agent/runtime/types.ts` 中定义清晰的 DI 接口，供主会话将 Track 4 的工具箱与执行器注入：
   ```ts
   export interface AgentToolBundle {
     readTools: StructuredToolInterface[]
     writeTools: StructuredToolInterface[]
     collectCitations(): VaultCitation[]
     drainProposals(): AgentProposalAction[]
     resetTurn(): void
   }
   export interface AgentProposalExecutor {
     executeProposal(
       proposal: AgentWriteProposal,
       decision: { approvedActionIds: string[] },
       invokeMcpTool?: (serverId: string, toolName: string, args: Record<string, unknown>) => Promise<string>
     ): Promise<AgentExecutionResult>
     rollback(executionId: string): Promise<{ ok: true; restoredDocIds: string[]; removedIds: string[] }>
   }
   ```
2. **LangGraph `StateGraph` 拓扑（`agentGraph.ts`）**：
   - 使用 `Annotation.Root` 定义图状态：`messages`、`mode ('agent' | 'plan')`、`planApproved`、`stepCount`、`maxSteps`、`trustMode ('strict' | 'light_trust')`、`pendingProposal`、`executionResult`、`usage`、`citations`；
   - **节点流转**：
     - `agent_node`：将动态裁剪后的消息历史（超出预算时折叠旧工具长返回，保留系统提示词、最近对话与 `@` 挂载上下文）与工具集合（`Plan` 规划阶段仅绑定只读工具 + `submit_plan` 工具；`Agent` 或计划获批后绑定全部只读工具 + 写入提案工具 + 启用的 MCP 工具）送入模型流式推理，实时推送 `delta` 与 `usage` 事件；
     - `tool_node`：逐个执行模型发起的只读工具与写入提案工具，实时推送 `step` 事件（`running` → `done`/`error`），执行后从 `toolBundle.drainProposals()` 收集本步生成的 `AgentProposalAction[]`；
     - `plan_review_node`（当 `mode === 'plan'` 且模型提交计划时）：调用 LangGraph 原生 **`interrupt({ kind: 'plan', proposal })`** 挂起并向前端发送 `plan_interrupt` 事件；用户 `approve` 后设置 `planApproved = true` 进入执行循环，用户 `reject`（带可选 `feedback`）则把反馈作为 `HumanMessage` 回注 `agent_node` 重新修订计划；
     - `approval_gate_node`（当 `pendingProposal.actions.length > 0` 时）：
       - 若 `trustMode === 'light_trust'` 且**全部**动作均满足 `action.autoApplyEligible === true`（仅限新建文档/整理标签双链）：跳过人工确认直接进入 `execute_node`；
       - 否则调用 LangGraph 原生 **`interrupt({ kind: 'approval', proposal })`** 挂起并向前端推送 `approval_interrupt` 事件；
       - 恢复后：若用户 `approve` 且选中 `approvedActionIds`，进入 `execute_node` 调用 `executor.executeProposal(...)`，推送 `execution_result` 事件并将执行摘要作为 `ToolMessage`/上下文回注 `agent_node` 生成最终总结；若用户 `reject`（带反馈），回注拒绝理由让 `agent_node` 调整或结束；
     - **防死循环与步数熔断**：`stepCount >= maxSteps` 时自动移除工具绑定强制要求模型输出收敛总结。
3. **`AgentService` 公开门面（`agentService.ts`）**：
   - 完整实现 `AgentIpcContract` 对应的所有服务方法（`listSessions`, `getSession`, `createSession`, `renameSession`, `deleteSession`, `sendMessage`, `resumeInterrupt`, `abortRun`, `rollbackExecution`, `listSkills`, `saveSkill`, `deleteSkill`, `listMcpStatus`, `testMcpServer`, `getUsageStats`）及 `dispose()`（切库或退出时安全中止所有活动运行并关闭 MCP 进程与 SQLite 连接）。
   - 支持**多模态图片消息**：将 `AgentImageAttachment[]` 转为 LangChain 标准 `HumanMessage` content blocks（`{ type: 'text', text }` + `{ type: 'image_url', image_url: { url: dataUrl } }`）；若上游返回不支持视觉的错误，转译为清晰中文提示「当前所选模型不支持图片识别，请切换支持视觉的模型（如 GPT-4o / Claude / Qwen-VL）后重试」。

### 3.4 外部 MCP 管理器（`src/main/features/ai/agent/mcp/mcpManager.ts`）
- 封装 `@langchain/mcp-adapters` 的 `MultiServerMCPClient`；
- 按 `AiSettings.mcpServers` 中 `enabled === true` 的配置惰性连接 `stdio`（命令白名单校验禁止空字符与 shell 注入，使用参数数组直接 spawn）与 `http`（校验有效 URL）服务；
- 若某个 MCP Server 连接失败，**严禁阻塞整个 Agent 启动**，而是记录该服务的 `error` 状态并在 `listMcpStatus()` 中汇报，其余工具照常运行；
- 当 `config.requireApproval === true` 时，外部 MCP 工具在执行前不直接静默调用，而是产出一条 `kind: 'mcp_tool_call'` 的 `AgentProposalAction` 进入审批闸门，由用户在界面确认后再通过 `invokeMcpTool` 执行！
- 提供 `testServer(config): Promise<McpServerStatus>`（带 10 秒超时，返回发现的工具列表并立即释放临时连接）。

---

## 4. 验收与测试要求

运行前务必 `export PATH="/usr/local/share/nvm/versions/node/v24.19.0/bin:$PATH"`：
1. `pnpm typecheck` 零报错；
2. `npx vitest run tests/unit/v13AiInline.test.ts tests/unit/v14AgentRuntime.test.ts` 全部通过；
3. `tests/unit/v14AgentRuntime.test.ts` 必须使用真实 `LangGraph StateGraph` + 真实 `SqliteCheckpointSaver`（搭配 Mock `BaseChatModel` 与 Mock `AgentToolBundle`/`AgentProposalExecutor`，无需真实外网 API Key）覆盖：
   - 多步 ReAct 只读工具调用 → 流式输出最终答案 + Token 累加统计；
   - `Plan` 模式触发 `plan_interrupt` → 模拟**关闭并重建数据库/图实例** → `resumeInterrupt(approve)` 无缝恢复执行；
   - 写入工具触发 `approval_interrupt` → 审批部分勾选执行、拒绝带反馈重做、以及 `light_trust` 模式下 `autoApplyEligible` 动作免审批自动执行；
   - `HjmCloudChatModel` 正确编解码 `tools`、`tool_calls` 分片、多模态 `image_url`、`runId` 与 `usage`/`quota`；
   - 旧版 `provider: 'ollama'` 设置平滑迁移回落、以及尝试设置为 `'ollama'` 被拒绝；
   - `McpManager` 故障隔离（坏配置不阻断 Agent）与审批包装测试。
