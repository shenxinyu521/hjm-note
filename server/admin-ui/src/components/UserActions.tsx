import { useRef, useState } from 'react'
import { Globe, Laptop, Monitor, MonitorOff } from 'lucide-react'
import type { AdminUserRow, CloudDevice, DevicePlatform } from '../../../../src/shared/contracts/sync'
import type { AdminClient, AdminIdentity } from '../api/adminClient'
import { formatBytes, formatDate, formatRelativeTime, MB } from '../utils/format'
import { ConfirmDialog, Overlay } from './Overlay'
import { Badge, Button, FormError, LoadNotice, NumberField, PasswordField, useNotice } from './ui'
import { useAction, useResource } from './useRequest'

export type UserAction = 'quota' | 'password' | 'devices' | 'status'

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

function QuotaDialog({ client, row, close, updated }: ActionProps) {
  const [storage, setStorage] = useState(String(row.storageQuotaBytes / MB))
  const [daily, setDaily] = useState(String(row.aiDailyQuota))
  const [custom, setCustom] = useState(!presets.some(preset => preset.mb === Number(storage)))
  const field = useRef<HTMLInputElement>(null)
  const action = useAction()
  const notify = useNotice()
  const bytes = Math.round(Number(storage) * MB)
  const validStorage = !!storage && Number(storage) >= 0 && bytes <= 500 * 1024 * MB
  const validDaily = !!daily && Number.isInteger(Number(daily)) && Number(daily) >= 0 && Number(daily) <= 100_000
  return <Overlay title="调整配额" description={row.email} close={close} pending={action.pending}>
    <form className="stack" noValidate onSubmit={event => {
      event.preventDefault()
      if (!validStorage || !validDaily) return action.setError('请输入有效的存储配额和 AI 每日次数')
      void action.run(async () => {
        const patch = { storageQuotaBytes: bytes, aiDailyQuota: Number(daily) }
        await client.updateUser(row.id, patch)
        updated(patch)
        notify('用户配额已更新')
        close()
      })
    }}>
      <div role="group" aria-label="快捷配额" className="preset-list">
        {presets.map(({ mb, label }) => <Button className="secondary small" key={mb}
          aria-pressed={!custom && Number(storage) === mb} onClick={() => {
            setStorage(String(mb))
            setCustom(false)
          }}>{label}</Button>)}
        <Button className="secondary small" aria-pressed={custom}
          onClick={() => { setCustom(true); field.current?.select() }}>自定义</Button>
      </div>
      <NumberField label="存储配额" unit="MB" min={0} max={512000} ref={field} value={storage}
        onChange={value => { setStorage(value); setCustom(true) }} />
      <p className="field-hint">已用 {formatBytes(row.storageUsedBytes)} · 最高 500 GB
        {validStorage && bytes < row.storageUsedBytes && <span className="danger-text">，新配额低于当前用量</span>}
      </p>
      <NumberField label="AI 每日限额" unit="次" value={daily} onChange={setDaily} min={0} max={100000} />
      <p className="field-hint">0–100,000 次，设为 0 将停用该账号的免费调用。</p>
      <FormError message={action.error} />
      <div className="dialog-actions">
        <Button className="secondary" onClick={close} disabled={action.pending}>取消</Button>
        <Button className="primary" type="submit" disabled={action.pending}>{action.pending ? '保存中…' : '保存配额'}</Button>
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
    case 'status': return <StatusDialog {...props} />
    case 'password': return <PasswordDialog {...props} />
    case 'devices': return <DeviceDrawer {...props} />
  }
}
