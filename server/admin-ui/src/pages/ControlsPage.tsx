import { useEffect, useState } from 'react'
import { Bot, Check, UserRoundPlus } from 'lucide-react'
import { motion } from 'motion/react'
import type { AdminRuntimeConfig } from '../../../../src/shared/contracts/sync'
import type { AdminClient } from '../api/adminClient'
import { InviteStudio } from '../components/InviteStudio'
import {
  Badge, Button, FormError, LoadNotice, NumberField, PageTitle, Segments, SPRING_SNAPPY, useNotice
} from '../components/ui'
import { useAction, useResource } from '../components/useRequest'
import { policyFields, policyPatch, proxyFields, proxyPatch } from '../utils/runtime'

const modes = [
  { value: 'open', label: '公开开放注册' },
  { value: 'invite_only', label: '仅限邀请码' },
  { value: 'closed', label: '暂停新注册' }
] as const

function useDraft<T extends object>(defaults: T) {
  const [changes, setChanges] = useState<Partial<T>>({})
  const dirty = (Object.keys(changes) as Array<keyof T>).some(key => changes[key] !== defaults[key])
  function edit<K extends keyof T>(key: K, value: T[K]) {
    setChanges(current => {
      const next = { ...current, [key]: value }
      if (value === defaults[key]) delete next[key]
      return next
    })
  }
  return { draft: { ...defaults, ...changes }, dirty, edit, reset: () => setChanges({}) }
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
  const policy = useDraft(policyFields(config))
  const proxy = useDraft(proxyFields(config))
  const registration = useAction()
  const ai = useAction()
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
          reset={() => { policy.reset(); registration.setError('') }} label="保存策略" />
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
        <p>使用兼容 OpenAI 的上游服务，为每个账号提供每日免费次数。</p>
        <div className="switch-row">
          <Button role="switch" aria-checked={proxy.draft.enabled} aria-label="启用云端 AI 体验代理"
            className="switch" disabled={saving} onClick={() => proxy.edit('enabled', !proxy.draft.enabled)}>
            <motion.span animate={{ x: proxy.draft.enabled ? 16 : 0 }} transition={SPRING_SNAPPY} />
          </Button>
          {proxy.draft.enabled ? '开启代理' : '关闭代理'}
        </div>
      </div>
      <fieldset className="stack" disabled={saving}>
        <label className="field">
          上游兼容 API 地址
          <input type="url" value={proxy.draft.url} onChange={event => proxy.edit('url', event.target.value)}
            spellCheck={false} autoComplete="off" maxLength={256} placeholder="https://api.example.com/v1" />
        </label>
        <div className="form-grid">
          <label className="field">
            模型名称
            <input value={proxy.draft.model} maxLength={128} onChange={event => proxy.edit('model', event.target.value)}
              autoComplete="off" spellCheck={false} placeholder="输入模型 ID" />
          </label>
          <NumberField label="每账号每日免费次数" unit="次" value={proxy.draft.daily} min={0} max={10000}
            onChange={value => proxy.edit('daily', value)} />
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
        <SaveBar dirty={proxy.dirty} error={ai.error} pending={ai.pending}
          reset={() => { proxy.reset(); ai.setError('') }} label="保存 AI 配置" />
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
