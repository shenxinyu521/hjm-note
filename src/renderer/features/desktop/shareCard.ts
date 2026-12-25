import { displayTitle, localDateKey } from '../../../shared/text'
import { parseShareMarkdown, tooTallMessage, wrapShareText, type ShareBlock } from './shareText'

export { parseShareMarkdown, wrapShareText, type ShareBlock }
export const shareTemplates = [
  { id: 'warm-paper', label: '暖纸书页' },
  { id: 'editorial-minimal', label: '极简杂志' },
  { id: 'deep-obsidian-gold', label: '深邃黑金' },
  { id: 'terracotta-postcard', label: '暖陶明信片' }
] as const
export type ShareTemplate = typeof shareTemplates[number]['id']
export type ShareWidth = 440 | 560 | 680
export interface ShareContent {
  title: string
  markdown: string
  tags?: string[]
  updatedAt?: number
  wordCount?: number
}
export interface ShareCardOptions extends ShareContent {
  template: ShareTemplate
  width: ShareWidth
  showMeta: boolean
  showBrand: boolean
}

const scale = 2
const maxHeight = Math.floor(32_767 / scale)
const sans = '-apple-system, "SF Pro Display", "PingFang SC", "Noto Sans SC", sans-serif'
const serif = '"New York", "Iowan Old Style", "Songti SC", "Noto Serif SC", Georgia, serif'
const mono = '"SF Mono", "JetBrains Mono", ui-monospace, Menlo, monospace'

// Export colors are fixed to the paper stock, independent of the workspace theme.
const warm = {
  surround: 'oklch(0.962 0.008 82)', paper: 'oklch(0.985 0.006 85)', ink: 'oklch(0.215 0.012 65)',
  muted: 'oklch(0.465 0.012 70)', accent: 'oklch(0.555 0.145 45)', line: 'oklch(0.845 0.012 80)',
  code: 'oklch(0.935 0.010 82)'
}
const stocks: Record<ShareTemplate, typeof warm> = {
  'warm-paper': warm,
  'editorial-minimal': {
    surround: 'oklch(1 0 0)', paper: 'oklch(1 0 0)', ink: 'oklch(0.185 0.008 260)',
    muted: 'oklch(0.460 0.010 260)', accent: 'oklch(0.185 0.008 260)', line: 'oklch(0.845 0.006 250)',
    code: 'oklch(0.972 0.003 250)'
  },
  'deep-obsidian-gold': {
    surround: 'oklch(0.150 0.008 260)', paper: 'oklch(0.175 0.008 260)', ink: 'oklch(0.935 0.006 85)',
    muted: 'oklch(0.715 0.008 260)', accent: 'oklch(0.710 0.135 55)', line: 'oklch(0.340 0.012 260)',
    code: 'oklch(0.245 0.010 260)'
  },
  'terracotta-postcard': {
    ...warm, paper: 'oklch(0.996 0.003 85)',
    surround: 'color-mix(in oklch, oklch(0.942 0.032 55) 72%, oklch(0.555 0.145 45))'
  }
}

type Context = CanvasRenderingContext2D

function rect(ctx: Context, x: number, y: number, width: number, height: number, radius: number, fill: string) {
  ctx.beginPath()
  ctx.roundRect(x, y, width, height, radius)
  ctx.fillStyle = fill
  ctx.fill()
}

function rule(ctx: Context, x: number, y: number, length: number, color: string, weight = 1) {
  ctx.fillStyle = color
  ctx.fillRect(x, y, length, weight)
}

function book(ctx: Context, x: number, y: number, color: string) {
  ctx.save()
  ctx.translate(x, y)
  ctx.strokeStyle = color
  ctx.lineJoin = 'round'
  ctx.lineWidth = 1.25
  for (const sign of [-1, 1]) {
    ctx.beginPath()
    ctx.moveTo(0, 5)
    ctx.quadraticCurveTo(sign * 3, 3, sign * 7, 4)
    ctx.lineTo(sign * 7, -5)
    ctx.quadraticCurveTo(sign * 3, -6, 0, -4)
    ctx.closePath()
    ctx.stroke()
  }
  ctx.restore()
}

/** Small engraved sunset and postmark. All ornaments are vector paths on the same canvas. */
function stamp(ctx: Context, x: number, y: number) {
  ctx.save()
  ctx.translate(x, y)
  ctx.rotate(.075)
  rect(ctx, -20, -24, 40, 48, 2, warm.paper)
  ctx.setLineDash([2, 2])
  ctx.strokeStyle = warm.accent
  ctx.lineWidth = 1.5
  ctx.stroke()
  ctx.setLineDash([])
  rect(ctx, -15, -19, 30, 38, 1, 'oklch(0.942 0.032 55)')
  ctx.fillStyle = warm.accent
  ctx.beginPath()
  ctx.arc(5, -7, 5, 0, 2 * Math.PI)
  ctx.fill()
  ctx.beginPath()
  ctx.moveTo(-15, 2)
  ctx.bezierCurveTo(-6, -5, 3, 9, 15, 1)
  ctx.lineTo(15, 19)
  ctx.lineTo(-15, 19)
  ctx.fill()
  ctx.strokeStyle = warm.paper
  ctx.lineWidth = 1
  ctx.beginPath()
  ctx.moveTo(-15, 12)
  ctx.quadraticCurveTo(-5, 5, 15, 10)
  ctx.stroke()
  ctx.globalAlpha = .65
  ctx.strokeStyle = warm.muted
  for (const dy of [6, 10, 14]) {
    ctx.beginPath()
    ctx.moveTo(-42, dy)
    ctx.bezierCurveTo(-32, dy - 8, -20, dy + 7, -10, dy)
    ctx.stroke()
  }
  ctx.restore()
}

function backdrop(ctx: Context, template: ShareTemplate, w: number, h: number, margin: number) {
  const stock = stocks[template]
  const postcard = template === 'terracotta-postcard'
  const magazine = template === 'editorial-minimal'
  const dark = template === 'deep-obsidian-gold'
  ctx.fillStyle = stock.surround
  ctx.fillRect(0, 0, w, h)
  if (!magazine) {
    const inset = postcard ? 20 : 14
    ctx.save()
    if (!dark) {
      ctx.shadowColor = 'oklch(0 0 0 / 0.08)'
      ctx.shadowBlur = 12 * scale
      ctx.shadowOffsetY = 4 * scale
    }
    rect(ctx, inset, inset, w - inset * 2, h - inset * 2, postcard ? 10 : 14, stock.paper)
    ctx.restore()
    ctx.strokeStyle = dark ? 'oklch(0.710 0.135 55 / 0.45)' : 'oklch(0.905 0.008 82)'
    ctx.lineWidth = .5
    ctx.stroke()
  }
  if (postcard) {
    stamp(ctx, w - margin - 22, 72)
  } else if (dark) {
    const mid = w / 2
    rule(ctx, mid - 48, 52, 36, stock.accent, .5)
    rule(ctx, mid + 12, 52, 36, stock.accent, .5)
    ctx.save()
    ctx.translate(mid, 52)
    ctx.rotate(Math.PI / 4)
    rect(ctx, -3, -3, 6, 6, 0, stock.accent)
    ctx.restore()
  } else if (magazine) {
    rule(ctx, margin, 36, w - margin * 2, stock.ink, 1.5)
    rule(ctx, margin, 41, w - margin * 2, stock.ink, .5)
  } else {
    rule(ctx, margin, 48, 36, stock.accent, 2)
    rule(ctx, margin + 44, 49, w - margin * 2 - 44, stock.line, .5)
  }
}

function imprint(ctx: Context, w: number, y: number, margin: number, template: ShareTemplate) {
  const { muted, accent, line } = stocks[template]
  const centered = template === 'deep-obsidian-gold'
  const right = template === 'editorial-minimal'
  const color = centered ? accent : muted
  ctx.save()
  ctx.font = '600 11px ' + sans
  ctx.letterSpacing = '1.6px'
  const label = 'HJM·NOTE'
  const width = ctx.measureText(label).width + 24
  const x = centered ? (w - width) / 2 : right ? w - margin - width : margin
  if (x > margin) rule(ctx, margin, y, x - margin - 16, line, .5)
  if (!right) rule(ctx, x + width + 16, y, w - margin - x - width - 16, line, .5)
  book(ctx, x + 7, y, accent)
  ctx.fillStyle = color
  ctx.fillText(label, x + 24, y)
  ctx.restore()
}

function metadata({ showMeta, updatedAt, wordCount, tags }: ShareCardOptions) {
  if (!showMeta) return ''
  const date = updatedAt === undefined ? undefined : new Date(updatedAt)
  const fields: string[] = []
  if (date && Number.isFinite(date.getTime())) fields.push(localDateKey(date).replaceAll('-', '.'))
  if (wordCount !== undefined && Number.isFinite(wordCount)) fields.push(wordCount.toLocaleString('zh-CN') + ' 字')
  const labels = tags?.map(tag => tag.trim().replace(/^[#＃]+/, '')).filter(Boolean) ?? []
  if (labels.length) fields.push([...new Set(labels)].map(tag => '#' + tag).join('   '))
  return fields.join('   ·   ')
}

type Measure = (font: string, text: string) => number
interface TextBox {
  x: number
  y: number
  width: number
  height: number
  font: string
  leading: number
  rows: string[]
}
interface Section { block: ShareBlock; text: TextBox; top: number; height: number }

/** Use the same measured runs for preview, clipboard and file. Never crop the tail
 * of a long note, or try to allocate a surface beyond the canvas size limit. */
export function layoutShareCard(options: ShareCardOptions, measure: Measure) {
  const { template, width: w, showBrand } = options
  const magazine = template === 'editorial-minimal'
  const postcard = template === 'terracotta-postcard'
  const dark = template === 'deep-obsidian-gold'
  const centered = magazine || dark
  const compact = w === 440
  const margin = (compact ? 40 : w === 560 ? 52 : 60) + (postcard ? 8 : 0)
  const column = w - margin * 2
  const headingFace = magazine || postcard || dark ? serif : sans
  const titleSize = (magazine ? 40 : postcard ? 30 : 34) - (compact ? 4 : 0)
  const titleWidth = column - (postcard ? 80 : 0)
  const meta = metadata(options)
  const sections: Section[] = []
  const checkHeight = (height: number) => {
    if (height > maxHeight) throw new RangeError(tooTallMessage)
  }
  function box(value: string, font: string, leading: number, y: number, x = margin, width = column, code = false): TextBox {
    const maxRows = Math.floor((maxHeight - y) / leading)
    const rows = wrapShareText(value, width, part => measure(font, part), code, maxRows)
    const height = leading * rows.length
    return { x, y, width, font, leading, rows, height }
  }

  const title = box(displayTitle(options.title), (magazine ? '600 ' : '700 ') + titleSize + 'px ' + headingFace,
    Math.ceil(titleSize * 1.3), postcard ? 52 : dark ? 72 : 64, margin, titleWidth)
  let cursor = title.y + title.height
  const info = meta ? box(meta, '450 12px ' + sans, 20, cursor + 12, margin,
    postcard && cursor < 96 ? titleWidth : column) : undefined
  if (info) cursor = info.y + info.height
  if (postcard) cursor = Math.max(cursor, 96)
  const divider = magazine || postcard ? cursor + 20 : undefined
  cursor = divider !== undefined ? divider + 24 : cursor + 28

  const blocks = parseShareMarkdown(options.markdown)
  if (blocks[0]?.type === 'heading' && blocks[0].text.trim() === options.title.trim()) blocks.shift()
  for (const block of blocks) {
    const previous = sections.at(-1)?.block
    if (previous) cursor += block.type === 'heading' ? 24 : previous.type === 'heading' ? 8
      : previous.type === 'list' && block.type === 'list' ? 4 : 14
    const top = cursor
    let text: TextBox
    let height: number
    switch (block.type) {
      case 'divider':
        text = { x: margin, y: cursor, width: column, height: 0, font: '', rows: [], leading: 0 }
        height = 12
        break
      case 'heading': {
        const size = block.level === 1 ? 24 : block.level === 2 ? 20 : 17
        text = box(block.text, '650 ' + size + 'px ' + headingFace, Math.ceil(size * 1.42), cursor)
        height = text.height
        break
      }
      case 'quote':
        text = box(block.text, '500 17px ' + serif, 30, cursor + 6, margin + 20, column - 28)
        height = text.height + 12
        break
      case 'code': {
        const inset = block.language ? 34 : 12
        text = box(block.text, '400 13px ' + mono, 21, cursor + inset, margin + 16, column - 32, true)
        height = inset + text.height + 12
        break
      }
      case 'list': {
        const indent = Math.min(5, block.depth) * 16 + Math.max(24, measure('550 14px ' + sans, block.marker) + 10)
        text = box(block.text, '450 16px ' + sans, 28, cursor, margin + indent, column - indent)
        height = text.height
        break
      }
      case 'paragraph':
        text = box(block.text, '450 16px ' + sans, 28, cursor)
        height = text.height
        break
    }
    sections.push({ block, text, top, height })
    cursor += height
    checkHeight(cursor)
  }
  const brandY = showBrand ? cursor + (sections.length ? 36 : 12) : undefined
  const height = Math.ceil((brandY ?? cursor) + (postcard ? 56 : magazine ? 40 : 48))
  checkHeight(height)
  return { height, margin, centered, title, info, divider, sections, brandY }
}

function drawText(ctx: Context, text: TextBox, ink: string, center = false) {
  ctx.font = text.font
  ctx.fillStyle = ink
  ctx.textAlign = center ? 'center' : 'left'
  const x = text.x + (center ? text.width / 2 : 0)
  text.rows.forEach((row, i) => ctx.fillText(row, x, text.y + (i + .5) * text.leading, text.width))
  ctx.textAlign = 'left'
}

function drawMarker(ctx: Context, block: Extract<ShareBlock, { type: 'list' }>, text: TextBox, color: string) {
  const x = text.x - 17
  const y = text.y + text.leading / 2
  ctx.save()
  ctx.strokeStyle = ctx.fillStyle = color
  if (block.checked !== undefined) {
    ctx.lineWidth = 1.4
    ctx.beginPath()
    ctx.roundRect(x - 6, y - 6, 12, 12, 3)
    ctx.stroke()
    if (block.checked) {
      ctx.beginPath()
      ctx.moveTo(x - 3, y)
      ctx.lineTo(x - 1, y + 2)
      ctx.lineTo(x + 3.5, y - 2.5)
      ctx.stroke()
    }
  } else if (block.marker === '•') {
    ctx.beginPath()
    ctx.arc(x, y, 2.5, 0, Math.PI * 2)
    ctx.fill()
  } else {
    ctx.font = '550 14px ' + sans
    ctx.textAlign = 'right'
    ctx.fillText(block.marker, text.x - 10, y)
  }
  ctx.restore()
}

export function renderShareCard(options: ShareCardOptions): HTMLCanvasElement {
  const canvas = document.createElement('canvas')
  const ctx = canvas.getContext('2d', { alpha: false })
  if (!ctx) throw new Error('无法创建图片画布，请重试。')
  const { template, width } = options
  const { ink, muted, accent, line, code } = stocks[template]
  let face = ''
  const layout = layoutShareCard(options, (font, value) => {
    if (font !== face) ctx.font = face = font
    return ctx.measureText(value).width
  })
  const { height, margin, title, info, divider, sections, centered, brandY } = layout
  const column = width - 2 * margin
  canvas.width = width * scale
  canvas.height = height * scale
  ctx.scale(scale, scale)
  ctx.textBaseline = 'middle'
  backdrop(ctx, template, width, height, margin)
  drawText(ctx, title, ink, centered)
  if (info) drawText(ctx, info, muted, centered)
  if (divider !== undefined) {
    if (template === 'terracotta-postcard') {
      for (let x = margin; x < width - margin; x += 7) rule(ctx, x, divider, 3, line)
    } else rule(ctx, margin, divider, column, ink, .5)
  }

  for (const { block, text, top, height } of sections) {
    if (block.type === 'divider') {
      rule(ctx, margin, top + 6, column, line)
      continue
    }
    if (block.type === 'quote') rect(ctx, margin, top, 2.5, height, 1.25, accent)
    if (block.type === 'code') {
      rect(ctx, margin, top, column, height, 10, code)
      if (block.language) {
        ctx.fillStyle = muted
        ctx.font = '550 11px ' + mono
        ctx.fillText(block.language.toUpperCase(), margin + 16, top + 19, column - 32)
      }
    }
    if (block.type === 'list') drawMarker(ctx, block, text, accent)
    const color = block.type === 'list' && block.checked ? muted
      : block.type === 'heading' && template === 'deep-obsidian-gold' ? accent : ink
    drawText(ctx, text, color)
  }
  if (brandY !== undefined) imprint(ctx, width, brandY, margin, template)
  return canvas
}

export function shareCardPng(canvas: HTMLCanvasElement): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob(blob => blob ? resolve(blob) : reject(new Error('图片生成失败，请尝试分段分享。')), 'image/png')
  })
}

export async function copyShareCard(canvas: HTMLCanvasElement) {
  if (!navigator.clipboard?.write || typeof ClipboardItem === 'undefined') {
    throw new Error('暂时无法复制图片，请保存 PNG。')
  }
  // Hand the promise to the clipboard inside the trusted user gesture.
  await navigator.clipboard.write([new ClipboardItem({ 'image/png': shareCardPng(canvas) })])
}

export async function saveShareCard(canvas: HTMLCanvasElement, title: string) {
  const blob = await shareCardPng(canvas)
  const href = URL.createObjectURL(blob)
  const download = document.createElement('a')
  download.href = href
  const name = Array.from(displayTitle(title).replace(/[\\/:*?"<>|\p{Cc}]/gu, '_').replace(/^\.+/, '')).slice(0, 60).join('')
  download.download = (name || '分享卡片') + '@2x.png'
  try { download.click() }
  finally { window.setTimeout(() => URL.revokeObjectURL(href), 30_000) }
}
