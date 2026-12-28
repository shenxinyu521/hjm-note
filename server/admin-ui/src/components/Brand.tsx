import { Moon, Sun } from 'lucide-react'
import { motion } from 'motion/react'
import { IconButton, SPRING_SNAPPY } from './ui'

export interface Appearance {
  dark: boolean
  toggleTheme: () => void
}

export function BrandMark() {
  return <svg className="brand-mark" viewBox="0 0 48 48" aria-hidden>
    <rect width="48" height="48" rx="12" fill="var(--accent)" />
    <g fill="var(--accent-foreground)">
      <path opacity=".5" d="M8 16q7-2 16 3 9-5 16-3v19q-10-2-16 2-6-4-16-2z" />
      <path opacity=".7" d="M10 14q7-1 14 4 7-5 14-4v19q-7-1-14 3-7-4-14-3z" />
      <path d="M12 11q6 0 11.5 3.5V34Q19 31 12 31zM36 11q-6 0-11.5 3.5V34Q29 31 36 31z" />
      <path d="M28 34.5l4-1.3v6l-2-1.4-2 1.4z" />
    </g>
  </svg>
}

export function ThemeButton({ dark, toggleTheme }: Appearance) {
  return <IconButton className="theme-button" label={dark ? '切换至暖纸浅色' : '切换至深黑曜石'} onClick={toggleTheme}>
    <motion.span className="theme-indicator" animate={{ x: dark ? '100%' : 0 }} transition={SPRING_SNAPPY} />
    <Sun size={15} data-selected={!dark} /><Moon size={15} data-selected={dark} />
  </IconButton>
}
