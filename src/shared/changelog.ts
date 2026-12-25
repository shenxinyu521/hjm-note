export interface ChangelogEntry {
  readonly version: string
  readonly date: string
  readonly title: string
  readonly highlights: readonly string[]
}

export const changelogEntries: readonly ChangelogEntry[] = [
  {
    version: '1.0.0',
    date: '2026-12-25',
    title: 'HJM·NOTE 首个正式版',
    highlights: [
      '块级富文本编辑器：斜杠菜单、浮动工具条、拖拽排序、公式、Mermaid 图表与多栏排版',
      '双链与知识图谱：[[文档双链]]、((块引用)) 内嵌预览、反向链接面板与力导向交互图谱',
      '多维数据库与无限白板：五大数据库视图、公式汇总、无限画布与可展开编辑的实时文档卡片',
      '本地优先与迁移互通：SQLite 中英文全文检索、自动版本历史对比、Obsidian/Notion 导入与 PDF/Markdown 导出',
      '原生 macOS 桌面体验：三套 OKLCH 主题、全局闪念速记（⌘⇧N）、Apple 正式公证与 GitHub Releases 自动更新'
    ]
  }
]
