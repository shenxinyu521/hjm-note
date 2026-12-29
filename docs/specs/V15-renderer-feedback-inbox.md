# V1.5 Track 5 — 桌面端问题反馈弹窗、顶栏消息通知中心与更新源设置 UI（`feat/v15-renderer-feedback-inbox`）

## 1. 目标与定位

在 `src/renderer/features/community/` 下构建独立、高审美的桌面端运营互动组件模块（严守 `docs/DESIGN_SYSTEM.md` 暖纸白 / 极简白 / 深邃暗黑三套 OKLCH 令牌与 `motion/react` 弹簧动效规范）：
1. **`NotificationBell.tsx`**：顶栏消息通知铃铛 + 未读红点角标 + Radix 毛玻璃下拉收件箱（全站公告 + 个人通知、已读状态、一键全部已读、点击触发直达动作）；未登录纯本地用户完全隐藏；
2. **`FeedbackModal.tsx`**：双标签暖纸弹窗（「提交反馈」支持分类选择、正文、最多 3 张截图选图/粘贴/拖拽预览与脱敏诊断勾选；「我的反馈」展示历史工单状态徽章、截图懒加载预览与站长回复卡片）；
3. **`UpdateSourceSetting.tsx`**：供偏好设置「软件更新」区嵌入的极简更新源切换控件（`官方加速通道（默认）` / `GitHub 备用源`）及强制/建议更新提示横幅；
4. **`community.css`** 与 **`index.ts`**：统一导出所有组件与类型，方便收口阶段一步挂载进 `Titlebar.tsx`、`LeftSidebar.tsx`、`App.tsx` 与 `PreferencesModal.tsx`。

共享契约已锁定于 `src/shared/contracts/community.ts`、`src/shared/contracts/desktop.ts` 与 `src/shared/ipc.ts`，**禁止修改契约文件**。

---

## 2. 严格文件所有权边界（零合并冲突）

### 允许新增 / 修改的文件
- `src/renderer/features/community/**`（新建：`NotificationBell.tsx`、`FeedbackModal.tsx`、`UpdateSourceSetting.tsx`、`community.css`、`index.ts`）
- `tests/unit/v15CommunityUi.test.tsx`（新建）

### 严格禁止修改的文件
- ❌ `src/shared/**`
- ❌ `src/main/**`、`src/preload/**`、`server/**`
- ❌ `src/renderer/App.tsx`、`src/renderer/components/**`、`src/renderer/stores/**`（留给收口接线，避免跨轨冲突）

---

## 3. 核心工程规格

### 3.1 设计与动效硬约束
- **绝对禁止硬编码随机 hex 色值或蓝紫渐变**；所有表面、边框、文字、强调色必须使用 `docs/DESIGN_SYSTEM.md` 既有 CSS 变量（`--bg-elevated`, `--bg-canvas`, `--bg-sidebar`, `--bg-hover`, `--text-primary`, `--text-secondary`, `--text-muted`, `--border-subtle`, `--border-strong`, `--accent`, `--accent-soft`, `--accent-foreground`, `--danger`, `--success`, `--radius-card`, `--radius-row`, `--radius-popover`, `--shadow-popover`, `--shadow-modal`, `--font-ui`）。
- 所有弹窗与下拉入口采用 `motion/react` + `useReducedMotion()` + `SPRING_SNAPPY` / `SPRING_PANEL`（从 `../../motion` 导入）。
- 禁止在 `src/renderer` 中导入任何 Node / Electron 模块。

### 3.2 `NotificationBell.tsx`
```ts
export interface NotificationBellProps {
  api?: CommunityApi
  signedIn: boolean
  /** Incrementing this token (e.g. after sync pull) triggers a background refresh. */
  refreshToken?: number
  onAction?: (action: { type: NotificationActionType; payload: string | null }) => void
}
```
- 当 `!signedIn || !api` 时直接返回 `null`（未登录纯本地用户界面零打扰！）；
- 顶栏按钮：`aria-label` 动态反映未读数（如 `消息通知` / `消息通知（3 条未读）`），`className="cm-bell-trigger no-drag"`，有未读时在右上角显示圆润陶土色微角标（超过 99 显示 `99+`）；
- 自动刷新时机：挂载时、窗口 `focus` 时、`refreshToken` 变化时静默拉取 `api.listNotifications()`（网络失败静默保留上次状态，不弹红框打扰写作）；
- 点击打开 Radix Popover（或受控浮层，支持 `Esc` 关闭与点击外部关闭）：
  - 顶栏：`消息通知` + 手动刷新图标按钮 +（有未读时）`全部已读` 按钮；
  - 列表项：区分 `未读`（左侧小圆点 + 微暖底色）与 `已读`；展示类型微标签（`公告` / `版本更新` / `反馈回复` / `余额变动` / `系统`）、标题、正文（最多 3 行截断）、相对时间（刚刚 / X 分钟前 / X 小时前 / 日期）以及可点击的动作箭头提示；
  - 点击某条通知：若未读则乐观标为已读并调用 `api.markNotificationRead(item.id)`；若 `item.actionType !== 'none'` 则关闭浮层并调用 `onAction?.({ type: item.actionType, payload: item.actionPayload })`；
  - 空状态：温润图标 + `暂无新消息，全站公告与反馈回复会第一时间出现在这里`。

### 3.3 `FeedbackModal.tsx`
```ts
export interface FeedbackModalProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  api?: CommunityApi
  signedIn: boolean
  initialTab?: 'submit' | 'history'
  focusTicketId?: string | null
  onOpenCloudLogin?: () => void
}
```
- 使用 Radix Dialog（`@radix-ui/react-dialog`）实现居中暖纸弹窗（`max-width: 600px`），自带 `Esc` 关闭与干净焦点管理；
- 顶部双标签切换：`提交反馈` / `我的反馈`（当 `initialTab === 'history'` 或传入 `focusTicketId` 时自动切到「我的反馈」并展开/高亮对应工单！）；
- **未登录状态**：展示温和引导卡（说明登录后可提交反馈并在站长回复时第一时间收到站内通知）+ `登录 HJM·Cloud` 主按钮（触发 `onOpenCloudLogin`）；
- **「提交反馈」表单**：
  - 分类分段选择：`Bug 反馈` (`bug`) / `功能建议` (`feature`) / `体验问题` (`ux`) / `其他` (`other`)；
  - 标题输入（2–120 字）+ 详细描述多行文本框（5–10000 字）；
  - **截图上传区**（最多 3 张，单张 ≤ 5 MB）：
    - 支持点「添加截图」（调用 `api.pickFeedbackImages()`）、支持在弹窗内直接 `⌘V` 粘贴剪贴板图片（`FileReader` 转 base64 并校验 MIME 与大小）、支持拖拽图片；
    - 展示精致缩略图预览与右上角移除 `×` 按钮；
  - **脱敏环境信息勾选框**（默认勾选）：加载 `api.getDiagnostics()` 并明文预览将附带的字段（如 `将附带：HJM·NOTE v1.5.0 · darwin arm64（不含任何笔记内容）`）；
  - 提交防重入（`submitting` 状态），提交成功后提示成功、清空表单并自动切到「我的反馈」展示刚刚创建的工单！
- **「我的反馈」历史列表**：
  - 打开该标签时调用 `api.listMyFeedback()`；
  - 每条工单展示分类标签、标题、状态徽章（`待处理` / `处理中` / `已解决` / `已关闭`）、创建时间；
  - 展开（或 `focusTicketId` 匹配时自动展开）显示完整正文、已附截图（通过 `api.getFeedbackAttachmentDataUrl(att.id)` 懒加载显示）、以及醒目温润的「站长回复」卡片（含回复时间）。

### 3.4 `UpdateSourceSetting.tsx`
```ts
export interface UpdateSourceSettingProps {
  value: UpdateSourceMode
  disabled?: boolean
  onChange: (next: UpdateSourceMode) => void
}
```
- 精致双卡/分段选择器：
  - `cloud`：**官方加速通道（推荐）** — `经由 HJM·Cloud 国内直连加速，支持增量差分更新`
  - `github`：**GitHub Releases（备用）** — `直连 GitHub 官方发布页，适合海外网络环境`

---

## 4. 验收测试要求（`tests/unit/v15CommunityUi.test.tsx`）

使用 Vitest + React Testing Library（与 `tests/unit/v14AgentWorkbenchUi.test.tsx` 同范式，jsdom 环境），覆盖：
1. `NotificationBell`：未登录时不渲染；已登录展示未读角标、展开列出通知、点击单条标记已读并触发 `onAction`、点击「全部已读」清空角标；
2. `FeedbackModal`：未登录展示登录引导并触发 `onOpenCloudLogin`；已登录校验必填项、选择分类/填写表单/添加截图并提交调用 `api.submitFeedback`、提交后自动切换至「我的反馈」；传入 `focusTicketId` 自动展开对应工单并渲染站长回复与懒加载截图；
3. `UpdateSourceSetting`：正确展示当前选中项并在切换时回调 `onChange('github')` / `onChange('cloud')`。

---

## 5. 本地验收命令
```bash
export PATH="/usr/local/share/nvm/versions/node/v24.19.0/bin:$PATH"
pnpm typecheck
pnpm exec vitest run tests/unit/v15CommunityUi.test.tsx
```
