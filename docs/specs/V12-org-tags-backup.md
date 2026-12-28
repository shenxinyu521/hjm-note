# V1.2 Track 3 — 目录治理、标签管理中心与自动轮转备份（`feat/v12-org-tags-backup`）

## 1. 目标与产品定位

全面打通「长期知识组织」与「本地数据绝对安全感」两大基础能力（**零 SQLite Schema 迁移**，直接利用表内已预留的 `tags.color` 与既有目录结构）：
1. **侧边栏全实体原地重命名**：双击或右键任意文档、文件夹、多维数据库或无限白板，直接在树节点内流畅重命名（中文输入法安全）。
2. **文档与文件夹「创建副本（Duplicate）」+ 目录树排序/展开折叠**：一键克隆文档（生成新 UUIDv7 块 ID，完整保留排版/封面/标签）或递归克隆整个文件夹；支持知识目录一键全部展开/折叠与排序模式切换。
3. **完整标签管理中心（`TagManagerModal`）**：支持标签**全局重命名**、**合并重复标签**、**删除废弃标签**、**6 组 OKLCH 语义色标**与**置顶常用标签**。
4. **自动本地轮转备份 + 孤儿附件一键清理**：启动时静默判断（距上次备份 ≥ 24h 且库内有更新）自动生成本地轮转 ZIP 备份至 `vault/backups/`（默认保留 14 份），并在设置健康页提供存储占比明细、孤儿附件安全清理与备份一键管理面板。

---

## 2. 严格文件所有权边界（零合并冲突）

### 允许修改 / 新增的文件
- `src/shared/contracts/organization.ts`（新增：文档克隆、标签治理、自动备份配置与孤儿清理的纯 TS 类型、Zod 校验器与 IPC 契约）
- `src/main/db/repositories/documentRepo.ts`（新增 `duplicate(id)`、标签治理 `renameTag` / `mergeTags` / `deleteTag` / `setTagColor`）
- `src/main/features/portability/autoBackupService.ts`（新增：静默轮转自动备份、备份列表、删除与一键安全恢复/打开目录服务）
- `src/main/features/portability/index.ts`（补充导出 `autoBackupService`）
- `src/main/features/desktop/healthService.ts`（补充存储明细 `getStorageBreakdown` 与安全孤儿清理 `cleanOrphanedAssets`）
- `src/renderer/features/workbench/DraggableDocTree.tsx`（新增原地重命名、外部受控全部展开/折叠与排序模式支持）
- `src/renderer/features/workbench/FolderOverviewView.tsx`（新增文件夹内卡片快捷重命名/创建副本入口）
- `src/renderer/features/workbench/tree.css`（新增内联重命名输入框样式）
- `src/renderer/features/workbench/TagManagerModal.tsx` + `tagManager.css`（新增：完整标签管理中心弹窗）
- `src/renderer/features/desktop/AutoBackupPanel.tsx`（新增：自动轮转备份开关/保留份数/历史备份列表 + 孤儿附件清理面板，供 Integration 嵌入 `HealthPanel`）
- `tests/unit/v12OrgBackup.test.ts`（新增全面单元与 SQLite/文件系统集成测试）

### 严格禁止修改的文件
- ❌ `src/main/db/migrations.ts`（严格零 Schema 迁移！`tags` 表已有 `color TEXT` 列）
- ❌ `src/main/db/repositories/searchRepo.ts`、`src/main/ipc/*`、`src/preload/*`
- ❌ `src/shared/types.ts`、`src/shared/ipc.ts`、`src/shared/commands.ts`
- ❌ `src/renderer/components/*`、`src/renderer/stores/*`、`src/renderer/App.tsx`
- ❌ `src/renderer/features/{editor,database,canvas}/*`
- ❌ `src/renderer/features/workbench/{historyStore.ts,UnifiedSearchModal.tsx,search.css,index.ts}`
- ❌ `src/renderer/features/desktop/{HealthPanel.tsx,DesktopProvider.tsx,SettingsModal.tsx,index.ts}`

---

## 3. 核心工程规格

### 3.1 纯契约定义（`src/shared/contracts/organization.ts`）
零 Node/Electron/DOM 依赖：
- **标签语义色板**（严禁硬编码 Hex，统一存储语义 Key）：
  - `tagColorTokens = ['terracotta', 'amber', 'sage', 'sky', 'lavender', 'slate'] as const`
  - `TagColorToken = typeof tagColorTokens[number] | null`
- **Zod 校验器与类型**：
  - `duplicateDocumentSchema`: `{ docId: uuidv7, recursive?: boolean }`（递归克隆文件夹时上限 500 篇防环/爆栈）
  - `renameTagSchema`: `{ tagId: uuidv7, name: trimmed 1..100 }`
  - `mergeTagsSchema`: `{ sourceTagId: uuidv7, targetTagId: uuidv7 }`（校验 `sourceTagId !== targetTagId`）
  - `updateTagColorSchema`: `{ tagId: uuidv7, color: tagColorSchema.nullable() }`
  - `deleteTagSchema`: `{ tagId: uuidv7 }`
  - `autoBackupConfigSchema`: `{ enabled: boolean, intervalHours: int 1..168 (default 24), keepCount: int 1..60 (default 14) }`
  - `BackupSnapshotEntry`: `{ filename: string, path: string, sizeBytes: number, createdAt: number, reason: 'auto' | 'manual' }`
  - `StorageBreakdown`: `{ dbBytes: number, assetsBytes: number, backupsBytes: number, totalBytes: number, orphanedFiles: string[], orphanedBytes: number, danglingRecords: number }`
  - `OrphanCleanupResult`: `{ removedFiles: number, removedRecords: number, reclaimedBytes: number }`
- 定义 `OrganizationIpcContract` 与 `organizationArgValidators`（供 Integration 接入 `registerHandlers` 与 `preload`）。

### 3.2 文档/文件夹克隆与标签治理（`src/main/db/repositories/documentRepo.ts`）
- **`duplicate(id: string, options?: { recursive?: boolean }): DocumentDetail`**：
  - 事务内原子执行；
  - 克隆后的标题默认追加 ` 副本`（若已存在同名副本则递增 ` 副本 2`）；
  - 紧邻原文档之后插入（使用 `rankBetween(source.rank, nextSibling?.rank)`）；
  - **富文本块深度克隆**：对 `content_json` 与 `blocks` 表中的所有顶层块与嵌套块重新生成全新 UUIDv7 `blockId`，同时保持 `plain_text`、封面、图标、字体、全宽、标签关联与双 FTS5 索引完整同步；
  - 若原节点为 `daily`，克隆后的文档转为普通 `page`（`daily_key = null`，不破坏每日唯一约束）；
  - 若原节点为 `folder` 且 `recursive !== false`，广度/深度优先递归克隆其下所有未删除的子文件夹与子文档（维护 `parentMap` 重建父子关系，并做访问集合防环）。
- **标签治理（全部在单事务内原子执行）**：
  - `renameTag(tagId, nextName)`：校验名称非空；若新名称已存在（不区分首尾空格）抛出清晰中文提示「标签“xxx”已存在，请改用合并功能」；更新 `tags.name`、`updated_at`、`revision = revision + 1`。
  - `mergeTags(sourceTagId, targetTagId)`：将 `document_tags` 中关联 `sourceTagId` 的所有文档去重迁移到 `targetTagId`（`INSERT OR IGNORE`），删除旧关联并清理 `sourceTagId` 行，返回最新 `TagWithCount[]`。
  - `setTagColor(tagId, color)`：更新 `tags.color`、`updated_at`、`revision + 1`。
  - `deleteTag(tagId)`：删除 `document_tags` 关联与 `tags` 行（不删文档本身），返回 `{ ok: true }`。

### 3.3 侧边栏原地重命名、目录排序与标签管理 UI
- **`DraggableDocTree.tsx` + `tree.css`**：
  - 新增可选 Props（100% 向后兼容现有调用方）：
    - `renamingId?: string | null`、`onStartRename?: (item: UnifiedTreeItem) => void`、`onCommitRename?: (item: UnifiedTreeItem, nextTitle: string) => Promise<void> | void`、`onCancelRename?: () => void`
    - `sortMode?: 'manual' | 'updated' | 'title'`（默认 `'manual'`，非 `'manual'` 时按最近更新倒序或中文拼音/自然名称排序显示，并温柔禁用拖拽排序避免歧义）
    - `expandSignal?: { mode: 'expand' | 'collapse'; token: number }`（一键全部展开/全部折叠目录树）
  - 内联重命名体验：
    - 选中/双击标题文字或从右键菜单进入重命名态时，行内平滑切换为聚焦选中的 `<input>`（严守中文 IME `isComposing` / `keyCode === 229` 防误提交，`Enter` 提交、`Esc` 取消、失焦自动提交，空值回退原标题）；
    - 重命名期间自动禁用该行拖拽，绝不误触发拖放。
- **`FolderOverviewView.tsx`**：
  - 在文件夹总览卡片的快捷操作菜单中新增可选 `onDuplicate` / `onRename` 回调支持（向后兼容）。
- **`TagManagerModal.tsx` + `tagManager.css`**：
  - 基于 Radix Dialog + `motion/react` `SPRING_MODAL` 构建，支持：
    - 搜索过滤标签、展示每个标签关联篇数、语义色标点与置顶星标；
    - 行内快速修改色标（6 色小圆点弹出板）、点击重命名（内联输入）、点击「合并到…」选择目标标签（附清晰影响说明「将把 X 篇文档的 #A 合并至 #B」）、删除二次确认；
    - 全部使用 OKLCH 语义色变量（支持三套主题）。

### 3.4 自动本地轮转备份与孤儿附件清理
- **`src/main/features/portability/autoBackupService.ts`**：
  - 配置存储于 `vault/.hjmnote/auto-backup.json`（不改 SQLite Schema），备份文件存放于 `vault/backups/hjmnote-auto-YYYYMMDD-HHmmss.zip`（与手动备份复用已有 `portability` 归档能力，确保格式 100% 互通可恢复！）；
  - `maybeRunAutoBackup(manager)`：若 `enabled === true` 且满足 `now - lastBackupAt >= intervalHours * 3600_000` 且存在自上次备份以来的文档/数据库/白板变更（比对最新 `updated_at`），则异步安全创建备份并轮转清理超出 `keepCount` 的最旧自动备份；
  - `runBackupNow(manager)`：立即创建一份快照并执行轮转；
  - `listBackups(manager)` / `deleteBackup(manager, filename)`（严格校验 `filename` 单段无路径穿越！）。
- **`src/main/features/desktop/healthService.ts`**：
  - 新增 `getStorageBreakdown(manager): StorageBreakdown`：分别统计 `vault.db`、`assets/`、`backups/` 体积，以及未登记孤儿文件列表与悬空数据库附件记录数；
  - 新增 `cleanOrphanedAssets(manager): OrphanCleanupResult`：仅安全移除 `assets/` 下未被 `assets` 表登记（且非 `.tmp`、非隐藏文件、非软链）的真正孤儿文件，并清理文件已丢失的悬空 `assets` 表记录，绝不触碰任何有效文档引用的附件！
- **`src/renderer/features/desktop/AutoBackupPanel.tsx`**：
  - 精致卡片面板，供 Integration 嵌入「设置 → 知识库健康」：自动备份开关、间隔与保留份数下拉、立即备份按钮、历史备份列表（时间/体积/删除）、以及存储分布条与「清理孤儿附件」安全确认按钮。

---

## 4. 验收标准

1. 运行命令前必须先切换 Node 24：
   ```bash
   export PATH="/usr/local/share/nvm/versions/node/v24.19.0/bin:$PATH"
   pnpm typecheck && pnpm test && pnpm build
   ```
2. `tests/unit/v12OrgBackup.test.ts` 全绿，至少覆盖：
   - `DocumentRepo.duplicate`：单文档克隆（UUIDv7 块 ID 全部刷新、FTS5 可检索、标签/封面/排版保留、日记克隆降级为 `page`）、文件夹递归克隆（父子层级完整还原、防重复名称）；
   - 标签治理：`renameTag`（含重名冲突拒绝）、`mergeTags`（去重合并关联不报主键冲突）、`setTagColor`、`deleteTag`（不删文档）；
   - `autoBackupService`：首次触发、24h 内无变动跳过、超期自动备份、轮转保留最新 N 份、路径穿越文件名拒绝；
   - `healthService`：`getStorageBreakdown` 精准统计与 `cleanOrphanedAssets` 只删孤儿不误删有效附件。
3. 严守 `docs/DESIGN_SYSTEM.md`，零硬编码 Hex、零 `any`、所有动效尊重 `prefers-reduced-motion`。
