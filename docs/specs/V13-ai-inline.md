# V1.3 Track 4 — AI 三档供给底座与编辑器 `⌘J` 内联流式助手（`feat/v13-ai-inline`）

## 1. 目标与设计原则

构建 HJM·NOTE 统一、隐私可控、极度克制的 **AI 运行时底座** 与 **写作心流内联助手（`⌘J` / `/ai`）**：
1. **三档无缝模型供给**：
   - `cloud`（`HJM·Cloud` 官方体验代理，登录即用，每日免费额度由云端下发）；
   - `byok`（自带 Key，支持 DeepSeek / OpenAI / Claude / 通义千问 / OpenRouter / 任意 OpenAI 兼容端点，Key 密文存 macOS Keychain，渲染进程永不接触明文 Key）；
   - `ollama`（本机 Ollama `http://127.0.0.1:11434` 自动探测已装模型，100% 离线零数据外发）。
2. **编辑器内联流式助手（`⌘J` / `/ai`）**：原地暖纸玻璃微浮层，内置高频指令 + 自由输入，SSE 丝滑流式输出 + **红绿 Diff 对比审阅**，一键「替换选区 / 插入下方 / 继续追问 / 放弃」，随时 `Esc` 中止。
3. **审美克制铁律**：零紫色渐变、零机器人头像、零硬编码 hex；总开关关闭后界面 **0 AI 痕迹**。

共享契约已预埋于 `src/shared/contracts/ai.ts`，**禁止修改契约文件**。

---

## 2. 严格文件所有权边界（零合并冲突）

### 允许新增 / 修改的文件
- `src/main/features/ai/providers/aiKeyVault.ts`（BYOK API Key 通过可注入 `SecretCipher`/Electron `safeStorage` 密文保存于 `.hjmnote/ai-key.enc`，生成脱敏提示如 `sk-****3f9a`）
- `src/main/features/ai/providers/aiSettingsStore.ts`（`.hjmnote/ai-settings.json` 读写与 Zod 校验）
- `src/main/features/ai/providers/sseParser.ts`（健壮的跨 chunk SSE / NDJSON 流式解析器，兼容 OpenAI、Anthropic、Ollama 与 HJM·Cloud 代理流）
- `src/main/features/ai/providers/streamProviders.ts`（统一流式调用封装：`streamCloudProxy`、`streamOpenAiCompatible`、`streamAnthropic`、`streamOllama`、`listOllamaModels`、`fetchCloudQuota`、`testProviderConnection`，全部支持注入 `fetchImpl` 与 `AbortSignal`）
- `src/main/features/ai/providers/inlinePrompts.ts`（9 种内联写作指令的高质量中文编辑部 Prompt 构造器，明确要求仅输出可直接落盘的正文/Markdown、不附带多余寒暄）
- `src/main/features/ai/providers/aiRuntime.ts`（统一主进程 AI Runtime：管理活动流 `AbortController`、并发取消、发送 `AiStreamEvent`、同时向外导出干净的 `AiTextStreamer` 接口供 Track 5 在 Integration 阶段复用）
- `src/main/features/ai/providers/index.ts`
- `src/renderer/features/ai/inline/inlineDiff.ts`（词/段级轻量 Diff 算法，支持中英文混排高亮展示原文本删除与新文本新增）
- `src/renderer/features/ai/inline/DiffPreview.tsx`（克制的暖纸红绿 Diff 预览组件，支持在「对比视图 / 纯净预览」间一键切换）
- `src/renderer/features/ai/inline/InlineAiPopover.tsx`（编辑器 `⌘J` / `/ai` 悬浮微浮层：预设指令胶囊、自由指令输入框、流式呼吸输出、停止按钮、Diff 审阅与「替换 / 插入下方 / 继续追问 / 放弃」动作栏，中文 IME 防误触发）
- `src/renderer/features/ai/inline/ai-inline.css`（纯 OKLCH 令牌，适配三主题）
- `src/renderer/features/ai/inline/index.ts`
- `src/renderer/features/ai/settings/AiSettingsPanel.tsx`（偏好设置中的「AI 知识副驾驶」面板：总开关、三档供给切换卡片、`cloud` 免费额度实时进度条、`byok` 预设下拉 + Base URL + 模型 + 密文 Key 输入与清除、`ollama` 地址 + 一键探测刷新本地模型列表、温度滑块、系统风格提示、以及「测试连接」按钮与延迟反馈）
- `src/renderer/features/ai/settings/ai-settings.css`（纯 OKLCH 令牌，适配三主题）
- `src/renderer/features/ai/settings/index.ts`
- `tests/unit/v13AiInline.test.ts`

### 严格禁止修改的文件
- ❌ `server/**`、`deploy/**`
- ❌ `src/shared/**`、`src/main/index.ts`、`src/main/ipc/*`、`src/preload/*`
- ❌ `src/main/features/ai/rag/**`、`src/renderer/features/ai/assistant/**`（Track 5 独占）
- ❌ `src/main/features/sync/**`、`src/renderer/features/sync/**`（Track 3 独占）
- ❌ `src/renderer/App.tsx`、`src/renderer/components/*`、`src/renderer/stores/*`、`src/renderer/features/editor/*`

---

## 3. 核心工程规格

### 3.1 统一 Provider 适配与流式协议（`src/main/features/ai/providers/`）
1. **向 Track 5 暴露的最小复用接口**（导出于 `aiRuntime.ts`）：
   ```ts
   export interface AiTextStreamer {
     streamChat(
       messages: AiChatMessage[],
       options?: { temperature?: number; maxTokens?: number; signal?: AbortSignal }
     ): AsyncGenerator<string, { quota?: AiCloudQuota }, void>
     completeChat(
       messages: AiChatMessage[],
       options?: { temperature?: number; maxTokens?: number; signal?: AbortSignal }
     ): Promise<string>
   }
   ```
   - `aiRuntime` 通过依赖注入接收 `getCloudAuth?: () => Promise<{ serverUrl: string; accessToken: string } | null>`，与 Track 3 零耦合！
2. **四类流式解析全覆盖**：
   - **HJM·Cloud 代理**：`POST ${serverUrl}/api/v1/ai/chat/stream`（Bearer Token），解析 `data: {"delta":"..."}` 与 `data: {"done":true,"quota":{...}}`；未登录时抛出清晰引导「请先登录 HJM·Cloud 账号，或在设置中切换为自带 API Key / 本地 Ollama」；429 额度用尽时提示「今日云端免费体验次数已用完，可明天继续或切换自带 API Key / 本地 Ollama」。
   - **OpenAI Compatible（DeepSeek / OpenAI / Qwen / OpenRouter / Custom）**：`POST ${baseUrl}/chat/completions`（`stream: true`），解析 `choices[0].delta.content` 与 `[DONE]`。
   - **Anthropic（Claude）**：当 `byokPreset === 'anthropic'` 时自动发 `POST ${baseUrl}/messages`（`x-api-key` + `anthropic-version: 2023-06-01` + 抽取 `system` 顶层字段），解析 `content_block_delta` 里的 `delta.text`。
   - **本地 Ollama**：`POST ${ollamaBaseUrl}/api/chat`（`stream: true`），解析 NDJSON 逐行 `message.content`；`listOllamaModels` 请求 `GET ${ollamaBaseUrl}/api/tags` 并返回 `OllamaModelInfo[]`。
3. **安全与鲁棒性**：
   - `aiKeyVault` 绝不将明文 Key 写入 `ai-settings.json` 或日志，绝不返回给渲染进程；
   - 流式传输中调用 `abortStream(requestId)` 立即触发 `AbortController.abort()` 并派发 `{ requestId, type: 'aborted' }`；
   - 任何网络超时/401/429/5xx 均映射为准确、无技术堆栈泄露的中文提示并派发 `{ requestId, type: 'error', message }`。

### 3.2 内联编辑浮层与 AI 设置 UI（`src/renderer/features/ai/`）
- **组件解耦**：`InlineAiPopover` 与 `AiSettingsPanel` 通过 props 接收方法与事件订阅器（不硬编码 `window.hjmnote`），支持直接挂载进编辑器与偏好设置弹窗；
- **`InlineAiPopover` 交互细节**：
  - 打开后自动聚焦输入框，支持键盘快速触发预设指令；
  - 生成中展示柔和暖陶脉动微点与「停止 (`Esc`)」按钮，逐字流式渲染；
  - 生成完毕默认展示 `DiffPreview`（若有选区则对比原文与新文；若无选区如「续写」则展示纯净生成结果），提供「替换选区 (`⌘↵`)」「插入下方」「继续微调（保留当前生成结果并追问）」「重新生成」「放弃」；
  - 全程 `data-testid` 语义清晰，IME 组字期间回车不误提交。
- **`AiSettingsPanel` 交互细节**：
  - 顶部精致总开关卡片；
  - 3 张横排供给模式卡片（`HJM·Cloud 免费体验` / `自带 API Key` / `本地 Ollama`），选中态带暖陶细边框与微动效；
  - 每个模式仅展开自身相关配置项，界面清爽无冗余，底部提供「测试连接」按钮实时反馈连通状态与耗时毫秒数。

---

## 4. 必跑验收测试（`tests/unit/v13AiInline.test.ts`）

测试覆盖：
1. `sseParser.ts` 跨分片截断（UTF-8 多字节中文切分、半行缓冲）下的 OpenAI SSE、Anthropic SSE、HJM·Cloud SSE 与 Ollama NDJSON 完整解析；
2. `aiKeyVault.ts` + `aiSettingsStore.ts`：Key 密文存储、脱敏 hint 生成、settings JSON 中绝不包含明文 Key、空字符串清除 Key；
3. `aiRuntime.ts`：三档供给（`cloud`、`byok` 含 OpenAI 与 Anthropic、`ollama`）流式输出事件序列、`abortStream` 中途取消、未登录/429/401 中文错误映射、`testConnection` 与 `listOllamaModels`；
4. `inlineDiff.ts` 中英文混排词/段级 Diff 正确性与稳定性。

验证命令（运行前先 prepend Node 24 PATH）：
- `pnpm typecheck`
- `pnpm vitest run tests/unit/v13AiInline.test.ts`
