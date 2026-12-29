import type { MenuCommand } from './ipc'

export const commands = {
  new: ['新建文档', 'N'],
  newFolder: ['新建文件夹', '⌥⇧N'],
  tasks: ['打开今日与待办', '⌥D'],
  find: ['页内查找', 'F'],
  typewriter: ['切换打字机聚焦模式', '⌥T'],
  child: ['新建子页面', '⌥N'],
  newCanvas: ['新建白板', '⇧B'],
  history: ['版本历史', '⇧H'],
  transfer: ['导入与导出…', '⇧P'],
  quickCapture: ['闪念速记', '⇧N'],
  preferences: ['偏好设置…', ','],
  closeTab: ['关闭当前标签页', 'W'],
  nextTab: ['下一个标签页', '⇧]'],
  previousTab: ['上一个标签页', '⇧['],
  save: ['立即保存', 'S'],
  palette: ['命令面板', 'K'],
  switcher: ['快速切换', 'O'],
  search: ['全局搜索', '⇧F'],
  sidebar: ['切换侧边栏', '\\'],
  inspector: ['切换检查器', 'I'],
  focus: ['切换专注模式', '⇧\\'],
  vault: ['切换知识库', '⇧O'],
  daily: ['今日日记', '⇧D'],
  favorite: ['切换收藏', 'D'],
  theme: ['切换主题', '⇧L'],
  edit: ['切换编辑与阅读', 'E'],
  splitRight: ['向右分屏', '⇧R'],
  splitDown: ['向下分屏', '⇧J'],
  graph: ['打开知识图谱', 'G'],
  templates: ['打开模板库', '⇧T'],
  saveTemplate: ['将当前文档存为模板', '⇧M'],
  newDatabase: ['新建数据库', '⇧U'],
  trashView: ['打开回收站', '⇧Y'],
  navigateBack: ['后退', '['],
  navigateForward: ['前进', ']'],
  copyMarkdown: ['复制为 Markdown', '⌥⇧C'],
  duplicateDoc: ['创建文档副本', '⌥⇧D'],
  manageTags: ['管理标签…', '⌥⇧G'],
  aiAssistant: ['HJM·Agent 知识代理', '⇧A'],
  cloudSync: ['HJM·Cloud 云同步…', '⌥⇧S'],
  feedback: ['问题反馈…', '⌥⇧F']
} as const satisfies Record<MenuCommand, readonly [string, string]>

export const commandIds = Object.keys(commands) as MenuCommand[]

export function accelerator(id: MenuCommand): string {
  return 'CmdOrCtrl+' + commands[id][1].replace('⌥', 'Alt+').replace('⇧', 'Shift+')
}

export function shortcut(id: MenuCommand, isMac: boolean): string {
  const keys = commands[id][1]
  return isMac ? '⌘' + keys : 'Ctrl+' + keys.replace('⌥', 'Alt+').replace('⇧', 'Shift+')
}
