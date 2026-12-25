import type { ProseMirrorNode } from './contracts/editor'

export interface Entity {
  id: string
  createdAt: number
  updatedAt: number
  deletedAt: number | null
  revision: number
}

export interface Vault extends Entity {
  name: string
  path: string
}

export interface VaultStatus {
  activeVault: Vault
  recentVaults: Vault[]
  stats: { documentCount: number; blockCount: number; tagCount: number; dbSizeBytes: number }
}

export interface Tag extends Entity {
  name: string
  color: string | null
}

export interface TagWithCount extends Tag {
  count: number
}

export const documentKinds = ['page', 'daily', 'database_row', 'template', 'folder'] as const
export type DocumentKind = typeof documentKinds[number]

export interface DocumentSummary extends Entity {
  parentId: string | null
  kind: DocumentKind
  dailyKey: string | null
  title: string
  icon: string | null
  cover: string | null
  fontFamily: AppSettings['fontFamily'] | null
  fullWidth: boolean | null
  rank: string
  isFavorite: boolean
  isPinned: boolean
  wordCount: number
  tags: Tag[]
}

export interface BlockContent {
  type: 'paragraph' | 'heading'
  text: string
  level?: number
}

export interface Block extends Entity {
  docId: string
  parentBlockId: string | null
  rank: string
  type: string
  plainText: string
  content: ProseMirrorNode
}

export interface Document extends DocumentSummary {
  plainText: string
  content: { type: 'doc'; content: ProseMirrorNode[] }
}

export interface DocumentDetail extends Document {
  blocks: Block[]
  backlinks: Pick<DocumentSummary, 'id' | 'title' | 'icon'>[]
}

export interface UpdateDocumentInput {
  title?: string
  plainText?: string
  parentId?: string | null
  isFavorite?: boolean
  isPinned?: boolean
  icon?: string | null
  cover?: string | null
  fontFamily?: AppSettings['fontFamily'] | null
  fullWidth?: boolean | null
  tagNames?: string[]
}

export interface CreateDocumentInput extends UpdateDocumentInput {
  id?: string
  kind?: DocumentKind
  dailyKey?: string
}

export interface Link extends Entity {
  sourceDocId: string
  sourceBlockId: string | null
  targetDocId: string
  targetBlockId: string | null
  kind: string
}

export interface Database extends Entity {
  docId: string | null
  title: string
  icon: string | null
  description: string | null
}

export interface Canvas extends Entity {
  parentId: string | null
  title: string
  icon: string | null
  viewport: { x: number; y: number; zoom: number }
}

export interface Snapshot extends Entity {
  docId: string
  title: string
  content: Document['content']
  plainText: string
  reason: string
}

export interface SearchOptions {
  limit?: number
  tagId?: string
}

export interface SearchSegment { text: string; match: boolean }
export interface SearchHit {
  id: string
  title: string
  icon: string | null
  snippet: string
  titleSegments: SearchSegment[]
  snippetSegments: SearchSegment[]
  updatedAt: number
}
export type SearchResult = SearchHit

export const themes = ['warm-paper', 'crisp-light', 'deep-obsidian'] as const
export const fontFamilies = ['editorial', 'sans', 'serif', 'rounded', 'calligraphy', 'mono'] as const
export const fontSizes = ['sm', 'md', 'lg'] as const
export const lineHeights = ['compact', 'normal', 'relaxed'] as const
export type Theme = typeof themes[number]
export type FontFamily = typeof fontFamilies[number]
export type FontSize = typeof fontSizes[number]
export type LineHeight = typeof lineHeights[number]

export interface AppSettings {
  theme: Theme
  fontFamily: FontFamily
  fontSize: FontSize
  lineHeight: LineHeight
  fullWidth: boolean
  sidebarWidth: number
  inspectorOpen: boolean
  sidebarOpen: boolean
}

export const defaultSettings: AppSettings = {
  theme: 'warm-paper',
  fontFamily: 'editorial',
  fontSize: 'md',
  lineHeight: 'normal',
  fullWidth: false,
  sidebarWidth: 256,
  inspectorOpen: true,
  sidebarOpen: true
}
