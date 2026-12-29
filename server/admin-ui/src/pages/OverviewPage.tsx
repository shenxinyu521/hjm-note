import type { ReactNode } from 'react'
import {
  ArrowUpRight, Bot, CalendarDays, Database, Files, HardDrive, Layers, ListOrdered, MonitorSmartphone,
  Server, Settings2, UsersRound, type LucideIcon
} from 'lucide-react'
import { motion, useReducedMotion } from 'motion/react'
import type { AdminOverviewStats, RegistrationMode } from '../../../../src/shared/contracts/sync'
import type { AdminClient } from '../api/adminClient'
import { Badge, Button, LoadNotice, PageTitle, RefreshButton, SPRING_PANEL } from '../components/ui'
import { useResource } from '../components/useRequest'
import {
  computeDedupRatio, formatBytes, formatMoney, formatPercent, formatTokens, formatUptime, quotaLevel, quotaRatio
} from '../utils/format'

const registration: Record<RegistrationMode, string> = {
  open: '公开开放注册', invite_only: '仅限邀请码', closed: '暂停新注册'
}
const count = (value: number) => value.toLocaleString('zh-CN')
type Navigate = (page: 'users' | 'ai' | 'controls', target?: string) => void

function TokenMetric({ label, icon: Icon, input, cached, output, cost, currency, requests }: {
  label: string
  icon: LucideIcon
  input: number
  cached: number
  output: number
  cost: number
  currency: 'CNY' | 'USD'
  requests: number
}) {
  const reduce = useReducedMotion()
  const total = input + output
  const cacheRate = input > 0 ? formatPercent(cached / input) : null
  return <article className="card token-metric">
    <div className="card-heading">
      <h2><Icon size={18} />{label}</h2>
      <span className="muted">调用 {count(requests)} 次</span>
    </div>
    <dl className="token-readings">
      <div><dt>消费金额</dt><dd className="accent-text">{formatMoney(cost, currency)}</dd></div>
      <div><dt>总 Token</dt><dd title={`${count(total)} tokens`}>{formatTokens(total)} <small>tokens</small></dd></div>
    </dl>
    <div className="token-split">
      <span title={`${count(input)} tokens`}>输入 <b>{formatTokens(input)}</b>{cached > 0 && <>（缓存 {formatTokens(cached)} · {cacheRate}）</>}</span>
      <span title={`${count(output)} tokens`}>输出 <b>{formatTokens(output)}</b></span>
    </div>
    <div className="meter token-mix" data-empty={total === 0} aria-hidden>
      <motion.div initial={false} animate={{ scaleX: quotaRatio(input, total) }}
        transition={reduce ? { duration: 0 } : SPRING_PANEL} />
    </div>
  </article>
}

export function TokenOverview({ stats, navigate }: { stats: AdminOverviewStats; navigate: Navigate }) {
  const consumers = stats.aiTopConsumers7d ?? []
  const currency = stats.aiBillingCurrency ?? 'CNY'
  return <>
    <div className="two-columns">
      <TokenMetric label="今日 AI 消费" icon={Bot} requests={stats.aiRequestsToday}
        input={stats.aiInputTokensToday ?? 0} cached={stats.aiCachedInputTokensToday ?? 0}
        output={stats.aiOutputTokensToday ?? 0} cost={stats.aiEstimatedCostCnyToday ?? 0} currency={currency} />
      <TokenMetric label="近 7 日 AI 消费" icon={CalendarDays} requests={stats.aiRequests7d}
        input={stats.aiInputTokens7d ?? 0} cached={stats.aiCachedInputTokens7d ?? 0}
        output={stats.aiOutputTokens7d ?? 0} cost={stats.aiEstimatedCostCny7d ?? 0} currency={currency} />
    </div>
    <section className="card table-card consumers" id="token-ranking" tabIndex={-1}>
      <div className="card-heading">
        <h2><ListOrdered size={18} />近 7 日高消耗用户 Top 排行</h2>
        <div className="flex gap-1">
          <Button className="plain small" onClick={() => navigate('ai', 'token-billing')}><Settings2 size={14} />计费设置</Button>
          <Button className="plain small" onClick={() => navigate('users', 'user-search')}>管理余额<ArrowUpRight size={14} /></Button>
        </div>
      </div>
      {!consumers.length ? <p className="empty">近 7 日暂无 AI 消费记录</p> :
        <div className="scroll-table">
          <table className="ranking-table" aria-label="近 7 日高消耗用户排行">
            <thead><tr>
              <th>排名</th><th>用户</th><th>输入 Token</th><th>缓存命中</th><th>输出 Token</th>
              <th>消费金额</th><th>请求数</th>
            </tr></thead>
            <tbody>{consumers.map((user, index) => <tr key={user.userId}>
              <td>{String(index + 1).padStart(2, '0')}</td>
              <td>
                <b className="block truncate" title={user.displayName}>{user.displayName || '未设置昵称'}</b>
                <span className="block truncate hint" title={user.email}>{user.email}</span>
              </td>
              <td data-label="输入" title={count(user.inputTokens)}>{formatTokens(user.inputTokens)}</td>
              <td data-label="缓存命中" title={count(user.cachedInputTokens ?? 0)}>{formatTokens(user.cachedInputTokens ?? 0)}</td>
              <td data-label="输出" title={count(user.outputTokens)}>{formatTokens(user.outputTokens)}</td>
              <td data-label="消费金额" className="accent-text"><b>{formatMoney(user.estimatedCostCny, currency)}</b></td>
              <td data-label="请求数">{count(user.requestCount)}</td>
            </tr>)}</tbody>
          </table>
        </div>}
    </section>
  </>
}

function Metric({ icon: Icon, label, value, children, onClick }: {
  icon: LucideIcon
  label: string
  value: string
  children: ReactNode
  onClick?: () => void
}) {
  return <article className="card metric">
    <div className="metric-label"><Icon size={16} />{label}
      {onClick && <Button className="plain metric-link" aria-label={`管理${label}`} onClick={onClick}>
        <ArrowUpRight size={15} />
      </Button>}
    </div>
    <strong>{value}</strong>
    <div className="metric-foot">{children}</div>
  </article>
}

function DiskPanel({ stats }: { stats: AdminOverviewStats }) {
  const { diskTotalBytes: total, diskFreeBytes: free } = stats
  const used = total && free !== null && free <= total ? total - free : null
  const ratio = quotaRatio(used ?? 0, total ?? 0)
  const level = quotaLevel(used ?? 0, total ?? 0)
  const reduce = useReducedMotion()
  return <section className="card storage-card">
    <div className="card-heading">
      <h2><HardDrive size={18} />磁盘水位</h2>
      {used !== null && <Badge dot tone={level === 'normal' ? 'success' : level === 'warning' ? 'accent' : 'danger'}>
        {{ normal: '空间充足', warning: '空间偏紧', danger: '即将用尽' }[level]}
      </Badge>}
    </div>
    <div className="disk-reading">
      <div className="gauge" data-level={level}>
        <svg viewBox="0 0 140 140" fill="none" aria-hidden>
          <circle cx="70" cy="70" r="61" stroke="var(--bg-hover)" strokeWidth="10" />
          <motion.circle cx="70" cy="70" r="61" stroke="currentColor" strokeWidth="10" pathLength={100}
            transform="rotate(-90 70 70)" strokeDasharray="100 100" initial={false}
            animate={{ strokeDashoffset: 100 * (1 - ratio) }} transition={reduce ? { duration: 0 } : SPRING_PANEL} />
          <circle cx="70" cy="70" r="51" stroke="var(--border-strong)" strokeWidth="4"
            pathLength={120} strokeDasharray="0.35 1.65" />
        </svg>
        <div><strong>{used === null ? '—' : formatPercent(ratio)}</strong><small>已用空间</small></div>
      </div>
      <dl className="disk-legend">
        <div><dt>已用</dt><dd>{formatBytes(used)}</dd></div>
        <div><dt>可用</dt><dd>{formatBytes(free)}</dd></div>
        <div><dt>总容量</dt><dd>{formatBytes(total || null)}</dd></div>
      </dl>
    </div>
    {used === null && <p className="hint">服务端未提供完整的磁盘读数</p>}
  </section>
}

function DedupPanel({ stats }: { stats: AdminOverviewStats }) {
  const { totalStorageUsedBytes: logical, deduplicatedBlobBytes: physical } = stats
  const max = Math.max(logical, physical)
  const reduce = useReducedMotion()
  return <section className="card storage-card">
    <div className="card-heading">
      <h2><Layers size={18} />附件去重</h2>
      <span className="hint">{count(stats.totalAssetsCount)} 个附件</span>
    </div>
    <div className="comparison">
      <p>已节省 <strong>{formatBytes(Math.max(0, logical - physical))}</strong></p>
      {[{ label: '去重前', bytes: logical }, { label: '实际占用', bytes: physical }].map(({ label, bytes }) =>
        <div className="comparison-line" key={label}>
          <div className="flex items-center justify-between"><span>{label}</span><b>{formatBytes(bytes)}</b></div>
          <div className="meter">
            <motion.div initial={false} animate={{ scaleX: quotaRatio(bytes, max) }}
              transition={reduce ? { duration: 0 } : SPRING_PANEL} />
          </div>
        </div>)}
    </div>
  </section>
}

export function OverviewPage({ client, navigate }: { client: AdminClient; navigate: Navigate }) {
  const state = useResource(async () => ({
    stats: await client.getOverview(),
    updated: new Date().toLocaleTimeString('zh-CN', { hourCycle: 'h23' })
  }), [client])
  const policy = useResource(() => client.getConfig(), [client])
  const stats = state.data?.stats
  const config = policy.data

  return <>
    <PageTitle title="总览仪表盘">
      <div className="flex items-center gap-3">
        {state.data && <span className="hint">更新于 {state.data.updated}</span>}
        <RefreshButton loading={state.loading || policy.loading} reload={() => { state.reload(); policy.reload() }} />
      </div>
    </PageTitle>
    <LoadNotice state={state} />
    {stats && <>
      <TokenOverview stats={stats} navigate={navigate} />
      <div className="metric-grid">
        <Metric icon={UsersRound} label="注册用户" value={count(stats.totalUsers)} onClick={() => navigate('users')}>
          <span>7 日活跃 <b>{count(stats.activeUsers7d)}</b></span><span>封禁 <b>{count(stats.bannedUsers)}</b></span>
        </Metric>
        <Metric icon={MonitorSmartphone} label="同步设备" value={count(stats.totalDevices)}>
          <span>同步实体 <b>{count(stats.totalSyncedEntities)}</b></span>
        </Metric>
        <Metric icon={Files} label="存储用量" value={formatBytes(stats.totalStorageUsedBytes)}>
          <span>去重节省率 <b className="accent-text">{formatPercent(computeDedupRatio(
            stats.totalStorageUsedBytes, stats.deduplicatedBlobBytes
          ))}</b></span>
        </Metric>
      </div>
      <div className="two-columns">
        <DiskPanel stats={stats} />
        <DedupPanel stats={stats} />
      </div>
      <section className="card service">
        <div className="card-heading">
          <h2><Server size={18} />服务运行状态</h2>
          <Button className="plain small" onClick={() => navigate('controls')}><Settings2 size={14} />注册与邀请</Button>
        </div>
        <dl className="service-readings">
          <div><dt>运行时长</dt><dd>{formatUptime(stats.uptimeSeconds)}</dd></div>
          <div><dt>cloud.db 体积</dt><dd><Database size={14} />{formatBytes(stats.dbSizeBytes)}</dd></div>
          <div><dt>注册模式</dt><dd>
            {config ? <Badge tone="accent">{registration[config.registrationMode]}</Badge> : '—'}
          </dd></div>
          <div><dt>AI 体验代理</dt><dd>
            {config ? <Badge dot tone={config.aiProxyEnabled ? 'success' : 'neutral'}>
              {config.aiProxyEnabled ? '已开启' : '已关闭'}
            </Badge> : '—'}
          </dd></div>
        </dl>
        {policy.error && <div className="mt-4"><LoadNotice state={policy} /></div>}
      </section>
    </>}
  </>
}
