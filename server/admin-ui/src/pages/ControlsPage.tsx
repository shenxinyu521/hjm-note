import { useEffect, useState } from 'react'
import { Bot, Check, Plus, RefreshCw, Sparkles, Star, Trash2, UserRoundPlus } from 'lucide-react'
import {
  aiReasoningEfforts,
  type AdminRuntimeConfig, type AiBillingCurrency,
  type AiCloudProviderId, type AiReasoningEffort, type RegistrationMode
} from '../../../../src/shared/contracts/sync'
import type { AdminClient } from '../api/adminClient'
import { InviteStudio } from '../components/InviteStudio'
import {
  Badge, Button, FormError, LoadNotice, NumberField, PageTitle, Segments, Switch, useNotice
} from '../components/ui'
import { useAction, useResource } from '../components/useRequest'
import { currencySymbol, formatMoney, formatTokens } from '../utils/format'
import {
  applyOfficialPricing, billingExample, createBlankModel, policyFields, policyPatch,
  proxyFields, proxyPatch, reasoningLevelLabels, type ModelDraft, type ProviderDraft
} from '../utils/runtime'

const modes: readonly { value: RegistrationMode; label: string }[] = [
  { value: 'open', label: '公开开放注册' },
  { value: 'invite_only', label: '仅限邀请码' },
  { value: 'closed', label: '暂停新注册' }
]
const currencies: readonly { value: AiBillingCurrency; label: string }[] = [
  { value: 'CNY', label: '人民币 (¥)' },
  { value: 'USD', label: '美元 ($)' }
]
const creditPresets = [1, 5, 10, 20] as const

function equalDraftValue(a: unknown, b: unknown): boolean {
  if (a === b) return true
  if (typeof a === 'object' && a !== null && typeof b === 'object' && b !== null) {
    return JSON.stringify(a) === JSON.stringify(b)
  }
  return false
}

function useDraft<T extends object>(defaults: T, setError: (message: string) => void) {
  const [changes, setChanges] = useState<Partial<T>>({})
  const dirty = (Object.keys(changes) as Array<keyof T>).some(key => !equalDraftValue(changes[key], defaults[key]))
  function edit<K extends keyof T>(key: K, value: T[K]) {
    setError('')
    setChanges(current => {
      const next = { ...current, [key]: value }
      if (equalDraftValue(value, defaults[key])) delete next[key]
      return next
    })
  }
  function reset() {
    setChanges({})
    setError('')
  }
  return { draft: { ...defaults, ...changes }, dirty, edit, reset }
}

function SaveBar({ dirty, error, pending, reset, label }: {
  dirty: boolean; error: string; pending: boolean; reset: () => void; label: string
}) {
  return <>
    <FormError message={error} />
    <div className="save-bar">
      {dirty && <Button className="secondary" disabled={pending} onClick={reset}>还原</Button>}
      <Button type="submit" className="primary" disabled={!dirty || pending}>
        <Check size={15} />{pending ? '正在保存…' : label}
      </Button>
    </div>
  </>
}

function ModelCard({ model, index, symbol, providers, disabled, onChange, onSetDefault, onDelete }: {
  model: ModelDraft
  index: number
  symbol: string
  providers: ProviderDraft[]
  disabled: boolean
  onChange: (next: ModelDraft) => void
  onSetDefault: () => void
  onDelete: () => void
}) {
  const providerInfo = providers.find(p => p.id === model.provider)
  const providerReady = Boolean(providerInfo?.enabled && providerInfo.baseUrl.trim() &&
    (providerInfo.apiKey.trim() || providerInfo.apiKeyConfigured))

  function toggleLevel(level: AiReasoningEffort) {
    const exists = model.reasoningLevels.includes(level)
    if (exists && model.reasoningLevels.length <= 1) return
    const nextLevels = exists
      ? model.reasoningLevels.filter(l => l !== level)
      : aiReasoningEfforts.filter(l => l === level || model.reasoningLevels.includes(l))
    const nextDefault = nextLevels.includes(model.defaultReasoningEffort) ? model.defaultReasoningEffort : nextLevels[0]!
    onChange({ ...model, reasoningLevels: nextLevels, defaultReasoningEffort: nextDefault })
  }

  return <div className="model-card" data-enabled={model.enabled}>
    <div className="model-card-head">
      <Switch label={`上架模型 ${model.label || model.id || index + 1}`} checked={model.enabled}
        disabled={disabled} onChange={enabled => onChange({ ...model, enabled })} />
      <input className="model-name-input" aria-label="模型显示名称" value={model.label} maxLength={64}
        placeholder="展示名称（如 DeepSeek Flash）" disabled={disabled}
        onChange={e => onChange({ ...model, label: e.target.value })} />
      <input className="model-id-input" aria-label="上游模型 ID" value={model.id} maxLength={128}
        placeholder="模型 ID（如 deepseek-flash）" spellCheck={false} autoComplete="off" disabled={disabled}
        onChange={e => onChange({ ...model, id: e.target.value })} />
      <select className="model-provider-select" aria-label="所属上游渠道" value={model.provider} disabled={disabled}
        onChange={e => onChange({ ...model, provider: e.target.value as AiCloudProviderId })}>
        {providers.map(p => <option key={p.id} value={p.id}>{p.label}</option>)}
      </select>
      <Button className={`small ${model.isDefault ? 'secondary accent-pill' : 'plain'}`}
        disabled={disabled || !model.enabled}
        aria-pressed={model.isDefault}
        title={model.isDefault ? '当前默认模型' : '设为默认模型'}
        onClick={onSetDefault}>
        <Star size={12} fill={model.isDefault ? 'currentColor' : 'none'} />{model.isDefault ? '默认' : '设默认'}
      </Button>
      <Button className="plain small danger-text" aria-label={`删除模型 ${model.label || model.id}`}
        disabled={disabled} onClick={onDelete}>
        <Trash2 size={13} />
      </Button>
    </div>

    {model.enabled && !providerReady && (
      <p className="model-warn">所属渠道「{providerInfo?.label ?? model.provider}」尚未启用或未配置 API Key，用户端暂不展示此模型。</p>
    )}

    <div className="model-card-prices">
      <label className="mini-field">
        <span>未命中输入 ({symbol}/1M)</span>
        <input type="number" inputMode="decimal" min={0} max={10000} step={0.001} value={model.inputPrice}
          disabled={disabled} onChange={e => onChange({ ...model, inputPrice: e.target.value })} />
      </label>
      <label className="mini-field">
        <span>缓存命中 ({symbol}/1M)</span>
        <input type="number" inputMode="decimal" min={0} max={10000} step={0.001} value={model.cacheHitPrice}
          disabled={disabled} onChange={e => onChange({ ...model, cacheHitPrice: e.target.value })} />
      </label>
      <label className="mini-field">
        <span>输出 ({symbol}/1M)</span>
        <input type="number" inputMode="decimal" min={0} max={10000} step={0.001} value={model.outputPrice}
          disabled={disabled} onChange={e => onChange({ ...model, outputPrice: e.target.value })} />
      </label>
    </div>

    <div className="model-card-caps">
      <div className="cap-group">
        <Switch label={`${model.label || model.id} 支持推理等级`} checked={model.supportsReasoning}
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
        <Switch label={`${model.label || model.id} 启用空闲时段 5 折`} checked={model.offPeakDiscount}
          disabled={disabled} onChange={offPeakDiscount => onChange({ ...model, offPeakDiscount })} />
        <span className="cap-label" title="北京时间非工作日高峰（9-12点、14-18点）外的时段自动按 5 折扣费">空闲 5 折</span>
      </div>}
    </div>
  </div>
}

function Settings({ client, config, update, onDirty }: {
  client: AdminClient; config: AdminRuntimeConfig; update: (next: AdminRuntimeConfig) => void; onDirty: (dirty: boolean) => void
}) {
  const notify = useNotice()
  const registration = useAction()
  const ai = useAction()
  const modelLookup = useAction()
  const policy = useDraft(policyFields(config), registration.setError)
  const proxy = useDraft(proxyFields(config), ai.setError)
  const [activeProviderId, setActiveProviderId] = useState<AiCloudProviderId>(() => {
    const firstEnabled = proxy.draft.providers.find(p => p.enabled)
    return firstEnabled?.id ?? 'deepseek'
  })
  const [probedModels, setProbedModels] = useState<string[]>([])
  const saving = registration.pending || ai.pending
  const symbol = currencySymbol(proxy.draft.aiBillingCurrency)
  const example = billingExample(proxy.draft)
  const activeProvider = proxy.draft.providers.find(p => p.id === activeProviderId) ?? proxy.draft.providers[0]!

  useEffect(() => { onDirty(policy.dirty || proxy.dirty) }, [policy.dirty, proxy.dirty, onDirty])
  useEffect(() => () => onDirty(false), [onDirty])

  function updateProvider(id: AiCloudProviderId, patch: Partial<ProviderDraft>) {
    proxy.edit('providers', proxy.draft.providers.map(p => p.id === id ? { ...p, ...patch } : p))
  }

  function updateModel(index: number, next: ModelDraft) {
    proxy.edit('models', proxy.draft.models.map((m, i) => i === index ? next : m))
  }

  function setDefaultModel(index: number) {
    proxy.edit('models', proxy.draft.models.map((m, i) => ({ ...m, isDefault: i === index })))
  }

  function removeModel(index: number) {
    const next = proxy.draft.models.filter((_, i) => i !== index)
    if (next.length && !next.some(m => m.isDefault)) {
      const firstEnabled = next.find(m => m.enabled) ?? next[0]!
      firstEnabled.isDefault = true
    }
    proxy.edit('models', next)
  }

  function addModel(modelId = '') {
    if (proxy.draft.models.length >= 30) return notify('最多支持配置 30 个模型')
    const id = modelId.trim()
    if (id && proxy.draft.models.some(m => m.id === id)) {
      return notify(`模型「${id}」已在目录中`)
    }
    const created = createBlankModel(activeProviderId, id)
    if (!proxy.draft.models.some(m => m.isDefault)) created.isDefault = true
    proxy.edit('models', [...proxy.draft.models, created])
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
      notify(list.length ? `已检测到 ${list.length} 个上游模型（点击可加入目录）` : '上游未返回模型列表')
    })
  }

  function resetProxy() {
    ai.setError('')
    modelLookup.setError('')
    setProbedModels([])
    proxy.reset()
  }

  return <>
    <form className="settings card" noValidate onSubmit={event => {
      event.preventDefault()
      if (!policy.dirty || saving) return
      void registration.run(async () => {
        const patch = policyPatch(config, policy.draft)
        if (Object.keys(patch).length) {
          update(await client.updateConfig(patch))
          notify('注册与存储策略已保存')
        }
        policy.reset()
      })
    }}>
      <div className="settings-heading">
        <h2><UserRoundPlus size={18} />注册与存储策略</h2>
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
          notify('AI 渠道与模型目录已生效')
        }
        proxy.reset()
      })
    }}>
      <div className="settings-heading">
        <h2><Bot size={18} />云端 AI 与模型目录</h2>
        <p>分别配置 DeepSeek / OpenAI / 自定义渠道密钥，再精选上架模型与独立单价。用户端可在 Agent 内自由切换模型与推理等级。</p>
        <div className="switch-row">
          <Switch label="启用云端 AI 体验代理" checked={proxy.draft.enabled}
            disabled={saving} onChange={enabled => proxy.edit('enabled', enabled)} />
          {proxy.draft.enabled ? '开启代理' : '关闭代理'}
        </div>
      </div>

      <fieldset className="stack" disabled={saving}>
        <div className="provider-section">
          <div className="provider-tabs" role="tablist" aria-label="上游服务商渠道">
            {proxy.draft.providers.map(p => {
              const ready = p.enabled && Boolean(p.baseUrl.trim()) && (p.apiKeyConfigured || Boolean(p.apiKey.trim()))
              return <button key={p.id} type="button" role="tab"
                aria-selected={activeProviderId === p.id}
                className="provider-tab"
                onClick={() => { setActiveProviderId(p.id); setProbedModels([]); modelLookup.setError('') }}>
                <span>{p.label}</span>
                {ready ? <span className="status-dot ready" title="已启用且配置密钥" />
                  : p.enabled ? <span className="status-dot warn" title="已启用但未配置密钥" /> : null}
              </button>
            })}
          </div>

          <div className="provider-panel">
            <div className="provider-panel-head">
              <div className="switch-row">
                <Switch label={`启用 ${activeProvider.label} 渠道`} checked={activeProvider.enabled}
                  disabled={saving} onChange={enabled => updateProvider(activeProviderId, { enabled })} />
                <b>{activeProvider.enabled ? `已启用 ${activeProvider.label}` : `未启用 ${activeProvider.label}`}</b>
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
                  <Badge tone={activeProvider.apiKeyConfigured ? 'success' : 'neutral'}>
                    {activeProvider.apiKeyConfigured ? '已配置' : '未配置'}
                  </Badge>
                </span>
                <input type="password" value={activeProvider.apiKey}
                  onChange={e => updateProvider(activeProviderId, { apiKey: e.target.value })}
                  autoComplete="new-password" maxLength={512}
                  placeholder="仅输入新密钥时覆盖，留空保留原值" />
              </label>
            </div>
            {(probedModels.length > 0 || modelLookup.error) && <div className="model-picker">
              <FormError message={modelLookup.error} />
              {probedModels.length > 0 && <>
                <span className="hint">检测到 {probedModels.length} 个上游模型（点击一键加入下方上架目录）：</span>
                <div className="model-chips" role="group" aria-label="探测到的上游模型">
                  {probedModels.map(id => <Button key={id} className="secondary small"
                    onClick={() => addModel(id)}>
                    <Plus size={11} />{id}
                  </Button>)}
                </div>
              </>}
            </div>}
          </div>
        </div>

        <section id="token-billing" className="stack billing-fields" tabIndex={-1}>
          <div className="billing-head">
            <div>
              <h3>上架模型与独立计价</h3>
              <p className="hint">仅上架并启用渠道的模型会展示给桌面端用户；按未命中输入 / 缓存命中 / 输出三段实时扣减余额。</p>
            </div>
            <div className="catalog-actions">
              <Segments label="计费币种" value={proxy.draft.aiBillingCurrency} options={currencies}
                onChange={currency => proxy.edit('aiBillingCurrency', currency)} />
              <Button className="secondary small" disabled={saving}
                title="将内置模型的单价更新为当前币种的官方参考价"
                onClick={() => {
                  proxy.edit('models', applyOfficialPricing(proxy.draft.models, proxy.draft.aiBillingCurrency))
                  notify(`已按 ${proxy.draft.aiBillingCurrency === 'USD' ? '美元 ($)' : '人民币 (¥)'} 官方参考价填充内置模型`)
                }}>
                <Sparkles size={13} />套用官方参考价
              </Button>
              <Button className="secondary small" disabled={saving} onClick={() => addModel()}>
                <Plus size={13} />新增模型
              </Button>
            </div>
          </div>

          <div className="model-catalog">
            {proxy.draft.models.map((model, index) => (
              <ModelCard key={`${model.provider}-${index}`} model={model} index={index} symbol={symbol}
                providers={proxy.draft.providers} disabled={saving}
                onChange={next => updateModel(index, next)}
                onSetDefault={() => setDefaultModel(index)}
                onDelete={() => removeModel(index)} />
            ))}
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
