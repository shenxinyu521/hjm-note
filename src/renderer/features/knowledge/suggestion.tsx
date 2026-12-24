import { useLayoutEffect, useRef } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { PluginKey, type Plugin } from '@tiptap/pm/state'
import type { Editor } from '@tiptap/react'
import { Suggestion, type SuggestionProps } from '@tiptap/suggestion'
import { shift, size } from '@floating-ui/react'
import { Link2, PanelsTopLeft, Plus, TextQuote } from 'lucide-react'
import { LayoutGroup, motion, useReducedMotion } from 'motion/react'
import { titleKey } from '../../../shared/contracts/knowledge'
import { uuidv7 } from '../../../shared/ids'
import { displayTitle } from '../../../shared/text'
import { SPRING_SNAPPY } from '../../motion'
import { PageIcon } from '../../components/common'
import { getClient, notifyKnowledgeChanged, previewText, type KnowledgeOptions, type Page } from './client'
import { usePop } from './ui'

interface Candidate {
  title: string
  icon?: string | null
  docId?: string
  blockId?: string
  excerpt?: string
  create?: boolean
}
interface Choice { item: Candidate; embed: boolean }
type Props = SuggestionProps<Candidate, Choice>

function score(label: string, query: string) {
  if (!query) return 0
  if (label === query) return -1
  const offset = label.indexOf(query)
  if (offset !== -1) return offset
  let cursor = 0
  for (const ch of query) {
    const i = label.indexOf(ch, cursor)
    if (i < 0) return Infinity
    cursor = i + ch.length
  }
  return 2048 + cursor
}

export function matchPages(pages: Page[], input: string) {
  const title = input.split('|')[0]!.trim()
  const query = titleKey(title)
  const matches = pages.filter(page => !page.deletedAt)
    .map(page => ({ page, rank: page.id === query ? -1 : score(titleKey(page.title), query) }))
    .filter(item => Number.isFinite(item.rank))
    .sort((a, b) => a.rank - b.rank || b.page.updatedAt - a.page.updatedAt)
  const rows: Candidate[] = matches.slice(0, 12).map(({ page }) => ({
    docId: page.id, title: page.title, icon: page.icon
  }))
  if (query && matches[0]?.rank !== -1) rows.push({ title, create: true })
  return rows
}

interface MenuProps {
  props: Props
  block: boolean
  index: number
  embed: boolean
  message?: string
  select: (index: number) => void
  toggle: (embed: boolean) => void
  choose: (index: number) => void
}

function Menu({ props, block, index, embed, message, select, toggle, choose }: MenuProps) {
  const selected = useRef<HTMLButtonElement>(null)
  const pop = usePop()
  const reduced = useReducedMotion()
  useLayoutEffect(() => {
    selected.current?.scrollIntoView({ block: 'nearest' })
  }, [index, props.items])
  return <motion.div className="kn-glass kn-picker" {...pop} onMouseDown={event => event.preventDefault()}>
    <header>
      <span>{block ? '内容块' : '页面'}</span>
      <LayoutGroup>
        <div className="kn-segment" role="group" aria-label="插入方式">
          {[false, true].map(value => <motion.button type="button" key={String(value)} tabIndex={-1}
            aria-pressed={value === embed} onClick={() => toggle(value)} whileTap={reduced ? undefined : { scale: .97 }}>
            {value === embed && <motion.span layoutId="kn-mode" className="kn-indicator"
              transition={reduced ? { duration: 0 } : SPRING_SNAPPY} />}
            {value ? <PanelsTopLeft size={12} /> : <Link2 size={12} />}{value ? '实时嵌入' : block ? '块引用' : '双链'}
          </motion.button>)}
        </div>
      </LayoutGroup>
    </header>
    <div role="listbox" aria-label={block ? '搜索内容块' : '搜索页面'} className="kn-options">
      {props.items.map((item, i) => <button key={item.blockId ?? item.docId ?? 'new'} role="option"
        className="kn-option" type="button" aria-selected={index === i} tabIndex={-1}
        ref={index === i ? selected : undefined} onMouseMove={() => select(i)} onClick={() => choose(i)}>
        <span className="kn-tile">{item.create ? <Plus size={16} /> : item.blockId ? <TextQuote size={15} />
          : <PageIcon icon={item.icon ?? null} size={15} />}</span>
        <span className="kn-option-text"><span className="kn-ellipsis">
          {item.create ? '新建页面「' + item.title + '」' : item.excerpt || displayTitle(item.title)}
        </span>{item.blockId && <small className="kn-ellipsis">{displayTitle(item.title)}</small>}</span>
        {index === i && <kbd>↵</kbd>}
      </button>)}
      {(!props.items.length || message) && <p role="status" className="kn-message">{message ||
        (props.loading ? '正在查找…' : block ? '没有匹配的内容块' : '输入标题以新建页面')}</p>}
    </div>
    <footer><kbd>↑↓</kbd>选择<kbd>Tab</kbd>切换方式<span className="kn-spacer" />Esc 关闭</footer>
  </motion.div>
}

function reconcileCreation({ editor, text }: Props, provisionalId: string, page?: Page) {
  if (editor.isDestroyed) return
  const { tr, schema } = editor.state
  const locations: number[] = []
  tr.doc.descendants((node, pos) => {
    if (node.attrs.targetDocId === provisionalId) locations.push(pos)
  })
  for (const pos of locations.reverse()) {
    const node = tr.doc.nodeAt(pos)!
    if (page) {
      tr.setNodeMarkup(pos, undefined, { ...node.attrs, targetDocId: page.id, targetTitle: page.title })
    } else {
      const original = schema.text(text, node.marks)
      const replacement = node.isBlock ? schema.nodes.paragraph!.create(null, original) : original
      tr.replaceWith(pos, pos + node.nodeSize, replacement)
    }
  }
  if (tr.docChanged) editor.view.dispatch(tr.setMeta('addToHistory', false))
}

function renderMenu(block: boolean, options: KnowledgeOptions, close: () => void) {
  let root: Root | undefined
  let unmount: (() => void) | undefined
  let current: Props | undefined
  let index = 0
  let embed = false
  let queued: { text: string; embed: boolean } | undefined
  let message: string | undefined

  function paint() {
    if (!current) return
    root?.render(<Menu props={current} index={index} block={block} embed={embed} message={message}
      select={i => { if (i !== index) { index = i; paint() } }}
      toggle={value => { embed = value; paint() }} choose={i => void choose(i)} />)
  }

  async function choose(i: number, asEmbed = embed) {
    const props = current
    const item = props?.items[i]
    if (!item || !props || props.editor.view.composing) return
    if (!item.create) {
      props.command({ item, embed: asEmbed })
      return
    }
    // Allocate the same stable identity as the main process, so typing can
    // continue while creation is in flight. Never roll back the whole document.
    const provisionalId = uuidv7()
    props.command({ item: { docId: provisionalId, title: item.title }, embed: asEmbed })
    let page: Page
    try {
      page = options.onCreateDocument ? await options.onCreateDocument(item.title, provisionalId)
        : await getClient(options.client).documents.create({ title: item.title, id: provisionalId })
    } catch {
      reconcileCreation(props, provisionalId)
      message = '新建页面失败，请重试'
      options.onError?.(message)
      paint()
      return
    }
    if (page.id !== provisionalId || page.title !== item.title) reconcileCreation(props, provisionalId, page)
    notifyKnowledgeChanged()
  }
  return {
    onStart(props: Props) {
      const host = document.createElement('div')
      host.className = 'kn-floating'
      root = createRoot(host)
      // Keep the picker in the row drawer's focus and pointer scope.
      props.editor.view.dom.closest('[role="dialog"]')?.appendChild(host)
      const dispose = props.mount(host)
      unmount = () => { dispose(); host.remove() }
      index = 0
      embed = props.text.startsWith('!')
      current = props
      message = undefined
      paint()
    },
    onUpdate(props: Props) {
      if (current?.query !== props.query) {
        index = 0
        message = undefined
      }
      current = props
      if (queued && !props.loading) {
        const request = queued
        queued = undefined
        if (props.text === request.text) void choose(index, request.embed)
      }
      paint()
    },
    onKeyDown({ event }: { event: KeyboardEvent }) {
      if (!current || event.isComposing || event.keyCode === 229 || current.editor.view.composing) return false
      const count = current.items.length
      if (event.key === 'Tab') embed = !embed
      else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        if (count) index = (index + (event.key === 'ArrowDown' ? 1 : count - 1)) % count
      } else if (event.key === 'Enter') {
        const asEmbed = event.metaKey || event.ctrlKey || embed
        if (current.loading) queued = { text: current.text, embed: asEmbed }
        else void choose(index, asEmbed)
      } else return false
      paint()
      return true
    },
    onExit() {
      close()
      const oldRoot = root
      current = undefined
      queued = undefined
      root = undefined
      unmount?.()
      unmount = undefined
      queueMicrotask(() => oldRoot?.unmount())
    }
  }
}

export function suggestion(editor: Editor, options: KnowledgeOptions, block: boolean): Plugin {
  const char = block ? '((' : '[['
  let pages: Promise<Page[]> | undefined
  return Suggestion<Candidate, Choice>({
    editor, char, pluginKey: new PluginKey(block ? 'kn-block' : 'kn-page'), allowedPrefixes: null,
    allowSpaces: true, decorationClass: 'kn-searching', debounce: block ? 70 : 25,
    offset: { mainAxis: 7 }, floatingUi: { strategy: 'fixed', middleware: [
      shift({ padding: 12 }), size({ padding: 12, apply({ availableHeight, elements }) {
        elements.floating.style.setProperty('--kn-available', Math.max(124, availableHeight) + 'px')
      } })
    ] },
    findSuggestionMatch({ $position }) {
      const before = $position.nodeBefore
      if (!before?.isText || $position.parent.type.spec.code || editor.view.composing ||
        before.marks.some(mark => mark.type.name === 'code' || mark.type.name === 'link')) return null
      const input = before.text ?? ''
      const index = input.lastIndexOf(char)
      if (index < 0) return null
      const start = input[index - 1] === '!' ? index - 1 : index
      const query = input.slice(index + 2)
      if (input[start - 1] === '\\' || query.length > 512 || /[\[\]\r\n]|\(\(|\)\)/.test(query) ||
        (block && query.includes(')'))) return null
      const text = input.slice(start)
      return { query, text, range: { from: $position.pos - text.length, to: $position.pos } }
    },
    async items({ query }) {
      const client = getClient(options.client)
      if (!block) {
        // One document list per open picker. Further keystrokes filter the same snapshot.
        pages ??= client.documents.listTree().catch(error => { pages = undefined; throw error })
        return matchPages(await pages, query)
      }
      const hits = await client.knowledge.searchBlocks(query, 12)
      return hits.map(hit => ({ docId: hit.docId, blockId: hit.blockId, title: hit.docTitle,
        excerpt: previewText(hit.plainText, 90) }))
    },
    command({ editor, range, props: { item, embed } }) {
      const alias = editor.state.doc.textBetween(range.from, range.to).split('|')[1]?.trim()
      const attrs = { targetDocId: item.docId, targetBlockId: item.blockId, targetTitle: item.title,
        alias: alias || undefined, excerpt: item.excerpt, blockId: embed ? uuidv7() : undefined }
      editor.chain().focus().insertContentAt(range, {
        type: embed ? 'transclusionCard' : block ? 'blockRef' : 'wikiLink', attrs
      }).run()
    },
    render: () => renderMenu(block, options, () => { pages = undefined })
  })
}
