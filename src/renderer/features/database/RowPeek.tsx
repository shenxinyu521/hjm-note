import { useEffect, useState, type ReactNode } from 'react'
import * as Dialog from '@radix-ui/react-dialog'
import { ArrowUpRight, ChevronsRight, Trash2 } from 'lucide-react'
import { motion, useReducedMotion } from 'motion/react'
import type { DatabaseRowRecord } from '../../../shared/contracts/database'
import { parseLine } from '../../../shared/text'
import { SPRING_PANEL } from '../../motion'
import { CellEditor } from './Cell'
import { useDatabase } from './context'
import { Button, Confirm, Editable, fieldInfo, IconPicker, PopoverRoot } from './ui'

interface PeekProps {
  row: DatabaseRowRecord
  close: () => void
  renderRowDocument?: (docId: string) => ReactNode
  onOpenDocument?: (docId: string) => void | Promise<void>
}

function BodyPreview({ row }: Pick<PeekProps, 'row'>) {
  const { session } = useDatabase()
  const [text, setText] = useState(row.excerpt)
  useEffect(() => {
    let active = true
    window.hjmnote?.documents?.get(row.docId).then(doc => {
      if (active && doc) setText(doc.plainText)
    }).catch(session.report)
    return () => { active = false }
  }, [session, row.docId])
  if (!text) return <p className="db-hint">打开完整文档，开始撰写正文。</p>
  return <article className="db-document">{text.split('\n').map((line, index) => {
    const block = parseLine(line)
    return block.type === 'heading' ? <h3 key={index}>{block.text}</h3> : <p key={index}>{line}</p>
  })}</article>
}

// The host may provide its own split-pane opener. The original workspace expects newly
// created documents to be present in its tree before it will accept an open request.
async function openInWorkspace(docId: string) {
  const { useWorkspace } = await import('../../stores/workspaceStore')
  const { toSummary } = await import('../../stores/documentState')
  const vault = useWorkspace.getState().status?.activeVault.id
  const doc = await window.hjmnote.documents.get(docId)
  if (!doc || doc.deletedAt !== null || vault !== useWorkspace.getState().status?.activeVault.id) {
    throw new Error('未找到当前知识库中的记录')
  }
  const summary = toSummary(doc)
  useWorkspace.setState(state => ({
    docs: state.docs.some(d => d.id === docId) ? state.docs.map(d => d.id === docId ? summary : d) : [...state.docs, summary]
  }))
  await useWorkspace.getState().open(docId)
}

export function RowPeek({ row, close, renderRowDocument, onOpenDocument = openInWorkspace }: PeekProps) {
  const { session, detail } = useDatabase()
  const reduced = useReducedMotion()
  const [root, setRoot] = useState<HTMLDivElement | null>(null)
  const [opener] = useState(() => document.activeElement)
  const persisted = session.isPersisted(row.id)
  async function open() {
    try {
      await session.flush()
      if (!session.isPersisted(row.id)) return
      await onOpenDocument(row.docId)
      close()
    } catch (error) { session.report(error) }
  }
  return <Dialog.Root open onOpenChange={next => { if (!next) close() }}>
    <Dialog.Portal>
      <Dialog.Overlay asChild>
        <motion.div className="db-veil" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}
          transition={reduced ? { duration: 0 } : SPRING_PANEL} />
      </Dialog.Overlay>
      <Dialog.Content asChild aria-describedby={undefined}
        onEscapeKeyDown={event => {
          if (event.isComposing || root?.closest('.db-drawer')?.querySelector('[aria-expanded="true"]')) event.preventDefault()
        }}
        onCloseAutoFocus={event => {
          if (opener instanceof HTMLElement && opener.isConnected) {
            event.preventDefault()
            opener.focus({ preventScroll: true })
          }
        }}
        onOpenAutoFocus={event => {
          event.preventDefault()
          const el = event.currentTarget as HTMLElement
          if (!row.title) el.querySelector<HTMLInputElement>('.db-row-title')?.focus()
          else el.querySelector<HTMLButtonElement>('button')?.focus({ preventScroll: true })
        }}>
        <motion.div className="db-drawer" initial={reduced ? false : { x: '100%' }} animate={{ x: 0 }}
          exit={reduced ? { opacity: 0 } : { x: '100%' }} transition={reduced ? { duration: 0 } : SPRING_PANEL}>
          <PopoverRoot.Provider value={root ?? undefined}>
            <Dialog.Title className="db-sr">{row.title || '未命名记录'}</Dialog.Title>
            <header className="db-flex db-drawer-bar">
              <Button label="关闭记录" onClick={close}><ChevronsRight size={17} /></Button>
              <span className="db-clip db-push">{detail.database.title || '未命名数据库'}</span>
              <Button className="db-open-document" onClick={() => void open()}>
                <ArrowUpRight size={14} />在新标签页打开完整文档
              </Button>
              <Confirm label="删除记录" trigger={<Trash2 size={15} />} className="db-btn db-danger"
                description="记录及对应的文档将一起移入回收站。"
                onConfirm={() => { session.deleteRow(row.id); close() }} />
            </header>
            <div className="db-drawer-scroll">
              <IconPicker value={row.icon} size={26} onChange={icon => session.updateRow(row.id, { icon })} />
              <Editable value={row.title} className="db-row-title" label="记录标题" placeholder="未命名记录"
                onCommit={title => session.updateRow(row.id, { title })} />
              <div className="db-fields">{detail.properties.filter(field => field.type !== 'title').map(field => {
                const Icon = fieldInfo[field.type][1]
                return <div className="db-peek-field" key={field.id}>
                  <div className="db-flex"><Icon size={15} /><span className="db-clip">{field.name}</span></div>
                  <div className="db-cell"><CellEditor row={row} field={field} /></div>
                </div>
              })}</div>
              <div className="db-body-slot">
                {persisted && (renderRowDocument ? renderRowDocument(row.docId) : <BodyPreview row={row} />)}
              </div>
            </div>
            <div ref={setRoot} />
          </PopoverRoot.Provider>
        </motion.div>
      </Dialog.Content>
    </Dialog.Portal>
  </Dialog.Root>
}
