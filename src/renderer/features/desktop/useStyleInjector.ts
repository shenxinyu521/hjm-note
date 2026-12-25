import { useLayoutEffect, useMemo, useRef } from 'react'
import { sanitizeCustomCss, type CssSnippet, type InstalledPlugin } from '../../../shared/contracts/desktop'

export interface StylePreview { id?: string; css: string; enabled: boolean }

function isolatedCss(source: string) {
  const css = sanitizeCustomCss(source)
  if (!css) return ''
  // Parse sources independently. A half-typed comment or missing brace in
  // a preview cannot swallow a subsequent plugin or leak a rule into it.
  try {
    const sheet = new CSSStyleSheet()
    sheet.replaceSync(css)
    return Array.from(sheet.cssRules, rule => rule.cssText).join('\n')
  } catch {
    return ''
  }
}

/** Mount once for the vault, including while the preferences panel is closed.
 * User snippets override plugin themes. Canceling an edit restores the file. */
export function useStyleInjector(snippets: CssSnippet[], plugins: InstalledPlugin[], preview?: StylePreview) {
  const themes = useMemo(() => plugins.flatMap(item =>
    item.enabled && !item.error && item.css ? [isolatedCss(item.css)] : []), [plugins])
  // UUIDv7 order keeps the cascade stable through a re-scan, regardless of
  // the list's sort order. An edited file previews in its original position.
  const styles = useMemo(() => snippets.toSorted((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
    .map(item => ({ id: item.id, css: item.enabled ? isolatedCss(item.css) : '' })), [snippets])
  const css = useMemo(() => {
    const draft = preview?.enabled ? isolatedCss(preview.css) : ''
    const rules = styles.map(item => item.id === preview?.id ? draft : item.css)
    if (!preview?.id) rules.push(draft)
    return [...themes, ...rules].filter(Boolean).join('\n')
  }, [styles, themes, preview])
  const style = useRef<HTMLStyleElement | null>(null)

  useLayoutEffect(() => () => {
    style.current?.remove()
    style.current = null
  }, [])

  useLayoutEffect(() => {
    if (!css) {
      style.current?.remove()
      style.current = null
      return
    }
    if (!style.current) {
      style.current = document.createElement('style')
      style.current.id = 'hjm-custom-styles'
      style.current.dataset.hjmSnippets = ''
      document.head.appendChild(style.current)
    }
    style.current.textContent = css
  }, [css])
}
