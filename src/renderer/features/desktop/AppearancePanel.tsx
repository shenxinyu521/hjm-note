import { motion } from 'motion/react'
import { ALargeSmall, Check, MoveVertical, StretchHorizontal } from 'lucide-react'
import { fontFamilies, themes, type FontFamily, type FontSize, type LineHeight, type Theme } from '../../../shared/types'
import { Segments, Toggle, useSnappy } from './controls'
import type { DesktopState } from './useDesktopState'

const themeNames: Record<Theme, string> = {
  'warm-paper': '纸感浅色', 'crisp-light': '极简白', 'deep-obsidian': '深邃暗黑'
}

const fontOptions: Record<FontFamily, { label: string; caption: string }> = {
  editorial: { label: '刊物编辑部', caption: '衬线标题 · 冬青正文' },
  sans: { label: '现代黑体', caption: 'SF Pro · 冬青黑体' },
  serif: { label: '书卷宋体', caption: 'New York · 书房宋体' },
  rounded: { label: '温润圆体', caption: 'SF Rounded · 温润圆体' },
  calligraphy: { label: '纸墨楷书', caption: '古典衬线 · 纸墨楷书' },
  mono: { label: '极客等宽', caption: 'SF Mono · 研发笔记' }
}

const sizeOptions = [
  { id: 'sm', label: '紧凑' }, { id: 'md', label: '适中' }, { id: 'lg', label: '舒展' }
] as const satisfies readonly { id: FontSize; label: string }[]

const leadingOptions = [
  { id: 'compact', label: '紧凑' }, { id: 'normal', label: '舒适' }, { id: 'relaxed', label: '疏朗' }
] as const satisfies readonly { id: LineHeight; label: string }[]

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
    <h3>正文排版风格</h3>
    <div className="ds-fonts" role="radiogroup" aria-label="正文字体">
      {fontFamilies.map(font => {
        const checked = settings.fontFamily === font
        const meta = fontOptions[font]
        return <button type="button" role="radio" key={font} className="ds-font-card" aria-checked={checked}
          onClick={() => appearance({ fontFamily: font })}>
          {checked && <motion.span layoutId="desktop-font-ring" className="ds-font-ring" transition={transition} />}
          <span className="ds-font-specimen" style={{ fontFamily: `var(--font-${font}-heading)` }}>
            文<small style={{ fontFamily: `var(--font-${font})` }}>Aa</small>
          </span>
          <span className="ds-font-label">{meta.label}</span>
          <span className="ds-font-caption">{meta.caption}</span>
        </button>
      })}
    </div>
    <h3>阅读舒适度</h3>
    <div className="ds-group">
      <div className="ds-row">
        <ALargeSmall size={16} /><span className="ds-row-title">字号大小</span>
        <Segments label="字号大小" options={sizeOptions} value={settings.fontSize}
          onChange={fontSize => appearance({ fontSize })} />
      </div>
      <div className="ds-row">
        <MoveVertical size={16} /><span className="ds-row-title">行间距</span>
        <Segments label="行间距" options={leadingOptions} value={settings.lineHeight}
          onChange={lineHeight => appearance({ lineHeight })} />
      </div>
      <div className="ds-row">
        <StretchHorizontal size={16} />
        <div className="ds-grow"><strong>全宽阅读</strong><p>正文铺满可用宽度，单篇文档的设置优先。</p></div>
        <Toggle label="全宽阅读" checked={settings.fullWidth} onChange={fullWidth => appearance({ fullWidth })} />
      </div>
    </div>
    <div className="ds-typesample" aria-label="排版预览"
      data-font={settings.fontFamily} data-font-size={settings.fontSize} data-line-height={settings.lineHeight}>
      <motion.article initial={false} animate={{ width: settings.fullWidth ? '100%' : '82%' }} transition={transition}>
        <strong style={{ fontFamily: `var(--font-${settings.fontFamily}-heading)` }}>初冬的清晨</strong>
        <p style={{ fontFamily: `var(--font-${settings.fontFamily})` }}>
          推开窗，远山还藏在薄雾里。把第一束光与思绪，安放进今天的 <em>纸页日记</em>。
        </p>
      </motion.article>
    </div>
  </>
}
