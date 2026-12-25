# HJM·NOTE

面向 macOS 的本地知识工作室。通过分屏、块编辑器、双链与知识图谱、多视图数据库和无限白板组织本地文档。支持离线搜索、版本恢复、全局速记和三套界面主题。

## 本地启动

在仓库根目录打开终端，使用 Node 24 和 pnpm。

```sh
export PATH="/usr/local/share/nvm/versions/node/v24.19.0/bin:$PATH"
pnpm install --frozen-lockfile
pnpm dev
```

首次启动会在系统“文稿”目录下创建 `HJM·NOTE`，初始化示例文档、模板、数据库和「知识架构空间板」。点击左上角的知识库名称可打开已有目录或新建知识库。新建时选择的文件夹本身就是知识库根目录。

如需隔离试用，可为这次启动指定一个新目录。该模式会把测试所用的 Chromium 数据、最近目录和单实例锁一并隔离。

```sh
export PATH="/usr/local/share/nvm/versions/node/v24.19.0/bin:$PATH"
HJM_VAULT_DIR="$(mktemp -d)" pnpm dev
```

## 写作与导航

点击正文进入编辑，在行首用 `#` 和空格标记标题。按 Esc 返回阅读视图。点击标题上方的图标可更换页面图标，右上角的 Aa 菜单可单独调整当前页的字体和宽度。正文自动保存，切换知识库或退出时会等待未完成的写入。

| 操作 | macOS 快捷键 |
| --- | --- |
| 新建文档 / 子页面 | ⌘N / ⌘⌥N |
| 全局闪念速记 / 保存速记 | ⌘⇧N / ⌘↵ |
| 新建白板 | ⌘⇧B |
| 查看版本历史 | ⌘⇧H |
| 导入与导出 | ⌘⇧P |
| 偏好设置 | ⌘, |
| 编辑与阅读 / 立即保存 | ⌘E / ⌘S |
| 命令面板 / 快速切换 | ⌘K / ⌘O |
| 全局搜索 | ⌘⇧F |
| 收藏 / 今日日记 | ⌘D / ⌘⇧D |
| 侧边栏 / 检查器 | ⌘\ / ⌘I |
| 专注模式 | ⌘⇧\ |
| 切换主题 / 知识库 | ⌘⇧L / ⌘⇧O |
| 上一个 / 下一个标签页 | ⌘⇧[ / ⌘⇧] |
| 关闭标签页 | ⌘W |

在其他平台上用 Ctrl 代替 ⌘。命令面板与搜索都支持方向键选择、回车打开、Esc 关闭。

## 白板、历史与迁移

- 从侧栏「白板」打开示例或点按加号新建。点按左上角的标题可改名。按 S 添加便签，按 D 嵌入文档或内容块。展开卡片可直接编辑原文。
- 在检查器的「历史」中命名快照，选择一个版本可并排对比。恢复会先备份当前标题和正文。自动快照按文档节流，手动快照不受此限制。
- 从侧栏底部打开「导入与导出」。选择 Obsidian 文件夹或已解压的 Notion Markdown 与 CSV 目录。文档右上角的「更多页面操作」可导出单篇 Markdown、离线 HTML 或 PDF。
- 全局速记可追加到日记或灵感收集箱，也可新建文档。用「偏好设置」更改快捷键和默认目标、启用本地 CSS 或插件、检查知识库并维护索引。[桌面模块说明](src/main/features/desktop/README.md) 包含插件清单示例。

## 知识库与数据

| 相对路径 | 内容 |
| --- | --- |
| `config.json` | 知识库标识和名称，移动文件夹时无需修改路径 |
| `.hjmnote/vault.db` | 文档、块、标签、关系、数据库、白板、快照、布局和全文索引 |
| `.hjmnote/desktop-prefs.json` | 速记偏好和扩展的启用状态 |
| `.hjmnote/snippets/`、`.hjmnote/plugins/` | 本地 CSS 片段与声明式插件 |
| `assets/` | 知识库附件 |

全库 Markdown 导出用于迁移文档和附件。要保留白板、历史及偏好设置，请退出应用后复制整个知识库，包括隐藏的 `.hjmnote` 目录。正常模式下的最近知识库列表保存在应用的 `userData/recent-vaults.json` 中。

主进程优先使用 `node:sqlite`，仅在内置模块缺失时加载 `better-sqlite3`。SQLite 开启 WAL、外键和 5 秒忙等待。文档、段落及两套 FTS5 索引在同一事务内更新。搜索结合 trigram、unicode61 和短词字面匹配，支持一个汉字的查询。

## 验收

```sh
export PATH="/usr/local/share/nvm/versions/node/v24.19.0/bin:$PATH"
pnpm typecheck
pnpm test
pnpm build
pnpm test:e2e
```

`pnpm e2e` 会先构建再运行 Playwright。测试在临时目录启动真实的 Electron 窗口，完成后清理测试知识库。测试会跳过系统级快捷键注册。分阶段实机截图保存在 `artifacts/m0/`、`artifacts/w2/` 和 `artifacts/w3/`，由 Git 忽略。Linux 无桌面环境可在 Xvfb 下运行。

详见 [V1.0 工作台验收规范](docs/specs/W3-integration.md) 与 [设计系统](docs/DESIGN_SYSTEM.md)。
