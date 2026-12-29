import { useId } from 'react'
import { ArrowUpCircle, Check, CircleAlert, CloudLightning, GitBranch } from 'lucide-react'
import { AnimatePresence, motion } from 'motion/react'
import type { UpdateSourceMode } from '../../../shared/contracts/community'
import type { UpdateState } from '../../../shared/contracts/desktop'
import { Choice, useCommunityMotion } from './ui'
import './community.css'

export interface UpdateSourceSettingProps {
  value: UpdateSourceMode
  disabled?: boolean
  onChange: (next: UpdateSourceMode) => void
}

const sources = [
  { id: 'cloud', Icon: CloudLightning, title: '官方加速通道（推荐）', hint: '经由 HJM·Cloud 国内直连加速，支持增量差分更新' },
  { id: 'github', Icon: GitBranch, title: 'GitHub Releases（备用）', hint: '直连 GitHub 官方发布页，适合海外网络环境' }
] as const

export function UpdateSourceSetting({ value, disabled, onChange }: UpdateSourceSettingProps) {
  const id = useId()
  return <div className="cm-sources no-drag" role="radiogroup" aria-label="更新源" aria-disabled={disabled}>
    {sources.map(({ id: mode, Icon, title, hint }) =>
      <Choice key={mode} name={id} label={title} checked={value === mode} disabled={disabled}
        onChange={() => onChange(mode)}>
        <Icon size={18} aria-hidden />
        <span><strong>{title}</strong><span className="cm-caption">{hint}</span></span>
        <span className="cm-radio" aria-hidden>{value === mode && <Check size={12} />}</span>
      </Choice>)}
  </div>
}

export interface UpdatePolicyBannerProps {
  update: Pick<UpdateState, 'status' | 'mandatory' | 'availableVersion' | 'minRequiredVersion' | 'customNotes'>
}

export function UpdatePolicyBanner({ update }: UpdatePolicyBannerProps) {
  const { mandatory, availableVersion, minRequiredVersion, customNotes, status } = update
  const { initial, visible, snappy } = useCommunityMotion()
  const show = mandatory || status === 'available' || status === 'downloading' || status === 'downloaded'
  const version = mandatory ? minRequiredVersion ?? availableVersion : availableVersion
  const target = version && 'v' + version.replace(/^v/, '')
  return <AnimatePresence>
    {show && <motion.aside className="cm-policy" role={mandatory ? 'alert' : 'status'}
      initial={initial} animate={visible} exit={{ opacity: 0 }} transition={snappy}>
      {mandatory ? <CircleAlert size={17} /> : <ArrowUpCircle size={17} />}
      <div>
        <strong>{mandatory ? '必须更新' : '建议更新'}</strong>
        {target && <span>{mandatory ? '请升级到 ' + target + ' 或更高版本' : '新版本 ' + target + ' 已发布'}</span>}
        {customNotes?.trim() && <p>{customNotes}</p>}
      </div>
    </motion.aside>}
  </AnimatePresence>
}
