import { useEffect, useRef, useState } from 'react'
import * as Menu from '@radix-ui/react-dropdown-menu'
import { AnimatePresence, motion, useReducedMotion } from 'motion/react'
import {
  Ban, ChevronLeft, ChevronRight, Ellipsis, KeyRound, MonitorSmartphone,
  Search, ShieldCheck, SlidersHorizontal, UserRoundSearch, X
} from 'lucide-react'
import type { AdminUserRow, UserStatus } from '../../../../src/shared/contracts/sync'
import type { AdminClient, AdminIdentity } from '../api/adminClient'
import {
  Avatar, Badge, Button, IconButton, LoadNotice, Meter, PageTitle, RefreshButton, Segments, SPRING_SNAPPY
} from '../components/ui'
import { useResource } from '../components/useRequest'
import { UserActions, type UserAction } from '../components/UserActions'
import { formatBytes, formatDate, formatMoney, formatRelativeTime, formatTokens } from '../utils/format'

const filters = [
  { value: 'all', label: '全部' }, { value: 'active', label: '正常' }, { value: 'banned', label: '已封禁' }
] as const
const pageSize = 20
type Query = { q: string; status: 'all' | UserStatus; page: number }

function UserMenu({ row, isSelf, choose: open }: {
  row: AdminUserRow
  isSelf: boolean
  choose: (action: UserAction) => void
}) {
  const reduce = useReducedMotion()
  const trigger = useRef<HTMLButtonElement>(null)
  function choose(action: UserAction) {
    // The menu item unmounts before the dialog closes. Use the persistent row trigger for focus return.
    trigger.current?.focus({ preventScroll: true })
    open(action)
  }
  const banned = row.status === 'banned'
  return <Menu.Root modal={false}>
    <Menu.Trigger asChild>
      <IconButton ref={trigger} label={`管理 ${row.email}`} className="row-menu"><Ellipsis size={17} /></IconButton>
    </Menu.Trigger>
    <Menu.Portal>
      <Menu.Content asChild align="end" sideOffset={4} collisionPadding={12} aria-label="用户操作">
        <motion.div className="menu" initial={{ opacity: 0, scale: reduce ? 1 : 0.97, y: reduce ? 0 : 4 }}
          animate={{ opacity: 1, scale: 1, y: 0 }} transition={SPRING_SNAPPY}>
          <Menu.Item onSelect={() => choose('quota')}><SlidersHorizontal size={15} />调整余额与配额</Menu.Item>
          <Menu.Item onSelect={() => choose('devices')}><MonitorSmartphone size={15} />设备清单</Menu.Item>
          <Menu.Item onSelect={() => choose('password')}><KeyRound size={15} />重置密码</Menu.Item>
          <Menu.Separator className="menu-rule" />
          <Menu.Item disabled={isSelf} className={banned ? '' : 'danger-text'} onSelect={() => choose('status')}>
            {banned ? <ShieldCheck size={15} /> : <Ban size={15} />}
            {banned ? '解封用户' : isSelf ? '无法封禁自己' : '封禁用户'}
          </Menu.Item>
        </motion.div>
      </Menu.Content>
    </Menu.Portal>
  </Menu.Root>
}

export function TokenQuota({ row }: { row: AdminUserRow }) {
  const currency = row.aiBillingCurrency ?? 'CNY'
  const balance = row.aiCreditBalance ?? 0
  const spentTotal = row.aiCreditSpentTotal ?? 0
  const totalBudget = balance + spentTotal
  const cached = row.aiCachedInputTokensToday ?? 0
  const detail = `今日输入 ${(row.aiInputTokensToday ?? 0).toLocaleString('zh-CN')}${cached ? `（缓存命中 ${cached.toLocaleString('zh-CN')}）` : ''} · 输出 ${(row.aiOutputTokensToday ?? 0).toLocaleString('zh-CN')}`
  return <div className="token-quota">
    {row.aiUnlimited ? <div className="token-meta" title={detail}>
      <Badge tone="accent">无上限</Badge>
      <span>累计已用 {formatMoney(spentTotal, currency)}</span>
    </div> : <>
      <span title={`${detail} · 剩余 ${formatMoney(balance, currency)} / 累计已用 ${formatMoney(spentTotal, currency)}`}>
        <b className={balance <= 0 ? 'danger-text' : undefined}>余 {formatMoney(balance, currency)}</b>
        <span className="muted"> · 已用 {formatMoney(spentTotal, currency)}</span>
      </span>
      <Meter label={`${row.email} AI 余额消耗比例`} used={spentTotal} total={totalBudget > 0 ? totalBudget : 1} />
    </>}
    <div className="token-meta">
      <span className="hint">近 7 日 {formatMoney(row.aiEstimatedCostCny7d ?? 0, currency)} · 今日 {formatTokens((row.aiInputTokensToday ?? 0) + (row.aiOutputTokensToday ?? 0))}</span>
    </div>
  </div>
}

function UserRow({ row, isSelf, choose }: {
  row: AdminUserRow
  isSelf: boolean
  choose: (action: UserAction) => void
}) {
  const banned = row.status === 'banned'
  return <tr>
    <td>
      <div className="user-info">
        <Avatar name={row.displayName || row.email} />
        <div className="min-w-0">
          <div className="flex gap-2 items-center">
            <b className="truncate" title={row.displayName}>{row.displayName || '未设置昵称'}</b>
            <Badge tone={row.role === 'admin' ? 'accent' : 'neutral'}>{row.role === 'admin' ? '管理员' : '用户'}</Badge>
          </div>
          <span className="block truncate hint" title={row.email}>{row.email}</span>
        </div>
      </div>
    </td>
    <td><Badge dot tone={banned ? 'danger' : 'success'}>{banned ? '已封禁' : '正常'}</Badge></td>
    <td data-label="设备 / 实体">
      <Button className="plain cell-link" aria-label={`查看 ${row.email} 的设备`} onClick={() => choose('devices')}>
        {row.deviceCount.toLocaleString()} <span>/</span> {row.entityCount.toLocaleString()}
      </Button>
    </td>
    <td>
      <div className="quota-cell">
        <span>{formatBytes(row.storageUsedBytes)} <span className="muted">/ {formatBytes(row.storageQuotaBytes)}</span></span>
        <Meter label={`${row.email} 存储用量`} used={row.storageUsedBytes} total={row.storageQuotaBytes} />
      </div>
    </td>
    <td data-label="AI 余额"><TokenQuota row={row} /></td>
    <td className="muted" data-label="最近活跃" title={formatDate(row.lastActiveAt)}>{formatRelativeTime(row.lastActiveAt)}</td>
    <td><UserMenu row={row} isSelf={isSelf} choose={choose} /></td>
  </tr>
}

export function UsersPage({ client, identity }: { client: AdminClient; identity: AdminIdentity }) {
  const [search, setSearch] = useState('')
  const [query, setQuery] = useState<Query>({ q: '', status: 'all', page: 1 })
  const [selection, setSelection] = useState<{ action: UserAction; row: AdminUserRow } | null>(null)
  useEffect(() => {
    const q = search.trim()
    if (q === query.q) return
    const timer = window.setTimeout(() => setQuery(previous => ({ ...previous, q, page: 1 })), 300)
    return () => window.clearTimeout(timer)
  }, [search, query.q])

  const state = useResource(async () => ({
    ...await client.getUsers({
      pageSize, page: query.page, q: query.q, status: query.status === 'all' ? undefined : query.status
    }), query
  }), [client, query])
  const data = state.data?.query === query ? state.data : null
  const pages = Math.max(1, Math.ceil((data?.total ?? 0) / pageSize))
  useEffect(() => {
    if (data && query.page > pages) setQuery({ ...query, page: pages })
  }, [data, pages, query])

  function afterUpdate(id: string, patch: Partial<AdminUserRow>) {
    state.setData(previous => previous && ({
      ...previous, items: previous.items.map(row => row.id === id ? { ...row, ...patch } : row)
    }))
    state.reload()
  }

  return <>
    <PageTitle title="用户与配额"><RefreshButton {...state} /></PageTitle>
    <div className="user-toolbar">
      <div className="input-shell search">
        <Search size={16} />
        <input id="user-search" value={search} placeholder="搜索邮箱或昵称" aria-label="搜索邮箱或昵称"
          onChange={event => setSearch(event.target.value)} />
        {search && <IconButton label="清空搜索" onClick={() => setSearch('')}><X size={14} /></IconButton>}
      </div>
      <Segments label="账号状态" options={filters} value={query.status}
        onChange={status => setQuery({ q: search.trim(), page: 1, status })} />
    </div>
    <section className="card table-card" aria-label="用户列表" aria-busy={state.loading}>
      <div className="scroll-table">
        <table className="users-table">
          <thead><tr>
            <th>用户</th><th>状态</th><th>设备 / 实体</th><th>存储用量</th>
            <th>AI 余额</th><th>最近活跃</th><th><span className="sr-only">操作</span></th>
          </tr></thead>
          <tbody>
            {data?.items.map(row => <UserRow key={row.id} row={row} isSelf={identity.user.id === row.id}
              choose={action => setSelection({ row, action })} />)}
          </tbody>
        </table>
      </div>
      {(state.error || !data) && <div className="table-message"><LoadNotice state={{ ...state, data }} /></div>}
      {data && !data.items.length && !state.error && <div className="empty">
        <UserRoundSearch size={26} /><h3>{query.q || query.status !== 'all' ? '没有匹配的用户' : '暂无注册用户'}</h3>
        {(query.q || query.status !== 'all') && <Button className="small secondary" onClick={() => {
          setSearch('')
          setQuery({ q: '', status: 'all', page: 1 })
        }}>清除筛选</Button>}
      </div>}
      <div className="pagination">
        <span aria-live="polite">{data ? `共 ${data.total.toLocaleString()} 位用户` : state.error ? '查询失败' : '正在查询…'}</span>
        <div className="flex items-center gap-3">
          <IconButton label="上一页" disabled={state.loading || query.page <= 1}
            onClick={() => setQuery({ ...query, page: query.page - 1 })}><ChevronLeft size={15} /></IconButton>
          <span>{query.page} / {data ? pages : '—'}</span>
          <IconButton label="下一页" disabled={state.loading || query.page >= pages}
            onClick={() => setQuery({ ...query, page: query.page + 1 })}><ChevronRight size={15} /></IconButton>
        </div>
      </div>
    </section>
    <AnimatePresence>
      {selection && <UserActions {...selection} client={client} identity={identity}
        close={() => setSelection(null)} updated={patch => afterUpdate(selection.row.id, patch)} />}
    </AnimatePresence>
  </>
}
