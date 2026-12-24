import { uuidv7 } from '../../shared/ids'
import { dailyNote } from '../../shared/text'
import type { Connection } from '../db/connection'
import { DocumentRepo } from '../db/repositories/documentRepo'

const welcomeText = `这里是你的本地知识工作室。在这里记下灵感，整理思绪，让笔记之间自然地生长出联系。

## 快速开始

- [新建文档](action:new)  写下第一个想法
- [快速切换](action:switcher)  跳转到任意页面
- [全局搜索](action:search)  查找标题与正文
- [命令面板](action:palette)  探索更多操作

## 组织你的笔记

试着在左侧的文档树中创建子页面，为同一主题的笔记添加标签。打开 [[知识库架构]]，看看如何把一篇长文拆成方便回顾的小节。

## 本地优先

文档和索引保存在你选择的文件夹里。离线时，依然可以搜索、编辑和保存。`

export function seedVault(db: Connection, vaultId: string) {
  db.transaction(() => {
    const now = Date.now()
    db.run(`INSERT OR IGNORE INTO vault_settings(id, created_at, updated_at) VALUES (?, ?, ?)`, vaultId, now, now)
    const settings = db.get<{ seeded: number }>('SELECT seeded FROM vault_settings WHERE id=?', vaultId)!
    if (settings.seeded) return
    db.run('UPDATE vault_settings SET seeded=1 WHERE id=?', vaultId)
    // A deliberately emptied vault must stay empty on the next launch.
    if (db.get('SELECT 1 FROM documents LIMIT 1')) return

    const repo = new DocumentRepo(db)
    const welcome = repo.create({
      title: '欢迎使用 HJM·NOTE', icon: 'book', cover: 'mountains', isFavorite: true,
      tagNames: ['入门指南', '笔记'], plainText: welcomeText
    })
    const writing = repo.create({
      title: '写作指南', icon: 'pen', parentId: welcome.id, tagNames: ['入门指南'],
      plainText: `## 从一行文字开始

点击正文或按下 \`⌘E\` 进入编辑。空行会被保留，用两个井号和一个空格可以写出小节标题。

## 用大纲导航

右侧大纲会随标题实时变化，点按其中一项即可跳转。再次按下 \`⌘E\` 回到阅读视图。

## 留下线索

为笔记添加一个主题标签，或点击星标把常读的页面加入收藏。返回 [[欢迎使用 HJM·NOTE]]。`
    })
    repo.create({
      title: '快捷键速查', icon: 'keyboard', parentId: welcome.id, tagNames: ['入门指南'],
      plainText: `## 写作

- 新建文档 \`⌘N\`
- 新建子页面 \`⌘⇧N\`
- 编辑与阅读 \`⌘E\`
- 立即保存 \`⌘S\`

## 跳转

- 命令面板 \`⌘K\`
- 快速切换 \`⌘O\`
- 全局搜索 \`⌘⇧F\`

## 工作区

- 切换侧边栏 \`⌘\\\`
- 专注模式 \`⌘⇧\\\`
- 关闭标签页 \`⌘W\`

在 Windows 和 Linux 上，用 Ctrl 代替 ⌘。`
    })
    const architecture = repo.create({
      title: '知识库架构', icon: 'layers', isFavorite: true, tagNames: ['知识管理', '笔记'],
      plainText: `## 本地优先的工作区

Local-first architecture 让数据跟随文件夹。正文存入 SQLite，附件保存在 assets 目录。FTS5 让中英文全文搜索在离线时也能工作。

## 从文档到块

每一段笔记都有稳定的标识。日后可以通过 [[双链与块引用]] 连接相关的想法。

## 结构化视图

同一组页面可以有不同的观察角度，参见 [[多维数据库]]。`
    })
    const links = repo.create({
      title: '双链与块引用', icon: 'link', parentId: architecture.id, tagNames: ['知识管理'],
      plainText: '## 双向链接\n\n从一篇笔记跳到另一篇，再沿着反向链接回来。\n\n## 块级引用\n\n保留原始段落的上下文，在不同主题下复用同一段文字。这是 M2 的探索方向。'
    })
    const databases = repo.create({
      title: '多维数据库', icon: 'table', parentId: architecture.id, tagNames: ['知识管理'],
      plainText: '## 一份资料，多种视图\n\n想象一组阅读笔记。用表格梳理书目，用看板跟踪阅读进度，在日历里发现自己的阅读节奏。\n\n## 设计草图\n\nDatabase views · 表格、看板、日历。'
    })
    repo.create({
      title: '灵感收集箱', icon: 'bulb', tagNames: ['灵感'],
      plainText: '## 随手记\n\n路上听到的一句话、阅读时冒出的疑问，先收在这里。\n\n## 待探索\n\n- 把散步时遇到的植物画成一张地图\n- 整理这一季的读书笔记'
    })
    repo.create(dailyNote())

    for (const [from, to] of [[welcome, architecture], [writing, welcome], [architecture, links], [architecture, databases]] as const) {
      db.run(`INSERT INTO links(id, source_doc_id, target_doc_id, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?)`, uuidv7(), from.id, to.id, now, now)
    }
  })
}
