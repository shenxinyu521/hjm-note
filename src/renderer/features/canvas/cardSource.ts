import type { TransclusionPayload } from '../../../shared/contracts/knowledge'
import { previewText } from '../knowledge/client'

export async function readCardSource(refDocId: string | null, refBlockId: string | null): Promise<TransclusionPayload> {
  const { knowledge, documents } = window.hjmnote
  if (knowledge?.resolveTransclusion) return knowledge.resolveTransclusion({
    docId: refDocId ?? undefined, blockId: refBlockId ?? undefined
  })
  const page = refDocId ? await documents.get(refDocId) : undefined
  const block = page?.blocks.find(item => item.id === refBlockId)
  return {
    found: !!page && !page.deletedAt && (!refBlockId || !!block),
    docId: page?.id ?? '', docTitle: page?.title ?? '', docIcon: page?.icon ?? null,
    blockId: block?.id, blockType: block?.type, plainText: block?.plainText ?? page?.plainText ?? '',
    backlinkCount: 0
  }
}

export function cardExcerpt(value: string) {
  return previewText(value.slice(0, 1024).replace(/^\s*(?:#{1,6}|[-*+])\s+/gm, ' ')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1').replace(/\*\*(.+?)\*\*/g, '$1'), 180)
}
