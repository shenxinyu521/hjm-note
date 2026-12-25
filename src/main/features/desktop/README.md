# 桌面模块与主工作台

## 主进程与预加载

`src/main/index.ts` 在知识库就绪后安装 `installDesktopRuntime(manager, options)`，由它管理原生速记窗、快捷键注册和偏好变更。主进程将返回的 `desktop` 传给 `createHandlers`，再用 `registerHandlers(ipcMain, () => window?.webContents, handlers, desktop.captureContents)` 一次注册全部通道。每次调用都验证发送窗口及其主框架，检查通过后才执行参数校验和业务操作。

`src/preload/index.ts` 只暴露具名方法。工作台通过 `window.hjmnote.window.openQuickCapture()` 唤起浮窗，浮窗通过 `hideQuickCapture()` 隐藏。浮窗只可读取平台、外观和速记偏好、提交速记及隐藏自身。切库成功后，`desktop.syncVault()` 销毁旧浮窗并重新读取该库的快捷键。应用退出会注销所占用的快捷键。

## 工作台与速记窗

`src/renderer/main.tsx` 先判断 `#quick-capture` 路由。该路由只挂载独立的 `QuickCaptureSurface`。主窗口动态加载 `workspace.ts`，初始化状态、菜单命令和关闭前保存。按知识库 ID 挂载的 `DesktopProvider` 统一管理自定义样式、插件、偏好设置和内联速记。

主窗口通过 `hjm-desktop-theme` 广播外观变化。独立浮窗保存成功后通过 `hjm-desktop-captured` 发送文档 ID，主窗口从本地重新读取文档和目录，保留当前选中的标签页。主窗口的工具栏和命令面板可直接打开内联速记。

全局速记默认为 `⌘⇧N`，在「偏好设置 → 速记与快捷键」中改绑。新建子页面使用 `⌘⌥N`。自动化测试设置 `HJM_DISABLE_GLOBAL_SHORTCUTS=1` 跳过系统级注册，菜单、窗口内快捷键和 IPC 保持可用。

## 本地扩展

偏好和样式文件标识保存在 `.hjmnote/desktop-prefs.json`。将 UTF-8 样式文件放进 `.hjmnote/snippets/`，在设置里启用。单文件上限为 100 KiB。编辑时即刻预览，重新聚焦工作台或手动扫描可读取外部修改。插件样式先加载，片段按首次登记顺序加载。编辑与重新扫描不会改变覆盖顺序。v1 会去掉外部导入、网络图片和本地文件引用，保留同一文档的片段引用。含反斜线转义或修改窗口拖拽区域的样式会被拒绝。CSS 仍可改变界面布局，只启用可信来源。

本地插件使用 `.hjmnote/plugins/reader/manifest.json`，目录名须与 `id` 相同。示例中的 `reader.css` 与清单位于同一目录，可写入 `.ed-content { line-height: 1.85 }`。也可删除 `styles` 只提供命令。

```json
{
  "id": "reader",
  "name": "静读",
  "version": "1.0.0",
  "styles": "reader.css",
  "commands": [
    { "id": "quote", "label": "标记书摘", "action": { "type": "insert_text", "payload": "书摘 · " } },
    { "id": "note", "label": "新建读书笔记", "action": { "type": "create_note", "payload": "读书笔记" } },
    { "id": "today", "label": "打开今日日记", "action": { "type": "open_daily" } },
    { "id": "night", "label": "切换到夜间", "action": { "type": "toggle_theme", "payload": "deep-obsidian" } }
  ]
}
```

`insert_text` 仅在可编辑的文档中插入纯文本。`create_note` 使用载荷作为标题。`toggle_theme` 不带载荷时按三种主题循环。插件没有 JavaScript 入口。异常条目在插件面板中显示隔离原因。扫描时若发现已启用的插件丢失或清单无效，将撤销启用状态。恢复后需再次启用。

## 维护语义

计数排除回收站、软删除的块和无效双链。附件异常数是磁盘上未登记的文件与缺失文件的有效记录之和，扫描跳过符号链接和临时文件。维护不会清理附件。体积显示 `vault.db` 主文件的实际字节数。释放量比较维护前后已完成 WAL 检查点的主文件尺寸，增长时显示零。

## macOS DMG 发布模板与自动更新

`electron-builder.yml` 按 [electron-builder 26 配置](https://www.electron.build/v26/docs/configuration/) 编写，绑定了 [icon.icns](../../../../build/icon.icns)、Retina 背景图 [dmg-background.tiff](../../../../build/dmg-background.tiff) 与 GitHub Releases 更新源（`shenxinyu521/hjm-note`）。`com.hjmnote.studio` 是应用 Bundle ID，采用 Electron 内置 `node:sqlite` 与两种 FTS5 分词器，同时输出 **macOS Universal（Apple Silicon + Intel 通用）** `.dmg`（首次安装）与 `.zip` + `latest-mac.yml`（`electron-updater` 自动更新）。

- **内部测试包（免证书 ad-hoc 签名）**：`build/electron-builder.internal.yml`
- **正式签名 + Apple 公证包**：`src/main/features/desktop/electron-builder.yml`（使用本机钥匙串 `Developer ID Application` 证书与 `APPLE_KEYCHAIN_PROFILE=hjmnote-notary` 公证配置，切勿将密钥写入仓库）

```bash
export PATH="/usr/local/share/nvm/versions/node/v24.19.0/bin:$PATH"
pnpm install --frozen-lockfile
pnpm typecheck && pnpm test
# 正式签名 + 公证通用 DMG 与自动更新 ZIP
pnpm dist:mac:release
# 发布到 GitHub Releases（附 CHANGELOG.md 更新日志）
gh release create v1.0.0 \
  release/HJM-NOTE-1.0.0-mac-universal.dmg \
  release/HJM-NOTE-1.0.0-mac-universal.dmg.blockmap \
  release/HJM-NOTE-1.0.0-mac-universal.zip \
  release/HJM-NOTE-1.0.0-mac-universal.zip.blockmap \
  release/latest-mac.yml \
  --title "HJM·NOTE v1.0.0" --notes-file CHANGELOG.md
```

检查 `release/` 中的通用产物，挂载 DMG 并对其中的应用执行 `codesign --verify --deep --strict`、`xcrun stapler validate` 和 `spctl --assess --type execute`。在新建测试知识库中验证离线搜索、全局速记、软件检查更新、重启后偏好、样式与插件启停、维护结果和退出时的快捷键释放。检查包内不含测试库、用户配置或签名凭证。
