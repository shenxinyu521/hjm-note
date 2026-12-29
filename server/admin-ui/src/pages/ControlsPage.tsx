import { useEffect } from 'react'
import { UserRoundPlus } from 'lucide-react'
import type { AdminRuntimeConfig, RegistrationMode } from '../../../../src/shared/contracts/sync'
import type { AdminClient } from '../api/adminClient'
import { InviteStudio } from '../components/InviteStudio'
import { SaveBar, useDraft } from '../components/settingsForm'
import { Button, LoadNotice, NumberField, PageTitle, Segments, useNotice } from '../components/ui'
import { useAction, useResource } from '../components/useRequest'
import { policyFields, policyPatch } from '../utils/runtime'

const modes: readonly { value: RegistrationMode; label: string }[] = [
  { value: 'open', label: '公开开放注册' },
  { value: 'invite_only', label: '仅限邀请码' },
  { value: 'closed', label: '暂停新注册' }
]

function RegistrationForm({ client, config, update, onDirty }: {
  client: AdminClient; config: AdminRuntimeConfig; update: (next: AdminRuntimeConfig) => void; onDirty: (dirty: boolean) => void
}) {
  const notify = useNotice()
  const registration = useAction()
  const policy = useDraft(policyFields(config), registration.setError)

  useEffect(() => { onDirty(policy.dirty) }, [policy.dirty, onDirty])
  useEffect(() => () => onDirty(false), [onDirty])

  return <form id="registration" tabIndex={-1} className="settings card" noValidate onSubmit={event => {
    event.preventDefault()
    if (!policy.dirty || registration.pending) return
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
    <fieldset className="stack" disabled={registration.pending}>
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
}

export function ControlsPage({ client, onDirty }: { client: AdminClient; onDirty: (dirty: boolean) => void }) {
  const state = useResource(() => client.getConfig(), [client])
  return <>
    <PageTitle title="注册与邀请">
      <Button className="secondary" onClick={() => document.getElementById('invites')?.focus()}>邀请码工作室</Button>
    </PageTitle>
    <LoadNotice state={state} />
    {state.data && <RegistrationForm client={client} config={state.data} update={state.setData} onDirty={onDirty} />}
    <InviteStudio client={client} />
  </>
}
