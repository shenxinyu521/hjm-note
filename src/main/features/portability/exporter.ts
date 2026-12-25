import { mkdirSync, rmdirSync } from 'node:fs'
import { basename, relative, sep } from 'node:path'
import { scanKnowledgeText, titleKey } from '../../../shared/contracts/knowledge'
import {
  exportDocumentSchema, exportVaultSchema, nextMarkdownFence, renderStandaloneHtml, richDocToMarkdown,
  type ExportDocumentInput, type ExportedDocument, type ExportReport, type ExportVaultInput
} from '../../../shared/contracts/portability'
import { displayValue } from '../../../shared/formula'
import type { DocumentDetail, DocumentSummary } from '../../../shared/types'
import type { VaultManager } from '../../vault/vaultManager'
import { DatabaseRepo } from '../database/databaseRepo'
import { ExportTarget, readAsset, singleTarget } from './exportTarget'
import { renderHtmlToPdf, type RenderPdf } from './pdf'

function frontmatter(doc: DocumentDetail) {
  return [
    '---', 'id: ' + doc.id, 'title: ' + JSON.stringify(doc.title),
    'tags: ' + JSON.stringify(doc.tags.map(t => t.name)),
    'created: ' + new Date(doc.createdAt).toISOString(), 'updated: ' + new Date(doc.updatedAt).toISOString(),
    '---', ''
  ].join('\n')
}

// Database rows are active documents too. Bring their human-readable properties
// along so a row whose body is empty is still meaningful outside HJM·NOTE.
function rowMarkdown(manager: VaultManager, docId?: string) {
  const records = new Map<string, string>()
  const repo = new DatabaseRepo(manager)
  const cell = (text: string) => text.replaceAll('|', '\\|').replace(/\r\n?|\n/g, '<br>')
  const ids = docId ? manager.db.all<{ id: string }>('SELECT database_id AS id FROM database_rows WHERE doc_id=?', docId)
    : repo.list()
  for (const { id } of ids) {
    const detail = repo.get(id)
    if (!detail) continue
    for (const row of detail.rows) {
      if (docId && row.docId !== docId) continue
      const lines = ['| ' + cell(detail.database.title) + ' | 值 |', '| --- | --- |']
      for (const property of detail.properties) {
        const value = displayValue(row, property)
        const text = Array.isArray(value) ? value.join('、') : String(value ?? '')
        lines.push('| ' + cell(property.name) + ' | ' + cell(text) + ' |')
      }
      records.set(row.docId, lines.join('\n'))
    }
  }
  return records
}

function body(doc: DocumentDetail, row: string | undefined, pageTarget: (id: string) => string | undefined) {
  const text = richDocToMarkdown(doc.content, doc.plainText, undefined, pageTarget)
  return row ? row + (text ? '\n\n' + text : '') : text
}

const assetUrl = /hjm-asset:\/\/([0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})\/?/gi

function resolveMarkdown(text: string, asset: (id: string) => string, wiki?: (title: string, alias?: string) => string) {
  function prose(text: string) {
    const output: string[] = []
    const rewriteAssets = (source: string) => source.replace(assetUrl, (_raw, id: string) => asset(id.toLowerCase()))
    let cursor = 0
    for (const span of scanKnowledgeText(text)) {
      const raw = text.slice(span.from, span.to)
      output.push(rewriteAssets(text.slice(cursor, span.from)))
      if (raw.startsWith('`')) output.push(raw)
      else if (span.link?.targetTitle && wiki) {
        const link = wiki(span.link.targetTitle, span.link.alias)
        output.push(link ? (span.link.kind === 'embed_doc' ? '!' : '') + '[[' + link + ']]' : raw)
      } else output.push(rewriteAssets(raw))
      cursor = span.to
    }
    output.push(rewriteAssets(text.slice(cursor)))
    return output.join('')
  }
  if (!/^ {0,3}(?:`{3,}|~{3,})/m.test(text)) return prose(text)
  // Code examples can include valid-looking asset IDs and WikiLinks. Never
  // resolve these as live vault references while copying or embedding files.
  let fence = ''
  return text.split('\n').map(line => {
    const inside = !!fence
    fence = nextMarkdownFence(line, fence)
    return inside || fence ? line : prose(line)
  }).join('\n')
}

function wikiPaths(docs: DocumentSummary[], paths: Map<string, string>, root: string) {
  const byId = new Map(docs.map(doc => [doc.id, doc]))
  const byTitle = new Map<string, DocumentSummary>()
  const duplicate = new Set<string>()
  for (const doc of docs) {
    const key = titleKey(doc.title)
    const prior = byTitle.get(key)
    if (prior) duplicate.add(key)
    if (!prior || prior.id > doc.id) byTitle.set(key, doc)
  }
  return (title: string, alias?: string) => {
    const doc = byId.get(title) ?? byTitle.get(titleKey(title))
    if (!doc) return ''
    const path = paths.get(doc.id)!
    const name = basename(path, '.md')
    const qualify = doc.kind === 'folder' || duplicate.has(titleKey(doc.title)) || name !== doc.title
    const target = qualify
      ? relative(root, path).slice(0, -3).split(sep).join('/') + (doc.kind === 'folder' ? '/' : '') : name
    const label = (alias || doc.title).replace(/[[\]|\r\n]/g, ' ').trim()
    return target + (label && label !== target ? '|' + label : '')
  }
}

export function exportVaultMarkdown(manager: VaultManager, input: ExportVaultInput): ExportReport {
  const target = new ExportTarget(exportVaultSchema.parse(input).targetDir)
  const emptyFolders: string[] = []
  try {
    const docs = manager.documents.listTree()
    const parents = new Set(docs.map(doc => doc.parentId))
    const paths = target.paths(docs.map(doc => doc.kind === 'folder' && !doc.title.trim()
      ? { ...doc, title: '未命名文件夹' } : doc))
    const wiki = wikiPaths(docs, paths, target.root)
    const rows = rowMarkdown(manager)
    // Resolve structured links by stable ID first, even if a page has been
    // renamed or two folders contain documents with the same title.
    const stableTarget = (id: string) => paths.has(id) ? id : undefined
    let exportedDocs = 0
    for (const { id, kind } of docs) {
      const path = paths.get(id)!
      if (kind === 'folder') {
        // ExportTarget reserves both names and creates the directory for every
        // parent. Only leaf folders need an explicit, exclusively owned directory.
        if (!parents.has(id)) {
          const dir = path.slice(0, -3)
          mkdirSync(dir, { mode: 0o700 })
          emptyFolders.push(dir)
        }
        continue
      }
      const doc = manager.documents.get(id)!
      const text = resolveMarkdown(body(doc, rows.get(id), stableTarget), asset => target.copyAsset(manager, asset, path), wiki)
      target.write(path, Buffer.from(frontmatter(doc) + text))
      exportedDocs++
    }
    return { exportedDocs, exportedAssets: target.assets.size, targetDir: target.root }
  } catch (error) {
    for (const dir of emptyFolders) {
      try { rmdirSync(dir) } catch { /* Leave directories that now contain other files. */ }
    }
    target.rollback()
    throw error
  }
}

const extensions = { markdown: '.md', html: '.html', pdf: '.pdf' } as const

export async function exportDocument(manager: VaultManager, input: ExportDocumentInput,
  renderPdf: RenderPdf = renderHtmlToPdf): Promise<ExportedDocument> {
  const { docId, format, targetPath } = exportDocumentSchema.parse(input)
  const doc = manager.documents.get(docId)
  if (!doc || doc.deletedAt !== null) throw new Error('文档不存在或已移入回收站')
  if (doc.kind === 'folder') throw new Error('请导出 Markdown 知识库以保留文件夹目录')
  const { target, path } = singleTarget(targetPath, extensions[format])
  const titleFor = (id: string) => manager.db.get<{ title: string }>(
    'SELECT title FROM documents WHERE id=? AND deleted_at IS NULL', id)?.title
  const markdown = body(doc, doc.kind === 'database_row' ? rowMarkdown(manager, docId).get(docId) : undefined, titleFor)
  try {
    let data: Buffer
    if (format === 'markdown') {
      const text = resolveMarkdown(markdown, id => target.copyAsset(manager, id, path))
      data = Buffer.from(frontmatter(doc) + text)
    } else {
      const embedded = new Map<string, string>()
      const text = resolveMarkdown(markdown, id => {
        if (!embedded.has(id)) {
          const { bytes, mimeType } = readAsset(manager, id)
          embedded.set(id, 'data:' + mimeType + ';base64,' + bytes.toString('base64'))
        }
        return embedded.get(id)!
      })
      const html = renderStandaloneHtml({
        title: doc.title, markdown: text, tags: doc.tags.map(t => t.name), updatedAt: doc.updatedAt,
        theme: manager.getSettings().theme === 'crisp-light' ? 'crisp-light' : 'warm-paper'
      })
      data = format === 'pdf' ? await renderPdf(html) : Buffer.from(html)
    }
    if (!data.length) throw new Error('导出内容为空')
    target.write(path, data)
    return { filePath: path, bytes: data.length }
  } catch (error) {
    target.rollback()
    throw error
  }
}
