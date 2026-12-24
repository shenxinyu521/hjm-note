import type { SelectOption } from '../../../shared/contracts/database'
import { uuidv7 } from '../../../shared/ids'
import { localDateKey } from '../../../shared/text'
import type { DatabaseRepo } from './databaseRepo'

const option = (label: string, color: SelectOption['color']): SelectOption => ({ id: uuidv7(), label, color })

const tasks = [
  {
    title: '区块编辑器与斜杠菜单', icon: 'pen', state: '进行中', priority: 'P0', tags: ['编辑器', '交互'],
    day: 12, hours: 24, url: 'https://tiptap.dev/docs/editor',
    note: '输入 / 即可插入标题、引用和待办。候选列表同时支持中文名称与英文缩写。',
    acceptance: '中文输入法选词时不打开菜单。上下键切换候选，按 Esc 后光标仍留在原段落。'
  },
  {
    title: '双向链接与悬浮预览', icon: 'link', state: '进行中', priority: 'P1', tags: ['知识网络', '编辑器'],
    day: 16, hours: 16, url: 'https://prosemirror.net/docs/',
    note: '在段落里键入双方括号搜索其他页面，写作时无需离开当前文档。',
    acceptance: '重命名目标页后链接仍然有效。删除引用后，两侧反向链接数量同步减少。'
  },
  {
    title: '分屏阅读与标签拖放', icon: 'layers', state: '验收中', priority: 'P0', tags: ['桌面端', '交互'],
    day: 9, hours: 18, url: 'https://docs.dndkit.com/',
    note: '左侧读资料，右侧整理笔记。每个面板独立记住当前标签和阅读位置。',
    acceptance: '将标签拖到另一侧，不丢失未保存的正文。关闭末尾标签时自动合并空白面板。'
  },
  {
    title: '多视图数据库与行文档', icon: 'table', state: '验收中', priority: 'P1', tags: ['数据层', '交互'],
    day: 19, hours: 32, url: 'https://tanstack.com/table',
    note: '让同一条任务同时出现在表格、看板和月历。侧边抽屉容纳完整的验收记录。',
    acceptance: '换列后状态即时更新，改期后所有视图一致。标题改动可以在全局检索中找到。'
  },
  {
    title: '本地全文检索与中文分词', icon: 'book', state: '已完成', priority: 'P0', tags: ['数据层'],
    day: 3, hours: 12, url: 'https://www.sqlite.org/fts5.html',
    note: '组合 trigram 与 unicode61 索引，兼顾中文短语、英文前缀与标题命中权重。',
    acceptance: '断网时可查中英文混合内容。特殊符号按字面匹配，回收站记录不进入结果。'
  },
  {
    title: '每日笔记与日期导航', icon: 'calendar', state: '已完成', priority: 'P2', tags: ['桌面端'],
    day: 6, hours: 8, url: 'https://www.electronjs.org/docs/latest/',
    note: '按本地时区生成每日记录。日历用细圆点标出写过笔记的日期。',
    acceptance: '同一天重复打开只产生一篇笔记，跨月、跨年和闰日跳转均指向正确日期。'
  },
  {
    title: '知识图谱的邻域聚焦', icon: 'bulb', state: '待规划', priority: 'P1', tags: ['知识网络', '交互'],
    day: 23, hours: 20, url: 'https://d3js.org/d3-force',
    note: '聚焦一篇笔记时保留直接相连的节点，淡化远处的连接线，留出可读的标签间距。',
    acceptance: '缩放后文字保持清晰，键盘也能选择节点并打开对应页面。'
  },
  {
    title: '离线备份与恢复演练', icon: 'file', state: '待规划', priority: 'P2', tags: ['数据层', '桌面端'],
    day: 27, hours: 10, url: 'https://www.sqlite.org/backup.html',
    note: '把本地数据库和附件打包为可迁移的知识库副本，将恢复步骤写进首次使用指南。',
    acceptance: '在另一台 Mac 离线恢复副本，核对页面数、附件、关系与搜索结果，并保留原始知识库。'
  }
]

export function seedShowcase(repo: DatabaseRepo) {
  const initial = repo.create({
    title: '产品路线图与任务追踪', icon: 'layers',
    description: '跟踪 HJM·NOTE 的功能计划、研发进度与交付时间。打开任一任务，查看设计说明与验收标准。'
  })
  const id = initial.database.id
  const title = initial.properties[0]!.id
  const status = repo.addProperty(id, { type: 'status', name: '状态', config: { options: [
    option('待规划', 'gray'), option('进行中', 'blue'), option('验收中', 'amber'), option('已完成', 'green')
  ] } }).id
  const priority = repo.addProperty(id, { type: 'select', name: '优先级', config: { options: [
    option('P0', 'rose'), option('P1', 'terracotta'), option('P2', 'gray')
  ] } }).id
  const tags = repo.addProperty(id, { type: 'multi_select', name: '模块标签', config: { options: [
    option('编辑器', 'terracotta'), option('交互', 'purple'), option('数据层', 'green'),
    option('桌面端', 'blue'), option('知识网络', 'amber')
  ] } }).id
  const date = repo.addProperty(id, { type: 'date', name: '截止日期' }).id
  const hours = repo.addProperty(id, { type: 'number', name: '预计工时', config: { numberFormat: 'number' } }).id
  const done = repo.addProperty(id, { type: 'checkbox', name: '完成' }).id
  const progress = repo.addProperty(id, { type: 'formula', name: '进度公式', config: {
    expression: 'if(prop("完成") or prop("状态") == "已完成", "100%", if(prop("状态") == "进行中", "50%", if(prop("状态") == "验收中", "85%", "0%")))'
  } }).id
  const url = repo.addProperty(id, { type: 'url', name: '链接' }).id
  repo.updateView(initial.views[0]!.id, { name: '全部任务', config: {
    columnWidths: { [title]: 244, [status]: 108, [priority]: 96, [tags]: 164, [date]: 132, [hours]: 108,
      [done]: 100, [progress]: 112, [url]: 196 },
    summaries: { [title]: 'count', [hours]: 'sum', [done]: 'percent_checked' }
  } })
  repo.addView(id, { type: 'board', name: '研发看板',
    config: { groupByPropertyId: status, visiblePropertyIds: [title, priority, date, tags] } })
  repo.addView(id, { type: 'calendar', name: '排期日历', config: { datePropertyId: date } })
  repo.addView(id, { type: 'gallery', name: '功能画廊',
    config: { cardSize: 'md', visiblePropertyIds: [title, status, priority, date] } })
  repo.addView(id, { type: 'list', name: '精简列表', config: { visiblePropertyIds: [title, status, priority, date] } })

  const today = new Date()
  for (const task of tasks) {
    const due = new Date(today.getFullYear(), today.getMonth(), task.day)
    repo.createRow(id, { title: task.title, icon: task.icon,
      plainText: `${task.note}\n\n## 验收标准\n${task.acceptance}\n\n## 参考资料\n${task.url}`,
      values: { [status]: task.state, [priority]: task.priority, [tags]: task.tags, [date]: localDateKey(due),
        [hours]: task.hours, [done]: task.state === '已完成', [url]: task.url } })
  }
  return repo.get(id)!
}
