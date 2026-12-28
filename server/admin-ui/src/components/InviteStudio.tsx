import { useEffect, useState } from 'react'
import { AnimatePresence } from 'motion/react'
import { Copy, Plus, Ticket } from 'lucide-react'
import type { AdminInviteCode } from '../../../../src/shared/contracts/sync'
import type { AdminClient } from '../api/adminClient'
import { formatDate } from '../utils/format'
import { ConfirmDialog, Overlay } from './Overlay'
import { Badge, Button, FormError, IconButton, LoadNotice, NumberField, RefreshButton, useNotice } from './ui'
import { useAction, useResource } from './useRequest'

function status(item: AdminInviteCode, now: number) {
  if (item.revokedAt !== null) return '已作废'
  if (item.expiresAt !== null && item.expiresAt <= now) return '已过期'
  if (item.usedCount >= item.maxUses) return '已用完'
  return '可用'
}

function integerInRange(input: string, max: number) {
  return Number.isInteger(Number(input)) && Number(input) >= 1 && Number(input) <= max
}

export function InviteStudio({ client }: { client: AdminClient }) {
  const state = useResource(() => client.getInvites(), [client])
  const create = useAction()
  const revoke = useAction()
  const notify = useNotice()
  const [count, setCount] = useState('5')
  const [uses, setUses] = useState('1')
  const [days, setDays] = useState('7')
  const [batch, setBatch] = useState<string[]>([])
  const [selected, setSelected] = useState('')
  const [manual, setManual] = useState('')
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 30_000)
    return () => window.clearInterval(timer)
  }, [])
  const active = (state.data ?? []).filter(item => status(item, now) === '可用')
  const latest = active.filter(item => batch.includes(item.code))
  const busy = state.loading || create.pending || revoke.pending

  async function copy(items: AdminInviteCode[]) {
    const codes = items.filter(item => status(item, Date.now()) === '可用').map(item => item.code)
    if (!codes.length) { setNow(Date.now()); return }
    const text = codes.join('\n')
    try {
      await navigator.clipboard.writeText(text)
      notify(`已复制 ${codes.length} 个邀请码`)
    } catch {
      setManual(text)
    }
  }

  function generate() {
    if (busy) return
    if (!integerInRange(count, 50)) return create.setError('每批可生成 1 至 50 个邀请码')
    if (!integerInRange(uses, 1000)) return create.setError('每个邀请码可用 1 至 1,000 次')
    if (days && !integerInRange(days, 365)) return create.setError('有效期为 1 至 365 天，留空则永久有效')
    void create.run(async () => {
      const items = await client.createInvites({
        count: Number(count), maxUses: Number(uses), expiresInDays: days ? Number(days) : null
      })
      setBatch(items.map(item => item.code))
      state.setData(previous => [...items, ...(previous ?? [])])
      notify(`已生成 ${items.length} 个邀请码`)
    })
  }

  function invalidate() {
    void revoke.run(async () => {
      await client.revokeInvite(selected)
      const revokedAt = Date.now()
      state.setData(previous => previous?.map(item => item.code === selected ? { ...item, revokedAt } : item) ?? null)
      setSelected('')
      notify('邀请码已作废')
    })
  }

  return <section className="card studio" id="invites" tabIndex={-1}>
    <div className="card-heading">
      <h2><Ticket size={18} />邀请码工作室</h2>
      <RefreshButton loading={busy} reload={state.reload} />
    </div>
    <form className="invite-form" noValidate onSubmit={event => { event.preventDefault(); generate() }}>
      <NumberField label="生成数量" unit="个" value={count} onChange={setCount} min={1} max={50} />
      <NumberField label="每码可用次数" unit="次" value={uses} onChange={setUses} min={1} max={1000} />
      <NumberField label="有效期" unit="天" value={days} onChange={setDays} min={1} max={365} placeholder="永久" />
      <Button className="primary" type="submit" disabled={busy}>
        <Plus size={15} />{create.pending ? '生成中…' : '批量生成'}
      </Button>
    </form>
    <p className="hint">每批 1–50 个，每码最多使用 1,000 次。有效期最长 365 天，留空则永久有效。</p>
    <FormError message={create.error} />
    <LoadNotice state={state} />
    {state.data && <>
      <div className="invite-summary">
        <span className="muted grow">{active.length} 个可用 · 共 {state.data.length} 个</span>
        {latest.length > 0 && <Button className="small secondary" onClick={() => void copy(latest)}>
          <Copy size={14} />复制本批 ({latest.length})
        </Button>}
        <Button className="small secondary" disabled={!active.length} onClick={() => void copy(active)}>
          <Copy size={14} />复制全部可用
        </Button>
      </div>
      {state.data.length === 0 ? <div className="empty">还没有邀请码</div> : <div className="scroll-table invite-list">
        <table>
          <thead><tr><th>邀请码</th><th>状态</th><th>已用 / 剩余</th><th>到期时间</th><th>操作</th></tr></thead>
          <tbody>
            {state.data.map(item => {
              const label = status(item, now)
              const valid = label === '可用'
              return <tr key={item.code}>
                <td><div className="flex items-center gap-1">
                  <code>{item.code}</code>
                  {valid && <IconButton label={`复制 ${item.code}`} onClick={() => void copy([item])}><Copy size={14} /></IconButton>}
                </div></td>
                <td><Badge tone={valid ? 'success' : 'neutral'}>{label}</Badge></td>
                <td>{item.usedCount} / {Math.max(0, item.maxUses - item.usedCount)}</td>
                <td>{item.expiresAt === null ? '永久有效' : formatDate(item.expiresAt)}</td>
                <td>{valid ? <Button className="plain small danger-text" disabled={busy} onClick={() => {
                  revoke.setError('')
                  setSelected(item.code)
                }}>作废</Button> : '—'}</td>
              </tr>
            })}
          </tbody>
        </table>
      </div>}
    </>}
    <AnimatePresence>
      {selected && <ConfirmDialog key="revoke" title="作废邀请码？" description={selected}
        close={() => setSelected('')} pending={revoke.pending} error={revoke.error}
        action="确认作废" danger onAccept={invalidate}>
        作废后，此邀请码将立即停止接受新注册，已注册的账号不受影响。
      </ConfirmDialog>}
      {manual && <Overlay key="copy" title="手动复制邀请码" close={() => setManual('')}
        description="浏览器无法写入剪贴板，请选中下方内容并复制。">
        <textarea data-autofocus readOnly aria-label="邀请码" value={manual} onFocus={event => event.target.select()} />
      </Overlay>}
    </AnimatePresence>
  </section>
}
