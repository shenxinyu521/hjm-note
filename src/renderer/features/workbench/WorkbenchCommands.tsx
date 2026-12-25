import { Command } from 'cmdk'
import {
  ArrowDown, ArrowLeft, ArrowRight, ArrowUp, CalendarDays, Columns2, FilePlus2, FolderPlus, LayoutTemplate,
  MoveRight, PanelRightClose, Rows2, Star, Trash2, X, type LucideIcon
} from 'lucide-react'
import { commands } from '../../../shared/commands'
import { Kbd } from '../../components/common'
import type { MenuCommand } from '../../../shared/ipc'
import { findLeaf, type MoveDocumentInput } from '../../../shared/contracts/workbench'
import { localDateKey } from '../../../shared/text'
import type { DocumentSummary } from '../../../shared/types'
import { dayOffset } from './calendar'
import { adjacentPane, useSplitStore, type SplitStore } from './splitStore'
import { indexTree, isTreeKind, keyboardMove } from './treeModel'

export interface WorkbenchCommandsProps {
  store?: SplitStore
  onDismiss: () => void
  onTemplates: () => void
  onSaveAsTemplate?: () => void
  onTrash: () => void
  onFavorites: () => void
  onSelectDate: (date: string) => void
  documents?: DocumentSummary[]
  onMove?: (input: MoveDocumentInput) => void
  onCreateFolder?: (parentId: string | null) => void
}

/** Mount within the shell's existing cmdk list, so there is a single owner of ⌘K. */
export function WorkbenchCommands({ store = useSplitStore, onDismiss, onTemplates, onSaveAsTemplate, onTrash,
  onFavorites, onSelectDate, documents, onMove, onCreateFolder }: WorkbenchCommandsProps) {
  const state = store()
  const pane = findLeaf(state.layout, state.activePaneId)!
  const tab = pane.tabs.find(item => item.id === pane.activeTabId)
  const doc = tab?.kind === 'document' ? documents?.find(item => item.id === tab.refId) : undefined
  const daily = doc?.dailyKey
  const tree = doc && documents && onMove ? indexTree(documents) : null
  function command(Icon: LucideIcon, label: string, execute: () => void, shortcut?: MenuCommand) {
    return <Command.Item key={label} value={'工作台 ' + label} onSelect={() => { onDismiss(); execute() }}>
      <Icon size={16} /><span className="grow">{label}</span>{shortcut && <Kbd id={shortcut} />}
    </Command.Item>
  }
  const moves = [
    ['ArrowUp', '上移文档', ArrowUp], ['ArrowDown', '下移文档', ArrowDown],
    ['ArrowLeft', '文档提升一级', ArrowLeft], ['ArrowRight', '移为上一页的子页面', ArrowRight]
  ] as const
  return <Command.Group heading="工作台">
    {onCreateFolder && command(FolderPlus, commands.newFolder[0], () => onCreateFolder(null), 'newFolder')}
    {onCreateFolder && doc && isTreeKind(doc.kind) &&
      command(FolderPlus, '新建子文件夹', () => onCreateFolder(doc.id))}
    {command(Columns2, commands.splitRight[0], () => state.split('horizontal'), 'splitRight')}
    {command(Rows2, commands.splitDown[0], () => state.split('vertical'), 'splitDown')}
    {state.layout.type === 'split' && <>
      {command(MoveRight, '切换到下一个分屏', () => state.focusPane(adjacentPane(state, 1).id))}
      {tab && command(MoveRight, '将标签移到下一个分屏', () =>
        state.moveTab(pane.id, adjacentPane(state, 1).id, tab.id))}
      {command(PanelRightClose, '关闭分屏', () => state.closePane(pane.id))}
    </>}
    {tab && pane.tabs.length > 1 && <>
      {command(X, '关闭其他标签', () => state.closeGroup(pane.id, tab.id, 'others'))}
      {tab !== pane.tabs.at(-1) && command(X, '关闭右侧标签', () => state.closeGroup(pane.id, tab.id, 'right'))}
    </>}
    {tree && doc && onMove && moves.map(([key, label, Icon]) => {
      const input = keyboardMove(tree, doc, key)
      return input && command(Icon, label, () => onMove(input))
    })}
    {command(CalendarDays, commands.daily[0], () => onSelectDate(localDateKey()), 'daily')}
    {daily && command(ArrowLeft, '前一天日记', () => onSelectDate(dayOffset(daily, -1)))}
    {daily && command(ArrowRight, '后一天日记', () => onSelectDate(dayOffset(daily, 1)))}
    {command(LayoutTemplate, commands.templates[0], onTemplates, 'templates')}
    {tab?.kind === 'document' && doc?.kind !== 'folder' && onSaveAsTemplate &&
      command(FilePlus2, commands.saveTemplate[0], onSaveAsTemplate, 'saveTemplate')}
    {command(Star, '打开收藏夹', onFavorites)}
    {command(Trash2, commands.trashView[0], onTrash, 'trashView')}
  </Command.Group>
}
