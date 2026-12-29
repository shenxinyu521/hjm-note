# V1.5 Track 4 — 桌面端自建加速更新通道与社区 IPC 服务（`feat/v15-desktop-updater-ipc`）

## 1. 目标与定位

在桌面端 Electron 主进程与 Preload 层落地两大核心能力：
1. **自建国内直连加速更新源**：将 `electron-builder.yml` 默认更新源切换为 `https://note.sunwell.best/api/v1/updates`（Generic provider，完整保留 Apple 公证与 SHA-512 校验）；升级 `UpdateService` 支持在「官方加速通道（默认）」与「GitHub Releases 备用源」间动态切换、拉取云端更新策略（`minRequiredVersion` / `mandatory` / `customNotes`）并在请求头上报 `X-HJM-App-Version`；
2. **主进程社区服务（`src/main/features/community/`）与 Preload 桥接**：实现全部 8 个 `CommunityIpcContract` 通道（拉取通知、标记单条/全部已读、提交反馈、查看我的反馈、系统选图对话框与安全校验、鉴权拉取反馈截图 DataURL、获取脱敏环境诊断信息），并通过 `src/preload/index.ts` 暴露 `window.hjmnote.community`。

共享契约已锁定于 `src/shared/contracts/community.ts`、`src/shared/contracts/desktop.ts` 与 `src/shared/ipc.ts`，**禁止修改契约文件**。

---

## 2. 严格文件所有权边界（零合并冲突）

### 允许新增 / 修改的文件
- `src/main/features/desktop/electron-builder.yml`
- `src/main/features/desktop/updateService.ts`
- `src/main/features/desktop/handlers.ts`
- `src/main/features/desktop/runtime.ts`
- `src/main/features/community/**`（新建：`communityService.ts`、`handlers.ts`、`index.ts`）
- `src/preload/index.ts`
- `tests/unit/v15DesktopCommunity.test.ts`（新建）

### 严格禁止修改的文件
- ❌ `src/shared/**`
- ❌ `src/main/ipc/registerHandlers.ts`、`src/main/index.ts`（留给收口接线，避免跨轨冲突）
- ❌ `src/renderer/**`
- ❌ `server/**`
- ❌ `tests/unit/updater.test.ts`、`tests/unit/desktop.test.ts`（必须保持零修改且全绿！）

---

## 3. 核心工程规格

### 3.1 `electron-builder.yml` 与 `UpdateService` 双源升级
1. 修改 `src/main/features/desktop/electron-builder.yml`：
   - 将 `publish` 更新为：
     ```yaml
     publish:
       - provider: generic
         url: https://note.sunwell.best/api/v1/updates
     ```
2. 扩展 `src/main/features/desktop/updateService.ts`（**严格保持对现有 `tests/unit/updater.test.ts` 100% 向后兼容**）：
   - `UpdateDriver` 增加可选属性与方法：
     - `requestHeaders?: Record<string, string>`
     - `setFeedURL?(options: { provider: 'generic'; url: string } | { provider: 'github'; owner: string; repo: string }): void`
   - `UpdateServiceOptions` 增加可选配置：
     - `getUpdateSource?: () => UpdateSourceMode`（默认 `'cloud'`）
     - `getCloudFeedUrl?: () => string`（默认 `DEFAULT_CLOUD_UPDATE_FEED_URL`）
     - `fetchImpl?: typeof fetch`
   - 导出纯函数 `compareSemver(a: string, b: string): number`（正确处理 `v` 前缀与 `major.minor.patch` 比较）；
   - 在 `applyFeedSource()`（构造时、`syncPreferences()` 及每次 `checkForUpdates()` 前调用）：
     - 若 `driver.requestHeaders` 可设，附加 `'X-HJM-App-Version': currentVersion`；
     - 若 `source === 'cloud'`：调用 `driver.setFeedURL?.({ provider: 'generic', url: cloudFeedUrl })`；
     - 若 `source === 'github'`：调用 `driver.setFeedURL?.({ provider: 'github', owner: 'shenxinyu521', repo: 'hjm-note' })`；
   - 在 `'cloud'` 模式下执行 `checkForUpdates()` 时，顺带以 5 秒超时（静默容错，不影响主流程）请求 `${cloudFeedUrl}/policy`，校验 `updatePolicySchema`：
     - 若 `policy.minRequiredVersion` 非空，计算 `mandatory = compareSemver(currentVersion, policy.minRequiredVersion) < 0`；
     - 将 `updateSource`、`minRequiredVersion`、`mandatory`、`customNotes` 合并进 `UpdateState`（同时若 `customNotes` 非空且有新版本，优先在 `releaseNotes` 展示或通过 `customNotes` 传递）；
   - 在 `src/main/features/desktop/runtime.ts` 中，当 `preferences.updateSource` 变更时调用 `updater.syncPreferences()` 并广播最新 `UpdateState`；
   - `friendlyUpdateError` 保持原有匹配规则，确保 `tests/unit/updater.test.ts` 全部绿灯。

### 3.2 主进程社区服务（`src/main/features/community/`）
1. `CommunityService` 构造参数：
   ```ts
   export interface CommunityServiceOptions {
     getCloudAuth: () => Promise<{ serverUrl: string; accessToken: string } | null>
     appVersion: string
     platform?: string
     osRelease?: string
     arch?: string
     fetchImpl?: typeof fetch
     pickImages?: () => Promise<PickedFeedbackImage[]>
   }
   ```
2. 完整实现 8 个方法（严格遵守本地优先与安全约束）：
   - `listNotifications()`: 未登录直接返回 `{ items: [], unreadCount: 0 }`（不报错！）；已登录请求 `GET ${serverUrl}/api/v1/notifications` 并用 `notificationInboxResponseSchema` 校验。
   - `markNotificationRead(id)`: 未登录直接返回 `{ ok: true }`；已登录调用 `POST ${serverUrl}/api/v1/notifications/${id}/read`。
   - `markAllNotificationsRead()`: 未登录返回 `{ ok: true, markedCount: 0 }`；已登录调用 `POST ${serverUrl}/api/v1/notifications/read-all`。
   - `listMyFeedback()`: 未登录返回 `{ items: [] }`；已登录调用 `GET ${serverUrl}/api/v1/feedback/mine` 并校验 `feedbackListResponseSchema`。
   - `submitFeedback(input)`: 未登录抛出清晰中文错误 `'请先登录 HJM·Cloud 账号后再提交问题反馈'`；若 `input.includeDiagnostics !== false` 自动填充 `getDiagnostics()`；调用 `POST ${serverUrl}/api/v1/feedback` 并校验 `feedbackTicketSchema`。
   - `pickFeedbackImages()`: 若外部传入 `pickImages` 则调用，否则使用 Electron `dialog.showOpenDialog`（多选图片 `png/jpg/jpeg/webp`），最多读取 3 张、每张校验大小 `<= 5 MB` 且校验真实图片 Magic Bytes 后返回 `PickedFeedbackImage[]`。
   - `getFeedbackAttachmentDataUrl(attachmentId)`: 未登录返回 `null`；已登录带 `Authorization: Bearer` 请求 `GET ${serverUrl}/api/v1/feedback/attachments/${attachmentId}`，限制响应体 `<= 6 MB`，校验 MIME 后返回 `data:${mime};base64,...`。
   - `getDiagnostics()`: 返回 `{ appVersion, platform, osRelease, arch }`（**绝不包含任何路径、用户名、Vault 内容或密钥**）。
   - 所有 HTTP 请求均带 `X-HJM-App-Version: appVersion` 头、`AbortSignal.timeout(15_000)` 超时与 `redirect: 'error'` 防重定向泄露 Bearer 令牌，并将 HTTP 401/429/5xx 映射为友好中文错误。
3. `createCommunityHandlers(service: CommunityService)`: 导出可直接展开进 `registerHandlers.ts` 的 8 个 `CommunityIpcContract` 处理函数对象。

### 3.3 Preload 桥接（`src/preload/index.ts`）
- 在 `window.hjmnote` 上新增 `community` 命名空间，映射全部 8 个 `community:*` IPC 通道；
- 在 `window.hjmnote.window` 上新增 `onOpenFeedback: (cb: () => void) => listen(appEvents.openFeedback, cb)`。

---

## 4. 验收测试要求（`tests/unit/v15DesktopCommunity.test.ts`）

1. 测试 `compareSemver` 各种边界（带 `v` 前缀、主/次/修订号、非法输入）；
2. 测试 `UpdateService` 切换 `'cloud'` / `'github'` 源调用 `setFeedURL`、附带 `X-HJM-App-Version`、拉取 `/policy` 计算 `mandatory` 与 `customNotes`；
3. 测试 `CommunityService` 全部 8 个方法：未登录静默返回空收件箱 / 拒绝提交反馈、已登录正确携带 Bearer + `X-HJM-App-Version` 与 `redirect: 'error'`、鉴权拉取截图转 DataURL、HTTP 401/429 错误中文翻译、诊断信息不含敏感字段；
4. 验证既有 `tests/unit/updater.test.ts`、`tests/unit/desktop.test.ts`、`tests/unit/ipc.test.ts` 全部绿灯！

---

## 5. 本地验收命令
```bash
export PATH="/usr/local/share/nvm/versions/node/v24.19.0/bin:$PATH"
pnpm typecheck
pnpm exec vitest run tests/unit/v15DesktopCommunity.test.ts tests/unit/updater.test.ts tests/unit/desktop.test.ts tests/unit/ipc.test.ts
```
