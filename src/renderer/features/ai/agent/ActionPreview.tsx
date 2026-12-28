import { useMemo, useState } from 'react'
import { ArrowRight, ExternalLink } from 'lucide-react'
import type { AgentProposalAction } from '../../../../shared/contracts/agent'
import { computeLineDiff } from '../../../../shared/contracts/portability'
import { Button, Disclosure } from './ui'

type Action<K extends AgentProposalAction['kind']> = Extract<AgentProposalAction, { kind: K }>

export function actionTitle(action: AgentProposalAction) {
  switch (action.kind) {
    case 'create_document': return '新建文档 · ' + action.title
    case 'edit_document': return '编辑文档 · ' + action.docTitle
    case 'organize_doc': return '整理文档 · ' + action.docTitle
    case 'cleanup_inbox': return '整理收集箱 · ' + action.sourceDocTitle
    case 'manage_tasks': return '管理待办 · ' + action.operations.length + ' 项'
    case 'database_action': return ({
      create_database: '新建多维表', upsert_rows: '更新记录', embed_in_doc: '嵌入多维表'
    })[action.operation] + ' · ' + action.databaseTitle
    case 'canvas_nodes': return (action.canvasId ? '更新白板 · ' : '新建白板 · ') + action.canvasTitle
    case 'mcp_tool_call': return '外部 MCP · ' + action.serverName
  }
}

function LineDiff({ action }: { action: Action<'edit_document'> }) {
  const { beforeMarkdown, afterMarkdown, summary } = action
  const [limit, setLimit] = useState(200)
  const { lines, addedCount, removedCount } = useMemo(
    () => computeLineDiff(beforeMarkdown, afterMarkdown), [beforeMarkdown, afterMarkdown])
  return <>
    <p>{({ replace_block: '替换内容块', append_section: '追加章节', replace_full: '替换全文' })[action.editMode]}
      {action.sectionHeading && ' · ' + action.sectionHeading}</p>
    <p>{summary}</p>
    <Disclosure label={<>查看行级差异 <span className="ag-added">+{addedCount}</span>
      <span className="ag-removed">−{removedCount}</span></>}>
      <div className="ag-diff" aria-label="修改前后行级差异" tabIndex={0}>
        {lines.slice(0, limit).map(({ kind, text, oldLine, newLine }, i) =>
          <div key={i} data-kind={kind} className="ag-diff-line">
            <span>{oldLine}</span><span>{newLine}</span>
            <b>{kind === 'add' ? '+' : kind === 'remove' ? '−' : ' '}</b>
            <code>{text || '\u00a0'}</code>
          </div>)}
        {lines.length > limit && <Button onClick={() => setLimit(limit + 200)}>继续查看剩余 {lines.length - limit} 行</Button>}
      </div>
    </Disclosure>
  </>
}

function Tags({ values, prefix = '' }: { values?: string[]; prefix?: string }) {
  if (!values?.length) return null
  return <div className="ag-row ag-wrap">{values.map((tag, index) =>
    <span key={index} className="ag-tag">{prefix}#{tag}</span>)}</div>
}

function DatabasePreview({ action }: { action: Action<'database_action'> }) {
  const rows = action.rows ?? []
  const columns = [...new Set(rows.flatMap(row => Object.keys(row.values)))]
  return <>
    {action.embedDocTitle && <p>嵌入《{action.embedDocTitle}》</p>}
    <div className="ag-row ag-wrap">
      {action.properties?.map((column, index) => <span className="ag-tag" key={index}>
        {column.name} · {({ text: '文本', number: '数字', select: '单选', multi_select: '多选',
          date: '日期', checkbox: '复选', url: '链接' })[column.type]}
      </span>)}
    </div>
    {rows.length > 0 && <div className="ag-table" tabIndex={0}>
      <table>
        <thead><tr><th>记录（{rows.length}）</th>{columns.map(key => <th key={key}>{key}</th>)}</tr></thead>
        <tbody>{rows.map((row, i) => <tr key={i}>
          <td>{row.title}</td>
          {columns.map(key => {
            const value = row.values[key]
            return <td key={key}>{typeof value === 'string' ? value : JSON.stringify(value) ?? '—'}</td>
          })}
        </tr>)}</tbody>
      </table>
    </div>}
  </>
}

export function ActionPreview({ action }: { action: AgentProposalAction }) {
  switch (action.kind) {
    case 'edit_document': return <LineDiff action={action} />
    case 'create_document': return <>
      <p>保存到 {action.parentTitle || action.parentId || '知识库根目录'}</p>
      <Tags values={action.tags} />
      <Disclosure label="预览正文"><pre className="ag-preview">{action.markdown}</pre></Disclosure>
    </>
    case 'organize_doc': return <>
      {action.moveToParentId !== undefined && <p>移至 {action.moveToParentTitle || action.moveToParentId || '知识库根目录'}</p>}
      <Tags values={action.addTags} prefix="＋ " /><Tags values={action.removeTags} prefix="− " />
      {action.addLinks?.map((link, i) => <p key={i}>＋ [[{link.targetTitle}]] {link.reason}</p>)}
    </>
    case 'cleanup_inbox': return <>
      {action.groups.map((group, i) => <div key={i}>
        <Disclosure label={<>{group.targetTitle} · {group.items.length} 条{!group.targetDocId && ' · 新建'}
          {!!group.extractedTasks?.length && ' · ' + group.extractedTasks.length + ' 项待办'}</>}>
          <ul>{group.items.map((item, j) => <li key={j}>{item}</li>)}
            {group.extractedTasks?.map((item, j) => <li key={'task' + j}>待办 · {item}</li>)}</ul>
        </Disclosure>
      </div>)}
      {action.markSourceProcessed && <p>将来源标为已处理</p>}
    </>
    case 'manage_tasks': return <ul>
      {action.operations.map((op, index) => <li key={index}>
        <span className="ag-tag">{op.op === 'add' ? '新增' : op.op === 'defer_to_today' ? '顺延至今天'
          : op.checked === false ? '取消勾选' : '勾选'}</span> {op.text}{op.docTitle && ' · ' + op.docTitle}
      </li>)}
    </ul>
    case 'database_action': return <DatabasePreview action={action} />
    case 'canvas_nodes': return <>
      <p>{action.frames?.length ?? 0} 个分组 · {action.nodes.length} 张卡片 · {action.edges?.length ?? 0} 条连线</p>
      <Disclosure label="查看白板内容">
        {action.frames?.map(frame => <span className="ag-tag" key={frame.key}>{frame.title}</span>)}
        {action.nodes.map(node => <p key={node.key}>{node.title && <strong>{node.title} </strong>}{node.text}</p>)}
        {action.edges?.map((edge, i) => <p key={i}>{edge.fromKey} <ArrowRight size={12} /> {edge.toKey} {edge.label}</p>)}
      </Disclosure>
    </>
    case 'mcp_tool_call': return <div className="ag-external">
      <strong className="ag-row"><ExternalLink size={13} />{action.toolName}</strong>
      <p>{action.description}</p>
      <p>以下参数将发送至外部服务，外部操作可能无法撤回。</p>
      <pre className="ag-preview" tabIndex={0}>{JSON.stringify(action.args, null, 2)}</pre>
    </div>
  }
}
