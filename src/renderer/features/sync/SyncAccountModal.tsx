import { useEffect, useId, useRef, useState, type ComponentProps, type FormEvent, type ReactNode } from 'react'
import * as Dialog from '@radix-ui/react-dialog'
import {
  Check, ChevronDown, ChevronRight, Cloud, CloudOff, Eye, EyeOff, Globe2, HardDrive, Laptop, LogOut,
  Monitor, RefreshCw, ShieldCheck, Sparkles, Unplug, X, type LucideIcon
} from 'lucide-react'
import { AnimatePresence, motion, useReducedMotion } from 'motion/react'
import {
  clientLoginInputSchema, clientRegisterInputSchema, DEFAULT_CLOUD_SERVER_URL,
  type CloudDevice, type SyncApi, type SyncConnectionState
} from '../../../shared/contracts/sync'
import { SPRING_MODAL, SPRING_SNAPPY } from '../../motion'
import './sync.css'

export interface SyncModalProps {
  open: boolean
  api: SyncApi
  state: SyncConnectionState
  onClose: () => void
  onStateChange?: (state: SyncConnectionState) => void
}

export interface SyncAccountModalProps extends SyncModalProps {
  onOpenConflicts?: () => void
}

export function SyncButton({ className = '', ...props }: ComponentProps<typeof motion.button>) {
  const reduced = useReducedMotion()
  return <motion.button type="button" className={'sync-button ' + className}
    whileTap={reduced || props.disabled ? undefined : { scale: .97 }} transition={SPRING_SNAPPY} {...props} />
}

export function SyncDialog({ open, onClose, title, description, icon: Icon, wide, children }: {
  open: boolean; onClose: () => void; title: string; description: string; icon: LucideIcon
  wide?: boolean; children: ReactNode
}) {
  const reduced = useReducedMotion()
  const previous = useRef<HTMLElement | null>(null)
  const transition = reduced ? { duration: 0 } : SPRING_MODAL
  return <Dialog.Root open={open} onOpenChange={next => { if (!next) onClose() }}>
    <AnimatePresence>
      {open && <Dialog.Portal forceMount>
        <Dialog.Overlay forceMount asChild>
          <motion.div className="sync-shade" initial={{ opacity: 0 }} animate={{ opacity: 1 }}
            exit={{ opacity: 0 }} transition={transition} />
        </Dialog.Overlay>
        <Dialog.Content forceMount asChild onOpenAutoFocus={event => {
          previous.current = document.activeElement instanceof HTMLElement ? document.activeElement : null
          const first = (event.target as HTMLElement).querySelector<HTMLElement>('[data-sync-initial]')
          if (first) { event.preventDefault(); first.focus() }
        }} onCloseAutoFocus={event => {
          if (previous.current?.isConnected) {
            event.preventDefault()
            previous.current.focus({ preventScroll: true })
          }
        }} onEscapeKeyDown={event => { if (event.isComposing) event.preventDefault() }}>
          <motion.section className="sync-dialog" data-wide={wide} transition={transition}
            initial={reduced ? false : { scale: .97, y: 8, opacity: 0 }} animate={{ scale: 1, y: 0, opacity: 1 }}
            exit={reduced ? { opacity: 0 } : { scale: .98, y: 4, opacity: 0 }}>
            <header className="sync-head">
              <span className="sync-mark"><Icon size={22} /></span>
              <div className="sync-grow">
                <Dialog.Title>{title}</Dialog.Title>
                <Dialog.Description className="sync-cut" title={description}>{description}</Dialog.Description>
              </div>
              <Dialog.Close asChild><SyncButton className="sync-icon" aria-label="关闭弹窗"><X size={16} /></SyncButton></Dialog.Close>
            </header>
            {children}
          </motion.section>
        </Dialog.Content>
      </Dialog.Portal>}
    </AnimatePresence>
  </Dialog.Root>
}

export function syncMessage(error: unknown) {
  return error instanceof Error ? error.message.replace(/^Error invoking remote method .*?: (Error: )?/, '') : '操作未完成，请重试'
}

export function timeLabel(timestamp: number) {
  return new Date(timestamp).toLocaleString('zh-CN', {
    month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false
  })
}

type Action = (task: () => Promise<void>) => void

function SignIn({ api, state, busy, run, update, resetError }: {
  api: SyncApi; state: SyncConnectionState; busy: boolean; run: Action
  update: (next: SyncConnectionState) => void; resetError: () => void
}) {
  const [register, setRegister] = useState(false)
  const [visible, setVisible] = useState(false)
  const [advanced, setAdvanced] = useState(false)
  const [server, setServer] = useState(state.serverUrl || DEFAULT_CLOUD_SERVER_URL)
  const id = useId()
  const reduced = useReducedMotion()
  const transition = reduced ? { duration: 0 } : SPRING_SNAPPY
  const expand = { initial: { height: 0, opacity: 0 }, animate: { height: 'auto', opacity: 1 },
    exit: { height: 0, opacity: 0 }, transition }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const data = new FormData(event.currentTarget)
    const input = { email: data.get('email'), password: data.get('password'), serverUrl: server.trim() }
    run(async () => {
      const parsed = register ? clientRegisterInputSchema.safeParse({
        ...input, displayName: data.get('displayName') || undefined, inviteCode: data.get('inviteCode') || undefined
      }) : clientLoginInputSchema.safeParse(input)
      if (!parsed.success) {
        if (parsed.error.issues[0]?.path[0] === 'serverUrl') setAdvanced(true)
        throw new Error(parsed.error.issues[0]?.message ?? '请检查登录信息')
      }
      if (server !== state.serverUrl) await api.setServerUrl(server)
      update(register ? await api.register(parsed.data) : await api.login(parsed.data))
    })
  }

  return <form className="sync-form" onSubmit={submit} aria-busy={busy}>
    <div className="sync-toggle" role="group" aria-label="账号操作">
      {['登录', '注册'].map((label, i) => <SyncButton key={label} disabled={busy}
        aria-pressed={register === !!i} onClick={() => { setRegister(!!i); resetError() }}>
        {register === !!i && <motion.span className="sync-selected" layoutId={reduced ? undefined : id + '-mode'} transition={transition} />}
        <span>{label}</span>
      </SyncButton>)}
    </div>
    <label className="sync-field">邮箱
      <input data-sync-initial name="email" type="email" autoComplete="email" placeholder="name@example.com"
        spellCheck={false} required maxLength={180} disabled={busy} />
    </label>
    <div className="sync-field">
      <label htmlFor={id + '-password'}>密码</label>
      <div className="sync-password">
        <input name="password" id={id + '-password'} type={visible ? 'text' : 'password'}
          autoComplete={register ? 'new-password' : 'current-password'} disabled={busy} required
          minLength={register ? 8 : 1} maxLength={128} placeholder={register ? '至少 8 位字符' : '输入密码'} />
        <SyncButton className="sync-icon" aria-label={visible ? '隐藏密码' : '显示密码'}
          aria-pressed={visible} onClick={() => setVisible(!visible)}>
          {visible ? <EyeOff size={15} /> : <Eye size={15} />}
        </SyncButton>
      </div>
    </div>
    <AnimatePresence initial={false}>
      {register && <motion.div className="sync-expand" {...expand}>
        <div className="sync-pair">
          <label className="sync-field">昵称<input name="displayName" autoComplete="nickname" disabled={busy}
            placeholder="可选" maxLength={64} /></label>
          <label className="sync-field">邀请码<input name="inviteCode" autoComplete="off" disabled={busy}
            placeholder="开放注册时可留空" spellCheck={false} maxLength={64} /></label>
        </div>
      </motion.div>}
    </AnimatePresence>
    <div>
      <SyncButton className="sync-advanced" aria-expanded={advanced} aria-controls={advanced ? id + '-server' : undefined}
        onClick={() => setAdvanced(!advanced)}>
        <Globe2 size={14} />高级设置
        <motion.span initial={false} animate={{ rotate: advanced ? 180 : 0 }} transition={transition}><ChevronDown size={13} /></motion.span>
        {server !== DEFAULT_CLOUD_SERVER_URL && !advanced && <span className="sync-cut">{server}</span>}
      </SyncButton>
      <AnimatePresence initial={false}>
        {advanced && <motion.div id={id + '-server'} className="sync-expand" {...expand}>
          <label className="sync-field">服务器地址
            <input type="url" spellCheck={false} value={server} onChange={event => setServer(event.target.value)}
              placeholder={DEFAULT_CLOUD_SERVER_URL} maxLength={256} disabled={busy} required />
          </label>
          {server !== DEFAULT_CLOUD_SERVER_URL && <SyncButton className="sync-reset" disabled={busy}
            onClick={() => setServer(DEFAULT_CLOUD_SERVER_URL)}>恢复默认地址</SyncButton>}
        </motion.div>}
      </AnimatePresence>
    </div>
    <SyncButton className="sync-primary" disabled={busy} type="submit">
      {busy ? '正在连接…' : register ? '创建账号并同步' : '登录并同步'}
    </SyncButton>
    <p className="sync-note"><ShieldCheck size={14} />登录后同步当前知识库，离线时仍可在本机编辑。</p>
  </form>
}

function bytes(n: number) {
  const units = ['B', 'KB', 'MB', 'GB', 'TB']
  let i = 0
  while (n >= 1024 && i < units.length - 1) { n /= 1024; i++ }
  return Number(n.toFixed(1)) + ' ' + units[i]
}

function formatMoney(value: number, currency?: 'CNY' | 'USD') {
  const symbol = currency === 'USD' ? '$' : '¥'
  if (!Number.isFinite(value) || value <= 0) return symbol + '0.00'
  const digits = value < 0.01 ? 4 : 2
  return symbol + value.toLocaleString('zh-CN', { minimumFractionDigits: digits, maximumFractionDigits: digits })
}

function Quota({ storage, used, limit, creditBalance, creditSpentTotal, currency, unlimited }: {
  storage?: boolean; used: number; limit: number
  creditBalance?: number; creditSpentTotal?: number; currency?: 'CNY' | 'USD'; unlimited?: boolean
}) {
  const reduced = useReducedMotion()
  if (!storage && (creditBalance !== undefined || unlimited)) {
    const balance = creditBalance ?? 0
    const total = balance + (creditSpentTotal ?? 0)
    const ratio = unlimited ? 1 : total > 0 ? Math.min(1, Math.max(0, balance / total)) : 0
    const detail = unlimited ? '无上限' : '余 ' + formatMoney(balance, currency)
    return <div className="sync-quota" data-limit={!unlimited && balance <= 0}>
      <div><Sparkles size={14} /> 云端 AI 余额<span>{detail}</span></div>
      <div role="progressbar" aria-label="云端 AI 余额" aria-valuenow={Math.round(ratio * 100)} aria-valuetext={detail}>
        <motion.span initial={false} animate={{ scaleX: ratio }} transition={reduced ? { duration: 0 } : SPRING_SNAPPY} />
      </div>
    </div>
  }
  const label = storage ? '云端空间' : '今日 AI 免费额度'
  const ratio = limit > 0 ? Math.min(1, used / limit) : 0
  const detail = storage ? bytes(used) + ' / ' + bytes(limit) : used + ' / ' + limit + ' 次'
  return <div className="sync-quota" data-limit={used >= limit}>
    <div>{storage ? <HardDrive size={14} /> : <Sparkles size={14} />} {label}<span>{detail}</span></div>
    <div role="progressbar" aria-label={label} aria-valuenow={Math.round(ratio * 100)} aria-valuetext={detail}>
      <motion.span initial={false} animate={{ scaleX: ratio }} transition={reduced ? { duration: 0 } : SPRING_SNAPPY} />
    </div>
  </div>
}

function Devices({ api, state, busy, run }: Pick<SyncModalProps, 'api' | 'state'> & { busy: boolean; run: Action }) {
  const [devices, setDevices] = useState<CloudDevice[]>([])
  const [confirm, setConfirm] = useState<string>()
  const [failed, setFailed] = useState(false)
  const [reload, setReload] = useState(0)
  const current = state.device?.id
  useEffect(() => {
    let active = true
    setFailed(false)
    api.listDevices().then(list => {
      if (active) setDevices([...list].sort((a, b) => Number(b.id === current) - Number(a.id === current)
        || b.lastSeenAt - a.lastSeenAt))
    }, () => { if (active) setFailed(true) })
    return () => { active = false }
  }, [api, current, reload, state.lastSyncedAt])

  return <section className="sync-devices" aria-label="已登录设备">
    <h3>已登录设备 {devices.length > 0 && <span>{devices.length}</span>}</h3>
    {failed && <div className="sync-note">暂时无法获取设备列表
      <SyncButton disabled={busy} onClick={() => setReload(n => n + 1)}>重试</SyncButton></div>}
    {!devices.length && !failed && <p className="sync-note" role="status">正在获取设备列表…</p>}
    <ul>{devices.map(device => {
      const here = device.isCurrent || device.id === current
      const removing = confirm === device.id
      return <li key={device.id} data-confirm={removing}>
        {device.platform === 'darwin' ? <Laptop size={18} /> : <Monitor size={18} />}
        <div className="sync-grow">
          <strong className="sync-cut" title={device.name}>{device.name}</strong>
          <span>{removing ? '移除后，这台设备需要重新登录' : '最近使用 · ' + timeLabel(device.lastSeenAt)}</span>
        </div>
        {here ? <span className="sync-current"><Check size={12} />本机</span> : removing ? <>
          <SyncButton disabled={busy} onClick={() => setConfirm(undefined)}>取消</SyncButton>
          <SyncButton className="sync-danger" disabled={busy} onClick={() => run(async () => {
            await api.revokeDevice(device.id)
            setDevices(list => list.filter(item => item.id !== device.id))
            setConfirm(undefined)
          })}>确认移除</SyncButton>
        </> : <SyncButton disabled={busy} className="sync-remove" aria-label={'移除设备 ' + device.name}
          onClick={() => setConfirm(device.id)}><Unplug size={13} />移除</SyncButton>}
      </li>
    })}</ul>
  </section>
}

function AccountContent({ api, state: supplied, onStateChange, onOpenConflicts }: SyncAccountModalProps) {
  const [state, setState] = useState(supplied)
  const [busy, setBusy] = useState(false)
  const [logout, setLogout] = useState(false)
  const [error, setError] = useState('')
  const reduced = useReducedMotion()
  useEffect(() => { setState(supplied) }, [supplied])
  const { user, status, lastSyncedAt, conflictCount, pendingCount } = state
  const syncing = status === 'syncing'
  const update = (next: SyncConnectionState) => {
    setState(next)
    setLogout(false)
    onStateChange?.(next)
  }
  const run: Action = task => {
    if (busy) return
    setBusy(true)
    setError('')
    task().catch(reason => setError(syncMessage(reason))).finally(() => setBusy(false))
  }
  const activity = syncing ? '正在同步…' : status === 'offline' ? '离线本地模式'
    : pendingCount ? '待同步 ' + pendingCount + ' 项' : lastSyncedAt ? '上次同步 · ' + timeLabel(lastSyncedAt) : '等待首次同步'
  const message = error || state.lastError
  return <div className="sync-content">
    <AnimatePresence mode="wait" initial={false}>
      <motion.div key={user?.id ?? 'login'} initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}
        transition={reduced ? { duration: 0 } : SPRING_SNAPPY}>
        {user ? <div className="sync-account">
          <div className="sync-identity">
            <span className="sync-avatar">{Array.from(user.displayName || user.email)[0]?.toUpperCase()}</span>
            <div className="sync-grow">
              <strong className="sync-cut">{user.displayName || user.email}</strong>
              <span className="sync-cut">{user.email}</span>
            </div>
            <SyncButton className="sync-secondary" data-sync-initial disabled={busy || syncing}
              onClick={() => run(async () => update(await api.syncNow()))}>
              <RefreshCw size={14} className={syncing ? 'sync-spin' : undefined} />{syncing ? '同步中' : '立即同步'}
            </SyncButton>
          </div>
          <div className="sync-quotas">
            <Quota storage used={user.storageUsedBytes} limit={user.storageQuotaBytes} />
            <Quota used={user.aiDailyUsed} limit={user.aiDailyQuota}
              creditBalance={user.aiCreditBalance} creditSpentTotal={user.aiCreditSpentTotal}
              currency={user.aiBillingCurrency} unlimited={user.aiUnlimited} />
          </div>
          <div className="sync-activity" role="status">
            {status === 'offline' ? <CloudOff size={14} /> : <Cloud size={14} />}{activity}
            {!!conflictCount && onOpenConflicts && <SyncButton onClick={onOpenConflicts}>
              查看 {conflictCount} 处冲突<ChevronRight size={13} /></SyncButton>}
          </div>
          <Devices api={api} state={state} run={run} busy={busy} />
          <div className="sync-signout">
            {logout ? <>
              <span className="sync-grow">退出后保留本机内容，暂停同步。</span>
              <SyncButton disabled={busy} onClick={() => setLogout(false)}>取消</SyncButton>
              <SyncButton className="sync-danger" disabled={busy}
                onClick={() => run(async () => update(await api.logout()))}>确认退出</SyncButton>
            </> : <SyncButton disabled={busy} onClick={() => setLogout(true)}><LogOut size={14} />退出登录</SyncButton>}
          </div>
        </div> : <SignIn api={api} state={state} busy={busy} run={run} update={update} resetError={() => setError('')} />}
      </motion.div>
    </AnimatePresence>
    {message && <p className="sync-error" role="alert">{message}</p>}
  </div>
}

export function SyncAccountModal(props: SyncAccountModalProps) {
  return <SyncDialog open={props.open} onClose={props.onClose} icon={Cloud} title="HJM·Cloud"
    description={props.state.user ? props.state.serverUrl : '在不同设备间同步你的知识库'}>
    <AccountContent {...props} />
  </SyncDialog>
}
