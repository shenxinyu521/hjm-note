import { useEffect, useState } from 'react'
import { AnimatePresence } from 'motion/react'
import { AdminClient, type AdminIdentity } from './api/adminClient'
import { AdminShell } from './components/AdminShell'
import { LoginView } from './components/LoginView'
import { NoticeProvider } from './components/ui'

function tabStorage() {
  try { return window.sessionStorage } catch { return undefined }
}

export function App() {
  const [theme, setTheme] = useState(document.documentElement.dataset.theme ?? 'warm-paper')
  const [identity, setIdentity] = useState<AdminIdentity | null>(null)
  const [restoring, setRestoring] = useState(true)
  const [message, setMessage] = useState('')
  const [client] = useState(() => new AdminClient({
    storage: tabStorage(),
    onSessionChange(next, reason) {
      setIdentity(next)
      setMessage(reason ?? '')
    }
  }))

  useEffect(() => {
    void client.restore().catch(() => {
      // The client already cleared the expired credentials and delivered a login message.
    }).finally(() => setRestoring(false))
  }, [client])

  function toggleTheme() {
    const next = theme === 'warm-paper' ? 'deep-obsidian' : 'warm-paper'
    document.documentElement.dataset.theme = next
    setTheme(next)
    try { localStorage.setItem('hjm.cloud.theme', next) } catch { /* The in-page preference still works. */ }
  }

  async function logout() {
    try { await client.logout() } catch {
      setMessage('本机已退出，未能确认云端设备是否已注销。')
    }
  }

  const appearance = { dark: theme === 'deep-obsidian', toggleTheme }
  if (restoring) return <div className="login-viewport" role="status">正在验证管理员身份…</div>

  return <NoticeProvider>
    <AnimatePresence mode="wait" initial={false}>
      {identity
        ? <AdminShell key={identity.user.id} client={client} identity={identity} logout={logout} {...appearance} />
        : <LoginView key="login" client={client} message={message} {...appearance} />}
    </AnimatePresence>
  </NoticeProvider>
}
