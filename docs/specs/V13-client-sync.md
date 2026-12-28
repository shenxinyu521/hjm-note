# V1.3 Track 3 — 客户端 HJM·Cloud 账号、无感增量同步引擎与冲突合并器（`feat/v13-client-sync`）

## 1. 目标与架构原则

为 HJM·NOTE 桌面客户端交付完整、坚如磐石的 **Local-First 云端同步子系统**，默认对接 `https://note.sunwell.best`（并允许高级用户自定义云地址）：
1. **100% 保持 Local-First**：未登录用户零打扰、纯离线照常运行；登录后编辑依然 0ms 写本地 `vault.db`，由后台同步引擎防抖推送与定时拉取；
2. **零侵入现有 `vault.db` Schema**：同步游标、已同步版本快照与冲突记录全部保存在 `.hjmnote/sync-meta.db`（独立 SQLite WAL），不改 `src/main/db/migrations.ts`；
3. **绝不静默丢字**：遇到双端离线改同一文档/数据库/白板时，安全记录冲突并提供精致的 **双栏可视化 Diff 冲突合并器**；
4. **原生 macOS 安全标准**：Access/Refresh Token 使用 Electron `safeStorage`（macOS Keychain）加密存储（测试/无 Keychain 环境下自动优雅降级至可注入的加密适配器）。

共享契约已预埋于 `src/shared/contracts/sync.ts`，**禁止修改契约文件**。

---

## 2. 严格文件所有权边界（零合并冲突）

### 允许新增 / 修改的文件
- `src/main/features/sync/tokenVault.ts`（Keychain `safeStorage` 令牌加解密托管 + 持久化）
- `src/main/features/sync/syncMetaStore.ts`（`.hjmnote/sync-meta.db` SQLite WAL：保存服务器地址、用户信息、同步游标 `cursor`、`entity_sync_state`、`sync_conflicts`）
- `src/main/features/sync/cloudClient.ts`（强类型 HTTP 客户端：Auth/Refresh 自动续期、Push/Pull、SHA-256 附件 Check/Upload/Download、设备管理，支持注入 `fetchImpl`）
- `src/main/features/sync/entityCollector.ts`（从 `vault.db` 增量采集相对 `entity_sync_state` 有变更或新增的 10 类实体 + 关联 `tagIds` + 待同步本地 `assets`）
- `src/main/features/sync/entityApplier.ts`（在单事务内把远端 Pull 变更安全落盘到 `vault.db`：按父子外键拓扑顺序写入，自动补全本地 `search_rowid`、重建 `documents_fts_trigram` / `documents_fts_unicode`、同步 `document_tags` / `blocks` / `links`）
- `src/main/features/sync/syncEngine.ts`（统一同步调度器：登录/注册/登出、后台防抖触发 + 周期拉取、断网检测与指数退避、冲突持久化与 3 种策略解决 `keep_local` / `use_remote` / `keep_both`、事件订阅通知渲染进程、暴露完整 `SyncIpcContract` 处理器工厂）
- `src/main/features/sync/index.ts`
- `src/renderer/features/sync/diffLines.ts`（纯 TS 行级 LCS Diff 算法，供冲突双栏高亮对比与单测）
- `src/renderer/features/sync/SyncStatusPill.tsx`（精巧顶栏/侧栏同步状态微胶囊：`未登录 / 已同步 / 同步中 / 离线 / 发现 N 处冲突 / 错误`，悬浮提示详情，点击直达账号或冲突弹窗）
- `src/renderer/features/sync/SyncAccountModal.tsx`（HJM·Cloud 账号中心弹窗：登录/开放注册切换、可折叠高级服务器地址设置默认 `https://note.sunwell.best`、已登录态展示存储配额进度条 + 今日 AI 免费额度 + 立即同步按钮 + 设备管理列表与远程踢出 + 安全登出）
- `src/renderer/features/sync/ConflictResolverModal.tsx`（双栏可视化 Diff 冲突解决弹窗：左侧本机版本 / 右侧云端版本、变更行语义色高亮、时间戳与版本号对比、一键「保留本机」「采用云端」「保留双方副本」）
- `src/renderer/features/sync/sync.css`（纯 OKLCH 语义令牌，兼容 Warm Paper / Crisp Light / Deep Obsidian 三主题）
- `src/renderer/features/sync/index.ts`
- `tests/unit/v13ClientSync.test.ts`

### 严格禁止修改的文件
- ❌ `server/**`、`deploy/**`
- ❌ `src/shared/**`、`src/main/index.ts`、`src/main/ipc/*`、`src/preload/*`、`src/main/db/migrations.ts`
- ❌ `src/main/features/ai/**`、`src/renderer/features/ai/**`
- ❌ `src/renderer/App.tsx`、`src/renderer/components/*`、`src/renderer/stores/*`

---

## 3. 核心工程规格

### 3.1 主进程同步引擎（`src/main/features/sync/`）
1. **Token 安全托管（`tokenVault.ts`）**：
   - 将 `{ accessToken, refreshToken, expiresAt }` 序列化后调用注入的 `SecretCipher`（生产环境包装 Electron `safeStorage.encryptString / decryptString`，无图形环境或单测可注入内存 cipher）密文保存于 `.hjmnote/cloud-session.enc`（文件权限 `0o600`）。
   - 提供 `getValidAccessToken()` 给 Track 4 的云端 AI 代理复用（过期前 60 秒自动静默 refresh！）。
2. **变更采集（`entityCollector.ts`）**：
   - 扫描 `vault.db` 中 `documents`（含 `document_tags` 聚合为 `tagIds`）、`tags`、`databases`、`database_properties`、`database_views`、`database_rows`、`canvases`、`canvas_nodes`、`canvas_edges`、`vault_settings`；
   - 比对 `syncMetaStore` 中上次同步时的 `(syncedRevision, syncedHash)`，仅打包发生变更的实体，携带 `baseRevision = syncedRevision`（新实体为 `0`），按外键依赖顺序排列（`tag` → `document` 父先于子 → `database` → `database_property`/`database_view`/`database_row` → `canvas` → `canvas_node`/`canvas_edge` → `vault_settings`）。
3. **远端变更安全落盘（`entityApplier.ts`）**：
   - 接收 `SyncRemoteChange[]`，在原子 SQLite 事务内按拓扑顺序 upsert 到 `vault.db`；
   - 对 `document` 变更：
     - 若本地尚无该 `id`，分配新 `search_rowid = MAX(search_rowid) + 1` 并插入；
     - 若本地已存在且**本地存在尚未推送的脏改动**（`local.revision > syncedRevision` 且内容 hash 不同），**不覆盖本地记录**，立即记入 `syncMetaStore` 的 `sync_conflicts` 表；
     - 落盘后自动同步刷新 `document_tags`、`documents_fts_trigram`、`documents_fts_unicode` 以及 `blocks`（复用现有解析器或按 `content_json` 同步重建）与 `links`，保证拉取下来的文档立即可搜、可建图谱、可看反链！
   - 同步完成后更新 `entity_sync_state` 与 `cursor`，避免下一轮回声重复推送（Zero Echo Loop）。
4. **附件双向同步**：
   - 推送前收集本地未确认同步的 `assets` SHA-256 列表 → 调 `/api/v1/assets/check` → 仅上传 `missing[]`；
   - 拉取后解析文档 `content_json` / `cover` 中引用的 `hjm-asset://` SHA-256，若本地 `assets/` 缺失则自动从 `/api/v1/assets/:sha256` 下载落盘并登记本地 `assets` 表。
5. **冲突解决策略（`resolveConflict`）**：
   - `keep_local`：以当前 `remoteRevision` 作为新的 `baseRevision`，递增本地 `revision` 后立即推送覆盖云端；
   - `use_remote`：将冲突中保存的 `remotePayload` 直接通过 `entityApplier` 强制落盘到 `vault.db` 并对齐 `syncedRevision = remoteRevision`；
   - `keep_both`：将本地版本克隆为全新 UUIDv7 文档（标题追加 `（冲突副本 YYYY-MM-DD HH:mm）`），同时采用云端版本落盘原 ID，两者共同入库并推送新副本。
6. **状态广播与外部钩子**：
   - `SyncEngine` 接受 `onStateChange(state: SyncConnectionState)` 与 `onVaultPulled(summary: { changedDocIds: string[]; changedEntities: number })` 回调，供 Integration 通知渲染进程刷新目录树与当前打开文档。

### 3.2 渲染进程 UI（`src/renderer/features/sync/`）
- 所有组件通过清晰 props 接收 `SyncApi` 与 `SyncConnectionState`（零直接访问 `window.hjmnote` 硬耦合，便于 Integration 接线与独立复用）；
- **审美与动效要求**：
  - 全部使用 `docs/DESIGN_SYSTEM.md` 定义的 OKLCH 变量（严禁硬编码 hex）；
  - 使用 `motion/react` 实现弹窗与微胶囊展开弹簧动效，兼容 `prefers-reduced-motion`；
  - 中文提示自然克制（如「已同步 · 刚刚」「离线本地模式」「云端与本机存在 1 处内容差异」）；
  - `ConflictResolverModal` 双栏对比区使用等宽/正文舒适行距、行号标记、暖绿（新增/本机）与暖琥珀（云端变更）低饱和度语义底色。

---

## 4. 必跑验收测试（`tests/unit/v13ClientSync.test.ts`）

创建真实双本地 Vault（模拟 Mac A 与 Mac B）+ 内存 FakeCloudBackend（严格模拟 `SyncPushRequest`/`SyncPullResponse` 与 `assets` 协议），测试覆盖：
1. 注册/登录/Token 密文存储与过期自动 Refresh、设备踢出与登出清理；
2. Mac A 创建文档（带标签与图片附件）、多维表与白板 → 同步 → Mac B 拉取后完整出现在 `vault.db` 且 FTS5 搜索可立即命中、图片附件自动下载落盘、且不会产生回声循环推送；
3. Mac A 与 Mac B 离线并发修改同一文档 → 触发冲突检测 → 分别验证 `keep_local`、`use_remote`、`keep_both` 三种解决策略的最终一致性；
4. 断网异常进入 `offline` 状态且不阻塞本地读写，恢复后自动补推；
5. `diffLines.ts` 纯行级 Diff 算法边界测试（空文本、中文多行插入/删除/替换）。

验证命令（运行前先 prepend Node 24 PATH）：
- `pnpm typecheck`
- `pnpm vitest run tests/unit/v13ClientSync.test.ts`
