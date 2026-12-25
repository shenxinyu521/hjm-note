import type { ComponentProps, ReactElement, ReactNode } from 'react'
import * as Menu from '@radix-ui/react-dropdown-menu'
import { BookOpen, CalendarDays, Check, FileText, History, Info, Keyboard, Layers, Lightbulb, Link2, ListTree,
  Moon, PenLine, Sun, Sunrise, Table2, type LucideIcon } from 'lucide-react'
import { motion, useReducedMotion } from 'motion/react'
import { shortcut } from '../../shared/commands'
import type { MenuCommand } from '../../shared/ipc'
import type { AppSettings, Theme } from '../../shared/types'
import { useWorkspace, type Panel } from '../stores/workspaceStore'
import { SPRING_SNAPPY } from '../motion'

export const themeInfo: Record<Theme, { label: string; Icon: LucideIcon }> = {
  'warm-paper': { label: '纸感浅色', Icon: Sunrise },
  'crisp-light': { label: '极简白', Icon: Sun },
  'deep-obsidian': { label: '深邃暗黑', Icon: Moon }
}

export const fontLabels: Record<AppSettings['fontFamily'], string> = {
  editorial: '刊物编辑部',
  sans: '现代黑体',
  serif: '书卷宋体',
  rounded: '温润圆体',
  calligraphy: '纸墨楷书',
  mono: '极客等宽'
}

export const fontMeta: Record<AppSettings['fontFamily'], { label: string; caption: string; specimen: string }> = {
  editorial: { label: '刊物编辑部', caption: '衬线标题 · 冬青正文', specimen: '文Aa' },
  sans: { label: '现代黑体', caption: 'SF Pro · 冬青黑体', specimen: '文Aa' },
  serif: { label: '书卷宋体', caption: 'New York · 书房宋体', specimen: '文Aa' },
  rounded: { label: '温润圆体', caption: 'SF Rounded · 手帐圆体', specimen: '文Aa' },
  calligraphy: { label: '纸墨楷书', caption: '古典衬线 · 纸墨楷书', specimen: '文Aa' },
  mono: { label: '极客等宽', caption: 'SF Mono · 研发笔记', specimen: '文Aa' }
}

export const inspectorPanels: { id: Panel; name: string; Icon: LucideIcon }[] = [
  { id: 'outline', name: '大纲', Icon: ListTree },
  { id: 'links', name: '连接', Icon: Link2 },
  { id: 'info', name: '信息', Icon: Info },
  { id: 'history', name: '历史', Icon: History }
]

export const pageIcons: Record<string, LucideIcon> = {
  book: BookOpen, pen: PenLine, keyboard: Keyboard, layers: Layers,
  link: Link2, table: Table2, bulb: Lightbulb, calendar: CalendarDays, file: FileText
}

export function PageIcon({ icon, size = 16 }: { icon: string | null; size?: number }) {
  const Icon = icon && Object.hasOwn(pageIcons, icon) ? pageIcons[icon] : undefined
  if (!Icon && icon) return <span className="inline-grid shrink-0 place-items-center leading-none" aria-hidden
    style={{ fontSize: size, width: size, height: size }}>{icon}</span>
  const Glyph = Icon ?? FileText
  return <Glyph size={size} aria-hidden />
}

export function Kbd({ id }: { id: MenuCommand }) {
  const isMac = useWorkspace(state => state.isMac)
  return <kbd>{shortcut(id, isMac)}</kbd>
}

export function IconButton({ label, hotkey, active, className = '', ...props }: ComponentProps<typeof motion.button> & {
  label: string; hotkey?: MenuCommand; active?: boolean
}) {
  const isMac = useWorkspace(state => state.isMac)
  const reduced = useReducedMotion()
  return <motion.button type="button" className={'icon-button ' + className}
    title={hotkey ? label + '  ' + shortcut(hotkey, isMac) : label} aria-label={label}
    data-active={active} whileTap={reduced ? undefined : { scale: 0.97 }} transition={SPRING_SNAPPY} {...props} />
}

export function Popup({ trigger, children, align = 'end', label }: {
  trigger: ReactElement; children: ReactNode; align?: 'start' | 'center' | 'end'; label: string
}) {
  const reduced = useReducedMotion()
  return <Menu.Root>
    <Menu.Trigger asChild>{trigger}</Menu.Trigger>
    <Menu.Portal>
      <Menu.Content align={align} sideOffset={6} collisionPadding={10} aria-label={label} asChild>
        <motion.div className="popup" initial={{ opacity: 0, scale: reduced ? 1 : .975, y: reduced ? 0 : -3 }}
          animate={{ opacity: 1, scale: 1, y: 0 }} transition={SPRING_SNAPPY}>
          {children}
        </motion.div>
      </Menu.Content>
    </Menu.Portal>
  </Menu.Root>
}

export function MenuAction({ icon: Icon, label, onSelect, danger, checked, hotkey }: {
  icon?: LucideIcon; label: string; onSelect: () => void; danger?: boolean; checked?: boolean; hotkey?: MenuCommand
}) {
  return <Menu.Item className="menu-action" data-danger={danger} onSelect={onSelect}>
    {Icon && <Icon size={15} />}<span className="grow">{label}</span>
    {checked && <Check size={14} className="text-accent" />}{hotkey && <Kbd id={hotkey} />}
  </Menu.Item>
}

export function MenuSeparator() { return <Menu.Separator className="mx-2 my-1 h-px bg-line" /> }

export function formatDate(time: number, withTime = true) {
  return new Intl.DateTimeFormat('zh-CN', {
    year: 'numeric', month: 'short', day: 'numeric',
    ...(withTime ? { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' } as const : {})
  }).format(time)
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return bytes + ' B'
  if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' KB'
  return (bytes / (1024 * 1024)).toFixed(1) + ' MB'
}
