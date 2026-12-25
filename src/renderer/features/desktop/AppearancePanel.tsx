import { motion } from 'motion/react'
import { Check, StretchHorizontal, Type } from 'lucide-react'
import { themes, type Theme } from '../../../shared/types'
import { Segments, Toggle, useSnappy } from './controls'
import type { DesktopState } from './useDesktopState'

const themeNames: Record<Theme, string> = {
  'warm-paper': '纸感浅色', 'crisp-light': '极简白', 'deep-obsidian': '深邃暗黑'
}
const fonts = [
  { id: 'sans', label: '无衬线' }, { id: 'serif', label: '衬线' }, { id: 'mono', label: '等宽' }
] as const

function ThemePreview({ theme }: { theme: Theme }) {
  return <svg className="ds-mini" data-preview={theme} aria-hidden="true" viewBox="0 0 180 104" fill="none">
    <path fill="var(--bg-sidebar)" d="M0 0h48v104H0z" />
    <path stroke="var(--border-subtle)" d="M48 0v104m0-90h132" />
    {[8, 14, 20].map(x => <circle key={x} cx={x} cy="7" r="1.6" fill="var(--text-muted)" opacity=".6" />)}
    <rect x="5" y="21" width="38" height="10" rx="3" fill="var(--accent-soft)" />
    {[20, 15, 22, 17].map((width, index) => <g key={width} transform={`translate(9, ${24 + 12 * index})`}
      fill={index ? 'var(--text-muted)' : 'var(--accent)'} opacity={index ? .5 : 1}>
      <rect width="4" height="4" rx="1" />
      <rect x="8" y="1" width={width} height="2" rx="1" />
    </g>)}
    <g transform="translate(64, 23)">
      <rect width="100" height="28" rx="3.5" fill="var(--accent-soft)" />
      <circle cx="73" cy="10" r="5" fill="var(--accent)" opacity=".8" />
      <path fill="var(--accent)" opacity=".25" d="M0 21 27 6 49 19 62 13 85 24 100 16v8q0 4-4 4H4q-4 0-4-4Z" />
      <path fill="var(--accent)" opacity=".52" d="M0 22 16 17 39 24 66 15 84 20 100 11v13q0 4-4 4H4q-4 0-4-4Z" />
      <rect y="36" width="44" height="5" rx="2" fill="var(--text-primary)" opacity=".85" />
      <rect y="47" width="20" height="3" rx="1.5" fill="var(--accent)" />
      {[94, 82, 58].map((width, index) => <rect key={width} y={57 + 6 * index} width={width} height="2.4" rx="1.2"
        fill="var(--text-muted)" opacity=".5" />)}
    </g>
  </svg>
}

export function AppearancePanel({ state }: { state: DesktopState }) {
  const { settings, appearance } = state
  const transition = useSnappy()
  return <>
    <h3>界面主题</h3>
    <div className="ds-themes" role="group" aria-label="界面主题">
      {themes.map(theme => {
        const checked = settings.theme === theme
        return <button type="button" key={theme} className="ds-theme" aria-pressed={checked}
          onClick={() => appearance({ theme })}>
          <span className="ds-preview">
            <ThemePreview theme={theme} />
            {checked && <motion.span layoutId="desktop-theme" className="ds-theme-ring" transition={transition} />}
          </span>
          <span className="ds-theme-name">{themeNames[theme]}
            {checked && <motion.span layoutId="desktop-check" transition={transition}><Check size={11} /></motion.span>}
          </span>
        </button>
      })}
    </div>
    <h3>文档默认排版</h3>
    <div className="ds-group">
      <div className="ds-row">
        <Type size={16} /><span className="ds-row-title">正文字体</span>
        <Segments label="正文字体" options={fonts} value={settings.fontFamily}
          onChange={fontFamily => appearance({ fontFamily })} />
      </div>
      <div className="ds-row">
        <StretchHorizontal size={16} />
        <div className="ds-grow"><strong>全宽阅读</strong><p>正文铺满可用宽度，单篇文档的设置优先。</p></div>
        <Toggle label="全宽阅读" checked={settings.fullWidth} onChange={fullWidth => appearance({ fullWidth })} />
      </div>
    </div>
    <div className="ds-typesample" aria-label="排版预览">
      <motion.article initial={false} animate={{ width: settings.fullWidth ? '100%' : '78%' }}
        style={{ fontFamily: `var(--font-${settings.fontFamily})` }} transition={transition}>
        <strong>初冬的清晨</strong>
        <p>推开窗，远山还藏在雾里。把第一束光记在 <em>今日日记</em>。</p>
      </motion.article>
    </div>
  </>
}
