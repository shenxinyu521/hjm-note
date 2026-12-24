import { useEffect, useState } from 'react'
import { Command } from 'cmdk'
import { Search } from 'lucide-react'
import type { SearchHit, SearchSegment } from '../../shared/types'
import { displayTitle } from '../../shared/text'
import { useWorkspace } from '../stores/workspaceStore'
import { PageIcon } from './common'
import { EscapeKey, ModalFrame, ModalKeys } from './Modal'

function Highlight({ parts }: { parts: SearchSegment[] }) {
  return parts.map(({ text, match }, i) => match ? <mark key={i}>{text}</mark> : text)
}

export function SearchModal() {
  const { docs, open, flush } = useWorkspace()
  const [query, setQuery] = useState('')
  const [hits, setHits] = useState<SearchHit[]>([])
  const [error, setError] = useState(false)
  const [pending, setPending] = useState(false)
  const term = query.trim()
  useEffect(() => {
    setError(false)
    setHits([])
    setPending(!!term)
    if (!term) return
    let stale = false
    const timer = setTimeout(async () => {
      try {
        await flush()
        const results = await window.hjmnote.search.query(term)
        if (!stale) setHits(results)
      } catch {
        if (!stale) setError(true)
      } finally {
        if (!stale) setPending(false)
      }
    }, 60)
    return () => { stale = true; clearTimeout(timer) }
  }, [term, flush])

  const recent = docs.filter(doc => doc.deletedAt === null).sort((a, b) => b.updatedAt - a.updatedAt).slice(0, 5)
  return <ModalFrame title="全局搜索" className="search-modal">
    <Command label="搜索文档与内容" shouldFilter={false} loop>
      <div className="command-input">
        <Search size={19} />
        <Command.Input autoFocus placeholder="搜索文档与内容…" value={query} maxLength={512} onValueChange={setQuery} />
        <EscapeKey />
      </div>
      <Command.List aria-busy={pending}>
        {!term ? <Command.Group heading="最近更新">{recent.map(page =>
          <Command.Item key={page.id} value={page.id} onSelect={() => void open(page.id, true)}>
            <PageIcon icon={page.icon} /><span className="truncate">{displayTitle(page.title)}</span>
          </Command.Item>)}</Command.Group> :
          hits.map(hit => <Command.Item key={hit.id} className="search-result" value={hit.id}
            onSelect={() => void open(hit.id, true)}>
            <PageIcon icon={hit.icon} size={17} />
            <div className="min-w-0">
              <h3 className="truncate">{hit.title.trim() ? <Highlight parts={hit.titleSegments} /> : displayTitle('')}</h3>
              {hit.snippet && <p><Highlight parts={hit.snippetSegments} /></p>}
            </div>
          </Command.Item>)}
        {!pending && !hits.length && term && <Command.Empty>
          {error ? '搜索失败，请稍后再试' : '没有匹配的文档，试试更短的关键词'}
        </Command.Empty>}
      </Command.List>
      <ModalKeys>{term ? pending ? '正在检索…' : hits.length + ' 篇匹配文档' : '搜索当前知识库'}</ModalKeys>
    </Command>
  </ModalFrame>
}
