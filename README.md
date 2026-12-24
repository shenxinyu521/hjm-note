# HJM·NOTE

面向 macOS 的本地知识工作室。M0 提供多标签工作区、分层文档、今日日记、标签与收藏、回收站、离线全文检索和三套主题。

## 本地启动

在仓库根目录打开终端，使用 Node 24 和 pnpm。

```sh
export PATH="/usr/local/share/nvm/versions/node/v24.19.0/bin:$PATH"
pnpm install --frozen-lockfile
pnpm dev
```

首次启动会在系统“文稿”目录下创建 `HJM·NOTE`，写入 8 篇示例文档。点击左上角的知识库名称可打开已有目录或新建知识库。新建时选择的文件夹本身就是知识库根目录。

如需隔离试用，可为这次启动指定一个新目录。该模式会把测试所用的 Chromium 数据、最近目录和单实例锁一并隔离。

```sh
export PATH="/usr/local/share/nvm/versions/node/v24.19.0/bin:$PATH"
HJM_VAULT_DIR="$(mktemp -d)" pnpm dev
```

## 写作与导航

点击正文进入编辑，在行首用 `#` 和空格标记标题。按 Esc 返回阅读视图。点击标题上方的图标可更换页面图标，右上角的 Aa 菜单可单独调整当前页的字体和宽度。正文自动保存，切换知识库或退出时会等待未完成的写入。

| 操作 | macOS 快捷键 |
| --- | --- |
| 新建文档 / 子页面 | ⌘N / ⌘⇧N |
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

## 知识库与数据

| 相对路径 | 内容 |
| --- | --- |
| `config.json` | 知识库标识和名称，移动文件夹时无需修改路径 |
| `.hjmnote/vault.db` | 文档、块、标签、关系、偏好设置和全文索引 |
| `assets/` | 附件预留目录 |

备份或移动前请退出应用，复制整个知识库，包括隐藏的 `.hjmnote` 目录。正常模式下的最近知识库列表保存在应用的 `userData/recent-vaults.json` 中。

主进程优先使用 `node:sqlite`，仅在内置模块缺失时加载 `better-sqlite3`。SQLite 开启 WAL、外键和 5 秒忙等待。文档、段落及两套 FTS5 索引在同一事务内更新。搜索结合 trigram、unicode61 和短词字面匹配，支持一个汉字的查询。

M0 的 `EditorSurface` 保存 Markdown 原文及结构化段落。连接面板展示示例反向链接，完整块编辑和自动双链分别留给 M1、M2。多维数据库和画布已预留数据表。

## 验收

```sh
export PATH="/usr/local/share/nvm/versions/node/v24.19.0/bin:$PATH"
pnpm typecheck
pnpm test
pnpm build
pnpm test:e2e
```

`pnpm e2e` 会先构建再运行 Playwright。测试在临时目录启动真实的 Electron 窗口，完成后清理测试知识库。桌面截图保存在 `artifacts/m0/`，由 Git 忽略。Linux 无桌面环境可在 Xvfb 下运行。

详见 [M0 验收规范](docs/specs/M0-foundation.md) 与 [设计系统](docs/DESIGN_SYSTEM.md)。
