import { ArrowUpRight, Plus } from 'lucide-react'
import { PreviewFields } from '../Cell'
import { useDatabase } from '../context'
import { Button, Glyph } from '../ui'

export function ListView() {
  const { result, peek, create } = useDatabase()
  return <div className="db-list">
    {result.rows.map(row => <button className="db-list-row" type="button" key={row.id} onClick={() => peek(row.id)}>
      <Glyph name={row.icon} />
      <span className="db-clip db-list-title">{row.title || '未命名记录'}</span>
      <PreviewFields row={row} />
      <ArrowUpRight className="db-reveal" size={14} />
    </button>)}
    <Button className="db-create" onClick={() => create()}><Plus size={15} />新建记录</Button>
  </div>
}
