import {
  hasMarkdownInline, isEditorLink, markdownTableHeader, markdownToRichDoc, type ProseMirrorNode
} from '../../../shared/contracts/editor'

const blockMarker = /^(?:#{1,6}[ \t]+| {0,3}(?:`{3,}|~{3,})|>[ \t]+|[ \t]*(?:[-*+]|\d{1,9}\.)[ \t]+|-{3,}$|\*{3,}$)/

export function looksLikeMarkdown(text: string): boolean {
  if (isExternalEditorLink(text.trim())) return false
  const lines = text.split(/\r\n?|\n/)
  return lines.some((line, index) => blockMarker.test(line) ||
    !!markdownTableHeader(line, lines[index + 1]) || hasMarkdownInline(line))
}

export function parseMarkdownForPaste(text: string): ProseMirrorNode[] {
  return markdownToRichDoc(text.replaceAll('\0', '')).content ?? []
}

/** Welcome-page actions are valid stored links, never external destinations. */
export function isExternalEditorLink(href: string): boolean {
  return isEditorLink(href) && !/^action:/i.test(href) && !/[\u0000-\u001f\u007f]/.test(href)
}

/** Browsers often put plain Markdown in a div/span clipboard envelope.
 * Keep ProseMirror slices and genuine rich content on the native HTML path. */
export function hasRichClipboardHtml(html: string): boolean {
  if (!html) return false
  if (/\bdata-pm-slice\s*=/i.test(html)) return true
  if (/\blanguage-(?:markdown|md)\b/i.test(html)) return false
  return /<(?:a|b|strong|i|em|del|s|u|strike|mark|img|pre|code|h[1-6]|ol|ul|blockquote|table|hr)\b/i.test(html) ||
    /(?:font-weight:\s*(?:bold|[6-9]00)|font-style:\s*italic|text-decoration[^:]*:\s*(?:underline|line-through))/i.test(html)
}
