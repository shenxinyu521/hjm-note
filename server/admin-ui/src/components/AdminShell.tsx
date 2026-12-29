import { useEffect, useRef, useState } from 'react'
import { Command } from 'cmdk'
import { AnimatePresence, motion, useReducedMotion } from 'motion/react'
import {
  Activity, Bell, Bot, ChevronsRight, Cloud, Copy, DatabaseBackup, History, LayoutDashboard, LogOut, Mail,
  MessageSquareText, Moon, Package, PanelLeftClose, PanelLeftOpen, RefreshCw, Search, Settings2, ShieldCheck,
  Sun, Ticket, Trash2, UsersRound, type LucideIcon
} from 'lucide-react'
import type { AdminClient, AdminIdentity } from '../api/adminClient'
import { AiSettingsPage } from '../pages/AiSettingsPage'
import { ControlsPage } from '../pages/ControlsPage'
import { FeedbackPage } from '../pages/FeedbackPage'
import { NotificationsPage } from '../pages/NotificationsPage'
import { OpsAuditPage } from '../pages/OpsAuditPage'
import { OverviewPage } from '../pages/OverviewPage'
import { UpdatesPage } from '../pages/UpdatesPage'
import { UsersPage } from '../pages/UsersPage'
import { BrandMark, ThemeButton, type Appearance } from './Brand'
import { ConfirmDialog, Overlay } from './Overlay'
import { Avatar, Button, IconButton, SPRING_PANEL, SPRING_SNAPPY } from './ui'

const groups = [
  { heading: '运营概览', sections: [
    { page: 'overview', label: '总览仪表盘', short: '总览', Icon: LayoutDashboard },
    { page: 'users', label: '用户与配额', short: '用户', Icon: UsersRound },
    { page: 'feedback', label: '问题反馈', short: '反馈', Icon: MessageSquareText },
    { page: 'notifications', label: '消息通知', short: '通知', Icon: Bell }
  ] },
  { heading: '系统配置', sections: [
    { page: 'ai', label: 'AI 与模型', short: 'AI', Icon: Bot },
    { page: 'updates', label: '版本与更新', short: '更新', Icon: Package },
    { page: 'controls', label: '注册与邀请', short: '注册', Icon: Ticket },
    { page: 'ops', label: '运维与审计', short: '审计', Icon: Activity }
  ] }
] as const

type Page = typeof groups[number]['sections'][number]['page']
type Route = { page: Page; target?: string }
type Destination = Route | 'logout'

interface ShellProps extends Appearance {
  client: AdminClient
  identity: AdminIdentity
  logout: () => Promise<void>
}

function Palette({ close, navigate, dark, toggleTheme }: Appearance & {
  close: () => void
  navigate: (to: Destination) => void
}) {
  const shortcuts: Array<Route & { label: string; Icon: LucideIcon }> = [
    { label: '查看 Token 成本与高消耗用户排行', Icon: Activity, page: 'overview', target: 'token-ranking' },
    { label: '调整用户 Token 额度、无上限与加油包', Icon: UsersRound, page: 'users', target: 'user-search' },
    { label: '查找用户 · 调整配额、封禁、重置密码或踢出设备', Icon: Search, page: 'users', target: 'user-search' },
    { label: '查找用户并发送站内信', Icon: Mail, page: 'users', target: 'user-search' },
    { label: '搜索、处理与回复反馈工单', Icon: MessageSquareText, page: 'feedback', target: 'feedback-search' },
    { label: '发布全站公告', Icon: Bell, page: 'notifications', target: 'announcement-title' },
    { label: '查看已读统计或撤回通知', Icon: History, page: 'notifications', target: 'notification-history' },
    { label: '立即同步 GitHub', Icon: RefreshCw, page: 'updates', target: 'updates-sync' },
    { label: '复制加速 Feed 地址', Icon: Copy, page: 'updates', target: 'updates-feed' },
    { label: '发布治理策略 · 暂停推送、锁定版本与更新公告', Icon: Settings2, page: 'updates', target: 'updates-policy' },
    { label: '查看客户端版本分布与清理更新缓存', Icon: Trash2, page: 'updates', target: 'updates-cache' },
    { label: '修改注册策略与默认配额', Icon: Settings2, page: 'controls', target: 'registration' },
    { label: '批量生成邀请码', Icon: Ticket, page: 'controls', target: 'invites' },
    { label: '配置云端 AI 渠道与模型目录', Icon: Bot, page: 'ai', target: 'ai-proxy' },
    { label: '配置计费币种、默认余额与 Agent 步数', Icon: Settings2, page: 'ai', target: 'token-billing' },
    { label: '在线热备份数据库', Icon: DatabaseBackup, page: 'ops', target: 'backup' },
    { label: '清理孤儿附件', Icon: Trash2, page: 'ops', target: 'gc' },
    { label: '查看审计日志', Icon: History, page: 'ops', target: 'audit' }
  ]

  return <Overlay title="命令面板" variant="palette" close={close}>
    <Command label="命令面板" loop>
      <div className="command-search">
        <Search size={17} /><Command.Input placeholder="搜索页面或操作…" /><kbd>Esc</kbd>
      </div>
      <Command.List>
        <Command.Empty>没有匹配的命令</Command.Empty>
        {groups.map(({ heading, sections }) => <Command.Group key={heading} heading={heading}>
          {sections.map(({ page, label, Icon }) => <Command.Item key={page} onSelect={() => navigate({ page })}>
            <Icon size={16} />{label}
          </Command.Item>)}
        </Command.Group>)}
        <Command.Group heading="管理操作">
          {shortcuts.map(({ page, target, label, Icon }) =>
            <Command.Item key={label} onSelect={() => navigate({ page, target })}>
              <Icon size={16} />{label}
            </Command.Item>)}
        </Command.Group>
        <Command.Group heading="偏好与账号">
          <Command.Item onSelect={() => { close(); toggleTheme() }}>
            {dark ? <Sun size={16} /> : <Moon size={16} />}切换至{dark ? '暖纸浅色' : '深黑曜石'}
          </Command.Item>
          <Command.Item onSelect={() => navigate('logout')}><LogOut size={16} />安全退出</Command.Item>
        </Command.Group>
      </Command.List>
    </Command>
  </Overlay>
}

export function AdminShell({ client, identity, logout, ...appearance }: ShellProps) {
  const [route, setRoute] = useState<Route>({ page: 'overview' })
  const [collapsed, setCollapsed] = useState(() => matchMedia('(max-width: 960px)').matches)
  const [palette, setPalette] = useState(false)
  const [dirty, setDirty] = useState(false)
  const [openCount, setOpenCount] = useState(0)
  const viewingFeedback = route.page === 'feedback'
  const [destination, setDestination] = useState<Destination | null>(null)
  const [leaving, setLeaving] = useState(false)
  const main = useRef<HTMLElement>(null)
  const reduce = useReducedMotion()
  const { user } = identity

  useEffect(() => {
    // The ticket list owns the count while mounted. Ignore late badge requests from other pages.
    if (viewingFeedback) return
    let current = true
    function refreshCount() {
      void client.listFeedback({ page: 1, pageSize: 1 }).then(result => {
        if (current) setOpenCount(result.openCount)
      }).catch(() => { /* Older servers may not expose the feedback API yet. */ })
    }
    refreshCount()
    window.addEventListener('focus', refreshCount)
    return () => {
      current = false
      window.removeEventListener('focus', refreshCount)
    }
  }, [client, viewingFeedback])

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k' && !event.isComposing) {
        event.preventDefault()
        if (!document.querySelector('[role="dialog"], [role="menu"]')) setPalette(true)
      }
    }
    const compact = matchMedia('(max-width: 960px)')
    const onResize = () => setCollapsed(compact.matches)
    compact.addEventListener('change', onResize)
    window.addEventListener('keydown', onKeyDown)
    return () => {
      window.removeEventListener('keydown', onKeyDown)
      compact.removeEventListener('change', onResize)
    }
  }, [])

  useEffect(() => {
    const target = route.target
    if (!target) {
      main.current?.scrollTo(0, 0)
      return
    }
    // The selected command may point inside an asynchronously loaded card.
    const focus = () => {
      const element = document.getElementById(target)
      if (!element || element.matches(':disabled') || document.querySelector('[role="dialog"]')) return
      observer.disconnect()
      element.scrollIntoView({ block: 'nearest' })
      element.focus({ preventScroll: true })
    }
    const observer = new MutationObserver(focus)
    observer.observe(document.body, { childList: true, subtree: true, attributeFilter: ['disabled'] })
    focus()
    return () => observer.disconnect()
  }, [route])

  function open(to: Destination) {
    setDestination(null)
    if (to === 'logout') {
      setLeaving(true)
      void logout()
    } else {
      setRoute(to)
    }
  }

  function navigate(to: Destination) {
    setPalette(false)
    if (dirty && (to === 'logout' || to.page !== route.page)) setDestination(to)
    else open(to)
  }

  return <motion.div className="shell" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}
    transition={SPRING_PANEL} inert={leaving}>
    <motion.aside className="rail" data-collapsed={collapsed} initial={false}
      animate={{ width: collapsed ? 68 : 224 }} transition={reduce ? { duration: 0 } : SPRING_PANEL}>
      <div className="rail-brand">
        <BrandMark /><span className="rail-label">HJM·Cloud</span>
      </div>
      <Button className="command-trigger" onClick={() => setPalette(true)} title="命令面板" aria-label="打开命令面板">
        <Search size={16} /><span className="rail-label grow">搜索命令</span><kbd className="rail-label">⌘K</kbd>
      </Button>
      <nav aria-label="管理台导航">
        {groups.map(({ heading, sections }) => <div className="rail-group" role="group" aria-label={heading} key={heading}>
          <span className="rail-label rail-heading" aria-hidden>{heading}</span>
          {sections.map(({ page, label, short, Icon }) => {
            const count = page === 'feedback' ? openCount : 0
            return <Button key={page} title={count ? `${label} · ${count} 条未处理` : label} aria-label={label}
              aria-current={route.page === page ? 'page' : undefined} aria-describedby={count ? 'open-count' : undefined}
              className="plain rail-link" onClick={() => navigate({ page })}>
              {route.page === page && <motion.span className="rail-indicator" layoutId="active-page" transition={SPRING_SNAPPY} />}
              <Icon size={17} /><span className="rail-label">{label}</span><span className="rail-short">{short}</span>
              {count > 0 && <span className="rail-count" id="open-count">
                <span aria-hidden>{count > 99 ? '99+' : count}</span><span className="sr-only">{count} 条未处理</span>
              </span>}
            </Button>
          })}
        </div>)}
      </nav>
      <div className="rail-footer">
        <ShieldCheck size={16} />
        <span className="rail-label">管理控制台</span>
        <span className="rail-label version">v1.5</span>
      </div>
    </motion.aside>
    <div className="workspace">
      <header className="topbar">
        <IconButton className="rail-toggle" label={collapsed ? '展开导航' : '收起导航'} onClick={() => setCollapsed(!collapsed)}>
          {collapsed ? <PanelLeftOpen size={17} /> : <PanelLeftClose size={17} />}
        </IconButton>
        <IconButton className="mobile-search" label="搜索命令" onClick={() => setPalette(true)}><Search size={17} /></IconButton>
        <span className="origin"><Cloud size={16} /><span className="truncate">{location.host}</span></span>
        <div className="grow" />
        <ThemeButton {...appearance} />
        <div className="account" title={user.email}>
          <Avatar name={user.displayName || user.email} />
          <div className="min-w-0"><span className="truncate block">{user.displayName || user.email}</span>
            <small>管理员</small></div>
        </div>
        <IconButton label="安全退出" onClick={() => navigate('logout')}><LogOut size={16} /></IconButton>
      </header>
      <main className="content" ref={main}>
        <motion.div key={route.page} className="page" initial={{ y: reduce ? 0 : 4, opacity: 0 }}
          animate={{ y: 0, opacity: 1 }} transition={SPRING_PANEL}>
          {route.page === 'overview' && <OverviewPage client={client}
            navigate={(page, target) => navigate({ page, target })} />}
          {route.page === 'users' && <UsersPage client={client} identity={identity} />}
          {route.page === 'feedback' && <FeedbackPage client={client} onOpenCountChange={setOpenCount} />}
          {route.page === 'notifications' && <NotificationsPage client={client} onDirty={setDirty} />}
          {route.page === 'ai' && <AiSettingsPage client={client} onDirty={setDirty} />}
          {route.page === 'updates' && <UpdatesPage client={client} onDirty={setDirty} />}
          {route.page === 'controls' && <ControlsPage client={client} onDirty={setDirty} />}
          {route.page === 'ops' && <OpsAuditPage client={client} />}
        </motion.div>
      </main>
    </div>
    <AnimatePresence>
      {palette && <Palette key="commands" close={() => setPalette(false)} navigate={navigate} {...appearance} />}
      {destination && <ConfirmDialog key="discard" title="放弃未保存的更改？" action="放弃更改并离开" danger
        close={() => setDestination(null)} onAccept={() => { setDirty(false); open(destination) }}>
        当前页面还有未保存的修改。离开后，这些修改将丢失。
      </ConfirmDialog>}
    </AnimatePresence>
    {leaving && <div className="veil signing-out"><ChevronsRight size={16} />正在安全退出…</div>}
  </motion.div>
}
