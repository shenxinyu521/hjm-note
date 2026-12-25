# V1.1 Track 2 — macOS 灵动顶栏速记胶囊、精美卡片长图分享与极速打包（`feat/v11-menubar-share`）

## 1. 目标与产品体验定位

打造 macOS 原生旗舰级的「随时记录」与「优雅分享」双招牌体验，并把正式公证打包提速 6 倍：
1. **macOS 顶部状态栏灵动速记胶囊（Menubar Pulse）**：点一下 macOS 顶部状态栏极简黑白翻书图标，紧贴状态栏下方弹出毛玻璃速记浮窗——支持直接 **`⌘V` 粘贴截图图片**，支持一键切换「今日待办脉搏」微面板，全屏与多屏无缝跟手。
2. **Craft 级精美卡片长图分享工作台（`ShareCardModal`）**：4 套纯 OKLCH 大师级纸感/杂志/黑金/明信片模板，一键复制到剪贴板或保存 2x Retina PNG。
3. **2 分钟极速签名公证打包**：精简 Electron 无关语种包（`electronLanguages`），同时正确打包状态栏 Template 图标资源。

---

## 2. 严格文件所有权边界（零合并冲突）

### 已有预制资源（已就绪于仓库）
- `build/trayTemplate.png`（18×18 纯黑 Alpha 通道 macOS Template 图标）
- `build/trayTemplate@2x.png`（36×36 Retina macOS Template 图标）

### 允许修改 / 新增的文件
- `src/shared/contracts/desktop.ts`（扩展 `DesktopPreferences` 增加 `showTrayIcon: boolean`；扩展 `QuickCaptureInput` 支持可选 `attachments` 最多 4 张图片）
- `src/main/features/desktop/*`（新增 `trayService.ts`；升级 `quickCaptureWindow.ts` 支持按托盘坐标锚定定位；升级 `quickCaptureService.ts` 支持保存粘贴的图片附件；升级 `extensionFiles.ts` 兼容旧 prefs 缺少 `showTrayIcon` 时默认 `true`；升级 `runtime.ts` 管理托盘生命周期与动态显隐；更新 `electron-builder.yml` 与 `index.ts`）
- `build/electron-builder.internal.yml`（同步 `electronLanguages` 与 `extraResources`）
- `src/renderer/features/desktop/*`（升级 `QuickCaptureSurface.tsx` + `capture.css` 支持 `⌘V` 粘贴图片缩略图预览与双态标签；升级 `ShortcutPanel.tsx` 增加「在顶部状态栏显示快速记录图标」开关；新增 `ShareCardModal.tsx` + `shareCard.ts` + `share.css`；更新 `index.ts` 导出）
- `tests/unit/v11TrayShare.test.ts`（新增完整单元测试）
- `tests/unit/desktop.test.ts`（若因 `defaultDesktopPreferences` 新增 `showTrayIcon: true` 需要对齐断言）

### 严格禁止修改的文件（留给其他 Track 或 Integration）
- ❌ `src/main/db/*`、`src/shared/types.ts`、`src/main/features/workbench/*`、`src/renderer/features/workbench/*`
- ❌ `src/renderer/features/editor/*`、`src/renderer/features/database/*`、`src/renderer/features/canvas/*`
- ❌ `src/renderer/App.tsx`、`src/renderer/components/*`、`src/main/index.ts`、`src/shared/ipc.ts`、`src/preload/index.ts`

---

## 3. 核心工程规格

### 3.1 原生 macOS 顶部状态栏服务（`src/main/features/desktop/trayService.ts`）
- 仅在 `process.platform === 'darwin'`（且未设置 `HJM_DISABLE_TRAY=1`）时默认创建 `Electron.Tray`；
- 图标路径解析：
  - `app.isPackaged` → `join(process.resourcesPath, 'tray', 'trayTemplate.png')`（Electron 在 macOS 会自动配对同目录 `trayTemplate@2x.png`）；
  - 开发态 → `join(app.getAppPath(), 'build', 'trayTemplate.png')`；
  - 读取后显式调用 `image.setTemplateImage(true)`，并设置 `tray.setToolTip('HJM·NOTE · 闪念速记')`。
- **锚定定位算法（导出为纯函数 `computePopoverBounds(trayBounds, workArea, windowSize)` 方便单测）**：
  - 将 `QuickCaptureWindow`（宽 `580`）水平居中于 `trayBounds.x + trayBounds.width / 2`，垂直紧贴 `trayBounds.y + trayBounds.height + 6`；
  - 严格钳位在当前显示器 `workArea` 左右留白 `12px` 内，绝不溢出屏幕边缘或被多屏边界截断；
  - 左键单击状态栏图标：调用 `toggleFromTray(tray.getBounds())` 锚定弹出/收起速记浮窗；
  - 右键单击状态栏图标：弹出原生 `Menu`（`闪念速记 (快捷键)`, `打开今日日记`, `打开 HJM·NOTE 主窗口`, separator, `检查更新…`, separator, `退出 HJM·NOTE`）——通过 `DesktopRuntimeOptions` 的回调钩子（`onOpenMainWindow`, `onOpenDaily`, `onOpenUpdates`, `onQuit`）解耦，不在 Track 2 内修改 `src/main/index.ts`！
- **动态开关**：`DesktopPreferences` 新增 `showTrayIcon: z.boolean()`（`defaultDesktopPreferences.showTrayIcon = true`，`extensionFiles.ts` 中 `registrySchema` 给 `showTrayIcon: z.boolean().default(true)` 保证平滑兼容旧配置）；用户在 `ShortcutPanel.tsx` 切换时实时创建或销毁托盘，无需重启。

### 3.2 灵动速记升级：支持 `⌘V` 粘贴截屏图片 + 今日脉搏微视图
- 契约升级（`src/shared/contracts/desktop.ts`）：
  - 在 `quickCaptureInputSchema` 中增加可选字段 `attachments: z.array(saveAssetInputSchema).max(4).optional()`（复用 `src/shared/contracts/editor.ts` 的 `saveAssetInputSchema`，不新增独立 IPC 通道，维持速记浮窗 5 通道最小权限安全边界！）；
  - 允许「纯图片无文字」或「文字 + 图片」提交（只要 `content` 非空或 `attachments.length > 0` 即可提交）。
- 后端写入（`src/main/features/desktop/quickCaptureService.ts`）：
  - 若存在 `attachments`，通过 `AssetService`（SHA-256 去重）依次保存为本地资产，生成标准图片节点 / Markdown 引用（`![filename](hjm-asset://<id>)`）随速记正文一同写入目标文档，并触发双链与 FTS5 同步。
- 前端体验（`src/renderer/features/desktop/QuickCaptureSurface.tsx`）：
  - 监听 `onPaste` 事件检测剪贴板中的 `image/*` 文件（如 macOS `⌘⌃⇧4` 截图），读取为 Base64 并展示精致圆角缩略图队列（支持悬停点 `×` 移除单张，单张超限或超 4 张友好中文提示）；
  - 顶部提供轻量分段模式切换（仅在传入可选 `todayPulse` 数据源时展示或默认呈现「快速记录 / 今日概览」切换），保持高度克制、单窗聚焦，**绝不堆砌冗余按钮**。

### 3.3 Craft 级精美卡片长图分享工作台（`ShareCardModal.tsx`）
从 `src/renderer/features/desktop/index.ts` 导出独立可复用组件 `ShareCardModal`：
- Props：`open: boolean`, `onClose: () => void`, `title: string`, `markdown: string`, `tags?: string[]`, `updatedAt?: number`, `wordCount?: number`。
- **4 套大师级纯 OKLCH 视觉模板**（绝无廉价紫色渐变）：
  1. `warm-paper`（暖纸书页 · 暖米白纸底 + 赤陶细线装饰）
  2. `editorial-minimal`（极简杂志 · 纯粹留白 + 衬线大标题 + 精致分隔线）
  3. `deep-obsidian-gold`（深邃黑金 · 曜石暗底 + 暖琥珀点缀）
  4. `terracotta-postcard`（暖陶明信片 · 柔和暖陶外框 + 内嵌乳白卡片）
- **交互控件**：模板预览切换、画布宽度切换（`440px 手机竖图 / 560px 标准卡片 / 680px 宽屏长图`）、开关（显示元信息、显示底部 `HJM·NOTE` 印记）。
- **2x Retina 高清离屏渲染（`shareCard.ts`）**：
  - 使用纯 Canvas 2D 高清（`devicePixelRatio = 2`）排版引擎绘制卡片背景、圆角阴影、标题、元数据标签、段落/标题/引用块/列表/代码块，100% 离线零外部依赖、零 CORS 污染 Canvas 报错、支持完整中文换行断词；
  - 提供 **「复制图片」**（写入系统剪贴板 `image/png`，带轻盈「已复制」状态反馈）与 **「保存 2x PNG」**（触发下载或保存文件）。

### 3.4 极速签名公证打包配置
在 `src/main/features/desktop/electron-builder.yml` 和 `build/electron-builder.internal.yml` 中同步加入：
```yaml
electronLanguages:
  - zh_CN
  - zh_TW
  - en
  - en_GB
extraResources:
  - from: build
    to: tray
    filter:
      - 'trayTemplate*.png'
```

---

## 4. 验收标准

- `export PATH="/usr/local/share/nvm/versions/node/v24.19.0/bin:$PATH"`
- `pnpm typecheck && pnpm test && pnpm build` 全部通过；
- `tests/unit/v11TrayShare.test.ts` 全绿（覆盖托盘边界定位算法、旧 prefs 迁移 `showTrayIcon` 默认值、速记图片附件去重落库与校验、ShareCard 文本分段排版纯逻辑与渲染包零特权导入检查）；
- 严守 `docs/DESIGN_SYSTEM.md`，三套主题适配完美，零 `any`。
