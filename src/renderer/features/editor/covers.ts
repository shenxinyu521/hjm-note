import { z } from 'zod'

export const coverPresets = [
  { id: 'mountains', name: '暖山晨曦' },
  { id: 'terracotta-silk', name: '暖陶丝绸' },
  { id: 'warm-parchment', name: '微噪手抄纸' },
  { id: 'cedar-fog', name: '松林薄雾' },
  { id: 'amber-horizon', name: '琥珀地平线' },
  { id: 'obsidian-ink', name: '曜石水墨' },
  { id: 'alpine-mineral', name: '岩青矿石' },
  { id: 'sage-linen', name: '鼠尾草亚麻' }
] as const

export type CoverPresetId = typeof coverPresets[number]['id']
export type CoverValue =
  | { kind: 'preset'; id: CoverPresetId; pos: number }
  | { kind: 'asset'; id: string; pos: number }

const assetId = z.uuidv7()

export function clampCoverPosition(pos: number) {
  return Number.isFinite(pos) ? Math.min(100, Math.max(0, Math.round(pos))) : 50
}

export function decodeCover(value: string | null | undefined): CoverValue | null {
  if (value === 'mountains') return { kind: 'preset', id: 'mountains', pos: 50 }
  const match = value && /^(preset|asset):([a-zA-Z0-9-]+)@(-?\d+(?:\.\d+)?)$/.exec(value)
  if (!match) return null
  const pos = clampCoverPosition(Number(match[3]))
  const id = match[2]!
  if (match[1] === 'asset') return assetId.safeParse(id).success ? { kind: 'asset', id, pos } : null
  const preset = coverPresets.find(preset => preset.id === id)
  return preset ? { kind: 'preset', id: preset.id, pos } : null
}

export function encodeCover(cover: CoverValue) {
  if (cover.kind === 'asset' && !assetId.safeParse(cover.id).success) throw new Error('本地图片标识无效')
  return cover.kind + ':' + cover.id + '@' + clampCoverPosition(cover.pos)
}
