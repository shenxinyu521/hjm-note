import { useMemo } from 'react'
import { Command, Plus } from 'lucide-react'
import { motion, useReducedMotion } from 'motion/react'
import { displayTitle, outline } from '../../shared/text'
import type { DocumentDetail, DocumentSummary } from '../../shared/types'
import { SPRING_SNAPPY } from '../motion'
import { usePage, useWorkspace } from '../stores/workspaceStore'
import { formatBytes, formatDate, IconButton, inspectorPanels as panels, Kbd, PageIcon } from './common'

function PageList({ pages }: { pages: Pick<DocumentSummary, 'id' | 'icon' | 'title'>[] }) {
  const open = useWorkspace(state => state.open)
  return pages.map(item => <button key={item.id} className="linked-page" onClick={() => void open(item.id)}>
    <PageIcon icon={item.icon} size={15} /><span className="truncate">{displayTitle(item.title)}</span>
  </button>)
}

function OutlinePanel({ page }: { page: DocumentDetail }) {
  const { docs, activeHeading, run } = useWorkspace()
  const headings = useMemo(() => outline(page.plainText), [page.plainText])
  const minLevel = Math.min(...headings.map(heading => heading.level))
  const children = docs.filter(doc => doc.parentId === page.id && doc.deletedAt === null)
  const jump = (index: number) => useWorkspace.setState({ jump: { index }, activeHeading: index })
  return <>
    <div className="page-outline">
      <button className="outline-title" title={displayTitle(page.title)} onClick={() => jump(-1)}>
        {displayTitle(page.title)}
      </button>
      {headings.length ? <div className="outline-list">
        {headings.map(({ index, level, text }) => <button key={index} aria-current={
          index === (activeHeading ?? headings[0]?.index) ? 'location' : undefined}
          style={{ paddingLeft: 16 + (level - minLevel) * 12 }} onClick={() => jump(index)}>
          <span className="truncate">{text}</span>
        </button>)}
      </div> : <p className="empty-hint mt-2">在行首输入 # 和空格添加标题，即可在此导航。</p>}
    </div>
    <section className="inspector-section">
      <div className="mb-2 flex items-center justify-between">
        <h3 className="label">子页面<span className="count">{children.length}</span></h3>
        <IconButton label="新建子页面" hotkey="child" onClick={() => run('child')}><Plus size={15} /></IconButton>
      </div>
      <PageList pages={children} />
      {!children.length && <button className="empty-hint" onClick={() => run('child')}>在此文档下创建子页面</button>}
    </section>
  </>
}

function InfoPanel({ page }: { page: DocumentDetail }) {
  const status = useWorkspace(state => state.status)
  if (!status) return null
  const { stats, activeVault } = status
  return <>
    <h3 className="label mb-4">页面信息</h3>
    <dl className="facts">
      <dt>字数</dt><dd>{page.wordCount.toLocaleString()}</dd>
      <dt>字符数</dt><dd>{Array.from(page.plainText).length.toLocaleString()}</dd>
      <dt>创建时间</dt><dd>{formatDate(page.createdAt)}</dd>
      <dt>修改时间</dt><dd>{formatDate(page.updatedAt)}</dd>
      <dt>修订版本</dt><dd>{page.revision}</dd>
    </dl>
    <div className="mt-4 text-xs text-secondary">文档 ID · UUIDv7</div>
    <code className="mt-1 block select-text font-mono text-xs leading-5">{page.id}</code>
    <section className="inspector-section">
      <h3 className="label mb-4">{activeVault.name}</h3>
      <dl className="facts">
        <dt>文档</dt><dd>{stats.documentCount}</dd>
        <dt>内容块</dt><dd>{stats.blockCount}</dd>
        <dt>标签</dt><dd>{stats.tagCount}</dd>
        <dt>数据库大小</dt><dd>{formatBytes(stats.dbSizeBytes)}</dd>
      </dl>
    </section>
  </>
}

export function RightInspector() {
  const panel = useWorkspace(state => state.panel)
  const { run } = useWorkspace.getState()
  const page = usePage()
  const reduced = useReducedMotion()
  return <aside className="inspector" aria-label="检查器">
    <div className="inspector-tabs" role="tablist" aria-label="文档检查器">
      {panels.map(({ id, name, Icon }, index) => <button key={id} role="tab" aria-selected={panel === id}
        aria-controls="panel" tabIndex={panel === id ? 0 : -1} id={'panel-' + id}
        onClick={() => useWorkspace.setState({ panel: id })}
        onKeyDown={event => {
          if (!['ArrowLeft', 'ArrowRight'].includes(event.key)) return
          const next = panels[(index + (event.key === 'ArrowLeft' ? -1 : 1) + panels.length) % panels.length]!
          useWorkspace.setState({ panel: next.id })
          document.getElementById('panel-' + next.id)?.focus()
        }}>
        <Icon size={15} />{name}
        {panel === id && <motion.span layoutId="panel-indicator" className="panel-indicator"
          transition={reduced ? { duration: 0 } : SPRING_SNAPPY} />}
      </button>)}
    </div>
    <div role="tabpanel" id="panel" aria-labelledby={'panel-' + panel} className="inspector-body" key={page?.id + panel}>
      {!page ? <p className="empty-hint">打开文档即可查看{panels.find(item => item.id === panel)?.name}。</p>
        : panel === 'outline' ? <OutlinePanel page={page} />
          : panel === 'info' ? <InfoPanel page={page} />
            : <>
              <h3 className="label mb-3">反向链接<span className="count">{page.backlinks.length}</span></h3>
              <PageList pages={page.backlinks} />
              {!page.backlinks.length && <p className="empty-hint">暂时没有页面引用这篇文档。</p>}
              <p className="empty-hint mt-4">当前显示示例链接。自动识别双链和块引用将在 M2 加入。</p>
            </>}
    </div>
    <button className="inspector-command" onClick={() => run('palette')}><Command size={14} />命令面板
      <span className="grow" /><Kbd id="palette" />
    </button>
  </aside>
}
