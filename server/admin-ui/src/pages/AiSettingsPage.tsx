import { useEffect, useState } from 'react'
import {
  Bot, Check, ChevronDown, ChevronUp, Eye, EyeOff, Plus, RefreshCw, Sparkles, Star, Trash2
} from 'lucide-react'
import {
  OFFICIAL_MODEL_PRICING, aiReasoningEfforts,
  type AdminRuntimeConfig, type AiApiMode, type AiBillingCurrency,
  type AiCloudProviderId, type AiReasoningEffort
} from '../../../../src/shared/contracts/sync'
import type { AdminClient } from '../api/adminClient'
import { SaveBar, useDraft } from '../components/settingsForm'
import {
  Badge, Button, FormError, IconButton, LoadNotice, NumberField, PageTitle, Segments, Switch, useNotice
} from '../components/ui'
import { useAction, useResource } from '../components/useRequest'
import { currencySymbol, formatMoney, formatTokens } from '../utils/format'
import {
  applyOfficialPricing, billingExample, changeModelId, createBlankModel, ensureValidDefault, getLiveModels,
  isProviderReady, proxyFields, proxyPatch, reasoningLevelLabels,
  type ModelDraft, type ProviderDraft
} from '../utils/runtime'

const currencies: readonly { value: AiBillingCurrency; label: string }[] = [
  { value: 'CNY', label: '人民币 (¥)' },
  { value: 'USD', label: '美元 ($)' }
]
const protocols: readonly { value: AiApiMode; label: string }[] = [
  { value: 'responses', label: 'Responses API（推荐）' },
  { value: 'chat', label: 'Chat Completions（兼容）' }
]
const creditPresets = [1, 5, 10, 20] as const

function formatReasoningSummary(model: ModelDraft): string {
  if (!model.supportsReasoning) return '不启用推理'
  const active = model.reasoningLevels.map(l => reasoningLevelLabels[l]).join('/')
  return `推理 ${active} · 默认${reasoningLevelLabels[model.defaultReasoningEffort]}`
}

function ModelRow({ model, index, symbol, providerReady, expanded, disabled,
  onToggleExpand, onToggleEnabled, onChange, onSetDefault, onDelete }: {
  model: ModelDraft
  index: number
  symbol: string
  providerReady: boolean
  expanded: boolean
  disabled: boolean
  onToggleExpand: () => void
  onToggleEnabled: (enabled: boolean) => void
  onChange: (next: ModelDraft) => void
  onSetDefault: () => void
  onDelete: () => void
}) {
  const displayName = model.label.trim() || model.id.trim() || `新模型 ${index + 1}`
  const isLive = model.enabled && providerReady
  const hasPrices = model.inputPrice.trim() && model.cacheHitPrice.trim() && model.outputPrice.trim()

  function toggleLevel(level: AiReasoningEffort) {
    const exists = model.reasoningLevels.includes(level)
    if (exists && model.reasoningLevels.length <= 1) return
    const nextLevels = exists
      ? model.reasoningLevels.filter(l => l !== level)
      : aiReasoningEfforts.filter(l => l === level || model.reasoningLevels.includes(l))
    const nextDefault = nextLevels.includes(model.defaultReasoningEffort) ? model.defaultReasoningEffort : nextLevels[0]!
    onChange({ ...model, reasoningLevels: nextLevels, defaultReasoningEffort: nextDefault })
  }

  return <div className="model-row" data-enabled={model.enabled} data-expanded={expanded}>
    <div className="model-row-summary">
      <Switch label={`上架模型 ${displayName}`} checked={model.enabled}
        disabled={disabled} onChange={onToggleEnabled} />

      <div className="model-row-identity" onClick={onToggleExpand}>
        <div className="model-row-title">
          <strong>{displayName}</strong>
          {model.id.trim() && <code className="model-row-id">{model.id.trim()}</code>}
          {model.isDefault && isLive && <span className="model-tag accent"><Star size={10} fill="currentColor" />默认</span>}
          {model.enabled && !providerReady && <span className="model-tag warn">渠道未就绪</span>}
          {model.provider === 'deepseek' && model.offPeakDiscount && <span className="model-tag muted">空闲 5 折</span>}
        </div>
        <div className="model-row-meta">
          {hasPrices
            ? <span>输入 {symbol}{model.inputPrice} · 缓存 {symbol}{model.cacheHitPrice} · 输出 {symbol}{model.outputPrice} /1M</span>
            : <span>请填写单价</span>}
          <span className="meta-dot">·</span>
          <span>{formatReasoningSummary(model)}</span>
        </div>
      </div>

      <div className="model-row-actions">
        {model.enabled && !model.isDefault && (
          <Button className="plain small" disabled={disabled} title="设为默认模型" onClick={onSetDefault}>
            <Star size={12} />设默认
          </Button>
        )}
        <Button className="secondary small model-edit-toggle" disabled={disabled}
          aria-expanded={expanded} aria-label={expanded ? `收起 ${displayName}` : `编辑 ${displayName}`}
          onClick={onToggleExpand}>
          {expanded ? <>收起<ChevronUp size={13} /></> : <>编辑<ChevronDown size={13} /></>}
        </Button>
      </div>
    </div>

    {expanded && <div className="model-drawer">
      <div className="model-drawer-grid">
        <label className="mini-field">
          <span>显示名称</span>
          <input className="model-name-input" aria-label="模型显示名称" value={model.label} maxLength={64}
            placeholder="例如 GPT-6.3 Astra" disabled={disabled}
            onChange={e => onChange({ ...model, label: e.target.value })} />
        </label>
        <label className="mini-field">
          <span>上游模型 ID</span>
          <input className="model-id-input" aria-label="上游模型 ID" value={model.id} maxLength={128}
            placeholder="例如 gpt-6.3-astra" spellCheck={false} autoComplete="off" disabled={disabled}
            onChange={e => onChange({ ...model, id: e.target.value })} />
        </label>
      </div>

      <div className="model-card-prices">
        <label className="mini-field">
          <span>未命中输入 ({symbol}/1M)</span>
          <input type="number" inputMode="decimal" min={0} max={10000} step={0.001} value={model.inputPrice}
            placeholder="请填写单价" disabled={disabled} onChange={e => onChange({ ...model, inputPrice: e.target.value })} />
        </label>
        <label className="mini-field">
          <span>缓存命中 ({symbol}/1M)</span>
          <input type="number" inputMode="decimal" min={0} max={10000} step={0.001} value={model.cacheHitPrice}
            placeholder="请填写单价" disabled={disabled} onChange={e => onChange({ ...model, cacheHitPrice: e.target.value })} />
        </label>
        <label className="mini-field">
          <span>输出 ({symbol}/1M)</span>
          <input type="number" inputMode="decimal" min={0} max={10000} step={0.001} value={model.outputPrice}
            placeholder="请填写单价" disabled={disabled} onChange={e => onChange({ ...model, outputPrice: e.target.value })} />
        </label>
      </div>

      <div className="model-card-caps">
        <div className="cap-group">
          <Switch label={`${displayName} 支持推理等级`} checked={model.supportsReasoning}
            disabled={disabled} onChange={supportsReasoning => onChange({ ...model, supportsReasoning })} />
          <span className="cap-label">推理等级</span>
          {model.supportsReasoning && <div className="level-chips" role="group" aria-label="允许的推理等级">
            {aiReasoningEfforts.map(level => {
              const active = model.reasoningLevels.includes(level)
              return <button key={level} type="button" className="level-chip"
                aria-pressed={active} disabled={disabled}
                onClick={() => toggleLevel(level)}>
                {reasoningLevelLabels[level]}
              </button>
            })}
            <select className="level-default-select" aria-label="默认推理等级"
              value={model.defaultReasoningEffort} disabled={disabled}
              onChange={e => onChange({ ...model, defaultReasoningEffort: e.target.value as AiReasoningEffort })}>
              {model.reasoningLevels.map(level => (
                <option key={level} value={level}>默认：{reasoningLevelLabels[level]}</option>
              ))}
            </select>
          </div>}
        </div>
        {model.provider === 'deepseek' && <div className="cap-group">
          <Switch label={`${displayName} 启用空闲时段 5 折`} checked={model.offPeakDiscount}
            disabled={disabled} onChange={offPeakDiscount => onChange({ ...model, offPeakDiscount })} />
          <span className="cap-label" title="北京时间非工作日高峰（9-12点、14-18点）外的时段自动按 5 折扣费">空闲 5 折</span>
        </div>}
      </div>

      <div className="model-drawer-foot">
        <Button className="plain small danger-text" aria-label={`删除模型 ${displayName}`}
          disabled={disabled} onClick={onDelete}>
          <Trash2 size={13} />删除此模型
        </Button>
        <Button className="secondary small" disabled={disabled} onClick={onToggleExpand}>完成</Button>
      </div>
    </div>}
  </div>
}

function AiSettingsForm({ client, config, update, onDirty }: {
  client: AdminClient; config: AdminRuntimeConfig; update: (next: AdminRuntimeConfig) => void; onDirty: (dirty: boolean) => void
}) {
  const notify = useNotice()
  const ai = useAction()
  const modelLookup = useAction()
  const proxy = useDraft(proxyFields(config), ai.setError)
  const [activeProviderId, setActiveProviderId] = useState<AiCloudProviderId>(() => {
    const firstReady = proxy.draft.providers.find(isProviderReady)
    const firstEnabled = proxy.draft.providers.find(p => p.enabled)
    return firstReady?.id ?? firstEnabled?.id ?? 'deepseek'
  })
  const [expandedIndex, setExpandedIndex] = useState<number | null>(null)
  const [probedModels, setProbedModels] = useState<string[]>([])
  const [showApiKey, setShowApiKey] = useState(false)
  const saving = ai.pending
  const symbol = currencySymbol(proxy.draft.aiBillingCurrency)
  const activeProvider = proxy.draft.providers.find(p => p.id === activeProviderId) ?? proxy.draft.providers[0]!
  const activeProviderReady = isProviderReady(activeProvider)
  const liveModels = getLiveModels(proxy.draft.models, proxy.draft.providers)
  const defaultLiveModel = liveModels.find(m => m.isDefault) ?? liveModels[0]
  const example = billingExample(proxy.draft, defaultLiveModel)

  const channelEntries = proxy.draft.models
    .map((model, index) => ({ model, index }))
    .filter(entry => entry.model.provider === activeProviderId)
  const channelHasBuiltIn = channelEntries.some(e => Object.hasOwn(OFFICIAL_MODEL_PRICING, e.model.id.trim()))

  useEffect(() => { onDirty(proxy.dirty) }, [proxy.dirty, onDirty])
  useEffect(() => () => onDirty(false), [onDirty])

  function switchProviderTab(id: AiCloudProviderId) {
    setActiveProviderId(id)
    setExpandedIndex(null)
    setProbedModels([])
    setShowApiKey(false)
    modelLookup.setError('')
  }

  function updateProvider(id: AiCloudProviderId, patch: Partial<ProviderDraft>) {
    const nextProviders = proxy.draft.providers.map(p => p.id === id ? { ...p, ...patch } : p)
    const nextModels = ensureValidDefault(proxy.draft.models, nextProviders)
    proxy.editMany({ providers: nextProviders, models: nextModels })
  }

  function updateModel(index: number, next: ModelDraft) {
    proxy.edit('models', proxy.draft.models.map((model, i) => {
      if (i !== index) return model
      return model.id === next.id ? next : changeModelId(model, next.id, proxy.draft.aiBillingCurrency)
    }))
  }

  function toggleModelEnabled(index: number, enabled: boolean) {
    const updated = proxy.draft.models.map((m, i) => i === index ? { ...m, enabled } : m)
    proxy.edit('models', ensureValidDefault(updated, proxy.draft.providers))
  }

  function setDefaultModel(index: number) {
    proxy.edit('models', proxy.draft.models.map((m, i) => ({
      ...m,
      isDefault: i === index,
      enabled: i === index ? true : m.enabled
    })))
  }

  function removeModel(index: number) {
    const filtered = proxy.draft.models.filter((_, i) => i !== index)
    proxy.edit('models', ensureValidDefault(filtered, proxy.draft.providers))
    setExpandedIndex(prev => (prev === index ? null : prev !== null && prev > index ? prev - 1 : prev))
  }

  function addModel(modelId = '') {
    if (proxy.draft.models.length >= 30) return notify('最多支持配置 30 个模型')
    const id = modelId.trim()
    if (id && proxy.draft.models.some(m => m.id === id)) {
      return notify(`模型「${id}」已在目录中`)
    }
    const created = createBlankModel(activeProviderId, id, proxy.draft.aiBillingCurrency)
    const nextModels = ensureValidDefault([...proxy.draft.models, created], proxy.draft.providers)
    proxy.edit('models', nextModels)
    setExpandedIndex(nextModels.length - 1)
  }

  function switchCurrency(nextCurrency: AiBillingCurrency) {
    if (nextCurrency === proxy.draft.aiBillingCurrency) return
    const nextModels = applyOfficialPricing(proxy.draft.models, nextCurrency)
    proxy.editMany({ aiBillingCurrency: nextCurrency, models: nextModels })
    notify(`已切换为${nextCurrency === 'USD' ? '美元 ($)' : '人民币 (¥)'}，并同步内置模型官方参考价`)
  }

  function probeProviderModels() {
    const url = activeProvider.baseUrl.trim()
    if (!url) return modelLookup.setError('请先填写该渠道的上游 API 地址')
    void modelLookup.run(async () => {
      const list = await client.listAiModels({
        provider: activeProviderId,
        aiUpstreamBaseUrl: url,
        ...(activeProvider.apiKey.trim() ? { aiUpstreamApiKey: activeProvider.apiKey.trim() } : {})
      })
      setProbedModels(list)
      notify(list.length ? `已检测到 ${list.length} 个上游模型，点击即可加入 ${activeProvider.label}` : '上游未返回模型列表')
    })
  }

  function resetProxy() {
    ai.setError('')
    modelLookup.setError('')
    setProbedModels([])
    setExpandedIndex(null)
    setShowApiKey(false)
    proxy.reset()
  }

  return <form id="ai-proxy" tabIndex={-1} className="settings-wide card" noValidate onSubmit={event => {
    event.preventDefault()
    if (!proxy.dirty || saving) return
    void ai.run(async () => {
      const patch = proxyPatch(config, proxy.draft)
      if (Object.keys(patch).length) {
        update(await client.updateConfig(patch))
        notify('AI 渠道与模型目录已生效')
      }
      setExpandedIndex(null)
      setShowApiKey(false)
      proxy.reset()
    })
  }}>
    <div className="ai-card-header">
      <div>
        <h2><Bot size={18} />云端 AI 与模型目录</h2>
        <p>按渠道管理 API 密钥与上架模型；用户端 Agent 仅显示下方已生效的模型。</p>
      </div>
      <label className="master-switch">
        <Switch label="启用云端 AI 体验代理" checked={proxy.draft.enabled}
          disabled={saving} onChange={enabled => proxy.edit('enabled', enabled)} />
        <span>{proxy.draft.enabled ? '已开启代理' : '已关闭代理'}</span>
      </label>
    </div>

    <div className="ai-live-strip" data-state={!proxy.draft.enabled ? 'off' : liveModels.length ? 'ready' : 'warn'}>
      <span className="status-dot" />
      {!proxy.draft.enabled ? (
        <span className="live-copy">云端 AI 体验代理已关闭，桌面端用户当前无法使用云端模型。</span>
      ) : liveModels.length > 0 ? (
        <div className="live-summary">
          <span className="live-copy">桌面端当前可见 <b>{liveModels.length}</b> 个模型：</span>
          <div className="live-pills">
            {liveModels.map(m => {
              const idx = proxy.draft.models.indexOf(m)
              const isDef = m === defaultLiveModel
              const prov = proxy.draft.providers.find(p => p.id === m.provider)?.label ?? m.provider
              return <button key={`${m.provider}-${m.id}`} type="button"
                className={`live-pill${isDef ? ' is-default' : ''}`}
                title={`点击定位到 ${prov} 下的 ${m.label || m.id}`}
                onClick={() => {
                  switchProviderTab(m.provider)
                  setExpandedIndex(idx >= 0 ? idx : null)
                }}>
                {isDef && <Star size={10} fill="currentColor" />}
                <span>{m.label || m.id}</span>
                <small>{prov}</small>
              </button>
            })}
          </div>
        </div>
      ) : (
        <span className="live-copy">尚未生效：请先启用至少一个已配置 API Key 的渠道，并上架该渠道下的模型。</span>
      )}
    </div>

    <fieldset className="stack" disabled={saving}>
      <div className="provider-section">
        <div className="provider-tabs" role="tablist" aria-label="上游服务商渠道">
          {proxy.draft.providers.map(p => {
            const ready = isProviderReady(p)
            const enabledCount = proxy.draft.models.filter(m => m.provider === p.id && m.enabled).length
            return <button key={p.id} type="button" role="tab"
              aria-selected={activeProviderId === p.id}
              className="provider-tab"
              onClick={() => switchProviderTab(p.id)}>
              <span className={`status-dot ${ready ? 'ready' : p.enabled ? 'warn' : 'idle'}`} />
              <span className="provider-tab-name">{p.label}</span>
              <span className="provider-tab-count">
                {ready ? `${enabledCount} 上架` : p.enabled ? '待配密钥' : '未启用'}
              </span>
            </button>
          })}
        </div>

        <div className="provider-workspace">
          <div className="provider-connect">
            <div className="provider-panel-head">
              <div className="provider-toggle-group">
                <Switch label={`启用 ${activeProvider.label} 渠道`} checked={activeProvider.enabled}
                  disabled={saving} onChange={enabled => updateProvider(activeProviderId, { enabled })} />
                <b>{activeProvider.enabled ? `已启用 ${activeProvider.label}` : `未启用 ${activeProvider.label}`}</b>
                {activeProvider.enabled && !activeProviderReady && (
                  <Badge tone="accent">需补全地址与密钥</Badge>
                )}
              </div>
              <Button className="plain small model-fetch" disabled={saving || modelLookup.pending}
                onClick={probeProviderModels}>
                <RefreshCw size={12} className={modelLookup.pending ? 'spin' : undefined} />
                {modelLookup.pending ? '探测中…' : '探测上游模型 ID'}
              </Button>
            </div>

            <div className="form-grid">
              <label className="field">
                {activeProvider.label} API 地址
                <input type="url" value={activeProvider.baseUrl}
                  onChange={e => updateProvider(activeProviderId, { baseUrl: e.target.value })}
                  spellCheck={false} autoComplete="off" maxLength={256}
                  placeholder="https://api.example.com/v1" />
              </label>
              <label className="field">
                <span className="flex gap-2 items-center">API Key
                  <Badge tone={activeProvider.apiKeyConfigured || activeProvider.apiKey.trim() ? 'success' : 'neutral'}>
                    {activeProvider.apiKey.trim() ? '待保存新密钥' : activeProvider.apiKeyConfigured ? '已配置' : '未配置'}
                  </Badge>
                </span>
                <span className="input-shell">
                  <input type={showApiKey ? 'text' : 'password'} value={activeProvider.apiKey}
                    onChange={e => updateProvider(activeProviderId, { apiKey: e.target.value })}
                    autoComplete="new-password" spellCheck={false} maxLength={512}
                    placeholder="仅输入新密钥时覆盖，留空保留原值" />
                  <IconButton label={showApiKey ? '隐藏 API Key' : '显示 API Key'}
                    onClick={() => setShowApiKey(v => !v)}>
                    {showApiKey ? <EyeOff size={15} /> : <Eye size={15} />}
                  </IconButton>
                </span>
              </label>
            </div>

            {activeProvider.id === 'custom' && <div className="provider-toggle-group [&_.segments]:max-w-full [&_.segments]:flex-wrap">
              <span className="field-label">接口协议</span>
              <Segments label="接口协议" value={activeProvider.apiMode} options={protocols} disabled={saving}
                onChange={apiMode => updateProvider(activeProvider.id, { apiMode })} />
            </div>}

            {(probedModels.length > 0 || modelLookup.error) && <div className="model-picker">
              <FormError message={modelLookup.error} />
              {probedModels.length > 0 && <>
                <span className="hint">检测到 {probedModels.length} 个上游模型（点击加入 {activeProvider.label} 列表）：</span>
                <div className="model-chips" role="group" aria-label="探测到的上游模型">
                  {probedModels.map(id => {
                    const exists = proxy.draft.models.some(m => m.id === id)
                    return <Button key={id} className="secondary small" disabled={exists}
                      onClick={() => addModel(id)}>
                      {exists ? <Check size={11} /> : <Plus size={11} />}{id}
                    </Button>
                  })}
                </div>
              </>}
            </div>}
          </div>

          <div className="provider-models">
            <div className="provider-models-head">
              <div>
                <h3>上架模型与独立计价</h3>
                <p className="hint">
                  当前仅管理 <b>{activeProvider.label}</b> 下的模型；点击「编辑」展开单价与推理等级。
                </p>
              </div>
              <div className="catalog-actions">
                {channelHasBuiltIn && (
                  <Button className="secondary small" disabled={saving}
                    title="将该渠道内置模型的单价恢复为当前币种官方参考价"
                    onClick={() => {
                      proxy.edit('models', applyOfficialPricing(proxy.draft.models, proxy.draft.aiBillingCurrency, activeProviderId))
                      notify(`已按 ${proxy.draft.aiBillingCurrency === 'USD' ? '美元 ($)' : '人民币 (¥)'} 官方参考价填充内置模型`)
                    }}>
                    <Sparkles size={13} />套用官方参考价
                  </Button>
                )}
                <Button className="secondary small" disabled={saving} onClick={() => addModel()}>
                  <Plus size={13} />新增模型
                </Button>
              </div>
            </div>

            {channelEntries.length === 0 ? (
              <div className="empty-models">
                <span>{activeProvider.label} 下暂未添加模型。可点击「探测上游模型 ID」自动拉取，或点「新增模型」手动录入。</span>
              </div>
            ) : (
              <div className="model-list">
                {channelEntries.map(({ model, index }) => (
                  <ModelRow
                    key={`${model.provider}-${index}`}
                    model={model}
                    index={index}
                    symbol={symbol}
                    providerReady={activeProviderReady}
                    expanded={expandedIndex === index}
                    disabled={saving}
                    onToggleExpand={() => setExpandedIndex(prev => prev === index ? null : index)}
                    onToggleEnabled={enabled => toggleModelEnabled(index, enabled)}
                    onChange={next => updateModel(index, next)}
                    onSetDefault={() => setDefaultModel(index)}
                    onDelete={() => removeModel(index)}
                  />
                ))}
              </div>
            )}
          </div>
        </div>
      </div>

      <section id="token-billing" className="stack billing-fields" tabIndex={-1}>
        <div className="billing-head">
          <div>
            <h3>全局计费与新用户额度</h3>
            <p className="hint">切换计费币种时自动同步内置模型官方参考价；余额调整仅对新注册用户生效。</p>
          </div>
          <Segments label="计费币种" value={proxy.draft.aiBillingCurrency} options={currencies}
            onChange={switchCurrency} />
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

        {example && <output className="billing-example">
          <span>示例（{example.modelLabel}）· 输入 {formatTokens(example.input)}（含缓存命中 {formatTokens(example.cached)}），输出 {formatTokens(example.output)}</span>
          <b>预估扣除 {formatMoney(example.cost, example.currency)}</b>
        </output>}
      </section>

      <SaveBar dirty={proxy.dirty} error={ai.error} pending={ai.pending} reset={resetProxy} label="保存 AI 配置" />
    </fieldset>
  </form>
}

export function AiSettingsPage({ client, onDirty }: { client: AdminClient; onDirty: (dirty: boolean) => void }) {
  const state = useResource(() => client.getConfig(), [client])
  return <>
    <PageTitle title="AI 与模型" />
    <LoadNotice state={state} />
    {state.data && <AiSettingsForm client={client} config={state.data} update={state.setData} onDirty={onDirty} />}
  </>
}
