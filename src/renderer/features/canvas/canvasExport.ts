import {
  canvasTones, computeBoundingBox, computeSmartAnchorPath, getNodesInsideFrame, smoothStrokePath,
  type CanvasEdge, type CanvasGraph, type CanvasNode, type CanvasRect
} from '../../../shared/contracts/canvas'
import { displayTitle } from '../../../shared/text'
import { cardExcerpt, readCardSource } from './cardSource'
import { escapeXml, exportFont, exportPalette, textBlock, textMeasure, warmPaper, type Measure, type Palette } from './exportStyle'
import { dataUrl } from './images'

export type CanvasExportFormat = 'png' | 'svg'
interface Card { title: string; excerpt?: string }
export interface CanvasExportOptions {
  frameId?: string
  background?: 'dots' | 'solid'
  cards?: ReadonlyMap<string, Card>
  images?: ReadonlyMap<string, string>
}
interface RenderOptions extends CanvasExportOptions { palette?: Palette; measure?: Measure }

function scope(graph: CanvasGraph, frameId?: string) {
  if (!frameId) return { ...graph, frame: undefined }
  const frame = graph.nodes.find(node => node.kind === 'frame' && node.id === frameId)
  if (!frame) throw new Error('选中的画框已不存在')
  const members = getNodesInsideFrame(frame, graph.nodes).filter(node =>
    node.kind !== 'frame' || (node.width < frame.width && node.height < frame.height))
  const nodes = [frame, ...members]
  const ids = new Set(nodes.map(node => node.id))
  const edges = graph.edges.filter(edge => ids.has(edge.sourceNodeId) && ids.has(edge.targetNodeId))
  return { frame, nodes, edges }
}

function nodeSvg(node: CanvasNode, options: RenderOptions, colors: Palette) {
  const { width: w, height: h, data, kind } = node
  const { paper, ink } = colors.tones[data.tone ?? 'paper']
  const text = data.text ?? ''
  const box = (x: number, y: number, width: number, height: number) => ({ x, y, width, height })
  const rect = (radius: number, fill: string, stroke = colors.border, strokeOpacity = 1, fillOpacity = 1) =>
    `<rect width="${w}" height="${h}" rx="${radius}" fill="${fill}" fill-opacity="${fillOpacity}" stroke="${stroke}" stroke-opacity="${strokeOpacity}"/>`
  const measure = options.measure
  const label = (value: string, bounds: CanvasRect, size: number, weight: number, color = ink, center = false) =>
    textBlock(value, bounds, size, weight, color, center, measure)
  switch (kind) {
    case 'frame':
      return rect(16, data.tone && data.tone !== 'paper' ? paper : colors.sidebar, ink, .2, .58) +
        label(text, box(20, 14, w - 40, 18), 13, 600)
    case 'drawing': {
      const path = smoothStrokePath((data.points ?? []).map(point => ({ x: w * point.x, y: h * point.y })))
      return `<path d="${path}" stroke="${ink}" stroke-width="${data.strokeWidth ?? 3}" fill="none"/>`
    }
    case 'shape': {
      const attrs = `fill="${paper}" stroke="${ink}" stroke-opacity=".44" stroke-width="1.25"`
      const shape = data.shape === 'diamond'
        ? `<polygon points="${w / 2},0 ${w},${h / 2} ${w / 2},${h} 0,${h / 2}" ${attrs}/>`
        : data.shape === 'ellipse' ? `<ellipse cx="${w / 2}" cy="${h / 2}" rx="${w / 2}" ry="${h / 2}" ${attrs}/>`
          : rect(data.shape === 'rect' ? 0 : Math.min(18, w / 4, h / 4), paper, ink, .44)
      const inset = data.shape === 'diamond' ? w * .22 : data.shape === 'ellipse' ? w * .14 : 14
      return shape + label(text, box(inset, 8, w - 2 * inset, h - 16), 16, 600, ink, true)
    }
    case 'text': return label(text, box(8, 4, w - 16, h - 8), 22, 550)
    case 'sticky': {
      const split = text.indexOf('\n')
      const heading = split > 0 && split <= 24
      const y = heading ? 52 : 18
      return rect(10, paper, ink, .12) +
        (heading ? label(text.slice(0, split), box(20, 18, w - 40, 25), 18, 650) : '') +
        label(heading ? text.slice(split + 1) : text, box(20, y, w - 40, h - y - 16), 15, 450) +
        `<path d="M${w - 22} ${h - 9}h12v-12Z" fill="${ink}" opacity=".12"/>`
    }
    case 'image': {
      const uri = options.images?.get(node.id)
      // Inline only decoded raster data. Never copy a URL from user content into SVG.
      if (uri && /^data:image\/png;base64,[a-z0-9+/]+=*$/i.test(uri)) {
        return `<image width="${w}" height="${h}" preserveAspectRatio="xMidYMid meet" href="${uri}"/>`
      }
      return rect(10, paper) + label(data.alt || '本地图片', box(8, 4, w - 16, h - 8), 13, 450, colors.secondary, true)
    }
    case 'document_card':
    case 'block_card': {
      const card = options.cards?.get(node.id)
      const block = kind === 'block_card'
      const title = card?.title || text || (block ? '块卡片' : '文档卡片')
      return rect(10, colors.tones.paper.paper) +
        (block ? `<path d="M1 14V${h - 14}" stroke="${colors.accent}" stroke-width="2.5"/>` : '') +
        label(title, box(20, 18, w - 40, 23), 16, 620, colors.tones.paper.ink) +
        label(card?.excerpt ?? '', box(20, 56, w - 40, h - 96), 14, 400, colors.secondary) +
        label(block ? '内容块' : '文档', box(20, h - 30, w - 40, 18), 12, 500, colors.muted)
    }
  }
}

function connector(edge: CanvasEdge, from: CanvasNode, to: CanvasNode, colors: Palette, measure?: Measure) {
  const { start, end, path, label } = computeSmartAnchorPath(from, to, edge.sourceAnchor, edge.targetAnchor)
  const { style } = edge
  const tone = style.tone ?? 'paper'
  const stroke = tone === 'paper' ? colors.secondary : colors.tones[tone].ink
  const marker = `url(#arrow-${tone})`
  let svg = `<path d="${path}" fill="none" stroke="${stroke}" stroke-width="1.6"` +
    (style.arrowStart ? ` marker-start="${marker}"` : '') + (style.arrowEnd ? ` marker-end="${marker}"` : '') +
    (style.dashed ? ' stroke-dasharray="7 5"' : '') + '/>'
  const bounds: CanvasRect[] = []
  // A fixed port can curve beyond both nodes. The control polygon bounds
  // the cubic, including outward-facing arrows on two same-side ports.
  if (edge.sourceAnchor && edge.sourceAnchor !== 'auto' || edge.targetAnchor && edge.targetAnchor !== 'auto') {
    const bend = Math.max(22, Math.min(240, Math.hypot(end.x - start.x, end.y - start.y) * .46))
    for (const [point, anchor] of [[start, edge.sourceAnchor], [end, edge.targetAnchor]] as const) {
      bounds.push({ x: point.x + (anchor === 'left' ? -bend : anchor === 'right' ? bend : 0),
        y: point.y + (anchor === 'top' ? -bend : anchor === 'bottom' ? bend : 0), width: 0, height: 0 })
    }
  }
  if (edge.label) {
    const width = Math.min(180, 20 + (measure?.(edge.label, 12, 500) ?? Array.from(edge.label).length * 12))
    const x = label.x - width / 2, y = label.y - 12
    bounds.push({ x, y, width, height: 24 })
    svg += `<rect x="${x}" y="${y}" width="${width}" height="24" rx="12" fill="${colors.canvas}" stroke="${colors.border}"/>` +
      textBlock(edge.label, { x: x + 8, y, width: width - 16, height: 24 }, 12, 500, stroke, true, measure)
  }
  return { svg, bounds }
}

function render(graph: CanvasGraph, options: RenderOptions, scale: 1 | 2) {
  const { nodes, edges, frame } = scope(graph, options.frameId)
  const colors = options.palette ?? warmPaper
  const byId = new Map(nodes.map(node => [node.id, node]))
  const links = edges.flatMap(edge => {
    const from = byId.get(edge.sourceNodeId), to = byId.get(edge.targetNodeId)
    return from && to ? [connector(edge, from, to, colors, options.measure)] : []
  })
  const bounds = frame ?? computeBoundingBox([...nodes, ...links.flatMap(item => item.bounds)]) ??
    { x: 0, y: 0, width: 640, height: 400 }
  const margin = frame ? 0 : 40
  const x = bounds.x - margin, y = bounds.y - margin
  const width = Math.ceil(bounds.width + 2 * margin), height = Math.ceil(bounds.height + 2 * margin)
  const dots = options.background !== 'solid'
  const background = `x="${x}" y="${y}" width="${width}" height="${height}"`
  const markers = canvasTones.map(tone =>
    `<marker id="arrow-${tone}" markerWidth="10" markerHeight="10" markerUnits="userSpaceOnUse" orient="auto-start-reverse" refX="9" refY="5">` +
    `<path d="M1 1 L9 5 L1 9" fill="none" stroke="${tone === 'paper' ? colors.secondary : colors.tones[tone].ink}" stroke-width="1.6"/></marker>`
  ).join('')
  const frames: string[] = [], objects: string[] = []
  for (const node of [...nodes].sort((a, b) => a.zIndex - b.zIndex)) {
    const layer = node.kind === 'frame' ? frames : objects
    layer.push(`<g transform="translate(${node.x} ${node.y})">${nodeSvg(node, options, colors)}</g>`)
  }
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width * scale}" height="${height * scale}" viewBox="${x} ${y} ${width} ${height}" font-family="${exportFont}" stroke-linecap="round" stroke-linejoin="round">` +
    (frame ? `<title>${escapeXml(frame.data.text || '画框')}</title>` : '') +
    '<defs>' + markers + (dots ? `<pattern id="dots" width="24" height="24" patternUnits="userSpaceOnUse"><circle cx="1" cy="1" r=".85" fill="${colors.muted}" opacity=".39"/></pattern>` : '') + '</defs>' +
    `<rect ${background} fill="${colors.canvas}"/>` + (dots ? `<rect ${background} fill="url(#dots)"/>` : '') +
    frames.join('') + links.map(link => link.svg).join('') + objects.join('') + '</svg>'
  return { svg, width: width * scale, height: height * scale }
}

export function renderCanvasSvg(graph: CanvasGraph, options: CanvasExportOptions = {}): string {
  return render(graph, options, 1).svg
}

export async function renderCanvasPng(graph: CanvasGraph, options: CanvasExportOptions = {}): Promise<Blob> {
  const { svg, width, height } = render(graph, options, 2)
  if (width > 32767 || height > 32767 || width * height > 67_108_864) {
    throw new Error('白板过大，无法生成 2x PNG。请导出 SVG 或选择一个画框。')
  }
  // This data URL is allowed by the desktop CSP. Rasterize at the final
  // intrinsic dimensions, independently of device pixel ratio and viewport.
  const image = new Image()
  image.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg)
  await image.decode()
  const canvas = new OffscreenCanvas(width, height)
  const context = canvas.getContext('2d')
  if (!context) throw new Error('无法创建离屏画布')
  context.drawImage(image, 0, 0, width, height)
  return canvas.convertToBlob({ type: 'image/png' })
}

async function inlineImage(node: CanvasNode, file: File) {
  const image = await createImageBitmap(file)
  try {
    const scale = Math.min(1, 2 * node.width / image.width, 2 * node.height / image.height)
    const canvas = new OffscreenCanvas(Math.ceil(image.width * scale), Math.ceil(image.height * scale))
    const context = canvas.getContext('2d')
    if (!context) throw new Error('无法创建离屏画布')
    context.drawImage(image, 0, 0, canvas.width, canvas.height)
    return await dataUrl(await canvas.convertToBlob({ type: 'image/png' }))
  } finally { image.close() }
}

interface DownloadOptions extends Pick<CanvasExportOptions, 'background' | 'frameId'> {
  files?: ReadonlyMap<string, File>
}

export async function downloadCanvas(graph: CanvasGraph, board: HTMLElement, title: string,
  format: CanvasExportFormat, { files, ...options }: DownloadOptions = {}) {
  const { nodes, frame } = scope(graph, options.frameId)
  const cards = new Map<string, Card>(), images = new Map<string, string>()
  const config = { ...options, cards, images, palette: exportPalette(board), measure: textMeasure() }
  let missing = 0
  for (const node of nodes) {
    if (node.kind === 'document_card' || node.kind === 'block_card') {
      const source = await readCardSource(node.refDocId, node.refBlockId).catch(() => null)
      if (!source?.found) missing++
      cards.set(node.id, source?.found ? { title: displayTitle(source.docTitle),
        excerpt: cardExcerpt(source.plainText) } : { title: '找不到来源' })
    } else if (node.kind === 'image') {
      const file = node.data.assetId && files?.get(node.data.assetId)
      const uri = file && await inlineImage(node, file).catch(() => undefined)
      if (uri) images.set(node.id, uri)
      else missing++
    }
  }
  const blob = format === 'png' ? await renderCanvasPng(graph, config) :
    new Blob([renderCanvasSvg(graph, config)], { type: 'image/svg+xml;charset=utf-8' })
  const link = document.createElement('a')
  const name = (frame?.data.text || title).trim().replace(/[\\/:*?"<>|\u0000-\u001f]/gu, '-').slice(0, 96) || '白板'
  link.download = name + (format === 'png' ? '@2x.png' : '.svg')
  link.href = URL.createObjectURL(blob)
  try { link.click() }
  finally { window.setTimeout(() => URL.revokeObjectURL(link.href), 30_000) }
  return { missing }
}
