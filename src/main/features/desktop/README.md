# Wave 3 桌面模块接入与发布

此工作树只包含桌面功能的独占模块。常规入口没有改动，单独执行 `pnpm build` 仍然使用原工作台。集成时需要接入以下四处。

## 1. 主进程

在应用就绪且知识库已打开后，从 `./features/desktop` 导入 `installDesktopRuntime`。主窗口可能关闭重建，使用函数动态获取当前的 WebContents。

```ts
const desktop = installDesktopRuntime(manager, {
  mainContents: () => window?.webContents,
  onError: message => dialog.showErrorBox('闪念速记', message)
})
```

`installDesktopRuntime` 单独注册全部 11 条桌面请求和全局快捷键。不要再将 `createDesktopHandlers(manager)` 展开到旧的单窗口注册器，否则会重复注册。独立浮窗只可读取速记偏好和提交速记，隐藏事件只由浮窗自己的主框架接收。原工作台的权限检查保持不变。在切换或新建知识库后调用 `desktop.syncVault()`，以关闭旧浮窗并切换快捷键。退出时自动注销，热重载可提前调用 `desktop.dispose()`。

默认快捷键 `CmdOrCtrl+Shift+N` 与原工作台的“新建子页面”重叠。集成时将后者改为其他组合或保留在命令面板中。若录制器具有焦点，外壳的按键捕获监听器应跳过 `[data-recording]`。全局注册失败时仍可从命令面板打开内联速记，并在设置中选择其他组合。

## 2. 沙箱预加载

从 `../shared/contracts/desktop` 导入 `createDesktopApi`、`hideQuickCaptureEvent` 及类型 `DesktopApi`、`DesktopWindowApi`。在 `HjmNoteApi` 上声明 `desktop: DesktopApi`，现有 `window` 组与 `DesktopWindowApi` 取交集。将下列两项分别加入对应对象。不要把通用 `invoke`、`send` 或原始 Electron 对象暴露给渲染进程。

```ts
// api
desktop: createDesktopApi((channel, ...args) => ipcRenderer.invoke(channel, ...args)),

// api.window
hideQuickCapture: () => ipcRenderer.send(hideQuickCaptureEvent),
```

## 3. 渲染入口与工作台

先加载现有 `styles/globals.css`。在订阅菜单事件和初始化工作台之前判断 `isQuickCaptureRoute()`。独立路由只渲染 `<QuickCaptureSurface />`，避免在浮窗启动第二个工作台。主窗口中，在知识库初始化完成后，用以下结构包住工作区。`key` 保证切库时清除旧的样式和草稿。

```tsx
<DesktopProvider key={vaultId} vaultName={status.activeVault.name}
  settings={settings} onUpdateSettings={updateSettings} isMac={isMac}
  beforeCapture={flush} onCaptured={async id => {
    const doc = await window.hjmnote.documents.get(id)
    const workspace = useWorkspace.getState()
    if (doc && workspace.status?.activeVault.id === vaultId) workspace.acceptPage(doc)
  }}>
  {workspace}
</DesktopProvider>
```

在已有的 `Command.List` 中加入以下命令组。额外工具栏按钮可以调用 `useDesktop()` 返回的 `openCapture()` 和 `openSettings()`。`SettingsModal` 也可常驻独立挂载，以 `open` 控制可见性。使用 Provider 时无需再挂载第二份设置面板或样式钩子。

```tsx
<DesktopCommands onDismiss={close} editor={editor}
  onCreateNote={title => createDoc({ title })}
  onOpenDaily={() => selectDate(localDateKey())}
  onError={error => useWorkspace.setState({ error })} />
```

## 4. 本地扩展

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

## macOS DMG 发布模板

`electron-builder.yml` 按 [electron-builder 26 配置](https://www.electron.build/v26/docs/configuration/) 编写。`com.hjmnote.studio` 是待发行团队确认的标识。发布前确认产品图标、版本号和标识，完成上面的外壳接入，并在目标 Electron 版本验证 `node:sqlite` 与两种 FTS5 分词器。模板使用内置驱动，分别输出 arm64 和 x64 的 [DMG 安装包](https://www.electron.build/v26/docs/dmg/)。

在 macOS 发布机上配置 Developer ID Application 证书和公证凭证，例如通过 CI 密钥提供 `APPLE_API_KEY`、`APPLE_API_KEY_ID`、`APPLE_API_ISSUER`。不要在仓库中保存密钥。模板开启 Hardened Runtime、强制签名及公证。具体凭证选项见 [macOS 发布配置](https://www.electron.build/v26/docs/mac/)。

```bash
export PATH="/usr/local/share/nvm/versions/node/v24.19.0/bin:$PATH"
pnpm install --frozen-lockfile
pnpm typecheck && pnpm test && pnpm build
pnpm dlx electron-builder@26 --config src/main/features/desktop/electron-builder.yml --mac --publish never
```

检查 `release/` 中两个架构的产物，核实公证成功并挂载 DMG。对其中的应用执行 `codesign --verify --deep --strict`、`xcrun stapler validate` 和 `spctl --assess --type execute`。在新建测试知识库中验证离线搜索、全局速记、重启后偏好、样式与插件启停、维护结果和退出时的快捷键释放。检查包内不含测试库、用户配置或签名凭证。
