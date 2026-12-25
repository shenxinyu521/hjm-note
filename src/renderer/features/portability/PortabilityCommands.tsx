import { Command } from 'cmdk'
import { Archive, BookmarkPlus, FileOutput, FolderInput, History, type LucideIcon } from 'lucide-react'
import type { TransferTab } from './ImportExportModal'

export interface PortabilityCommandsProps {
  onDismiss: () => void
  onTransfer: (tab: TransferTab) => void
  /** Omit when no editable document is active. */
  onHistory?: (startCreating: boolean) => void
}

/** Mount inside the existing command list. The host owns the single ⌘K shortcut. */
export function PortabilityCommands({ onDismiss, onHistory, onTransfer }: PortabilityCommandsProps) {
  function item(label: string, Icon: LucideIcon, keywords: string[], run: () => void) {
    return <Command.Item value={label} keywords={keywords} onSelect={() => { onDismiss(); run() }}>
      <Icon size={16} /><span className="grow">{label}</span>
    </Command.Item>
  }
  return <Command.Group heading="版本与迁移">
    {onHistory && <>
      {item('查看版本历史', History, ['对比', '恢复', 'diff', 'history', 'restore'], () => onHistory(false))}
      {item('创建版本快照', BookmarkPlus, ['创建快照', '里程碑', 'snapshot', 'checkpoint'], () => onHistory(true))}
    </>}
    {item('导入 Obsidian / Notion…', FolderInput, ['导入知识库', 'Obsidian', 'Notion', 'CSV', 'import'], () => onTransfer('import'))}
    {onHistory && item('导出当前文档…', FileOutput, ['Markdown', 'HTML', 'PDF', 'export'], () => onTransfer('document'))}
    {item('导出全库 Markdown 备份…', Archive, ['导出全库备份', 'Markdown', 'export', 'backup'], () => onTransfer('vault'))}
  </Command.Group>
}
