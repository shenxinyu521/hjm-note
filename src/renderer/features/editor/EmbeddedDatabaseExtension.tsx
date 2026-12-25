import { useState } from 'react'
import { Node, NodeViewWrapper, ReactNodeViewRenderer, useEditorState, type ReactNodeViewProps } from '@tiptap/react'
import { Database, Plus, Search, Table2 } from 'lucide-react'
import { motion, useReducedMotion } from 'motion/react'
import { z } from 'zod'
import { SPRING_SNAPPY } from '../../motion'
import { useWorkspace } from '../../stores/workspaceStore'
import { EmbeddedDatabaseBlock } from '../database'

const id = z.uuidv7()

function DatabaseNodeView({ node, editor, updateAttributes }: ReactNodeViewProps) {
  const databases = useWorkspace(state => state.databases)
  const { open, run, registerDatabase } = useWorkspace.getState()
  const editable = useEditorState({ editor, selector: ({ editor }) => editor.isEditable })
  const [query, setQuery] = useState('')
  const reduced = useReducedMotion()
  const transition = reduced ? { duration: 0 } : SPRING_SNAPPY
  const databaseId = id.safeParse(node.attrs.databaseId).data
  const viewId = id.safeParse(node.attrs.viewId).data
  const selected = databases.find(db => db.id === databaseId)
  const results = databases.filter(db => (db.title || '未命名数据库').toLocaleLowerCase()
    .includes(query.trim().toLocaleLowerCase()))

  function choose(databaseId: string) {
    if (!editor.isEditable) return
    const database = databases.find(item => item.id === databaseId)
    if (database) updateAttributes({ databaseId, viewId: null, title: database.title || '未命名数据库' })
  }

  return <NodeViewWrapper contentEditable={false} className="ed-database" data-block-id={node.attrs.blockId}>
    {selected ? <EmbeddedDatabaseBlock databaseId={selected.id} viewId={viewId}
      onOpenDocument={open} registerSession={registerDatabase}
      onViewChange={(_, next) => {
        if (editor.isEditable && next !== viewId) updateAttributes({ viewId: next })
      }} /> : <motion.section className="ed-db-picker" aria-label="选择数据库"
      initial={reduced ? false : { opacity: 0, scale: .97, y: 4 }} animate={{ opacity: 1, scale: 1, y: 0 }}
      transition={transition}>
      <header><Database size={16} />{databaseId ? '原数据库已移除' : '嵌入数据库'}</header>
      {!editable ? <span>进入编辑模式后选择数据库</span> : <>
        {databases.length > 0 && <label>
          <Search size={14} />
          <input aria-label="搜索可嵌入的数据库" placeholder="按名称搜索" value={query}
            onChange={event => setQuery(event.target.value)}
            onKeyDown={event => {
              if (event.key !== 'Enter' || event.nativeEvent.isComposing || !results[0]) return
              event.preventDefault()
              choose(results[0].id)
            }} />
        </label>}
        <div className="ed-db-options">
          {results.map(db => <motion.button key={db.id} type="button" onClick={() => choose(db.id)}
            transition={transition} whileTap={reduced ? undefined : { scale: .98 }}>
            <Table2 size={15} /><span className="truncate">{db.title || '未命名数据库'}</span>
            <small>{db.rowCount} 条记录</small>
          </motion.button>)}
          {!!databases.length && !results.length && <span>没有匹配的数据库</span>}
          {!databases.length && <motion.button type="button" onClick={() => run('newDatabase')}
            transition={transition} whileTap={reduced ? undefined : { scale: .98 }}>
            <Plus size={15} />新建数据库
          </motion.button>}
        </div>
      </>}
    </motion.section>}
  </NodeViewWrapper>
}

// BlockIdExtension assigns and repairs blockId after paste or duplication.
// Only local UUIDs are accepted from clipboard HTML, never a remote URL.
export const EmbeddedDatabaseExtension = Node.create({
  name: 'embeddedDatabase', group: 'block', atom: true, isolating: true, selectable: true,
  addAttributes() {
    return {
      databaseId: {
        default: null,
        parseHTML: element => id.safeParse(element.dataset.databaseId).data ?? null,
        renderHTML: attrs => ({ 'data-database-id': attrs.databaseId })
      },
      viewId: {
        default: null,
        parseHTML: element => id.safeParse(element.dataset.viewId).data ?? null,
        renderHTML: attrs => ({ 'data-view-id': attrs.viewId })
      },
      title: { default: '嵌入数据库' }
    }
  },
  parseHTML: () => [{ tag: 'div[data-embedded-database]' }],
  renderHTML: ({ HTMLAttributes }) => ['div', { ...HTMLAttributes, 'data-embedded-database': '' }],
  renderText: ({ node }) => String(node.attrs.title || '嵌入数据库'),
  addNodeView: () => ReactNodeViewRenderer(DatabaseNodeView, {
    stopEvent: ({ event }) => event.target instanceof Element && !!event.target.closest('.ed-database')
  })
})
