export interface ChangelogEntry {
  readonly version: string
  readonly date: string
  readonly title: string
  readonly summary: string
  readonly highlights: readonly string[]
}

export const changelogEntries: readonly ChangelogEntry[] = [
  {
    version: '1.0.1',
    date: '2026-12-25',
    title: '更新体验与更新日志弹窗打磨',
    summary: '补齐更新日志弹窗、发现新版本主动提醒与长驻周期静默检查，让每次版本演进更清晰顺手。',
    highlights: [
      '更新日志弹窗：新版本升级后首次启动自动展示「本次更新」亮点，支持一键切换查看全部历史版本；也可随时从菜单栏「HJM·NOTE → 更新日志…」或 ⌘K 命令面板呼出',
      '发现新版本提醒弹窗：后台检测到新版本或更新包下载就绪时自动弹出精致的更新提醒窗口，直接预览新版说明、实时下载进度并支持保存后一键重启安装',
      '定时后台自动检查更新：除应用启动后 8 秒静默检查外，新增每 4 小时周期静默复查，长期不退应用也能及时获知更新（离线不弹窗、不偷跑下载流量）'
    ]
  },
  {
    version: '1.0.0',
    date: '2026-12-25',
    title: 'HJM·NOTE 首个正式版',
    summary: '融合块级编辑、多维数据库、双向链接图谱、无限白板与原生 macOS 工艺的本地优先知识工作室。',
    highlights: [
      '块级富文本编辑器：斜杠菜单、浮动工具条、拖拽排序、公式、Mermaid 图表与多栏排版',
      '双链与知识图谱：[[文档双链]]、((块引用)) 内嵌预览、反向链接面板与力导向交互图谱',
      '多维数据库与无限白板：五大数据库视图、公式汇总、无限画布与可展开编辑的实时文档卡片',
      '本地优先与迁移互通：SQLite 中英文全文检索、自动版本历史对比、Obsidian/Notion 导入与 PDF/Markdown 导出',
      '原生 macOS 桌面体验：三套 OKLCH 主题、全局闪念速记（⌘⇧N）、Apple 正式公证与 GitHub Releases 自动更新'
    ]
  }
]
