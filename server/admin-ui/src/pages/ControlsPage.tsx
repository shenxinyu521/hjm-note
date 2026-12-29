import { useEffect, useRef, useState } from 'react'
import { Bot, Check, RefreshCw, UserRoundPlus } from 'lucide-react'
import type { AdminRuntimeConfig, AiBillingCurrency } from '../../../../src/shared/contracts/sync'
import type { AdminClient } from '../api/adminClient'
import { InviteStudio } from '../components/InviteStudio'
import {
  Badge, Button, FormError, LoadNotice, NumberField, PageTitle, Segments, Switch, useNotice
} from '../components/ui'
import { useAction, useResource } from '../components/useRequest'
import { currencySymbol, formatMoney, formatTokens } from '../utils/format'
import {
  aiUpstreamPresets, billingExample, detectAiUpstreamPreset, policyFields, policyPatch,
  presetById, proxyFields, proxyPatch, type AiUpstreamPresetId
} from '../utils/runtime'

const modes = [
  { value: 'open', label: '公开开放注册' },
  { value: 'invite_only', label: '仅限邀请码' },
  { value: 'closed', label: '暂停新注册' }
] as const

const currencies: readonly { value: AiBillingCurrency; label: string }[] = [
  { value: 'CNY', label: '人民币 (¥)' },
  { value: 'USD', label: '美元 ($)' }
]

const creditPresets = [1, 5, 10, 20] as const

function useDraft<T extends object>(defaults: T, setError: (message: string) => void) {
  const [changes, setChanges] = useState<Partial<T>>({})
  const dirty = (Object.keys(changes) as Array<keyof T>).some(key => changes[key] !== defaults[key])
  function edit<K extends keyof T>(key: K, value: T[K]) {
    setError('')
    setChanges(current => {
      const next = { ...current, [key]: value }
      if (value === defaults[key]) delete next[key]
      return next
    })
  }
  function reset() {
    setChanges({})
    setError('')
  }
  return { draft: { ...defaults, ...changes }, dirty, edit, reset }
}

function SaveBar({ dirty, pending, error, reset, label }: {
  dirty: boolean; pending: boolean; error: string; reset: () => void; label: string
}) {
  return <div className="save-bar">
    <FormError message={error} />
    {dirty && <><span className="dirty" role="status">有未保存的更改</span>
      <Button className="plain small" onClick={reset}>撤销</Button></>}
    <Button type="submit" className="primary" disabled={!dirty || pending}>
      <Check size={15} />{pending ? '保存中…' : label}
    </Button>
  </div>
}

function Settings({ client, config, update, onDirty }: {
  client: AdminClient
  config: AdminRuntimeConfig
  update: (next: AdminRuntimeConfig) => void
  onDirty: (dirty: boolean) => void
}) {
  const registration = useAction()
  const ai = useAction()
  const modelLookup = useAction()
  const policy = useDraft(policyFields(config), registration.setError)
  const proxy = useDraft(proxyFields(config), ai.setError)
  const [providerOverride, setProviderOverride] = useState<AiUpstreamPresetId | null>(null)
  const [fetchedModels, setFetchedModels] = useState<string[]>([])
  const [modelFilter, setModelFilter] = useState('')
  const autoFetchedUrl = useRef<string>('')
  const activePresetId: AiUpstreamPresetId = providerOverride ?? detectAiUpstreamPreset(proxy.draft.url)
  const activePreset = presetById(activePresetId)
  const symbol = currencySymbol(proxy.draft.aiBillingCurrency)
  const filteredModels = modelFilter.trim()
    ? fetchedModels.filter(item => item.toLowerCase().includes(modelFilter.trim().toLowerCase()))
    : fetchedModels
  const example = billingExample(proxy.draft)
  const notify = useNotice()
  const saving = registration.pending || ai.pending
  const dirty = policy.dirty || proxy.dirty
  useEffect(() => { onDirty(dirty) }, [dirty, onDirty])

  // Auto-fetch live model list directly from upstream when a saved key + URL are already configured.
  useEffect(() => {
    const url = config.aiUpstreamBaseUrl.trim()
    if (!url || !config.aiUpstreamApiKeyConfigured || autoFetchedUrl.current === url) return
    autoFetchedUrl.current = url
    let cancelled = false
    void client.listAiModels({ aiUpstreamBaseUrl: url }).then(models => {
      if (!cancelled) setFetchedModels(models)
    }).catch(() => { /* silent background lookup; manual click shows actionable error */ })
    return () => { cancelled = true }
  }, [client, config.aiUpstreamBaseUrl, config.aiUpstreamApiKeyConfigured])

  function selectProvider(nextId: AiUpstreamPresetId) {
    setProviderOverride(nextId === 'custom' ? 'custom' : null)
    setFetchedModels([])
    setModelFilter('')
    modelLookup.setError('')
    if (nextId === 'custom') return
    const target = presetById(nextId)
    proxy.edit('url', target.baseUrl)
    if (target.currency) proxy.edit('aiBillingCurrency', target.currency)
  }

  function resetProxy() {
    setProviderOverride(null)
    setFetchedModels([])
    setModelFilter('')
    modelLookup.setError('')
    proxy.reset()
  }

  function fetchUpstreamModels() {
    if (saving || modelLookup.pending) return
    void modelLookup.run(async () => {
      const models = await client.listAiModels({
        aiUpstreamBaseUrl: proxy.draft.url.trim() || undefined,
        aiUpstreamApiKey: proxy.draft.key.trim() || undefined
      })
      setFetchedModels(models)
      setModelFilter('')
      if (!models.length) {
        notify('上游未返回可用模型，请手动填写模型 ID')
      } else {
        notify(`已从上游拉取 ${models.length} 个可用模型`)
      }
    })
  }

  return <>
    <form id="registration" tabIndex={-1} className="settings card" noValidate onSubmit={event => {
      event.preventDefault()
      if (!policy.dirty || saving) return
      void registration.run(async () => {
        const patch = policyPatch(config, policy.draft)
        if (Object.keys(patch).length) {
          update(await client.updateConfig(patch))
          notify('注册策略已生效')
        }
        policy.reset()
      })
    }}>
      <div className="settings-heading">
        <h2><UserRoundPlus size={18} />注册策略</h2>
        <p>调整注册入口与新账号的默认存储配额。保存后立即生效。</p>
      </div>
      <fieldset className="stack" disabled={saving}>
        <Segments label="注册模式" value={policy.draft.registrationMode} options={modes}
          onChange={mode => policy.edit('registrationMode', mode)} />
        <div className="form-grid">
          <NumberField label="默认存储配额" unit="MB" value={policy.draft.storage} min={10} max={102400}
            onChange={value => policy.edit('storage', value)} />
          <NumberField label="单附件上限" unit="MB" value={policy.draft.attachment} min={1} max={256}
            onChange={value => policy.edit('attachment', value)} />
        </div>
        <SaveBar dirty={policy.dirty} error={registration.error} pending={registration.pending}
          reset={policy.reset} label="保存策略" />
      </fieldset>
    </form>
    <form id="ai-proxy" tabIndex={-1} className="settings card" noValidate onSubmit={event => {
      event.preventDefault()
      if (!proxy.dirty || saving) return
      void ai.run(async () => {
        const patch = proxyPatch(config, proxy.draft)
        if (Object.keys(patch).length) {
          update(await client.updateConfig(patch))
          notify('AI 代理配置已生效')
        }
        proxy.reset()
      })
    }}>
      <div className="settings-heading">
        <h2><Bot size={18} />云端 AI 体验代理</h2>
        <p>选择上游服务商并直接从上游拉取模型；按未命中输入、缓存命中与输出三段真实单价扣减账户余额。</p>
        <div className="switch-row">
          <Switch label="启用云端 AI 体验代理" checked={proxy.draft.enabled}
            disabled={saving} onChange={enabled => proxy.edit('enabled', enabled)} />
          {proxy.draft.enabled ? '开启代理' : '关闭代理'}
        </div>
      </div>
      <fieldset className="stack" disabled={saving}>
        <div className="provider-row">
          <span className="field-label">上游服务商</span>
          <Segments
            label="上游服务商"
            value={activePresetId}
            options={aiUpstreamPresets.map(item => ({ value: item.id, label: item.label }))}
            onChange={selectProvider}
          />
        </div>
        <div className="form-grid">
          <label className="field">
            上游兼容 API 地址
            <input type="url" value={proxy.draft.url} onChange={event => {
              const nextUrl = event.target.value
              const detected = detectAiUpstreamPreset(nextUrl)
              setProviderOverride(detected === 'custom' ? 'custom' : null)
              setFetchedModels([])
              proxy.edit('url', nextUrl)
            }}
              spellCheck={false} autoComplete="off" maxLength={256}
              placeholder={activePreset.baseUrl || 'https://api.example.com/v1'} />
          </label>
          <div className="field">
            <div className="field-head">
              <label htmlFor="ai-model-input">模型名称</label>
              <Button className="plain small model-fetch" disabled={saving || modelLookup.pending}
                onClick={fetchUpstreamModels}>
                <RefreshCw size={12} className={modelLookup.pending ? 'spin' : undefined} />
                {modelLookup.pending ? '拉取中…' : '拉取上游模型'}
              </Button>
            </div>
            <input id="ai-model-input" value={proxy.draft.model} maxLength={128}
              onChange={event => proxy.edit('model', event.target.value)}
              autoComplete="off" spellCheck={false} placeholder="点击「拉取上游模型」选择，或直接输入" />
          </div>
        </div>
        {(fetchedModels.length > 0 || modelLookup.error) && <div className="model-picker">
          <FormError message={modelLookup.error} />
          {fetchedModels.length > 0 && <>
            <div className="model-picker-head">
              <span className="hint">已从上游拉取 {fetchedModels.length} 个模型（点击填入）</span>
              {fetchedModels.length > 8 && <input className="model-filter" type="search" value={modelFilter}
                onChange={event => setModelFilter(event.target.value)} placeholder="筛选模型…" aria-label="筛选模型" />}
            </div>
            <div className="preset-list model-chips" role="group" aria-label="上游可用模型列表">
              {filteredModels.map(modelId => <Button key={modelId} className="secondary small"
                aria-pressed={proxy.draft.model.trim() === modelId}
                onClick={() => proxy.edit('model', modelId)}>
                {modelId}
              </Button>)}
              {!filteredModels.length && <span className="hint">没有匹配的模型，可直接在上方输入框填写</span>}
            </div>
          </>}
        </div>}
        <label className="field">
          <span className="flex gap-2 items-center">API Key
            <Badge tone={config.aiUpstreamApiKeyConfigured ? 'success' : 'neutral'}>
              {config.aiUpstreamApiKeyConfigured ? '已配置' : '未配置'}
            </Badge>
          </span>
          <input type="password" value={proxy.draft.key} onChange={event => proxy.edit('key', event.target.value)}
            autoComplete="new-password" maxLength={512} placeholder="仅输入新密钥时覆盖，留空保留原值" />
        </label>
        <section id="token-billing" className="stack billing-fields" tabIndex={-1}>
          <div className="billing-head">
            <h3>金额额度与三段单价</h3>
            <Segments label="计费币种" value={proxy.draft.aiBillingCurrency} options={currencies}
              onChange={currency => proxy.edit('aiBillingCurrency', currency)} />
          </div>
          <div className="form-grid">
            <div className="quota-section">
              <NumberField label={`新用户默认赠送余额（${symbol}）`} unit={symbol} min={0} max={1_000_000} step={0.1}
                inputMode="decimal" value={proxy.draft.aiDefaultCreditBalance}
                onChange={value => proxy.edit('aiDefaultCreditBalance', value)} />
              <div className="preset-list token-presets" role="group" aria-label="默认金额预设">
                {creditPresets.map(amount => <Button key={amount} className="secondary small"
                  aria-pressed={Number(proxy.draft.aiDefaultCreditBalance) === amount}
                  onClick={() => proxy.edit('aiDefaultCreditBalance', String(amount))}>
                  {symbol}{amount}
                </Button>)}
              </div>
            </div>
            <NumberField label="单次 Agent 任务最大步数" unit="步" min={1} max={30}
              value={proxy.draft.aiMaxStepsPerRun} onChange={value => proxy.edit('aiMaxStepsPerRun', value)} />
          </div>
          <div className="price-fields-3">
            <NumberField label={`输入单价 · 未命中（${symbol}/1M）`} min={0} max={10_000} step={0.0001} inputMode="decimal"
              aria-describedby="billing-price-hint"
              value={proxy.draft.aiInputPricePerMillionCny} onChange={value => proxy.edit('aiInputPricePerMillionCny', value)} />
            <NumberField label={`缓存命中单价（${symbol}/1M）`} min={0} max={10_000} step={0.0001} inputMode="decimal"
              aria-describedby="billing-price-hint"
              value={proxy.draft.aiCacheHitPricePerMillion} onChange={value => proxy.edit('aiCacheHitPricePerMillion', value)} />
            <NumberField label={`输出单价（${symbol}/1M）`} min={0} max={10_000} step={0.0001} inputMode="decimal"
              aria-describedby="billing-price-hint"
              value={proxy.draft.aiOutputPricePerMillionCny} onChange={value => proxy.edit('aiOutputPricePerMillionCny', value)} />
          </div>
          <p className="field-hint" id="billing-price-hint">
            自动识别上游返回的 KV 缓存命中 Token（<code>cached_tokens</code> / <code>prompt_cache_hit_tokens</code>），按未命中输入、缓存命中与输出精确扣减用户余额。
          </p>
          {example && <output className="billing-example">
            <span>示例 · 输入 {formatTokens(example.input)}（含缓存命中 {formatTokens(example.cached)}），输出 {formatTokens(example.output)}</span>
            <b>预估扣除 {formatMoney(example.cost, example.currency)}</b>
          </output>}
        </section>
        <SaveBar dirty={proxy.dirty} error={ai.error} pending={ai.pending} reset={resetProxy} label="保存 AI 配置" />
      </fieldset>
    </form>
  </>
}

export function ControlsPage({ client, onDirty }: { client: AdminClient; onDirty: (dirty: boolean) => void }) {
  const state = useResource(() => client.getConfig(), [client])
  return <>
    <PageTitle title="运行策略与 AI">
      <Button className="secondary" onClick={() => document.getElementById('invites')?.focus()}>邀请码工作室</Button>
    </PageTitle>
    <LoadNotice state={state} />
    {state.data && <Settings client={client} config={state.data} update={state.setData} onDirty={onDirty} />}
    <InviteStudio client={client} />
  </>
}
