import { useCallback } from 'react'
import { ArrowUpRight, ChevronRight, CornerDownRight, Link2, Unlink2 } from 'lucide-react'
import { motion } from 'motion/react'
import { getClient, shortText, useKnowledgeQuery, type KnowledgeNavigation, type Target } from './client'
import { loadExcerpt, type ExcerptLine } from './transclusion'
import { Action, PageLabel, Retry, usePop } from './ui'

export interface TransclusionCardProps extends KnowledgeNavigation, Target {
  sourceDocId?: string
  sourceBlockId?: string
}

const kindLabel: Record<string, string> = {
  heading: '标题', paragraph: '段落', blockquote: '引文', codeBlock: '代码',
  bulletList: '列表', orderedList: '列表', taskList: '任务', table: '表格', callout: '提示'
}

function RenderLine({ line }: { line: ExcerptLine }) {
  if (line.embedded) return <><CornerDownRight size={13} />{shortText(line.text, 320)}</>
  if (!line.parts || line.text.length > 640) return shortText(line.text, 320)
  return line.parts.map(({ text, marks }, i) => marks.length
    ? <span key={i} data-marks={marks.join(' ')}>{text}</span> : text)
}

export function TransclusionCard({
  docId, blockId, title, sourceDocId, sourceBlockId, client, onOpenDocument
}: TransclusionCardProps) {
  const load = useCallback(() => loadExcerpt(getClient(client), { docId, blockId, title },
    { docId: sourceDocId, blockId: sourceBlockId }), [client, docId, blockId, title, sourceBlockId, sourceDocId])
  const { data, error, refresh } = useKnowledgeQuery(load, client, true)
  const payload = data?.payload
  const pop = usePop()
  const problem = error || (data?.state === 'cycle' ? '检测到循环引用'
    : data?.state === 'limit' ? '嵌入层级过深' : data?.state === 'missing' ? '找不到嵌入来源' : undefined)

  return <article contentEditable={false} className="kn-card" aria-label="实时嵌入" aria-busy={!data && !error}>
    <header>
      <PageLabel icon={payload?.docIcon ?? null} title={payload?.docTitle ?? title ?? '实时嵌入'} />
      <ChevronRight size={11} />
      <span>{blockId ? kindLabel[payload?.blockType ?? ''] ?? '内容块' : '页面摘录'}</span>
      <span className="kn-spacer" />
      {payload && <>
        <span className="kn-count" aria-label={payload.backlinkCount + ' 条反向链接'}>
          <Link2 size={12} />{payload.backlinkCount}
        </span>
        <Action className="kn-jump" label={blockId ? '跳转到来源块' : '打开来源页面'}
          onClick={() => onOpenDocument(payload.docId, payload.blockId)}><ArrowUpRight size={15} /></Action>
      </>}
    </header>
    {problem ? <div className="kn-message" role="status"><Unlink2 size={14} />{problem}
      {error && <Retry retry={refresh} />}</div> : !data ? <p className="kn-message">正在读取摘录…</p> :
      <motion.div className="kn-excerpt" {...pop}>
        {data.lines.map((line, index) => <div key={index} data-block={line.type}>
          <RenderLine line={line} />
        </div>)}
        {!data.lines.length && <p className="kn-message">来源暂无文字</p>}
      </motion.div>}
  </article>
}
