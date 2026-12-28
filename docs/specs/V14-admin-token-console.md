# V1.4 Track 2 — HJM·Cloud Admin 管理后台 Token 成本看板与额度治理（`feat/v14-admin-token-console`）

## 1. 目标与定位

升级内置于 `HJM·Cloud` 容器的轻量管理后台 **`server/admin-ui/`**（React 19 + Vite + Tailwind v4 + OKLCH 暖纸/深黑曜石体系），将原有的「按次数 AI 统计」全面升级为 **Token 精准成本看板、用户日额/加油包/无上限治理与计费参数热配置**。

共享契约已锁定于 `src/shared/contracts/sync.ts`，**禁止修改契约文件**。

---

## 2. 严格文件所有权边界（零合并冲突）

### 允许新增 / 修改的文件
- `server/admin-ui/**/*`
- `tests/unit/v14AdminTokenUi.test.ts`（新建，覆盖格式化工具、成本/配额计算、页面组件渲染与交互逻辑）

### 严格禁止修改的文件
- ❌ `server/src/**`（Track 1 独占）
- ❌ `src/**`（含 `src/shared/contracts/*`）
- ❌ 根目录 `package.json`、`pnpm-lock.yaml`、`tsconfig*.json`
- ❌ `tests/unit/v13AdminConsole.test.ts`（必须保持该文件继续 100% 通过！不要破坏其依赖的导出或 DOM 语义）

---

## 3. 设计与安全红线

1. **严守 OKLCH 视觉体系**：复刻 `server/admin-ui/src/styles/admin.css` 现有的 Warm Paper Light / Deep Obsidian Dark 语义变量，**零硬编码 hex 颜色、零紫蓝渐变**；数字统计使用等宽数字（`font-variant-numeric: tabular-nums`）。
2. **严格 CSP 兼容（教训牢记！）**：`server/admin-ui/index.html` 中**绝对禁止任何内联 `<script>`**，保持标准 Vite SPA 构建输出至 `server/dist/admin`，确保在严格 `default-src 'self'` CSP 下正常加载。
3. **平滑兜底**：`AdminOverviewStats`、`AdminUserRow`、`AdminRuntimeConfig` 中的新增 v1.4 字段在类型上为可选字段，前端展示统一做 `?? 0` / 合理默认值兜底，避免空值显示 `NaN`。

---

## 4. 核心工程规格

### 4.1 格式化工具增强（`server/admin-ui/src/utils/`）
- 新增精致的 Token 格式化函数 `formatTokens(n: number)`（例如 `850` → `850`、`12_450` → `12.5K`、`1_250_000` → `1.25M`）与金额格式化函数 `formatCny(n: number)`（例如 `0.0042` → `¥0.0042`、`12.345` → `¥12.35`）。

### 4.2 总览仪表盘升级（`OverviewPage.tsx`）
- **今日 AI Token 卡片**：
  - 主指标显示今日折算消耗（如 `42.8K tokens`），副文案拆分展示 `输入 31.2K · 输出 11.6K`，以及今日预估成本（如 `预估 ¥0.16`）与调用请求数；
- **近 7 日消耗与成本卡片**：
  - 展示近 7 日总 Token（输入/输出拆分）与近 7 日预估上游总花费（¥）；
- **高消耗用户 Top 排行面板（`aiTopConsumers7d`）**：
  - 紧凑清晰的编辑部表格列出近 7 日消耗前 N 名用户：用户昵称/邮箱、输入/输出 Token、折算总 Token、预估成本（¥）、请求数；若无消耗数据则展示简洁空状态提示。

### 4.3 用户管理与额度治理升级（`UsersPage.tsx`）
- **「今日 AI」列升级为「AI Token 额度」**：
  - 若 `user.aiUnlimited` 为 `true`：展示温润语义徽章「无上限」+ 副文 `今日已用 XXK`；
  - 否则展示紧凑进度条与数值：`今日已用 / 每日额度`（如 `18.5K / 100K`），若存在 `aiBonusTokens > 0` 在下方以小标签展示 `加油包 +500K`；悬停或副文案显示近 7 日预估成本。
- **用户行操作菜单 & 额度弹窗升级**：
  - 支持在一个清晰的弹窗中同时治理：
    1. **每日 Token 额度**（快捷预设按钮：`50K`、`100K`、`500K`、`1M`、自定义输入）；
    2. **无上限开关**（`aiUnlimited` Toggle，管理员与核心同事一键开启）；
    3. **发放 / 扣减加油包（`aiBonusTokensDelta`）**：提供快捷增发按钮（`+100K`、`+500K`、`+1M`）或手动输入正负增减量，实时预览调整后的加油包余额；
    4. 保留原有存储配额、封禁/解封、重置密码、设备管理操作。

### 4.4 运行配置页升级（`ControlsPage.tsx`）
- 在 **AI 体验代理** 配置区块升级为 Token 计费热配置：
  - **新用户默认每日 Token 额度**（`aiDefaultDailyTokenQuota`，附快捷预设 `50K / 100K / 200K / 500K`）；
  - **输出 Token 折算倍率**（`aiOutputTokenWeight`，如 `1` / `2` / `3`，附一句清晰解释「输出通常比输入更贵，1 表示按总 Token 1:1 计，3 表示输出按 3 倍折算」）；
  - **上游单价核算（元 / 百万 Token）**：`输入单价（¥/1M）` 与 `输出单价（¥/1M）` 并排输入（提供 DeepSeek / Qwen / GPT-4o-mini 参考提示）；
  - **单次 Agent 任务最大步数**（`aiMaxStepsPerRun`，1～30，默认 12）；
  - 保留原有代理开关、上游 Base URL、模型名、API Key 更新功能。

### 4.5 API 客户端与审计日志（`api/`、`OpsAuditPage.tsx`）
- 确保 `api/` 中 `updateUser` 与 `updateConfig` 透传全部新增 Token 字段；
- 在 `OpsAuditPage.tsx` 中为新审计动作（如 Token 额度调整、发放加油包、单价配置修改）提供清晰友好的中文动作标签映射。

---

## 5. 验收与测试要求

运行前务必 `export PATH="/usr/local/share/nvm/versions/node/v24.19.0/bin:$PATH"`：
1. `pnpm exec tsc --noEmit -p server/admin-ui/tsconfig.json` 零报错；
2. `pnpm --dir server/admin-ui run build` 成功构建至 `server/dist/admin` 且确认输出的 `index.html` 无任何内联 `<script>`；
3. `npx vitest run tests/unit/v13AdminConsole.test.ts tests/unit/v14AdminTokenUi.test.ts` 全部通过（覆盖格式化工具、无上限/加油包/进度条渲染、排行渲染、配置表单保存载荷校验）。
