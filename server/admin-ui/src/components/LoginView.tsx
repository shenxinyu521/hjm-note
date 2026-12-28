import { ArrowRight, LockKeyhole, Mail, ShieldCheck } from 'lucide-react'
import { motion, useReducedMotion } from 'motion/react'
import type { AdminClient } from '../api/adminClient'
import { BrandMark, ThemeButton, type Appearance } from './Brand'
import { Button, FormError, PasswordField, SPRING_MODAL } from './ui'
import { useAction } from './useRequest'

function PaperLines() {
  return <svg className="paper-lines" viewBox="0 0 1600 640" preserveAspectRatio="none" fill="none" aria-hidden>
    {Array.from({ length: 27 }, (_, i) => <path key={i}
      d={`M-20 ${68 + i * 13} C320 ${55 + i * 9} 550 ${570 + i * 3} 800 ${444 + i * 6}
          S1260 ${28 + i * 9} 1620 ${188 + i * 12}`} />)}
  </svg>
}

export function LoginView({ client, message, ...appearance }: Appearance & { client: AdminClient; message: string }) {
  const action = useAction()
  const reduce = useReducedMotion()
  return <motion.main className="login-viewport" exit={{ opacity: 0 }} transition={SPRING_MODAL}>
    <PaperLines />
    <ThemeButton {...appearance} />
    <motion.div className="login-card" initial={{ opacity: 0, y: reduce ? 0 : 8 }} animate={{ opacity: 1, y: 0 }}
      transition={SPRING_MODAL}>
      <div className="login-brand">
        <BrandMark />
        <h1>HJM·NOTE</h1>
        <p>HJM·Cloud 管理台</p>
      </div>
      <form className="stack" noValidate onSubmit={event => {
        event.preventDefault()
        const form = new FormData(event.currentTarget)
        void action.run(async () => {
          await client.login({ email: String(form.get('email') ?? ''), password: String(form.get('password') ?? '') })
        })
      }}>
        <label className="field">
          管理员邮箱
          <span className="input-shell">
            <Mail size={16} />
            <input type="email" name="email" autoComplete="username" placeholder="name@example.com"
              spellCheck={false} autoCapitalize="none" required maxLength={180} />
          </span>
        </label>
        <PasswordField label="密码" name="password" autoComplete="current-password"
          icon={<LockKeyhole size={16} />} placeholder="输入管理员密码" />
        <FormError message={action.error || message} />
        <Button className="primary" type="submit" disabled={action.pending}>
          {action.pending ? '正在验证身份…' : '登录管理台'} <ArrowRight size={16} />
        </Button>
      </form>
      <div className="login-origin"><ShieldCheck size={14} />{location.host}</div>
    </motion.div>
  </motion.main>
}
