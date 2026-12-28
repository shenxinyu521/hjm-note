import { useEffect, useState } from 'react'
import { Bot, Check, UserRoundPlus } from 'lucide-react'
import type { AdminRuntimeConfig } from '../../../../src/shared/contracts/sync'
import type { AdminClient } from '../api/adminClient'
import { InviteStudio } from '../components/InviteStudio'
import {
  Badge, Button, FormError, LoadNotice, NumberField, PageTitle, Segments, Switch, TokenPresets, useNotice
} from '../components/ui'
import { useAction, useResource } from '../components/useRequest'
import { formatCny, formatTokens } from '../utils/format'
import { billingExample, policyFields, policyPatch, proxyFields, proxyPatch } from '../utils/runtime'

const modes = [
  { value: 'open', label: '公开开放注册' },
  { value: 'invite_only', label: '仅限邀请码' },
  { value: 'closed', label: '暂停新注册' }
] as const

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
  const policy = useDraft(policyFields(config), registration.setError)
  const proxy = useDraft(proxyFields(config), ai.setError)
  const example = billingExample(proxy.draft)
  const notify = useNotice()
  const saving = registration.pending || ai.pending
  const dirty = policy.dirty || proxy.dirty
  useEffect(() => { onDirty(dirty) }, [dirty, onDirty])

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
        <p>配置兼容 OpenAI 的上游服务。每日额度仅对新用户生效，修改单价不影响历史成本。</p>
        <div className="switch-row">
          <Switch label="启用云端 AI 体验代理" checked={proxy.draft.enabled}
            disabled={saving} onChange={enabled => proxy.edit('enabled', enabled)} />
          {proxy.draft.enabled ? '开启代理' : '关闭代理'}
        </div>
      </div>
      <fieldset className="stack" disabled={saving}>
        <div className="form-grid">
          <label className="field">
            上游兼容 API 地址
            <input type="url" value={proxy.draft.url} onChange={event => proxy.edit('url', event.target.value)}
              spellCheck={false} autoComplete="off" maxLength={256} placeholder="https://api.example.com/v1" />
          </label>
          <label className="field">
            模型名称
            <input value={proxy.draft.model} maxLength={128} onChange={event => proxy.edit('model', event.target.value)}
              autoComplete="off" spellCheck={false} placeholder="输入模型 ID" />
          </label>
        </div>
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
          <h3>Token 额度与计费</h3>
          <div className="quota-section">
            <NumberField label="新用户默认每日 Token 额度" unit="Token" min={0} max={500_000_000}
              value={proxy.draft.aiDefaultDailyTokenQuota} onChange={value => proxy.edit('aiDefaultDailyTokenQuota', value)} />
            <TokenPresets options={[50_000, 100_000, 200_000, 500_000]} value={proxy.draft.aiDefaultDailyTokenQuota}
              onChange={value => proxy.edit('aiDefaultDailyTokenQuota', value)} />
          </div>
          <div className="form-grid">
            <NumberField label="输出 Token 折算倍率" unit="倍" min={0.1} max={20} step={0.1} inputMode="decimal"
              aria-describedby="billing-weight-hint"
              value={proxy.draft.aiOutputTokenWeight} onChange={value => proxy.edit('aiOutputTokenWeight', value)} />
            <NumberField label="单次 Agent 任务最大步数" unit="步" min={1} max={30}
              value={proxy.draft.aiMaxStepsPerRun} onChange={value => proxy.edit('aiMaxStepsPerRun', value)} />
          </div>
          <p className="field-hint" id="billing-weight-hint">输出通常比输入更贵，1 表示按总 Token 1:1 计，3 表示输出按 3 倍折算。每次任务可设 1–30 步。</p>
          <div className="form-grid price-fields">
            <NumberField label="输入单价（¥/1M）" min={0} max={10_000} step={0.0001} inputMode="decimal"
              aria-describedby="billing-price-hint"
              value={proxy.draft.aiInputPricePerMillionCny} onChange={value => proxy.edit('aiInputPricePerMillionCny', value)} />
            <NumberField label="输出单价（¥/1M）" min={0} max={10_000} step={0.0001} inputMode="decimal"
              aria-describedby="billing-price-hint"
              value={proxy.draft.aiOutputPricePerMillionCny} onChange={value => proxy.edit('aiOutputPricePerMillionCny', value)} />
          </div>
          <p className="field-hint" id="billing-price-hint">请参考 DeepSeek、Qwen 或 GPT-4o-mini 的实际报价，按每百万 Token 的人民币价格填写。</p>
          {example && <output className="billing-example">
            <span>示例 · 输入 {formatTokens(example.input)}，输出 {formatTokens(example.output)}</span>
            <b>折算 {formatTokens(example.billed)} · 预估成本 {formatCny(example.cost)}</b>
          </output>}
        </section>
        <SaveBar dirty={proxy.dirty} error={ai.error} pending={ai.pending} reset={proxy.reset} label="保存 AI 配置" />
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
