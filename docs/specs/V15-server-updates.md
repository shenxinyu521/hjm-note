# V1.5 Track 1 — 云端自建国内直连加速更新网关与版本治理（`feat/v15-server-updates`）

## 1. 目标与定位

在 `HJM·Cloud` 后端实现自建自动更新分发网关与版本治理模块（`server/src/updates/`）：
- 保持 GitHub Releases（Apple 公证签名包 + `.blockmap` 差分）为上游源站；
- 由海外落地机拉取并本地磁盘原子缓存（自动仅保留最近 2 个版本防占满磁盘），通过 DMIT 线路机向国内 macOS 客户端直连提供 `latest-mac.yml` 清单与支持 HTTP `Range` 字节区间（差分更新 + 断点续传）的文件下载；
- 管理员可在后台实时同步版本、暂停对外推送、锁定/回退指定稳定版本、配置强制最低版本与中文自定义更新公告、查看活跃客户端版本分布与清理更新缓存。

共享契约已锁定于 `src/shared/contracts/community.ts`，**禁止修改契约文件**。

---

## 2. 严格文件所有权边界（零合并冲突）

### 允许新增 / 修改的文件
- `server/src/updates/**`（新建，如 `cache.ts`、`service.ts`、`routes.ts`、`index.ts`）
- `tests/unit/v15UpdatesServer.test.ts`（新建）

### 严格禁止修改的文件
- ❌ `src/**`（含 `src/shared/contracts/*`）
- ❌ `server/src/app.ts`、`server/src/admin/routes.ts`、`server/src/db/schema.ts`、`server/src/config.ts`
- ❌ `server/src/feedback/**`、`server/src/notifications/**`
- ❌ `server/admin-ui/**`

---

## 3. 核心工程规格

### 3.1 自初始化存储与安全边界（`server/src/updates/service.ts`）
1. 在 `UpdateGovernanceService` 构造时，通过 `CREATE TABLE IF NOT EXISTS update_governance (...) STRICT` 幂等建表（单行 `id = 1`，存 `paused`, `pinned_tag`, `min_required_version`, `custom_notes`, `updated_at`, `revision`），不依赖外部 schema 改动，天然兼容线上 v4/v5 `cloud.db`。
2. 配置读取：通过可选选项或环境变量读取：
   - `UPDATE_GITHUB_REPO`（默认 `DEFAULT_GITHUB_RELEASE_REPO`，即 `'shenxinyu521/hjm-note'`，严格校验 `/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/`）
   - `UPDATE_GITHUB_API_BASE`（默认 `'https://api.github.com'`，便于单测注入 loopback Mock）
   - `UPDATE_GITHUB_TOKEN`（可选，若有则附加 `Authorization: Bearer ...` 提高 GitHub API 速率限制，**严禁在任何响应或日志中回显**）
   - `UPDATE_PUBLIC_FEED_URL`（默认 `DEFAULT_CLOUD_UPDATE_FEED_URL`）
3. **SSRF 严防死守**：
   - `tag` 严格匹配 `semverTagSchema`；
   - `filename` 严格匹配 `/^[A-Za-z0-9][A-Za-z0-9._-]{0,199}\.(?:zip|dmg|blockmap|yml)$/`，禁止 `..`、`/`、`\` 与隐藏文件；
   - 下载上游资产前，必须确认 `(tag, filename)` 存在于已同步的 GitHub Release 资产清单中，且其 `browser_download_url` 的 host 属于官方白名单（`github.com`、`objects.githubusercontent.com`、`release-assets.githubusercontent.com`，测试环境 `NODE_ENV === 'test'` 或注入自定义 `apiBase` 时允许 `127.0.0.1` / `localhost`）。

### 3.2 磁盘原子缓存与 HTTP Range 传输（`server/src/updates/cache.ts`）
1. 缓存根目录：`join(config.dataDir, 'updates-cache')`，按 `<tag>/<filename>` 分目录存放。
2. **并发去重（Single-Flight）**：同一 `(tag, filename)` 并发收到 10 个客户端请求时，只向上游发起 1 次拉取，其余请求复用同一个 Promise；下载先写入临时文件（`.tmp-<uuid>`），完成后原子 `rename` 就位；失败时清理临时文件。
3. **自动保留最近 2 个版本**：新版本成功写入缓存后，按目录 `mtime` 淘汰超出最近 2 个版本（且绝不删除当前正在服务的 `activeTag`）的旧版本缓存目录，防止撑爆 VPS 硬盘。
4. **完整 HTTP `Range` 支持**：
   - 响应 `Accept-Ranges: bytes`、`Content-Length`、`ETag`；
   - 无 `Range` 头：返回 `200` + 流式读取整个文件；
   - 有合法 `Range: bytes=start-end`（兼容 `bytes=start-`、`bytes=-suffix`）：返回 `206 Partial Content` + `Content-Range: bytes start-end/total` + 精准切片流；
   - 非法/越界 `Range`：返回 `416 Range Not Satisfiable` + `Content-Range: bytes */total`。
5. `clearCache()`：安全清空 `updates-cache/` 下所有缓存文件并返回 `{ removedFiles, reclaimedBytes }`。

### 3.3 `latest-mac.yml` 清单重写与版本治理
1. GitHub Releases 列表默认缓存 10 分钟（`cacheTtlMs = 10 * 60 * 1000`），`syncNow()` 强制刷新；只保留非 `draft`、非 `prerelease` 且包含 `latest-mac.yml` 资产的最近 10 个发布。
2. 选择生效发布（`activeRelease`）：
   - 若 `policy.paused === true`：`GET /updates/latest-mac.yml` 返回 `404` `{ error: '当前已暂停推送更新' }`（客户端优雅静默/提示）；
   - 若 `policy.pinnedTag` 非空：定位该 tag（兼容带/不带 `v` 前缀匹配）；找不到则返回 `404`；
   - 否则取最新一个有效发布。
3. `rewriteLatestMacYaml(rawYaml: string, tag: string): string`：
   - 将 YAML 中 `url: <filename>` 与 `path: <filename>` 精确改写为 `files/${encodeURIComponent(tag)}/${encodeURIComponent(basename)}`（严格保留原始 `version`、`sha512`、`size`、`releaseDate` 等全部字段不变！）；
   - 校验被改写的 `filename` 合法性，防止恶意清单注入路径遍历。
4. **活跃客户端版本分布（`getClientVersions()`）**：
   - 检查 `PRAGMA table_info(devices)` 是否存在 `app_version` 列；若存在则按 `COALESCE(NULLIF(TRIM(app_version), ''), '未知版本')` 统计未吊销设备的 `devices` 总数与近 7 日活跃 `active7d`（`last_seen_at >= now - 7d`）；若尚未迁移则返回 `[]`。

### 3.4 导出路由函数（供收口阶段挂载）
在 `server/src/updates/routes.ts` 导出：
1. `publicUpdateRoutes(api: Hono<CloudEnv>, services: Services, updateService: UpdateGovernanceService): void`
   - `GET /updates/policy` → 返回 `UpdatePolicy` JSON（公开，无鉴权，`Cache-Control: no-store`）
   - `GET /updates/latest-mac.yml` → 返回改写后的 YAML（`Content-Type: text/yaml; charset=utf-8`）
   - `GET /updates/files/:tag/:filename` → 流式传输缓存资产（支持 `GET` 与 `HEAD`、HTTP `Range` 206）
2. `adminUpdateRoutes(adminApi: Hono<CloudEnv>, services: Services, updateService: UpdateGovernanceService): void`
   - 挂载到管理路由下（调用方已做管理员鉴权中间件）：
   - `GET /updates` → 返回 `AdminUpdatesStatus`
   - `POST /updates/sync` → 强制刷新 GitHub Releases 并返回 `AdminUpdatesStatus`
   - `PATCH /updates/policy` → 校验 `adminUpdateGovernancePatchSchema`、落库、写入 `audit_logs`（`action: 'updates.policy'`），返回 `AdminUpdatesStatus`
   - `POST /updates/cache/clear` → 清空磁盘缓存、写入 `audit_logs`（`action: 'updates.cache_clear'`），返回 `AdminClearUpdateCacheResult`

---

## 4. 验收测试要求（`tests/unit/v15UpdatesServer.test.ts`）

使用本地 `fetchImpl` mock GitHub Releases API + 真实临时磁盘目录 + 真实 SQLite，覆盖：
1. 拉取 GitHub Releases、10 分钟 TTL 缓存与 `POST /updates/sync` 强制刷新；
2. `latest-mac.yml` 重写保留 `sha512`/`size`/`version`，并将 `url`/`path` 重写为 `files/<tag>/<filename>`；
3. `GET /updates/files/:tag/:filename` 首次拉取落盘、二次命中缓存不再回源、并发 Single-Flight 仅回源一次、超过 2 个版本自动淘汰最旧版本；
4. HTTP `Range` 正常返回 `206` 与精准字节切片、越界返回 `416`、`HEAD` 返回正确 `Content-Length`；
5. 安全防线：路径遍历 `..`、未授权后缀、非白名单资产名、非白名单上游域名均被拒绝（`400`/`404`）；
6. 治理策略：`paused: true` 暂停推送、`pinnedTag` 回滚锁定旧版、`minRequiredVersion` 与 `customNotes` 持久化与重启恢复、`clearCache` 统计准确、设备版本分布统计正确。

---

## 5. 本地验收命令
```bash
export PATH="/usr/local/share/nvm/versions/node/v24.19.0/bin:$PATH"
pnpm --dir server exec tsc --noEmit -p tsconfig.json
pnpm exec vitest run tests/unit/v15UpdatesServer.test.ts
pnpm --dir server run build
```
