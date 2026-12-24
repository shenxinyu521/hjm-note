import { useCallback, useState, type ReactNode } from 'react'
import * as Dialog from '@radix-ui/react-dialog'
import { Command } from 'cmdk'
import { ChevronLeft, ChevronRight, Command as CommandIcon, CornerDownLeft, FileText, Search, TextQuote } from 'lucide-react'
import { motion, useReducedMotion } from 'motion/react'
import type { BlockSearchHit } from '../../../shared/contracts/knowledge'
import { displayTitle } from '../../../shared/text'
import { PageIcon } from '../../components/common'
import { SPRING_MODAL, SPRING_SNAPPY } from '../../motion'
import { previewText, useKnowledgeQuery, type Page } from '../knowledge/client'
import { usePop } from './ui'

export interface CanvasCommand {
  id: string
  label: string
  shortcut?: string
  run: () => void
}

interface Dismiss { close: () => void; restoreFocus: (event: Event) => void }

function Popover({ title, close, restoreFocus, children, palette = false }: Dismiss & {
  title: string; children: ReactNode; palette?: boolean
}) {
  const pop = usePop()
  const reduced = useReducedMotion()
  return <Dialog.Root open onOpenChange={open => { if (!open) close() }}>
    <Dialog.Overlay asChild>
      <motion.div className="cv-veil" data-quiet={!palette} initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} />
    </Dialog.Overlay>
    <Dialog.Content asChild onCloseAutoFocus={restoreFocus} aria-describedby={undefined} onEscapeKeyDown={e => { if (e.isComposing) e.preventDefault() }}>
      <motion.div className="cv-picker cv-glass" data-palette={palette} data-cv-input {...pop}
        transition={palette && !reduced ? SPRING_MODAL : pop.transition}>
        <Dialog.Title className="cv-sr">{title}</Dialog.Title>
        {children}
      </motion.div>
    </Dialog.Content>
  </Dialog.Root>
}

export function Palette({ commands, close, restoreFocus }: Dismiss & { commands: CanvasCommand[] }) {
  return <Popover title="画布命令" palette close={close} restoreFocus={restoreFocus}>
    <Command label="画布命令" loop>
      <div className="cv-find">
        <CommandIcon size={16} /><Command.Input autoFocus placeholder="搜索画布命令…" /><kbd>Esc</kbd>
      </div>
      <Command.List>
        <Command.Empty>没有匹配的画布命令</Command.Empty>
        {commands.map(({ id, label, shortcut, run }) =>
          <Command.Item key={id} value={id} keywords={[label, shortcut ?? '']} onSelect={() => { close(); run() }}>
            <span>{label}</span>{shortcut ? <kbd>{shortcut}</kbd> : <CornerDownLeft size={13} />}
          </Command.Item>)}
      </Command.List>
    </Command>
  </Popover>
}

export interface Reference { docId: string; blockId?: string }

function norm(value: string) { return value.normalize('NFC').toLowerCase() }

export function Picker({ insert, close, restoreFocus }: Dismiss & { insert: (ref: Reference) => void }) {
  const [query, search] = useState('')
  const [mode, setMode] = useState<'page' | 'block'>('page')
  const [within, setPage] = useState<Page>()
  const term = norm(query.trim())
  const loadPages = useCallback(() => window.hjmnote.documents.listTree(), [])
  const loadBlocks = useCallback(async (): Promise<BlockSearchHit[]> => {
    if (!within) return window.hjmnote.knowledge.searchBlocks(term, 80)
    const page = await window.hjmnote.documents.get(within.id)
    if (!page || page.deletedAt) return []
    return page.blocks.filter(block => !block.deletedAt && norm(block.plainText).includes(term))
      .map(block => ({
        blockId: block.id, blockType: block.type, docId: page.id, docTitle: page.title,
        docIcon: page.icon, plainText: block.plainText
      }))
  }, [within, term])
  const pages = useKnowledgeQuery(loadPages)
  const blocks = useKnowledgeQuery(mode === 'block' ? loadBlocks : null)
  const docs = pages.data?.filter(page => !page.deletedAt && norm(displayTitle(page.title)).includes(term))
  const result = mode === 'page' ? pages : blocks
  function drill(page?: Page) {
    setMode(page ? 'block' : 'page')
    setPage(page)
    search('')
  }

  return <Popover title="嵌入知识库内容" close={close} restoreFocus={restoreFocus}>
    <Command label="查找页面或块" loop shouldFilter={false}>
      <div className="cv-find">
        <Search size={16} />
        <Command.Input autoFocus maxLength={512} placeholder={mode === 'page' ? '搜索文档标题…' : '搜索内容块…'}
          value={query} onValueChange={search} />
        <kbd>Esc</kbd>
      </div>
      <div className="cv-modes">
        {within ? <button type="button" onClick={() => drill()}><ChevronLeft size={14} />{displayTitle(within.title)}</button> :
          (['page', 'block'] as const).map(id =>
            <button type="button" key={id} aria-pressed={id === mode} onClick={() => setMode(id)}>
              {id === mode && <motion.span className="cv-pill" layoutId="cv-reference" transition={SPRING_SNAPPY} />}
              {id === 'page' ? <FileText size={14} /> : <TextQuote size={14} />}
              <span>{id === 'page' ? '文档' : '内容块'}</span>
            </button>)}
      </div>
      <Command.List>
        <Command.Empty>
          {result.error ? <button type="button" onClick={result.refresh}>读取失败，点按重试</button> :
            result.data ? '没有匹配的内容' : '正在查找…'}
        </Command.Empty>
        {mode === 'page' ? docs?.map(page =>
          <Command.Item key={page.id} value={page.id} onSelect={() => insert({ docId: page.id })}>
            <span className="cv-tile"><PageIcon icon={page.icon} size={15} /></span>
            <span>{displayTitle(page.title)}</span>
            <button type="button" aria-label={`选择「${displayTitle(page.title)}」中的块`}
              onClick={event => { event.stopPropagation(); drill(page) }}>
              内容块<ChevronRight size={12} />
            </button>
          </Command.Item>) :
          blocks.data?.map(block =>
            <Command.Item key={block.blockId} value={block.blockId}
              onSelect={() => insert({ docId: block.docId, blockId: block.blockId })}>
              <span className="cv-tile"><TextQuote size={15} /></span>
              <span>{previewText(block.plainText, 100) || '空白内容块'}<small>{displayTitle(block.docTitle)}</small></span>
            </Command.Item>)}
      </Command.List>
    </Command>
  </Popover>
}
