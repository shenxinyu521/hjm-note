import { canvasTones, type CanvasTone } from '../../../shared/contracts/canvas'

export const exportFont = '-apple-system, PingFang SC, Hiragino Sans GB, Microsoft YaHei, sans-serif'
type Swatch = { paper: string; ink: string }
export interface Palette {
  canvas: string
  sidebar: string
  border: string
  secondary: string
  muted: string
  accent: string
  tones: Record<CanvasTone, Swatch>
}

// Standalone SVG generation has no document. Match the Warm Paper tokens in that case.
export const warmPaper: Palette = {
  canvas: 'oklch(.985 .006 85)', sidebar: 'oklch(.962 .008 82)', border: 'oklch(.905 .008 82)',
  secondary: 'oklch(.465 .012 70)', muted: 'oklch(.615 .010 75)', accent: 'oklch(.555 .145 45)',
  tones: {
    paper: { paper: 'oklch(.996 .003 85)', ink: 'oklch(.215 .012 65)' },
    terracotta: { paper: 'oklch(.936 .041 44)', ink: 'oklch(.414 .112 41)' },
    amber: { paper: 'oklch(.95 .045 89)', ink: 'oklch(.434 .096 73)' },
    sage: { paper: 'oklch(.939 .034 148)', ink: 'oklch(.406 .091 154)' },
    sky: { paper: 'oklch(.941 .032 237)', ink: 'oklch(.429 .096 244)' },
    lavender: { paper: 'oklch(.939 .034 303)', ink: 'oklch(.424 .103 304)' }
  }
}

/** Resolve only semantic colors, never layout or pixels from the visible board.
 * Convert OKLCH to sRGB for vector viewers without CSS Color 4 support. */
export function exportPalette(board: HTMLElement): Palette {
  const pixel = new OffscreenCanvas(1, 1).getContext('2d', { willReadFrequently: true })!
  const style = getComputedStyle(board)
  const colors = structuredClone(warmPaper)
  function color(source: CSSStyleDeclaration, token: string, fallback: string) {
    pixel.clearRect(0, 0, 1, 1)
    pixel.fillStyle = fallback
    pixel.fillStyle = source.getPropertyValue(token).trim() || fallback
    pixel.fillRect(0, 0, 1, 1)
    const [r, g, b, a] = pixel.getImageData(0, 0, 1, 1).data
    return a === 255 ? `rgb(${r},${g},${b})` : `rgba(${r},${g},${b},${a! / 255})`
  }
  colors.canvas = color(style, '--bg-canvas', colors.canvas)
  colors.sidebar = color(style, '--bg-sidebar', colors.sidebar)
  colors.border = color(style, '--border-subtle', colors.border)
  colors.secondary = color(style, '--text-secondary', colors.secondary)
  colors.muted = color(style, '--text-muted', colors.muted)
  colors.accent = color(style, '--accent', colors.accent)
  for (const tone of canvasTones) {
    const sample = board.querySelector(`[data-tone="${tone}"]`)
    const current = sample ? getComputedStyle(sample) : style
    const swatch = colors.tones[tone]
    swatch.paper = color(current, tone === 'paper' ? '--bg-elevated' : '--cv-paper', swatch.paper)
    swatch.ink = color(current, tone === 'paper' ? '--text-primary' : '--cv-ink', swatch.ink)
  }
  return colors
}

export function escapeXml(text: string) {
  return text.toWellFormed().replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/gu, '')
    .replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;').replaceAll("'", '&apos;')
}

export type Measure = (text: string, size: number, weight: number) => number

export function textMeasure(): Measure {
  const context = new OffscreenCanvas(1, 1).getContext('2d')!
  return (text, size, weight) => {
    context.font = `${weight} ${size}px ${exportFont}`
    return context.measureText(text).width
  }
}

const characters = new Intl.Segmenter('zh-CN', { granularity: 'grapheme' })
const words = new Intl.Segmenter('zh-CN', { granularity: 'word' })
const estimate: Measure = (text, size) => Array.from(characters.segment(text), ({ segment }) =>
  /[^\u0000-\u007f]/.test(segment) ? size : size * .58).reduce((sum, value) => sum + value, 0)

// Keep closing punctuation with its word, including Chinese full stops.
function* runs(text: string) {
  let run = ''
  for (const { segment } of words.segment(text.replace(/\r\n?/g, '\n'))) {
    if (run && (run === '\n' || !/^[\p{Pe}\p{Pf}，。！？：；、…,.!?;:]/u.test(segment))) {
      yield run
      run = ''
    }
    run += segment
  }
  if (run) yield run
}

function* fragments(text: string, measure: (value: string) => number, width: number) {
  for (const segment of runs(text)) {
    const length = measure(segment)
    if (length <= width) yield { segment, length }
    else for (const part of characters.segment(segment)) yield { segment: part.segment, length: measure(part.segment) }
  }
}

/** Wrap on word boundaries, splitting oversized words only at grapheme
 * boundaries (including CJK and joined emoji), truncating at the same
 * height as the source card. No foreignObject, scripts, or external fonts. */
export function textBlock(text: string, box: { x: number; y: number; width: number; height: number },
  size: number, weight: number, fill: string, center = false, measure: Measure = estimate) {
  const leading = Math.round(size * 1.55)
  if (!text || box.width <= 0 || box.height < size) return ''
  const limit = Math.max(1, Math.floor((box.height + leading - size) / leading))
  const lines: string[] = []
  const measureLine = (value: string) => measure(value, size, weight)
  let line = '', width = 0
  for (const { segment, length: next } of fragments(text, measureLine, box.width)) {
    if (segment === '\n' || (line && width + next > box.width)) {
      if (lines.length + 1 >= limit) {
        const parts = Array.from(characters.segment(line.trimEnd()), part => part.segment)
        while (parts.length && measureLine(parts.join('') + '…') > box.width) parts.pop()
        line = parts.join('').trimEnd() + '…'
        break
      }
      lines.push(line.trimEnd())
      line = ''
      width = 0
      if (!segment.trim()) continue
    }
    line += segment
    width += next
  }
  lines.push(line)
  const x = box.x + (center ? box.width / 2 : 0)
  const y = box.y + (center ? (box.height - leading * lines.length) / 2 + leading / 2 + size * .35 : size)
  return `<text xml:space="preserve" font-size="${size}" font-weight="${weight}" fill="${fill}" text-anchor="${center ? 'middle' : 'start'}">` +
    lines.map((value, i) => `<tspan x="${x}" y="${y + leading * i}">${escapeXml(value)}</tspan>`).join('') + '</text>'
}
