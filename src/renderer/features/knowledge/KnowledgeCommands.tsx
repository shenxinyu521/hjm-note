import { Command } from 'cmdk'
import type { Editor } from '@tiptap/react'
import { ArrowLeftRight, Link2, Network, PanelsTopLeft, TextQuote } from 'lucide-react'

import { Kbd } from '../../components/common'

export interface KnowledgeCommandsProps {
  editor?: Editor | null
  onClose: () => void
  onOpenGlobalGraph: () => void
  onOpenBacklinks?: () => void
}

const insertions = [
  ['插入双链', '[[', 'wikilink page', Link2],
  ['引用内容块', '((', 'block ref', TextQuote],
  ['实时嵌入页面', '![[', 'embed page', PanelsTopLeft],
  ['实时嵌入块', '!((', 'embed block', PanelsTopLeft]
] as const

/** Render inside the shell's cmdk Command.List alongside the built-in action groups. */
export function KnowledgeCommands({ editor, onClose, onOpenGlobalGraph, onOpenBacklinks }: KnowledgeCommandsProps) {
  function select(action: () => void) {
    onClose()
    action()
  }
  return <Command.Group heading="知识网络">
    <Command.Item keywords={['knowledge', 'graph']} onSelect={() => select(onOpenGlobalGraph)}>
      <Network size={16} /><span className="grow">打开知识图谱</span><Kbd id="graph" />
    </Command.Item>
    {onOpenBacklinks && <Command.Item keywords={['backlinks', 'mentions', '局部图谱']}
      onSelect={() => select(onOpenBacklinks)}>
      <ArrowLeftRight size={16} />查看反向链接与提及
    </Command.Item>}
    {editor?.isEditable && insertions.map(([label, trigger, keywords, Icon]) => (
      <Command.Item key={trigger} value={label} keywords={keywords.split(' ')} onSelect={() => {
        if (editor.isDestroyed || editor.view.composing) return
        select(() => editor.chain().focus().insertContent(trigger).run())
      }}>
        <Icon size={16} /><span className="grow">{label}</span><kbd>{trigger}</kbd>
      </Command.Item>
    ))}
  </Command.Group>
}
