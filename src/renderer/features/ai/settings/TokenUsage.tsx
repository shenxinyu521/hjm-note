import { useEffect, useState } from 'react'
import { motion, useReducedMotion } from 'motion/react'
import { Gauge, Infinity as Unlimited, RefreshCw } from 'lucide-react'
import type { AiCloudQuota, AiLocalUsageStats } from '../../../../shared/contracts/ai'
import type { AiBillingCurrency } from '../../../../shared/contracts/sync'
import { SPRING_SNAPPY } from '../../../motion'
import type { AiSettingsPanelProps } from './AiSettingsPanel'

// Keep all three fractional digits when needed so the display never rounds up to a limit.
function tokens(value?: number) {
  if (value === undefined) return '—'
  return value < 1000 ? String(value) : (value / 1000).toLocaleString('zh-CN') + 'K'
}

function formatMoney(value: number, currency?: AiBillingCurrency) {
  const symbol = currency === 'USD' ? '$' : '¥'
  if (!Number.isFinite(value) || value < 0) return symbol + '0.00'
  if (value === 0) return symbol + '0.00'
  if (value < 0.0001) return '<' + symbol + '0.0001'
  const digits = value < 0.01 ? 4 : 2
  return symbol + value.toLocaleString('zh-CN', { minimumFractionDigits: digits, maximumFractionDigits: digits })
}

function Breakdown({ input, cached, output }: { input?: number; cached?: number; output?: number }) {
  return <span className="ai-breakdown">
    输入 {tokens(input)}{cached ? `（缓存命中 ${tokens(cached)}）` : ''} · 输出 {tokens(output)}
  </span>
}

function CloudBalance({ quota }: { quota: AiCloudQuota }) {
  const reduced = useReducedMotion()
  const currency = quota.currency ?? 'CNY'
  const balance = quota.creditBalance ?? 0
  const spentToday = quota.creditSpentToday ?? quota.estimatedCostCnyToday ?? 0
  const spentTotal = quota.creditSpentTotal ?? 0
  const total = balance + spentTotal
  const remaining = total > 0 ? Math.min(1, Math.max(0, balance / total)) : 0
  return <>
    <div className="ai-row ai-count">
      {quota.unlimited ? <>
        <span>当前余额</span>
        <span className="ai-badge" data-testid="ai-quota-unlimited"><Unlimited size={14} />无上限</span>
        <span>· 今日消费 <b>{formatMoney(spentToday, currency)}</b></span>
      </> : <>
        <span>当前余额 <strong>{formatMoney(balance, currency)}</strong>
          {spentTotal > 0 && <> · 累计已用 <b>{formatMoney(spentTotal, currency)}</b></>}</span>
      </>}
    </div>
    {!quota.unlimited && <div className="ai-meter" role="progressbar" aria-label="当前可用余额"
      aria-valuemin={0} aria-valuenow={Math.round(remaining * 100)} aria-valuemax={100}
      aria-valuetext={'剩余 ' + formatMoney(balance, currency)}>
      <motion.span initial={false} animate={{ scaleX: remaining }} transition={reduced ? { duration: 0 } : SPRING_SNAPPY} />
    </div>}
    <div className="ai-row ai-usage-detail">
      {!quota.unlimited && <span>今日消费 {formatMoney(spentToday, currency)}</span>}
      <Breakdown input={quota.inputTokensToday} cached={quota.cachedInputTokensToday} output={quota.outputTokensToday} />
    </div>
    {!quota.unlimited && balance <= 0 && <p>云端 AI 余额已用完，请联系管理员充值，或切换至自带 API Key（BYOK）。</p>}
  </>
}

function CloudTokens({ quota }: { quota: AiCloudQuota }) {
  const reduced = useReducedMotion()
  const { usedTokensToday: used, dailyTokenLimit: limit, unlimited, bonusTokens: bonus = 0, outputTokenWeight } = quota
  const fraction = used !== undefined && limit !== undefined
    ? (limit > 0 ? Math.min(1, Math.max(0, used / limit)) : 1) : undefined
  return <>
    <div className="ai-row ai-count">
      <span>今日已用 <strong>{tokens(used)}</strong>{!unlimited && <> / 每日额度 <b>{tokens(limit)}</b></>} tokens</span>
      {unlimited && <span className="ai-badge" data-testid="ai-quota-unlimited"><Unlimited size={14} />无上限</span>}
    </div>
    {!unlimited && fraction !== undefined && <div className="ai-meter" role="progressbar" aria-label="今日已用额度"
      aria-valuemin={0} aria-valuenow={Math.round(fraction * 100)} aria-valuemax={100}
      aria-valuetext={'已用 ' + used + '，每日额度 ' + limit + ' tokens'}>
      <motion.span initial={false} animate={{ scaleX: fraction }} transition={reduced ? { duration: 0 } : SPRING_SNAPPY} />
    </div>}
    <div className="ai-row ai-usage-detail">
      <Breakdown input={quota.inputTokensToday} cached={quota.cachedInputTokensToday} output={quota.outputTokensToday} />
      {outputTokenWeight !== undefined && outputTokenWeight > 1 && <span>输出按 {outputTokenWeight}x 折算</span>}
      {bonus > 0 && <span className="ai-badge" data-testid="ai-quota-bonus">加油包余额 +{tokens(bonus)} tokens</span>}
    </div>
    {!unlimited && fraction === 1 && <p>{bonus > 0
      ? '今日额度已用完，后续使用将从加油包扣除。' : '今日额度已用完，明天可继续使用，或切换至 BYOK。'}</p>}
  </>
}

export function CloudPane({ api, onStreamEvent, cloudLoggedIn, onOpenCloudLogin }: Pick<AiSettingsPanelProps,
  'api' | 'onStreamEvent' | 'cloudLoggedIn' | 'onOpenCloudLogin'>) {
  const [quota, setQuota] = useState<AiCloudQuota>()
  const [refresh, setRefresh] = useState(0)
  const [needsLogin, setNeedsLogin] = useState(false)
  const [status, setStatus] = useState('正在读取今日额度…')
  const signedOut = cloudLoggedIn === false || needsLogin

  useEffect(() => {
    setNeedsLogin(false)
    setQuota(undefined)
    if (cloudLoggedIn === false) return
    let stale = false
    setStatus('正在读取今日额度…')
    void api.getCloudQuota().then(next => {
      if (!stale) { setQuota(next); setStatus('') }
    }, error => {
      if (stale) return
      setNeedsLogin(error instanceof Error && error.message.includes('登录'))
      setStatus('未能获取额度，请检查网络后刷新。')
    })
    const unsubscribe = onStreamEvent?.(event => {
      if (event.type !== 'done' || !event.quota) return
      // A completion is newer than the snapshot requested when this pane mounted.
      stale = true
      setNeedsLogin(false)
      setQuota(event.quota)
      setStatus('')
    })
    return () => { stale = true; unsubscribe?.() }
  }, [api, cloudLoggedIn, refresh, onStreamEvent])

  const balanceMode = quota?.creditBalance !== undefined
  return <div className="ai-quota" data-testid="ai-cloud-quota">
    <div className="ai-row ai-quota-head">
      <Gauge size={16} /><strong>{balanceMode ? '云端 AI 余额' : 'Token 额度'}</strong>
      {!signedOut && quota?.enabled && <small>{quota.model}</small>}
      <button type="button" aria-label="刷新额度" title="刷新额度" data-testid="ai-quota-refresh"
        disabled={cloudLoggedIn === false} onClick={() => setRefresh(n => n + 1)}><RefreshCw size={14} /></button>
    </div>
    {signedOut ? <div className="ai-row ai-signin">
      <p role="status">请先登录 HJM·Cloud 账号，查看可用的云端 AI 余额。</p>
      {onOpenCloudLogin && <button type="button" className="ai-secondary" onClick={onOpenCloudLogin}>登录 HJM·Cloud</button>}
    </div> : quota?.enabled && balanceMode
      ? <CloudBalance quota={quota} />
      : quota?.enabled && (quota.usedTokensToday !== undefined || quota.unlimited)
        ? <CloudTokens quota={quota} />
        : <p role="status">{status || (quota?.enabled ? '暂未获取到 Token 用量，请稍后刷新。' : '云端 AI 暂未开放，可切换至 BYOK。')}</p>}
  </div>
}

export function LocalUsage({ agentApi, localUsageStats, onStreamEvent }: Pick<AiSettingsPanelProps,
  'agentApi' | 'localUsageStats' | 'onStreamEvent'>) {
  const [stats, setStats] = useState<AiLocalUsageStats | null>()
  useEffect(() => {
    setStats(undefined)
    if (localUsageStats || !agentApi) return
    let revision = 0
    function refresh() {
      const seq = ++revision
      void agentApi?.getUsageStats().then(next => {
        if (seq === revision) setStats(next)
      }, () => { if (seq === revision) setStats(null) })
    }
    refresh()
    const unsubscribe = onStreamEvent?.(event => { if (event.type === 'done') refresh() })
    return () => { revision++; unsubscribe?.() }
  }, [agentApi, localUsageStats, onStreamEvent])

  const usage = localUsageStats ?? stats
  return <div className="ai-quota ai-local-usage" data-testid="ai-local-usage">
    {usage ? <>
      <div className="ai-row ai-count"><Gauge size={16} />
        <span>本机今日已用 <strong>{tokens(usage.totalTokensToday)}</strong> tokens · 累计 <b>{tokens(usage.totalTokensAllTime)}</b> tokens</span>
      </div>
      <div className="ai-row ai-usage-detail">
        <Breakdown input={usage.inputTokensToday} output={usage.outputTokensToday} />
        <span>今日请求 {usage.requestCountToday} 次</span>
      </div>
    </> : <p role="status">{agentApi && stats === undefined ? '正在读取本机用量…' : '暂无本机 Token 统计。'}</p>}
  </div>
}
