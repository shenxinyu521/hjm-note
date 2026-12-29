# V1.5 Track 2 — 云端问题反馈工单与消息通知后端（`feat/v15-server-feedback-notify`）

## 1. 目标与定位

升级 `cloud.db` 至 `user_version = 5`（100% 幂等无损迁移），并完整实现两大运营后端子系统：
1. **消息通知系统（`server/src/notifications/`）**：统一支持全站广播公告（`broadcast`）与个人定向站内信（`user`）、已读状态追踪、已读统计、撤回公告，以及供反馈回复 / 余额充值调用的 `notifySystemEvent` 自动推送接口；
2. **问题反馈工单系统（`server/src/feedback/`）**：用户提交反馈（支持最多 3 张经 Magic-Bytes 严格校验的截图，独立存储不占知识库配额，防刷限流每小时 5 条）、查看个人历史工单、管理员按状态/分类筛选工单、查看附件截图、变更状态与填写回复（**回复或标为已解决时自动向提交者推送站内消息通知**）。

共享契约已锁定于 `src/shared/contracts/community.ts`，**禁止修改契约文件**。

---

## 2. 严格文件所有权边界（零合并冲突）

### 允许新增 / 修改的文件
- `server/src/db/schema.ts`（仅幂等新增 v5 迁移，不得破坏现有 v1–v4 逻辑与既有单测）
- `server/src/feedback/**`（新建，如 `service.ts`、`routes.ts`、`index.ts`）
- `server/src/notifications/**`（新建，如 `service.ts`、`routes.ts`、`index.ts`）
- `tests/unit/v15FeedbackNotifyServer.test.ts`（新建）

### 严格禁止修改的文件
- ❌ `src/**`（含 `src/shared/contracts/*`）
- ❌ `server/src/app.ts`、`server/src/admin/routes.ts`、`server/src/updates/**`
- ❌ `server/admin-ui/**`
- ❌ `tests/unit/v13CloudServer.test.ts`、`tests/unit/v14CloudAi.test.ts`（必须保持零修改且全绿！）

---

## 3. 核心工程规格

### 3.1 `cloud.db` 幂等迁移 v5（`server/src/db/schema.ts`）
必须在**全新建库**和**已有 v4 线上 `cloud.db` 升级**两条路径上完全幂等：
1. 为 `devices` 表补充可空列：`app_version TEXT`（通过 `PRAGMA table_info(devices)` 检查后 `ALTER TABLE`）；
2. 新建 4 张 `STRICT` 表（统一携带 UUIDv7 `id`、`created_at`、`updated_at`、`deleted_at`、`revision` 元数据）：
   - `feedback_tickets`：
     `user_id TEXT NOT NULL REFERENCES users(id)`, `category TEXT NOT NULL CHECK (category IN ('bug','feature','ux','other'))`, `title TEXT NOT NULL`, `description TEXT NOT NULL`, `status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','in_progress','resolved','closed'))`, `client_version TEXT`, `os_info TEXT`, `admin_reply TEXT`, `replied_by TEXT`, `replied_at INTEGER`
     索引：`feedback_by_user(user_id, created_at DESC)`、`feedback_by_status(status, updated_at DESC)`
   - `feedback_attachments`：
     `ticket_id TEXT NOT NULL REFERENCES feedback_tickets(id)`, `user_id TEXT NOT NULL REFERENCES users(id)`, `filename TEXT NOT NULL`, `mime_type TEXT NOT NULL`, `size_bytes INTEGER NOT NULL CHECK (size_bytes >= 0)`, `storage_name TEXT NOT NULL UNIQUE`
     索引：`feedback_attachments_by_ticket(ticket_id)`
   - `notifications`：
     `scope TEXT NOT NULL CHECK (scope IN ('broadcast','user'))`, `target_user_id TEXT REFERENCES users(id)`, `kind TEXT NOT NULL CHECK (kind IN ('announcement','release','feedback_reply','billing','system'))`, `title TEXT NOT NULL`, `body TEXT NOT NULL`, `action_type TEXT NOT NULL DEFAULT 'none' CHECK (action_type IN ('none','open_update','open_feedback','open_ai_settings','open_url'))`, `action_payload TEXT`, `status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','recalled'))`, `expires_at INTEGER`, `created_by TEXT`
     索引：`notifications_active(scope, status, created_at DESC)`、`notifications_by_user(target_user_id, status, created_at DESC)`
   - `notification_reads`：
     `user_id TEXT NOT NULL REFERENCES users(id)`, `notification_id TEXT NOT NULL REFERENCES notifications(id)`, `read_at INTEGER NOT NULL`, `PRIMARY KEY (user_id, notification_id)`
3. 升级完成后 `PRAGMA user_version = 5`。

### 3.2 消息通知服务与路由（`server/src/notifications/`）
1. `NotificationService(db, now)`：
   - `create(input: AdminCreateNotificationInput, actorUserId: string | null)`: 校验 `scope === 'user'` 时目标用户存在且未软删；计算 `expiresAt = input.expiresInDays ? now() + input.expiresInDays * 86_400_000 : null`；入库并（若由管理员触发）写入 `audit_logs`（`action: 'notification.create'`）；返回 `AdminNotificationRow`。
   - `notifySystemEvent(params: { userId: string; kind: NotificationKind; title: string; body: string; actionType?: NotificationActionType; actionPayload?: string | null; actorUserId?: string | null })`: 供反馈回复、用户余额充值等事件自动调用创建 `scope: 'user'` 通知。
   - `listInbox(userId: string): NotificationInboxResponse`:
     - 返回 `status = 'active'`、`deleted_at IS NULL`、`expires_at IS NULL OR expires_at > now()`、且 `(scope = 'broadcast' OR target_user_id = userId)` 的最近 50 条通知（按 `created_at DESC`）；
     - 同时精确计算 `unreadCount`（所有符合条件且在 `notification_reads` 无记录的条数）。
   - `markRead(userId: string, notificationId: string)`: 仅允许标记用户本人可见的活跃通知（`INSERT OR IGNORE INTO notification_reads`）；不可见/不存在返 `404`。
   - `markAllRead(userId: string): { ok: true; markedCount: number }`: 批量将所有当前可见未读通知写入 `notification_reads`。
   - `adminList(opts?: { scope?: NotificationScope; status?: NotificationStatus; page?: number; pageSize?: number }): AdminNotificationListResponse`: 附带每条通知的 `readCount`（`COUNT(*)` from `notification_reads`）与 `targetUserEmail`。
   - `adminRecall(id: string, actorUserId: string): AdminNotificationRow`: 将 `status` 设为 `'recalled'` 并写审计日志（`action: 'notification.recall'`）。
2. 导出路由函数：
   - `notificationRoutes(api: Hono<CloudEnv>, s: Services, svc: NotificationService)`:
     - `GET /notifications`（`authenticate`）
     - `POST /notifications/:id/read`（`authenticate`）
     - `POST /notifications/read-all`（`authenticate`）
   - `adminNotificationRoutes(admin: Hono<CloudEnv>, s: Services, svc: NotificationService)`:
     - `GET /notifications`
     - `POST /notifications`
     - `POST /notifications/:id/recall`

### 3.3 问题反馈服务与路由（`server/src/feedback/`）
1. 附件安全校验：
   - Base64 解码后字节数必须 `> 0` 且 `<= MAX_FEEDBACK_IMAGE_BYTES`（5 MB）；
   - 严格检验文件头 Magic Bytes 与声称 `mimeType` 一致：
     - `image/png`: `89 50 4E 47 0D 0A 1A 0A`
     - `image/jpeg`: `FF D8 FF`
     - `image/webp`: `52 49 46 46 .... 57 45 42 50`
   - 不一致或非法格式直接抛 `ApiError(400, '截图格式无效，仅支持 PNG、JPEG 或 WebP 图片')`；
   - 文件落盘到 `join(dataDir, 'feedback-media', `${attachmentId}.${ext}`)`（`mode: 0o600`），文件名清洗禁止路径穿越；**绝不计入 `user_assets` 个人存储配额**。
2. `FeedbackService(db, dataDir, now, notifications)`：
   - `submit(userId: string, input: CreateFeedbackInput)`:
     - 事务写入 `feedback_tickets` 与最多 3 条 `feedback_attachments`；异常时清理已落盘文件；
     - `clientVersion` 来自 `input.includeDiagnostics !== false ? input.diagnostics?.appVersion ?? null : null`；
     - `osInfo` 格式化为例如 `${platform} ${osRelease} (${arch})`（受长度限制且脱敏）；
     - 返回 `FeedbackTicket`（附件 `url` 为 `/api/v1/feedback/attachments/${att.id}`）。
   - `listMine(userId: string): FeedbackListResponse`: 仅返回该用户自己的工单（按 `created_at DESC`，最多 100 条）。
   - `getAttachment(attachmentId: string, principal: { userId: string; role: 'user' | 'admin' })`: 仅工单提交者本人或 `role === 'admin'` 可读取，其余返回 `403`/`404`；返回 `{ bytes, mimeType, filename }`。
   - `adminList(opts?: { status?: FeedbackStatus; category?: FeedbackCategory; q?: string; page?: number; pageSize?: number }): AdminFeedbackListResponse`: 返回 `items`（含 `userEmail`、`userDisplayName`、`attachments`）、`total` 与全库待处理 `openCount`（`status IN ('open','in_progress')`）。
   - `adminUpdate(ticketId: string, input: AdminUpdateFeedbackInput, adminUserId: string): FeedbackTicket`:
     - 更新 `status` / `adminReply`（回复非空时刷新 `replied_by`、`replied_at`），记录 `audit_logs`（`action: 'feedback.update'`）；
     - **自动触发通知**：若写入了新的非空 `adminReply` 或状态变更为 `'resolved'`，自动调用 `notifications.notifySystemEvent({ userId: ticket.userId, kind: 'feedback_reply', title: ..., body: ..., actionType: 'open_feedback', actionPayload: ticket.id, actorUserId: adminUserId })`。
3. 导出路由函数：
   - `feedbackRoutes(api: Hono<CloudEnv>, s: Services, svc: FeedbackService)`:
     - `POST /feedback`（`authenticate` + 内置滑动窗口限流：每用户每小时最多 5 条，超限返回 `429`）
     - `GET /feedback/mine`（`authenticate`）
     - `GET /feedback/attachments/:id`（`authenticate`，返回二进制图片 + `Content-Type` + `X-Content-Type-Options: nosniff` + `Cache-Control: private, max-age=3600`）
   - `adminFeedbackRoutes(admin: Hono<CloudEnv>, s: Services, svc: FeedbackService)`:
     - `GET /feedback`
     - `PATCH /feedback/:id`

---

## 4. 验收测试要求（`tests/unit/v15FeedbackNotifyServer.test.ts`）

1. 验证从老版本 `v4` SQLite 无损迁移到 `v5`（原有数据完整、重复打开幂等）；
2. 验证反馈提交（含真实 PNG/JPEG/WebP 截图）、Magic Bytes 伪造拒绝、超 5MB / 超 3 张拒绝、每小时 5 次限流 429、跨用户读取他人截图被 403 拒绝、管理员可读截图；
3. 验证管理员筛选、更新工单状态与回复，且回复/解决后自动在提交者收件箱生成 `feedback_reply` 通知（`actionPayload === ticket.id`）；
4. 验证全站公告发布、多用户独立已读统计 `readCount`、过期过滤、撤回后不再展示、`markAllRead` 与定向站内信跨用户隔离；
5. 验证现有 `tests/unit/v13CloudServer.test.ts` 与 `tests/unit/v14CloudAi.test.ts` 全部继续绿灯。

---

## 5. 本地验收命令
```bash
export PATH="/usr/local/share/nvm/versions/node/v24.19.0/bin:$PATH"
pnpm --dir server exec tsc --noEmit -p tsconfig.json
pnpm exec vitest run tests/unit/v15FeedbackNotifyServer.test.ts tests/unit/v13CloudServer.test.ts tests/unit/v14CloudAi.test.ts
pnpm --dir server run build
```
