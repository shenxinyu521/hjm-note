import { useState } from 'react'
import { Node, NodeViewWrapper, ReactNodeViewRenderer, useEditorState, type ReactNodeViewProps } from '@tiptap/react'
import { Database, Plus, Search, Table2 } from 'lucide-react'
import { motion, useReducedMotion } from 'motion/react'
import { z } from 'zod'
import type { DatabaseSummary } from '../../../shared/contracts/database'
import { SPRING_SNAPPY } from '../../motion'
import { useWorkspace } from '../../stores/workspaceStore'
import { EmbeddedDatabaseBlock } from '../database'

const id = z.uuidv7()

function DatabaseNodeView({ node, editor, updateAttributes }: ReactNodeViewProps) {
  const databases = useWorkspace(state => state.databases)
  const { open, registerDatabase } = useWorkspace.getState()
  const editable = useEditorState({ editor, selector: ({ editor }) => editor.isEditable })
  const [query, setQuery] = useState('')
  const [creating, setCreating] = useState(false)
  const reduced = useReducedMotion()
  const transition = reduced ? { duration: 0 } : SPRING_SNAPPY
  const databaseId = id.safeParse(node.attrs.databaseId).data
  const viewId = id.safeParse(node.attrs.viewId).data
  const selected = databases.find(db => db.id === databaseId)
  const trimmed = query.trim()
  const term = trimmed.toLocaleLowerCase()
  const results = selected ? [] : databases.filter(db => (db.title || '未命名数据库').toLocaleLowerCase().includes(term))

  function choose(database: DatabaseSummary) {
    if (editor.isDestroyed || !editor.isEditable) return
    updateAttributes({ databaseId: database.id, viewId: null, title: database.title || '未命名数据库' })
  }

  async function createAndEmbed() {
    if (creating || editor.isDestroyed || !editor.isEditable) return
    const { docs, activeId, createDatabase } = useWorkspace.getState()
    const docId = editor.view.dom.closest('[data-doc]')?.getAttribute('data-doc') ?? activeId
    const doc = docs.find(item => item.id === docId)
    const parentDocId = doc && doc.kind !== 'daily' ? doc.id : null
    setCreating(true)
    try {
      const created = await createDatabase(parentDocId, { title: trimmed, open: false })
      if (created) choose(created)
    } finally {
      setCreating(false)
    }
  }

  return <NodeViewWrapper contentEditable={false} className="ed-database" data-block-id={node.attrs.blockId}>
    {selected ? <EmbeddedDatabaseBlock databaseId={selected.id} viewId={viewId}
      onOpenDocument={open} registerSession={registerDatabase}
      onViewChange={(_, next) => {
        if (editor.isEditable && next !== viewId) updateAttributes({ viewId: next })
      }} /> : <motion.section className="ed-db-picker" aria-label="选择数据库"
      initial={reduced ? false : { opacity: 0, scale: .97, y: 4 }} animate={{ opacity: 1, scale: 1, y: 0 }}
      transition={transition}>
      <header><Database size={16} />{databaseId ? '原数据库已移除' : '嵌入或新建数据库'}</header>
      {!editable ? <span>进入编辑模式后选择数据库</span> : <>
        <label>
          <Search size={14} />
          <input aria-label="搜索或命名数据库" placeholder="搜索已有数据库，或输入名称直接新建…"
            value={query} maxLength={1024} readOnly={creating}
            onChange={event => setQuery(event.target.value)}
            onKeyDown={event => {
              if (event.key !== 'Enter' || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return
              event.preventDefault()
              if (creating) return
              if (results[0]) choose(results[0])
              else if (trimmed || !databases.length) void createAndEmbed()
            }} />
        </label>
        <motion.button type="button" className="ed-db-create" disabled={creating} onClick={createAndEmbed}
          transition={transition} whileTap={reduced || creating ? undefined : { scale: .97 }}>
          <Plus size={15} />
          <span className="truncate">{creating ? '创建中…' : trimmed ? `新建并嵌入「${trimmed}」` : '新建并嵌入空白数据库'}</span>
        </motion.button>
        {!!databases.length && <div className="ed-db-options">
          {results.map(db => <motion.button key={db.id} type="button" disabled={creating} onClick={() => choose(db)}
            transition={transition} whileTap={reduced ? undefined : { scale: .98 }}>
            <Table2 size={15} /><span className="truncate">{db.title || '未命名数据库'}</span>
            <small>{db.rowCount} 条记录</small>
          </motion.button>)}
          {!results.length && <span>没有匹配的数据库</span>}
        </div>}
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
