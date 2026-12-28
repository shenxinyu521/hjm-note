# V1.4 Track 1 — HJM·Cloud Tool Calling 代理与精准 Token 账本（`feat/v14-cloud-token-metering`）

## 1. 目标与定位

升级现有 `HJM·Cloud` 后端服务（`server/src/`），完成两大核心演进：
1. **升级 `/api/v1/ai/chat/stream` 为全功能 LangGraph Agent 推理代理**：原生透传 OpenAI-compatible `tools`、`tool_choice`、`tool_calls` 流式增量、多模态 `image_url` 内容块、以及 `stream_options: { include_usage: true }`，并通过 `runId` + `stepIndex` 实现单任务安全步数熔断；
2. **上线精准 Token 账本与成本核算体系**（取代按次数计费，同时保持对 `v1.3.0` 客户端的平滑兼容）：真实采集上游 `input_tokens` / `output_tokens`（缺失时用确定性中英文加权 Tokenizer 兜底）、支持每日 Token 周期配额 + 输出加权倍率 + 额外 Token 加油包余额 + 单人无上限标记 + 百万 Token 单价成本核算，并扩展 `/api/v1/admin/*` 数据接口供 Track 2 管理台消费。

共享契约已锁定于 `src/shared/contracts/sync.ts` 与 `src/shared/contracts/ai.ts`，**禁止修改契约文件**。

---

## 2. 严格文件所有权边界（零合并冲突）

### 允许新增 / 修改的文件
- `server/src/**/*`（数据库迁移、配置、认证画像、AI 代理路由与流解析、Admin 统计与用户治理 API）
- `tests/unit/v14CloudAi.test.ts`（新建，全面覆盖本轨道所有核心功能与边界）

### 严格禁止修改的文件
- ❌ `server/admin-ui/**`（Track 2 独占）
- ❌ `src/**`（含 `src/shared/contracts/*`）
- ❌ 根目录 `package.json`、`pnpm-lock.yaml`、`tsconfig*.json`
- ❌ `tests/unit/v13CloudServer.test.ts`（必须保持该文件零修改且全部测试继续通过！）

---

## 3. 核心工程规格

### 3.1 `cloud.db` 幂等 Schema 迁移 v2（`server/src/db/schema.ts`、`runtime.ts`、`config.ts`）
必须保证对**全新库**和**已有 v1.3 线上 `cloud.db`** 均 100% 幂等自动升级（通过 `PRAGMA table_info(...)` 检查缺列后执行 `ALTER TABLE`，绝不破坏存量用户与同步数据）：
1. **`users` 新增列**：
   - `ai_daily_token_quota INTEGER NOT NULL DEFAULT 100000 CHECK (ai_daily_token_quota >= 0)`
   - `ai_bonus_tokens INTEGER NOT NULL DEFAULT 0 CHECK (ai_bonus_tokens >= 0)`
   - `ai_unlimited INTEGER NOT NULL DEFAULT 0 CHECK (ai_unlimited IN (0, 1))`
2. **`runtime_config` 新增列**：
   - `ai_default_daily_token_quota INTEGER NOT NULL DEFAULT 100000`
   - `ai_output_token_weight REAL NOT NULL DEFAULT 1.0`
   - `ai_input_price_per_million_cny REAL NOT NULL DEFAULT 2.0`
   - `ai_output_price_per_million_cny REAL NOT NULL DEFAULT 8.0`
   - `ai_max_steps_per_run INTEGER NOT NULL DEFAULT 12`
3. **`ai_usage_daily` 新增列**：
   - `input_tokens INTEGER NOT NULL DEFAULT 0 CHECK (input_tokens >= 0)`
   - `output_tokens INTEGER NOT NULL DEFAULT 0 CHECK (output_tokens >= 0)`
   - `billed_tokens INTEGER NOT NULL DEFAULT 0 CHECK (billed_tokens >= 0)`
   - `bonus_tokens_spent INTEGER NOT NULL DEFAULT 0 CHECK (bonus_tokens_spent >= 0)`
   - `estimated_cost_cny REAL NOT NULL DEFAULT 0 CHECK (estimated_cost_cny >= 0)`
4. **新建明细账本表 `ai_usage_ledger`**（含标准 `id`, `created_at`, `updated_at`, `deleted_at`, `revision` 字段）：
   - `user_id TEXT NOT NULL REFERENCES users(id)`
   - `day_key TEXT NOT NULL`（UTC+8 `YYYY-MM-DD`）
   - `run_id TEXT`（Agent 单次任务 ID，独立请求可为空）
   - `step_index INTEGER NOT NULL DEFAULT 0`
   - `model TEXT NOT NULL`
   - `input_tokens INTEGER NOT NULL CHECK (input_tokens >= 0)`
   - `output_tokens INTEGER NOT NULL CHECK (output_tokens >= 0)`
   - `billed_tokens INTEGER NOT NULL CHECK (billed_tokens >= 0)`
   - `bonus_tokens_spent INTEGER NOT NULL CHECK (bonus_tokens_spent >= 0)`
   - `estimated_cost_cny REAL NOT NULL CHECK (estimated_cost_cny >= 0)`
   - `estimated INTEGER NOT NULL DEFAULT 0 CHECK (estimated IN (0, 1))`
   - 索引：`CREATE INDEX ai_ledger_by_user_day ON ai_usage_ledger(user_id, day_key, created_at)` 与 `CREATE INDEX ai_ledger_by_run ON ai_usage_ledger(user_id, run_id)`。
5. **环境变量默认值（`server/src/config.ts`）**：
   - 支持可选环境变量 `AI_DEFAULT_DAILY_TOKEN_QUOTA`（默认 `100000`）、`AI_OUTPUT_TOKEN_WEIGHT`（默认 `1`）、`AI_INPUT_PRICE_PER_MILLION_CNY`（默认 `2`）、`AI_OUTPUT_PRICE_PER_MILLION_CNY`（默认 `8`）、`AI_MAX_STEPS_PER_RUN`（默认 `12`）。
   - 新注册用户默认继承 `runtime_config.aiDefaultDailyTokenQuota`（`ai_bonus_tokens = 0`、`ai_unlimited = 0`）。

### 3.2 精准 Token 计量、兜底估算与配额结算（`server/src/ai/`）
1. **Token 估算兜底工具（`server/src/ai/tokens.ts`）**：
   - 实现纯 TS 确定性估算函数 `estimateTokensFromMessages(messages, tools)` 与 `estimateTokensFromText(text)`：中文/CJK 字符按 ~1.5 tokens/字、ASCII/英文按 ~0.28 tokens/字符、每张 `image_url` 计 `768` input tokens，保证上游未返回 `usage` 时也能稳健记账并标记 `estimated: true`。
   - 折算公式：
     - `billedTokens = Math.max(1, Math.round(inputTokens + outputTokens * outputTokenWeight))`
     - `estimatedCostCny = Number(((inputTokens / 1_000_000) * inputPricePerMillionCny + (outputTokens / 1_000_000) * outputPricePerMillionCny).toFixed(6))`
2. **准入校验与并发安全（`POST /api/v1/ai/chat/stream`）**：
   - **兼容 v1.3 测试规则**：若 `!user.aiUnlimited` 且 `user.aiDailyQuota === 0`（或传统请求数已达 `aiDailyQuota` 且无 `runId` 复用），同时校验 Token 额度：
     - **核心 Token 准入规则**：
       - 若 `user.aiUnlimited === true`：跳过 Token 上限拦截（但仍真实统计消耗与成本，仍受 `aiMaxStepsPerRun` 保护）；
       - 否则检查当前剩余可用额度：`remainingDaily = Math.max(0, user.aiDailyTokenQuota - today.billedTokens)`，总可用 `available = remainingDaily + user.aiBonusTokens`。若 `available <= 0`，直接返回 `429`（「今日云端 Token 额度已用完，可明天继续、联系管理员增加额度包或切换自带 API Key」）；
     - **v1.3 旧逻辑兼容注意**：当用户 `aiDailyQuota === 0` 时返回 `429`；对于有 `runId` 的 Agent 多步调用，先检查该 `(user_id, run_id)` 在 `ai_usage_ledger` 中的已记录步数是否 `< runtime.aiMaxStepsPerRun`（超限返回 `429`「单次 Agent 任务已达到最大步数上限」），并且同一 `runId` 只在第一步递增 `ai_usage_daily.request_count`（若 `v13` 请求无 `runId`，照旧按次递增以保证 `tests/unit/v13CloudServer.test.ts` 100% 通过！）。
3. **流结束后原子结算（`settleUsage`）**：
   - 优先使用上游 SSE 最后一帧返回的 `usage.prompt_tokens` / `usage.completion_tokens`；若未返回，自动调用兜底估算并置 `estimated = true`；
   - 在单个 SQLite 事务中：
     - 计算当日剩余免费日额 `dailyRoom = user.aiUnlimited ? billedTokens : Math.max(0, user.aiDailyTokenQuota - today.billedTokens)`；
     - 先扣当日日额，超出部分从 `users.ai_bonus_tokens` 扣减（下限归 0，`bonusSpent = Math.min(user.aiBonusTokens, Math.max(0, billedTokens - dailyRoom))`）；
     - 更新 `users.ai_bonus_tokens`、累加 `ai_usage_daily` 的 `input_tokens / output_tokens / billed_tokens / bonus_tokens_spent / estimated_cost_cny`，并插入一条 `ai_usage_ledger` 明细；
   - 若上游建连直接失败（尚未吐出任何有效字节或 toolCall），不写账本、不扣 Token，且退回本步预占的 `request_count`。

### 3.3 上游 Tool Calling 与多模态 SSE 协议升级（`server/src/ai/upstream.ts`、`routes.ts`）
1. 请求上游 `POST ${aiUpstreamBaseUrl}/chat/completions` 时：
   - 透传 `messages`（完整支持 `role: 'tool'`、`tool_calls`、`tool_call_id`、`name` 与 `image_url` 多模态数组）、可选 `tools`、`tool_choice`、`temperature`、`max_tokens: input.maxTokens ?? 4096`、`stream: true`、`stream_options: { include_usage: true }`；
   - 请求体大小上限放宽至 `12 * 1024 * 1024`（支持多模态 base64 图片，同时单图严格受 `cloudAiStreamRequestSchema` 限制）。
2. 解析上游 SSE 帧（`upstream.ts`）：
   - 支持解析 `choices[0].delta.content`（文本增量）、`choices[0].delta.tool_calls`（工具调用增量数组，透传 `{ index, id, name, argumentsDelta }`）、`choices[0].finish_reason`、以及根级 `usage: { prompt_tokens, completion_tokens, total_tokens }`（兼容 `usage` 位于空 `choices: []` 尾帧的标准 OpenAI 行为！）；
3. 向下游客户端发送标准 SSE JSON 帧：
   - 文本帧：`{ delta: string }`
   - 工具调用帧：`{ toolCallDelta: { index, id?, name?, argumentsDelta? } }`
   - 结束帧：`{ done: true, finishReason?, usage: AiTokenUsage, quota: AiCloudQuota }`
   - 错误帧：`{ error: string }`

### 3.4 完整 `AiCloudQuota`、`CloudUserProfile` 与 Admin API 升级
1. `GET /api/v1/ai/quota` 返回完整 `AiCloudQuota`：
   - 保留 `enabled`, `usedToday`, `dailyLimit`, `model`；
   - 新增填充：`dailyTokenLimit`, `usedTokensToday`, `inputTokensToday`, `outputTokensToday`, `bonusTokens`, `unlimited`, `outputTokenWeight`, `maxStepsPerRun`, `estimatedCostCnyToday`。
2. `GET /api/v1/auth/me` 及注册/登录返回的 `CloudUserProfile` 填充 `aiDailyTokenQuota`, `aiDailyTokensUsed`, `aiBonusTokens`, `aiUnlimited`。
3. `GET /api/v1/admin/overview` 返回完整 `AdminOverviewStats`：
   - 新增填充：`aiInputTokensToday`, `aiOutputTokensToday`, `aiBilledTokensToday`, `aiEstimatedCostCnyToday`, `aiInputTokens7d`, `aiOutputTokens7d`, `aiBilledTokens7d`, `aiEstimatedCostCny7d`, `aiTopConsumers7d`（近 7 日消耗前 8 名用户数组）。
4. `GET /api/v1/admin/users` 与 `PATCH /api/v1/admin/users/:id`：
   - 每行 `AdminUserRow` 填充 `aiDailyTokenQuota`, `aiDailyTokensUsed`, `aiInputTokensToday`, `aiOutputTokensToday`, `aiBonusTokens`, `aiUnlimited`, `aiEstimatedCostCny7d`；
   - `PATCH` 支持修改 `aiDailyTokenQuota`、`aiBonusTokens`（直接覆盖）、`aiBonusTokensDelta`（正负增减并下限钳制到 0，写入清晰中文审计日志）、`aiUnlimited`（写入审计日志）。
5. `GET/PATCH /api/v1/admin/config` 支持读写全部 5 个新 Token 计费配置项并写审计日志。
6. `GET /api/v1/health` 返回 `version: '1.4.0'`。

---

## 4. 验收与测试要求

运行前务必 `export PATH="/usr/local/share/nvm/versions/node/v24.19.0/bin:$PATH"`：
1. `pnpm exec tsc --noEmit -p server/tsconfig.json` 与 `pnpm typecheck` 零报错；
2. `npx vitest run tests/unit/v13CloudServer.test.ts` **100% 原样通过**（零破坏向后兼容）；
3. `npx vitest run tests/unit/v14CloudAi.test.ts` 覆盖：
   - 已有 v1.3 老库平滑升级到 v2 schema 幂等验证；
   - 上游流式 `tool_calls` 分片透传 + 多模态 `image_url` 透传 + 尾帧 `usage` 采集；
   - 上游缺失 `usage` 时自动兜底估算并标记 `estimated: true`；
   - 输出加权倍率与成本计算精度；
   - 日额用尽后自动顺延扣减 `bonus_tokens`、加油包耗尽返回 `429`、`aiUnlimited: true` 不拦限流但仍入账；
   - 同一 `runId` 多步调用受 `aiMaxStepsPerRun` 保护且 `request_count` 只计 1 次；
   - Admin 总览 Token/成本/排行榜统计、用户 `aiBonusTokensDelta` 增减与审计日志验证。
