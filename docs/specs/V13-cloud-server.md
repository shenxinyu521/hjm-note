# V1.3 Track 1 — HJM·Cloud 云同步与开放注册后端服务及 1Panel 部署套件（`feat/v13-cloud-server`）

## 1. 目标与定位

交付生产可用的单容器云后端服务 **`HJM·Cloud Server`**（Node 24 + TypeScript strict + Hono + Node 内置 `node:sqlite` WAL + SHA-256 去重附件存储）与 **1Panel + WireGuard 双机零冲突部署套件**（落地机 Docker + DMIT 线路机 OpenResty 反代 `https://note.sunwell.best`）。

共享契约已预埋于 `src/shared/contracts/sync.ts` 与 `src/shared/contracts/ai.ts`，**禁止修改契约文件**，所有请求/响应必须严格符合其中的 Zod 校验器与 TypeScript 接口。

---

## 2. 严格文件所有权边界（零合并冲突）

### 允许新增 / 修改的文件
- `server/package.json`（仅含生产运行依赖 `hono`、`@hono/node-server`、`zod` 与构建启动脚本，供 Docker 生产构建使用）
- `server/tsconfig.json`
- `server/src/**/*`（全部服务端源码：`index.ts`, `app.ts`, `config.ts`, `db/*`, `auth/*`, `sync/*`, `assets/*`, `ai/*`, `admin/*`, `middleware/*`）
- `deploy/Dockerfile`
- `deploy/docker-compose.yml`
- `deploy/.env.example`
- `deploy/dmit-1panel-openresty.conf`
- `deploy/DEPLOY_1PANEL.md`
- `tests/unit/v13CloudServer.test.ts`

### 严格禁止修改的文件
- ❌ `server/admin-ui/**`（Track 2 独占）
- ❌ `src/**`（含 `src/shared/contracts/*`）
- ❌ 根目录 `package.json`、`pnpm-lock.yaml`、`tsconfig*.json`、`electron.vite.config.ts`

---

## 3. 核心工程规格

### 3.1 服务配置与环境变量（`server/src/config.ts`）
支持以下环境变量并全部提供安全默认值：
- `PORT`（默认 `18780`）、`BIND_HOST`（默认 `127.0.0.1`）
- `DATA_DIR`（默认 `./data`，内部自动维护 `cloud.db`、`blobs/`、`backups/`）
- `JWT_SECRET`（生产环境必须 ≥ 32 字符；测试环境可注入）
- `ADMIN_EMAILS`（逗号分隔的管理员邮箱白名单，启动及注册/登录时自动授予 `role = 'admin'`）
- `ADMIN_PATH`（默认 `/admin`，规范化以 `/` 开头、不含末尾 `/`，防止路径穿越）
- `ADMIN_DIST_DIR`（默认指向编译后的 `server/dist/admin`，若存在则挂载静态管理台与 SPA fallback）
- `DEFAULT_REGISTRATION_MODE`（默认 `open`）、`DEFAULT_STORAGE_QUOTA_BYTES`（默认 `524288000` = 500MB）、`DEFAULT_MAX_ASSET_SIZE_BYTES`（默认 `26214400` = 25MB）
- `AI_PROXY_ENABLED`（默认 `false`）、`AI_UPSTREAM_BASE_URL`、`AI_UPSTREAM_MODEL`、`AI_UPSTREAM_API_KEY`、`AI_DEFAULT_DAILY_QUOTA`（默认 `15`）

### 3.2 数据库 Schema（`server/src/db/schema.ts`，Node 24 内置 `node:sqlite` WAL）
启用 `PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;`：
1. `users`：`id (UUIDv7)`, `email UNIQUE`, `password_hash`, `display_name`, `role ('user'|'admin')`, `status ('active'|'banned')`, `storage_quota_bytes`, `ai_daily_quota`, `created_at`, `updated_at`, `last_active_at`
2. `devices`：`id (UUIDv7)`, `user_id`, `name`, `platform`, `refresh_token_hash UNIQUE`, `revoked_at`, `last_seen_at`, `created_at`
3. `sync_entities`：`user_id`, `vault_id`, `entity_type`, `entity_id`, `revision`, `sync_seq INTEGER`（单调自增游标）, `payload_json`, `updated_at`, `deleted_at`, `PRIMARY KEY(user_id, vault_id, entity_type, entity_id)` + 索引 `(user_id, vault_id, sync_seq)`
4. `sync_counters`：`(user_id, vault_id)` 维度的单调递增 `last_seq`
5. `blobs`：`sha256 PRIMARY KEY`, `size_bytes`, `mime_type`, `created_at`
6. `user_assets`：`user_id`, `sha256`, `filename`, `size_bytes`, `mime_type`, `created_at`, `PRIMARY KEY(user_id, sha256)`
7. `invite_codes`：`code PRIMARY KEY`, `created_by`, `max_uses`, `used_count`, `expires_at`, `revoked_at`, `created_at`
8. `runtime_config`：单行表存储可热修改的运行配置（注册模式、默认存储配额、单文件上限、AI 代理开关/上游地址/模型/加密或受保护的 Key/每日免费次数），启动时以环境变量初始化缺省值，后台修改后立即热生效且持久化
9. `ai_usage_daily`：`(user_id, day_key 'YYYY-MM-DD') PRIMARY KEY`, `request_count`, `updated_at`
10. `audit_logs`：`id`, `actor_email`, `action`, `target_type`, `target_id`, `detail`, `created_at`

### 3.3 认证、开放注册、限流与设备管理
- **密码安全**：`crypto.scryptSync` + 16 字节随机盐 + `crypto.timingSafeEqual`（格式 `scrypt:<saltHex>:<hashHex>`）。
- **Access Token**：纯 Node `crypto.createHmac('sha256', ...)` 实现的标准 HS256 JWT（15 分钟有效期，载荷含 `sub`, `deviceId`, `role`, `exp`），每次鉴权校验 `users.status === 'active'` 且对应设备未被吊销（封禁或踢设备立刻失效）。
- **Refresh Token**：32 字节随机高熵 Token，数据库仅存 SHA-256 哈希；`/api/v1/auth/refresh` 执行严格令牌轮换（Rotation）。
- **分级滑动窗口限流中间件**：
  - `/api/v1/auth/register` 与 `/api/v1/auth/login`：按 IP（读取 `X-Forwarded-For` 首段 / `X-Real-IP`）严格限流（可注入时钟与自定义阈值便于单测）；
  - `/api/v1/sync/*`、`/api/v1/assets/*`、`/api/v1/ai/*`：按用户 ID 合理限流。
- **REST 端点**：
  - `GET /api/v1/health`（公开健康检查，返回 `{ ok: true, version: '1.3.0', registrationMode, aiProxyEnabled }`）
  - `POST /api/v1/auth/register`（校验 `registerRequestSchema`，遵循 `runtime_config.registrationMode`：`closed` 拒绝、`invite_only` 校验并原子递增邀请码 `used_count`、`open` 直接放行）
  - `POST /api/v1/auth/login`
  - `POST /api/v1/auth/refresh`
  - `POST /api/v1/auth/logout`（吊销当前设备）
  - `GET /api/v1/auth/me`（返回 `CloudUserProfile` 与 `CloudDevice`）
  - `GET /api/v1/devices` / `DELETE /api/v1/devices/:deviceId`

### 3.4 记录级增量同步协议（`/api/v1/sync/*`）
- `POST /api/v1/sync/push`（校验 `syncPushRequestSchema`）：
  - 在单个原子 SQLite 事务内遍历 `mutations`：
    - 若云端无此记录：直接插入，`revision = Math.max(1, mutation.clientRevision)`，分配新 `sync_seq`；
    - 若云端存在且 `remote.revision === mutation.baseRevision`（或幂等同版本重放）：接受更新，`revision = remote.revision + 1`，分配新 `sync_seq`；
    - 若 `remote.revision > mutation.baseRevision`：**拒绝静默覆盖**，不修改云端记录，将该条目作为 `SyncConflictItem` 写入 `conflicts[]` 返回（附带 `localPayload`、`remotePayload` 与标题摘要）。
  - 返回 `SyncPushResponse`。
- `GET /api/v1/sync/pull?vaultId=...&since=...&limit=...`：
  - 按 `sync_seq > since ORDER BY sync_seq ASC LIMIT limit + 1` 查询，返回 `{ cursor, hasMore, changes }`。

### 3.5 SHA-256 附件去重与配额控制（`/api/v1/assets/*`）
- `POST /api/v1/assets/check`（`assetCheckRequestSchema`）：返回该用户已关联且底层 blob 存在的 `existing[]` 与缺失 `missing[]`；若其他用户已上传过相同 `sha256` blob，客户端仍通过 `PUT`（或服务端校验哈希秒关联）完成用户归属与配额校验。
- `PUT /api/v1/assets/:sha256`：
  - 校验路径参数为合法 64 位小写 hex；
  - 读取请求体，校验字节数 ≤ `runtime_config.maxAssetSizeBytes`，且计算实际 SHA-256 必须与路径 `:sha256` 一致（防止伪造哈希污染内容寻址存储）；
  - 校验 `用户已用存储 + sizeBytes <= user.storage_quota_bytes`（超额返回 HTTP 413 中文提示）；
  - 原子写入 `blobs/<sha256.slice(0,2)>/<sha256>`（临时文件 + rename 防半截写入）并登记 `blobs` 与 `user_assets`。
- `GET /api/v1/assets/:sha256`：校验该用户拥有 `user_assets` 权限后流式返回文件，带 `ETag` 与 `Cache-Control: private, max-age=31536000, immutable`。

### 3.6 可选云端 AI 免费体验代理（`/api/v1/ai/*`）
- `GET /api/v1/ai/quota`：返回 `AiCloudQuota`（`enabled`, `usedToday`, `dailyLimit`, `model`）。
- `POST /api/v1/ai/chat/stream`（校验 `cloudAiStreamRequestSchema`）：
  - 若 `runtime_config.aiProxyEnabled === false` 或未配置上游 Key，返回 HTTP 503；
  - 在当日 UTC+8 / ISO 日期维度原子校验并预占 `ai_usage_daily` 次数（超过 `user.ai_daily_quota` 返回 HTTP 429 并给出清晰中文提示）；
  - 向上游 OpenAI 兼容端点（`${aiUpstreamBaseUrl}/chat/completions` with `stream: true`）发起流式请求（支持依赖注入 `fetchImpl` 便于单测），以标准 SSE (`data: {"delta":"..."}\n\n` 与 `data: {"done":true,"quota":{...}}\n\n`) 透传给客户端，设置 `X-Accel-Buffering: no` 与 `Cache-Control: no-cache`。

### 3.7 管理员 API（`/api/v1/admin/*`）与后台静态托管
所有 `/api/v1/admin/*` 均需登录且 `user.role === 'admin'`，所有写操作写入 `audit_logs`：
- `GET /api/v1/admin/overview` → `AdminOverviewStats`（含落地机 `fs.statfsSync` 磁盘剩余/总空间、`cloud.db` 体积、去重前后存储统计、今日/7 日 AI 调用统计）
- `GET /api/v1/admin/users?q=&status=&page=&pageSize=` → `{ items: AdminUserRow[], total: number }`
- `PATCH /api/v1/admin/users/:userId`（`adminUpdateUserSchema`，封禁时立刻吊销其所有设备，禁止管理员误封禁自己）
- `POST /api/v1/admin/users/:userId/reset-password`（`adminResetPasswordSchema`，同时吊销该用户全部旧设备）
- `GET /api/v1/admin/users/:userId/devices` & `DELETE /api/v1/admin/users/:userId/devices/:deviceId`
- `GET /api/v1/admin/config` & `PATCH /api/v1/admin/config`（`adminUpdateRuntimeConfigSchema`，API Key 不回传明文，仅回传 `aiUpstreamApiKeyConfigured: boolean`）
- `GET /api/v1/admin/invites`、`POST /api/v1/admin/invites`、`DELETE /api/v1/admin/invites/:code`
- `GET /api/v1/admin/audit?limit=100`
- `POST /api/v1/admin/ops/backup`（使用 SQLite `VACUUM INTO` 生成在线一致热备文件到 `DATA_DIR/backups/`，返回 `AdminBackupResult`）
- `POST /api/v1/admin/ops/gc`（清理 `user_assets` 中无任何引用或仅被已删除实体引用的孤儿 blob，返回 `AdminGcResult`）
- **后台静态托管**：若 `ADMIN_DIST_DIR` 存在，在 `ADMIN_PATH`（默认 `/admin`）及其子路径挂载静态资源与 SPA `index.html` fallback。

### 3.8 1Panel + WireGuard 生产部署套件（`deploy/`）
- `deploy/Dockerfile`：多阶段构建（构建阶段编译 `server/admin-ui` 和 `server/src`，运行阶段基于 `node:24-slim` 仅安装 `server/package.json` 生产依赖，非 root 用户运行，`HEALTHCHECK` 探测 `/api/v1/health`）。
- `deploy/docker-compose.yml`：绑定 `${WG_BIND_IP:-127.0.0.1}:${PORT:-18780}:18780`，挂载 `${DATA_DIR:-./data}:/app/data`，`restart: unless-stopped`，绝不占用 80/443。
- `deploy/.env.example`：详尽中文注释。
- `deploy/dmit-1panel-openresty.conf`：可直接粘贴到 DMIT 1Panel 站点配置文件的反代片段（含 `client_max_body_size 30m`、`/api/v1/ai/` 的 `proxy_buffering off` + `proxy_read_timeout 180s`、传递 `X-Real-IP` / `X-Forwarded-For`）。
- `deploy/DEPLOY_1PANEL.md`：面向 1Panel + WireGuard 双机环境的保姆级 5 分钟上线与备份手册。

---

## 4. 必跑验收测试（`tests/unit/v13CloudServer.test.ts`）

创建独立临时目录并通过 Hono `app.request()` + 真实 HTTP 端口测试覆盖：
1. 开放注册、重复邮箱拒绝、密码错误拒绝、JWT 过期/非法拒绝、Refresh Token 轮换与踢设备即时失效；
2. 注册模式热切换（`open` → `invite_only` 校验邀请码及次数耗尽 → `closed` 拒注）；
3. 多设备增量 Push/Pull 闭环 + `baseRevision` 冲突检测（绝不静默覆盖，返回双方完整载荷）；
4. SHA-256 附件上传、伪造哈希拒绝、跨用户内容去重、超配额 413 拦截、无权限跨用户下载 404/403 隔离；
5. AI 代理 SSE 流式转发（注入 mock `fetch`）、每日配额精确扣减与超额 429 拦截、后台热关闭代理即刻返回 503；
6. Admin API 权限拦截（普通用户 403、白名单管理员 200）、修改用户配额/封禁即时踢下线/重置密码、审计日志记录、在线热备 `VACUUM INTO` 与孤儿 Blob GC；
7. 登录/注册限流触发 429。

验证命令（运行前务必先 `export PATH="/usr/local/share/nvm/versions/node/v24.19.0/bin:$PATH"`）：
- `pnpm typecheck`
- `pnpm vitest run tests/unit/v13CloudServer.test.ts`
