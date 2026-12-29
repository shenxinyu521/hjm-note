import { useRef, useState } from 'react'
import { Globe, Laptop, Monitor, MonitorOff } from 'lucide-react'
import type { AdminUserRow, CloudDevice, DevicePlatform } from '../../../../src/shared/contracts/sync'
import type { AdminClient, AdminIdentity } from '../api/adminClient'
import { currencySymbol, formatBytes, formatDate, formatMoney, formatRelativeTime } from '../utils/format'
import { quotaChanges, quotaFields } from '../utils/quota'
import { ConfirmDialog, Overlay } from './Overlay'
import { NotificationComposer } from './NotificationComposer'
import { Badge, Button, FormError, LoadNotice, NumberField, PasswordField, Switch, useNotice } from './ui'
import { useAction, useResource } from './useRequest'

export type UserAction = 'quota' | 'password' | 'devices' | 'status' | 'message'

interface ActionProps {
  client: AdminClient
  identity: AdminIdentity
  row: AdminUserRow
  close: () => void
  updated: (patch: Partial<AdminUserRow>) => void
}

const presets = [
  { label: '500 MB', mb: 500 }, { label: '2 GB', mb: 2048 }, { label: '5 GB', mb: 5120 }, { label: '10 GB', mb: 10240 }
]

const creditTopUpPresets = [5, 10, 20, 50] as const

function QuotaDialog({ client, row, close, updated }: ActionProps) {
  const [draft, setDraft] = useState(() => quotaFields(row))
  const [custom, setCustom] = useState(!presets.some(preset => preset.mb === Number(draft.storage)))
  const field = useRef<HTMLInputElement>(null)
  const action = useAction()
  const notify = useNotice()
  const currency = row.aiBillingCurrency ?? 'CNY'
  const symbol = currencySymbol(currency)
  const { patch, error, balanceAfter, clamped } = quotaChanges(row, draft)
  const canSave = Object.keys(patch).length > 0 && !action.pending
  function edit(changes: Partial<typeof draft>) {
    action.setError('')
    setDraft(current => ({ ...current, ...changes }))
  }
  return <Overlay title="调整余额与配额" description={row.email} close={close} pending={action.pending}>
    <form className="quota-form" noValidate onSubmit={event => {
      event.preventDefault()
      if (!canSave) return
      void action.run(async () => {
        const saved = await client.updateUser(row.id, patch)
        const { aiCreditBalanceDelta, ...changes } = patch
        if (aiCreditBalanceDelta && balanceAfter !== null) changes.aiCreditBalance = balanceAfter
        updated(saved ?? changes)
        notify('用户余额与配额已更新')
        close()
      })
    }}>
      <fieldset disabled={action.pending}>
        <div className="quota-section">
          <div className="quota-switch">
            <div>
              <b>AI 无上限</b>
              <p className="hint">{draft.unlimited ? '仍记录真实消费与缓存命中，不扣减账户余额。' : '按输入、缓存命中与输出三段单价扣减账户余额。'}</p>
            </div>
            <Switch label="AI 无上限" checked={draft.unlimited} onChange={unlimited => edit({ unlimited })} />
          </div>
        </div>
        <div className="quota-section">
          <NumberField label={`账户余额调整（${symbol}）`} type="text" inputMode="decimal" unit={symbol}
            placeholder="正数充值，负数扣减（如 5 或 -2）"
            value={draft.creditDelta} onChange={creditDelta => edit({ creditDelta })} aria-describedby="credit-balance" />
          <div className="preset-list token-presets" role="group" aria-label="快捷充值金额">
            {creditTopUpPresets.map(amount => <Button key={amount} className="secondary small"
              aria-pressed={Number(draft.creditDelta) === amount}
              onClick={() => edit({ creditDelta: String(amount) })}>
              +{symbol}{amount}
            </Button>)}
          </div>
          <output id="credit-balance" className="hint" aria-live="polite">
            当前余额 {formatMoney(row.aiCreditBalance ?? 0, currency)} · 调整后 <b className="accent-text">
              {balanceAfter !== null ? formatMoney(balanceAfter, currency) : '—'}
            </b>
            {clamped && <span className="danger-text">（扣减超出余额，将归零）</span>}
          </output>
        </div>
        <div className="quota-section">
          <NumberField label="存储配额" unit="MB" min={0} max={512000} ref={field} value={draft.storage}
            onChange={storage => { edit({ storage }); setCustom(true) }} />
          <div role="group" aria-label="快捷配额" className="preset-list">
            {presets.map(({ mb, label }) => <Button className="secondary small" key={mb}
              aria-pressed={!custom && Number(draft.storage) === mb} onClick={() => {
                edit({ storage: String(mb) })
                setCustom(false)
              }}>{label}</Button>)}
            <Button className="secondary small" aria-pressed={custom}
              onClick={() => { setCustom(true); field.current?.select() }}>自定义</Button>
          </div>
          <p className="hint">已用 {formatBytes(row.storageUsedBytes)} · 最高 500 GB
            {patch.storageQuotaBytes !== undefined && patch.storageQuotaBytes < row.storageUsedBytes &&
              <span className="danger-text">，新配额低于当前用量</span>}
          </p>
        </div>
      </fieldset>
      <FormError message={error || action.error} />
      <div className="dialog-actions">
        <Button className="secondary" onClick={close} disabled={action.pending}>取消</Button>
        <Button className="primary" type="submit" disabled={!canSave}>{action.pending ? '保存中…' : '保存配额'}</Button>
      </div>
    </form>
  </Overlay>
}

function PasswordDialog({ client, row, close, updated }: ActionProps) {
  const action = useAction()
  const notify = useNotice()
  return <Overlay title="重置密码" description={row.email} close={close} pending={action.pending}>
    <form className="stack" noValidate onSubmit={event => {
      event.preventDefault()
      const password = String(new FormData(event.currentTarget).get('password') ?? '')
      void action.run(async () => {
        await client.resetPassword(row.id, password)
        updated({ deviceCount: 0 })
        notify('密码已重置，所有旧设备已退出')
        close()
      })
    }}>
      <PasswordField name="password" label="新密码" minLength={8} placeholder="8–128 位字符" />
      <p className="dialog-copy">重置后，该账号的所有设备将立即退出，需要使用新密码重新登录。</p>
      <FormError message={action.error} />
      <div className="dialog-actions">
        <Button className="secondary" onClick={close} disabled={action.pending}>取消</Button>
        <Button className="destructive" type="submit" disabled={action.pending}>
          {action.pending ? '重置中…' : '重置并退出所有设备'}
        </Button>
      </div>
    </form>
  </Overlay>
}

function StatusDialog({ client, row, close, updated }: ActionProps) {
  const action = useAction()
  const notify = useNotice()
  const ban = row.status === 'active'
  return <ConfirmDialog title={ban ? '封禁此账号？' : '解除封禁？'} description={row.email}
    danger={ban} action={ban ? '确认封禁' : '确认解封'} close={close} pending={action.pending} error={action.error}
    onAccept={() => void action.run(async () => {
      const status = ban ? 'banned' : 'active'
      await client.updateUser(row.id, { status })
      updated({ status, ...(ban && { deviceCount: 0 }) })
      notify(ban ? '用户已封禁，所有设备已退出' : '已解除封禁')
      close()
    })}>
    {ban ? '封禁将立即吊销该用户所有 Mac 设备登录态，其他已登录设备也会退出。解封前，该账号无法再次登录。'
      : '解封后，该用户可以重新登录。原有设备的登录态不会自动恢复。'}
  </ConfirmDialog>
}

const platforms: Record<DevicePlatform, string> = { darwin: 'macOS', win32: 'Windows', linux: 'Linux', web: '网页端' }

function DeviceDrawer({ client, identity, row, close, updated }: ActionProps) {
  const state = useResource(() => client.getDevices(row.id), [client, row.id])
  const action = useAction()
  const notify = useNotice()
  const [revoking, setRevoking] = useState('')

  function revoke(device: CloudDevice) {
    setRevoking(device.id)
    void action.run(async () => {
      await client.revokeDevice(row.id, device.id)
      const remaining = state.data?.filter(item => item.id !== device.id) ?? []
      state.setData(remaining)
      updated({ deviceCount: remaining.length })
      notify(`已踢出 ${device.name}`)
    })
  }

  return <Overlay title="设备清单" variant="drawer" description={row.email} close={close} pending={action.pending}>
    <div className="stack">
      <LoadNotice state={state} />
      <FormError message={action.error} />
      {state.data && <p className="muted">已登录 {state.data.length} 台设备</p>}
      {state.data?.length === 0 && <div className="empty"><MonitorOff size={24} />暂无已登录设备</div>}
      {state.data?.map(device => {
        const Icon = device.platform === 'web' ? Globe : device.platform === 'darwin' ? Laptop : Monitor
        const current = device.id === identity.device.id || (row.id === identity.user.id && device.isCurrent)
        return <div className="device" key={device.id}>
          <Icon size={20} />
          <div className="min-w-0 grow">
            <h3>{device.name}</h3>
            <p className="hint" title={formatDate(device.lastSeenAt)}>
              {platforms[device.platform]} · {formatRelativeTime(device.lastSeenAt)}活跃
            </p>
            <p className="hint">登录于 {formatDate(device.createdAt)}</p>
          </div>
          {current ? <Badge tone="accent">当前设备</Badge>
            : <Button className="small secondary danger-text" disabled={action.pending} onClick={() => revoke(device)}>
              {action.pending && revoking === device.id ? '踢出中…' : '踢出'}
            </Button>}
        </div>
      })}
    </div>
  </Overlay>
}

export function UserActions({ action, ...props }: ActionProps & { action: UserAction }) {
  switch (action) {
    case 'quota': return <QuotaDialog {...props} />
    case 'message': return <NotificationComposer scope="user" client={props.client} target={props.row} close={props.close} />
    case 'status': return <StatusDialog {...props} />
    case 'password': return <PasswordDialog {...props} />
    case 'devices': return <DeviceDrawer {...props} />
  }
}
