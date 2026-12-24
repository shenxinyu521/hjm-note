import { useCallback, useMemo, useState } from 'react'
import { AnimatePresence, motion, useReducedMotion } from 'motion/react'
import { ArrowUpRight, AtSign, Link2, PanelsTopLeft, TextQuote } from 'lucide-react'
import type { BacklinkItem, UnlinkedMention } from '../../../shared/contracts/knowledge'
import { SPRING_SNAPPY } from '../../motion'
import { getClient, notifyKnowledgeChanged, useKnowledgeQuery } from './client'
import { LocalGraphWidget, type LocalGraphWidgetProps } from './LocalGraphWidget'
import { Action, PageLabel, Retry } from './ui'

export interface BacklinksPanelProps extends LocalGraphWidgetProps {
  docTitle?: string
  beforeLink?: () => Promise<boolean>
  onMentionLinked?: (sourceDocId: string) => void
}

function Snippet({ text, match, start }: { text: string; match: string; start?: number }) {
  const index = start ?? (match ? text.toLowerCase().indexOf(match.toLowerCase()) : -1)
  return <span className="kn-snippet">{index < 0 ? text : <>
    {text.slice(0, index)}<mark>{text.slice(index, index + match.length)}</mark>{text.slice(index + match.length)}
  </>}</span>
}

function groupByPage(items: BacklinkItem[]) {
  const groups = new Map<string, BacklinkItem[]>()
  for (const item of items) {
    const group = groups.get(item.sourceDocId)
    if (group) group.push(item)
    else groups.set(item.sourceDocId, [item])
  }
  return Array.from(groups.values())
}

const kinds = {
  wikilink: { Icon: Link2, label: '双链' },
  block_ref: { Icon: TextQuote, label: '块引用' },
  embed_doc: { Icon: PanelsTopLeft, label: '页面嵌入' },
  embed_block: { Icon: PanelsTopLeft, label: '块嵌入' }
}

function Connections({ client, docId, docTitle, beforeLink, onMentionLinked, onOpenDocument }: BacklinksPanelProps) {
  const load = useCallback(async () => {
    const bridge = getClient(client)
    const [links, title] = await Promise.all([
      bridge.knowledge.getBacklinks(docId),
      docTitle ?? bridge.documents.listTree().then(pages => pages.find(page => page.id === docId)?.title ?? '')
    ])
    return { ...links, title: title.trim() }
  }, [client, docId, docTitle])
  const { data, error, refresh } = useKnowledgeQuery(load, client)
  const [pending, setPending] = useState<UnlinkedMention[]>([])
  const [message, setMessage] = useState('')
  const reduced = useReducedMotion()
  const groups = useMemo(() => groupByPage(data?.backlinks ?? []), [data])
  const mentions = data?.unlinkedMentions.filter(item => !pending.includes(item)) ?? []

  async function convert(item: UnlinkedMention) {
    if (!data || pending.includes(item)) return
    setMessage('')
    setPending(before => [...before, item])
    try {
      // Finish pending edits in the source pane before rewriting a mention in SQLite.
      if (beforeLink && !await beforeLink()) {
        setMessage('文档尚未保存，请先保存后重试。')
        return
      }
      const { updated } = await getClient(client).knowledge.linkMention({
        sourceDocId: item.sourceDocId, targetDocId: docId, targetTitle: data.title
      })
      if (updated) onMentionLinked?.(item.sourceDocId)
      else setMessage('提及或标题已更改，已重新查找')
      notifyKnowledgeChanged()
    } catch {
      setMessage('转换失败，原文已保留。请重试。')
    } finally {
      setPending(before => before.filter(row => row !== item))
    }
  }

  if (error) return <div className="kn-message">{error}<Retry retry={refresh} /></div>
  if (!data) return <p className="kn-message" role="status">正在查找引用…</p>
  return <>
    <section className="kn-section">
      <h3><Link2 size={14} />反向链接<span className="kn-count">{data.backlinks.length}</span></h3>
      {groups.map(items => {
        const page = items[0]!
        return <div className="kn-source" key={page.sourceDocId}>
          <button type="button" className="kn-row kn-source-title" onClick={() => onOpenDocument(page.sourceDocId)}>
            <PageLabel title={page.sourceTitle} icon={page.sourceIcon} />
            <span className="kn-spacer" />
            {items.length > 1 && <span className="kn-count">{items.length}</span>}
            <ArrowUpRight size={13} className="kn-secondary" />
          </button>
          {items.map(item => {
            const { Icon, label } = kinds[item.kind]
            return <button type="button" className="kn-row kn-context" key={item.linkId}
              onClick={() => onOpenDocument(item.sourceDocId, item.sourceBlockId ?? undefined)}>
              <Icon size={12} aria-label={label} />
              <Snippet text={item.snippet} start={item.matchStart} match={data.title} />
            </button>
          })}
        </div>
      })}
      {!groups.length && <p className="kn-empty">其他页面引用这里时，摘录会显示在此处。</p>}
    </section>
    <section className="kn-section">
      <h3><AtSign size={13} />未链接提及<span className="kn-count">{mentions.length}</span></h3>
      <AnimatePresence initial={false}>
        {mentions.map(item => <motion.div className="kn-row kn-mention" key={item.sourceDocId}
          initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0, height: 0 }}
          transition={reduced ? { duration: 0 } : SPRING_SNAPPY}>
          <button type="button" onClick={() => onOpenDocument(item.sourceDocId, item.blockId ?? undefined)}>
            <PageLabel title={item.sourceTitle} icon={item.sourceIcon} />
            <Snippet text={item.snippet} start={item.matchStart} match={item.matchText} />
          </button>
          <Action label="转为双链" className="kn-convert kn-secondary" onClick={() => void convert(item)}>
            <Link2 size={12} />转为双链
          </Action>
        </motion.div>)}
      </AnimatePresence>
      {message && <p className="kn-message" role="status">{message}</p>}
      {!mentions.length && !pending.length && !message && <p className="kn-empty">
        {Array.from(data.title).length < 2 ? '标题至少需要两个字符才能查找提及。' : '没有其他页面提及这个标题。'}
      </p>}
    </section>
  </>
}

export function BacklinksPanel(props: BacklinksPanelProps) {
  return <div className="kn-connections">
    <LocalGraphWidget {...props} />
    <Connections key={props.docId} {...props} />
  </div>
}
