# V1.5 Track 3 — 管理后台运营三大模块：问题反馈 / 消息通知 / 版本与更新（`feat/v15-admin-ops-ui`）

## 1. 目标与定位

在 `server/admin-ui/` 中扩展 HJM·Cloud 管理后台，新增三大运营与分发管理页面并完善导航分组与用户定向触达：
1. **问题反馈（`FeedbackPage.tsx`）**：工单列表、状态/类型筛选、详情抽屉、鉴权截图预览（点击大图）、状态流转与回复（回复后自动通知用户）；
2. **消息通知（`NotificationsPage.tsx`）**：全站公告发布表单（标题/类型/正文/跳转动作/有效期）、已发布通知列表、已读人数统计与一键撤回；
3. **版本与更新（`UpdatesPage.tsx`）**：加速更新源展示、当前对外发布版本详情、「立即同步 GitHub」按钮、更新治理（暂停推送 / 锁定回退版本 / 强制最低版本 / 自定义中文公告）、活跃客户端版本分布条形图与磁盘缓存清理；
4. **用户与配额联动**：在 `UsersPage.tsx` 单个用户菜单中新增「发送站内信」弹窗，直接给指定用户推送定向通知；
5. **侧栏分组与角标**：在 `AdminShell.tsx` 中将左侧 8 项导航清晰分为 **「运营概览」**（总览仪表盘 / 用户与配额 / 问题反馈[含未处理数角标] / 消息通知）与 **「系统配置」**（AI 与模型 / 版本与更新 / 注册与邀请 / 运维与审计），并更新 `⌘K` 命令面板。

必须严格沿用现有 OKLCH 暖纸白 / 深邃暗黑双主题令牌与 `AiSettingsPage.tsx` 的克制排版风格。共享契约已锁定于 `src/shared/contracts/community.ts`，**禁止修改契约文件**。

---

## 2. 严格文件所有权边界（零合并冲突）

### 允许新增 / 修改的文件
- `server/admin-ui/**`
- `tests/unit/v15AdminOpsUi.test.ts`（新建）

### 严格禁止修改的文件
- ❌ `src/**`（含 `src/shared/contracts/*`）
- ❌ `server/src/**`
- ❌ `tests/unit/v13AdminConsole.test.ts`、`tests/unit/v14AdminTokenUi.test.ts`（原有断言必须保持全部绿灯！）

---

## 3. 核心工程规格

### 3.1 API 客户端与响应校验（`adminClient.ts`、`responses.ts`、`audit.ts`）
1. 在 `AdminClient` 新增以下方法（均复用现有 `authed` 鉴权与 Zod 响应校验，向后兼容）：
   - 更新治理：
     - `getUpdatesStatus(): Promise<AdminUpdatesStatus>` → `GET /api/v1/admin/updates`
     - `syncUpdates(): Promise<AdminUpdatesStatus>` → `POST /api/v1/admin/updates/sync`
     - `updateUpdatesPolicy(patch: AdminUpdateGovernancePatch): Promise<AdminUpdatesStatus>` → `PATCH /api/v1/admin/updates/policy`
     - `clearUpdatesCache(): Promise<AdminClearUpdateCacheResult>` → `POST /api/v1/admin/updates/cache/clear`
   - 问题反馈：
     - `listFeedback(query?: { status?: FeedbackStatus; category?: FeedbackCategory; q?: string; page?: number; pageSize?: number }): Promise<AdminFeedbackListResponse>` → `GET /api/v1/admin/feedback`
     - `updateFeedback(id: string, input: AdminUpdateFeedbackInput): Promise<FeedbackTicket>` → `PATCH /api/v1/admin/feedback/:id`
     - `fetchAttachmentBlobUrl(url: string): Promise<string>` → 用当前 `Authorization: Bearer` 请求附件（相对路径 `/api/v1/feedback/attachments/:id`）并转为 `URL.createObjectURL(blob)`，绝不把 token 拼到 URL 查询参数！组件卸载时 `revokeObjectURL` 防内存泄漏。
   - 消息通知：
     - `listNotifications(query?: { scope?: NotificationScope; status?: NotificationStatus; page?: number; pageSize?: number }): Promise<AdminNotificationListResponse>` → `GET /api/v1/admin/notifications`
     - `createNotification(input: AdminCreateNotificationInput): Promise<AdminNotificationRow>` → `POST /api/v1/admin/notifications`
     - `recallNotification(id: string): Promise<AdminNotificationRow>` → `POST /api/v1/admin/notifications/:id/recall`
2. 在 `server/admin-ui/src/utils/audit.ts` 中补充新审计动作中文映射：`updates.policy`（更新发布策略）、`updates.cache_clear`（清理更新缓存）、`feedback.update`（处理用户反馈）、`notification.create`（发布站内通知）、`notification.recall`（撤回站内通知）。

### 3.2 问题反馈页（`FeedbackPage.tsx`）
- 顶部 `PageTitle`（`问题反馈`）+ 刷新按钮 + 未处理工单数量徽章；
- 状态分段筛选（`全部` / `待处理` / `处理中` / `已解决` / `已关闭`）+ 类型下拉 + 关键词搜索；
- 工单表格显示：标题与分类标签（`Bug` / `建议` / `体验` / `其他`）、提交用户（昵称+邮箱）、状态徽章、客户端版本、附件数图标、提交时间；
- 点击工单打开右侧抽屉：
  - 展示完整描述、用户邮箱、环境信息（`clientVersion` / `osInfo`）；
  - 若有截图，通过 `client.fetchAttachmentBlobUrl` 加载缩略图，支持点击在弹窗大图查看；
  - 底部提供状态切换下拉 + 站长回复文本框 + 「保存并通知用户」提交按钮；保存成功后回调更新 `openCount` 角标。

### 3.3 消息通知页（`NotificationsPage.tsx`）
- 上方「发布全站公告」卡片（全宽清晰表单，类似 `AiSettingsPage` 风格）：
  - 标题、通知类型（`公告` / `版本更新` / `维护提醒`）、内容正文、点击动作（`无动作` / `打开更新检查` / `打开 AI 设置` / `打开外部链接` + 条件输入框）、有效期（`永久` / `7 天` / `30 天` / `90 天`）；
  - 提交按钮「发布全站公告」。
- 下方「历史通知与已读统计」卡片：
  - 支持筛选 `全部` / `全站公告` / `定向消息`；
  - 展示范围标签、类型标签、标题与正文摘要、目标用户（定向时）、**已读人数**、状态（`生效中` / `已撤回`）、发布时间，以及生效中记录的一键「撤回」按钮（带二次确认弹窗）。

### 3.4 版本与更新页（`UpdatesPage.tsx`）
- 顶部 `PageTitle`（`版本与更新`）+ 「立即同步 GitHub」按钮；
- 顶部状态概览条：展示当前加速 Feed 地址（一键复制）、当前对外下发版本号（如 `v1.5.0`）、推送状态（`正常推送` / `已暂停` / `已锁定旧版`）；
- 卡片 1 — **发布治理策略**（使用 `useDraft` + `SaveBar`）：
  - 总开关：`暂停对外推送更新`；
  - `版本选择`下拉：`自动跟随最新正式版` 或从 `availableReleases` 锁定回退至任意历史版本；
  - `最低强制/建议版本` 输入框（可留空）与 `自定义中文更新公告` 文本框；
- 卡片 2 — **客户端版本分布 & 本地缓存**：
  - 左栏：各版本活跃设备分布条形图（`version`、`devices`、`active7d`）；
  - 右栏：当前磁盘缓存文件数、占用字节数（`formatBytes`）与「清理更新缓存」按钮（带确认）。

### 3.5 `AdminShell.tsx` & `UsersPage.tsx` 升级
- `AdminShell.tsx` 左侧栏改为两个精致小分组（折叠态隐藏分组标题）：
  - `运营概览`：`总览仪表盘` / `用户与配额` / `问题反馈`（右侧渲染未处理数角标）/ `消息通知`
  - `系统配置`：`AI 与模型` / `版本与更新` / `注册与邀请` / `运维与审计`
- `UsersPage.tsx`：在用户行操作菜单新增「发送站内信」，点击弹出小表单调用 `client.createNotification({ scope: 'user', targetUserId: row.id, ... })`。
- **注意 CSP 零内联脚本约束**，保持 `server/admin-ui` 构建产物完全兼容严格 CSP。

---

## 4. 验收测试要求（`tests/unit/v15AdminOpsUi.test.ts`）

1. 测试 `AdminClient` 新接口的请求路径、参数、Zod 校验与鉴权错误处理；
2. 使用 `renderToStaticMarkup`（与 `v14AdminTokenUi.test.ts` 同范式）验证 `FeedbackPage`、`NotificationsPage`、`UpdatesPage` 渲染所有关键文案、状态徽章、版本分布与零 `NaN`/`undefined`；
3. 验证 `audit.ts` 新审计事件翻译；
4. 验证原有 `tests/unit/v13AdminConsole.test.ts` 与 `tests/unit/v14AdminTokenUi.test.ts` 全部通过！

---

## 5. 本地验收命令
```bash
export PATH="/usr/local/share/nvm/versions/node/v24.19.0/bin:$PATH"
pnpm --dir server/admin-ui exec tsc --noEmit -p tsconfig.json
pnpm exec vitest run tests/unit/v15AdminOpsUi.test.ts tests/unit/v14AdminTokenUi.test.ts tests/unit/v13AdminConsole.test.ts
pnpm --dir server/admin-ui run build
```
