# V1.4 Track 6 — AI 设置中心（去 Ollama / Token 进度 / MCP 管理 / 信任策略）与内联助手升级（`feat/v14-ai-settings-inline`）

## 1. 目标与定位

升级现有设置页的 **AI 配置面板（`src/renderer/features/ai/settings/`）** 与编辑器 **`⌘J` / `/ai` 内联助手（`src/renderer/features/ai/inline/`）**：
1. **AI 设置中心彻底移除 Ollama**，全面切换为 **HJM·Cloud Token 额度仪表与加油包展示 + BYOK 本机 Token 统计 + Agent 轻信任审批策略 + 图形化外部 MCP Server 管理**；
2. **编辑器 `⌘J` 内联助手升级**：展示每次改写的 Token 消耗小灰标、支持用户自定义快捷改写指令预设、并新增一键「**交给 Agent 深挖**」无缝流转至右侧 HJM·Agent 工作台。

共享契约已锁定于 `src/shared/contracts/ai.ts` 与 `src/shared/contracts/agent.ts`，**禁止修改契约文件**。

---

## 2. 严格文件所有权边界（零合并冲突）

### 允许新增 / 修改的文件
- `src/renderer/features/ai/settings/**/*`
- `src/renderer/features/ai/inline/**/*`
- `tests/unit/v14AiSettingsInline.test.tsx`（新建，全面测试去 Ollama、Token 进度/加油包、信任开关、MCP Server 配置与连接测试、内联自定义指令与 Agent 转交）

### 严格禁止修改的文件
- ❌ `src/renderer/features/ai/agent/**`（Track 5 独占）
- ❌ `src/renderer/features/ai/assistant/**`
- ❌ `src/main/**`、`src/preload/**`、`src/shared/**`、`src/renderer/stores/**`、`src/renderer/App.tsx`
- ❌ `tests/unit/v13AiInline.test.ts`（Track 3 独占；注意必须保持 `AiSettingsPanel` 与 `InlineAiPopover` 向后兼容该文件第 648–681 行的最小 props 静态渲染！）
- ❌ `package.json`、`pnpm-lock.yaml`

---

## 3. 核心工程规格

### 3.1 AI 设置中心重构（`src/renderer/features/ai/settings/`）
1. **彻底移除 Ollama**：
   - 模型供给切换器仅保留两档：**`HJM·Cloud 官方代理`** 与 **`BYOK 自带 API Key`**（严禁渲染任何 Ollama 选项卡、输入框或 `ai-ollama-config`）；
   - 若传入的 `initialSettings.provider === 'ollama'`（老配置过渡），UI 自动将其展示为 `'byok'`（若已配 Key）或 `'cloud'`。
2. **HJM·Cloud Token 额度面板 & BYOK 本机用量卡片**：
   - **Cloud 档位**：
     - 取消旧的「今日已用 x / 15 次」文案，改为精致的 **Token 额度卡片**：
       - 若 `quota.unlimited === true`：显示温润「无上限」徽标 + `今日已用 XXK tokens（输入 / 输出）`；
       - 否则显示平滑进度条：`今日已用 XXK / 每日额度 XXK tokens` + 输入/输出明细；若 `bonusTokens > 0` 展示 `加油包余额 +XXK tokens`；若存在 `outputTokenWeight > 1` 附轻提示「输出按 Nx 折算」；
       - 保留未登录引导按钮与「刷新额度 / 测试连接」按钮。
   - **BYOK 档位**：
     - 保留 6 个预设（DeepSeek / OpenAI / Claude / 通义千问 / OpenRouter / 自定义）、Base URL、模型名与 macOS Keychain 加密 API Key 输入；
     - 接受可选 `usageStats?: AiLocalUsageStats | null` prop（或调用可选 `agentApi?.getUsageStats()`），展示「本机今日已用 XXK tokens · 累计 XXK tokens」卡片。
3. **Agent 行为与审批安全策略区块**：
   - **写入审批模式（`trustMode`）**：双选卡片——
     - **严格审批（默认推荐）**：所有写入知识库的操作均弹出预览卡片，确认后才执行并自动拍快照；
     - **轻信任模式**：允许「新建文档、打标签、补双链」自动执行；修改现有文档、多维表、白板与外部 MCP 调用仍强制弹窗确认。
   - **单次任务最大步数（`maxStepsPerRun`）**：范围 2～25 的滑块/数字微调（默认 12），配清晰说明。
   - **自定义写作偏好（`customSystemPrompt`）与温度（`temperature`）**：保留原有精调体验。
4. **外部 MCP Server 图形化管理（`McpSettingsSection.tsx`）**：
   - 展示已配置的 `settings.mcpServers` 列表（每项含启停 Toggle、名称、传输方式徽章 `stdio` / `HTTP`、最近连接状态与发现工具数、编辑/测试/删除按钮）；
   - 新增/编辑 MCP Server 表单（行内折叠或弹层，绝不用 `window.prompt/confirm`）：
     - 名称、传输类型（`stdio` 本地命令 或 `http` 远程地址）；
     - `stdio` 模式：启动命令（如 `npx`）、参数列表（按行或空格解析）与可选环境变量键值表；
     - `http` 模式：服务 URL 与可选自定义请求头键值表；
     - **工具调用前需人工审批开关**（`requireApproval`，默认开启）；
     - 点击「测试连接」调用可选 `agentApi?.testMcpServer(config)`，实时展示连接结果与发现的工具名列表（未连接 `agentApi` 时优雅提示保存后生效）。
5. **Props 向后兼容**：
   - `AiSettingsPanel` 保持原有必需 props 极简兼容（`initialSettings`、`api`、`cloudLoggedIn?`、`onOpenCloudLogin?`、`onSettingsChange?`），新增 `agentApi?: Pick<AgentApi, 'listMcpStatus' | 'testMcpServer' | 'getUsageStats'>` 与 `localUsageStats?: AiLocalUsageStats | null` 均为**可选 prop**，保证已有单测与宿主渐进接线零破坏！

### 3.2 编辑器 `⌘J` 内联助手升级（`src/renderer/features/ai/inline/`）
1. **自定义常用改写指令预设**：
   - 支持接收可选 `customPresets?: AiInlinePreset[]` 与 `onSavePresets?: (presets: AiInlinePreset[]) => Promise<void> | void`（或在浮层内管理增删，直接复用 `customInlinePresets` 设置字段）；
   - 浮层快捷动作行在内置 8 个常用动作后展示用户自定义的快捷胶囊（一键即触发 `action: 'custom'` + 对应 `prompt`），并提供轻巧的「+ 存为常用」按钮把当前自由指令快速收藏。
2. **Token 消耗微标**：
   - 监听 `AiStreamEvent` 的 `done.usage`，在 Diff 审阅底部操作栏左侧以克制小灰字展示本次消耗（如 `420 tokens`，悬停显示 `输入 X · 输出 Y`）。
3. **一键「交给 Agent 深挖」联动**：
   - `InlineAiPopover` 与 `InlineAiEditor` 接受可选回调 `onHandoffToAgent?: (payload: { selectionText: string; prompt?: string }) => void`；
   - 在浮层顶栏或结果底部提供精致的「转交 Agent」微按钮——点击后关闭内联浮层，并把当前选区文本与自定义指令无缝送入右侧 HJM·Agent 工作台，开启多步全库调研或跨文档编辑！

---

## 4. 验收与测试要求

运行前务必 `export PATH="/usr/local/share/nvm/versions/node/v24.19.0/bin:$PATH"`：
1. `pnpm typecheck` 零报错；
2. 静态检查 `src/renderer/features/ai/{settings,inline}/` 无硬编码 hex、无 `any`、无 Ollama 字符串残留、无原生弹窗；
3. `npx vitest run tests/unit/v14AiSettingsInline.test.tsx` 全部通过，覆盖：
   - `AiSettingsPanel` 仅渲染 Cloud / BYOK 两档，彻底无 Ollama，且老 `'ollama'` 配置自动优雅回落；
   - Cloud Token 进度条、无上限徽章、加油包显示，以及 BYOK 本机 Token 统计卡片渲染；
   - 信任模式切换、最大步数修改触发正确 `updateSettings` 载荷；
   - MCP Server 新增（`stdio` 与 `http` 校验）、启停、删除与 `testMcpServer` 展示发现工具列表；
   - `InlineAiPopover` 展示自定义预设胶囊、收藏新预设、渲染 `done.usage` Token 小灰标、点击「转交 Agent」触发 `onHandoffToAgent` 回调。
