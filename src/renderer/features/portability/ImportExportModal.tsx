import { useId, useRef, useState } from 'react'
import { AnimatePresence, motion } from 'motion/react'
import {
  ArrowDownToLine, ArrowRight, ArrowRightLeft, ArrowUpFromLine, BookOpen, Check, CheckCircle2, ChevronRight,
  CircleAlert, FileCode2, FileText, Folder, FolderOpen, FolderTree, Gem, Image, LockKeyholeOpen,
  NotebookTabs, ScanSearch, ShieldCheck, type LucideIcon
} from 'lucide-react'
import type {
  ExportFormat, ImportMode, ImportReport, PortabilityApi
} from '../../../shared/contracts/portability'
import { displayTitle } from '../../../shared/text'
import type { DocumentSummary } from '../../../shared/types'
import { ensureSaved, failureMessage, filename, joinPickedDirectory, suggestedName, transferApi, type Flush } from './client'
import { Button, Frame, Segments, selectWithKeys, useEntrance } from './ui'
import './transfer.css'

export type TransferTab = 'import' | 'document' | 'vault'
export interface ImportExportModalProps {
  open: boolean
  onClose: () => void
  initialTab?: TransferTab
  currentDocument?: Pick<DocumentSummary, 'id' | 'title'> | null
  vaultName?: string
  api?: PortabilityApi
  pickDirectory?: () => Promise<string | null>
  pickSavePath?: (suggestedName: string, format: ExportFormat) => Promise<string | null>
  flush?: Flush
  onImported?: (report: ImportReport) => void | Promise<void>
}

const tabs = [
  { value: 'import', label: '导入知识库', icon: ArrowDownToLine },
  { value: 'document', label: '导出当前文档', icon: ArrowUpFromLine },
  { value: 'vault', label: '导出全库备份', icon: FolderTree }
] as const
interface Card<T> { value: T; label: string; hint: string; icon: LucideIcon }
const modes: Card<ImportMode>[] = [
  { value: 'auto', label: '自动识别', hint: 'Markdown 与 CSV', icon: ScanSearch },
  { value: 'obsidian', label: 'Obsidian Vault', hint: '双链、标签与图片', icon: Gem },
  { value: 'notion', label: 'Notion 导出包', hint: '页面与数据库', icon: NotebookTabs }
]
const formats: Card<ExportFormat>[] = [
  { value: 'markdown', label: 'Markdown', hint: '原文与附件', icon: FileText },
  { value: 'html', label: '精美网页', hint: '离线阅读', icon: FileCode2 },
  { value: 'pdf', label: '印刷级', hint: 'A4 版式', icon: BookOpen }
]
const extension = { markdown: '.md', html: '.html', pdf: '.pdf' }

function Cards<T extends string>({ items, label, value, onChange, disabled, suffix }: {
  items: Card<T>[]; label: string; value: T; onChange: (next: T) => void; disabled: boolean; suffix?: Record<T, string>
}) {
  const spring = useEntrance()
  return <div className="pt-cards" role="radiogroup" aria-label={label}>
    {items.map(({ value: key, label: name, hint, icon: Icon }, i) => {
      const active = value === key
      return <Button key={key} role="radio" className="pt-card" disabled={disabled} aria-checked={active}
        tabIndex={active ? 0 : -1} onClick={() => onChange(key)}
        onKeyDown={event => selectWithKeys(event, i, items.length)}>
        <span className="pt-card-top">
          <span className="pt-tile"><Icon aria-hidden size={18} /></span>
          <span className="pt-radio" aria-hidden>{active && <motion.span {...spring}><Check size={11} strokeWidth={2.5} /></motion.span>}</span>
        </span>
        <strong>{name}{suffix && <small>{suffix[key]}</small>}</strong><span>{hint}</span>
      </Button>
    })}
  </div>
}

function ImportSummary({ report }: { report: ImportReport }) {
  const counts = [
    ['文档', report.importedDocs], ['数据库', report.importedDatabases],
    ['附件', report.importedAssets], ['提醒', report.warnings.length]
  ] as const
  return <section className="pt-summary" aria-label="导入结果">
    <h3><CheckCircle2 size={18} />导入完成</h3>
    <dl>{counts.map(([name, count]) => <div key={name}><dt>{name}</dt><dd>{count.toLocaleString()}</dd></div>)}</dl>
    {report.skippedFiles > 0 && <p>已跳过 {report.skippedFiles} 个文件。</p>}
    {!!report.warnings.length && <ul tabIndex={0} aria-label="导入提醒">{report.warnings.map((warning, index) =>
      <li key={index}><CircleAlert size={14} />{warning}</li>)}</ul>}
  </section>
}

function VaultPreview({ name }: { name: string }) {
  return <section className="pt-vault">
    <h3>把知识库带到任何地方</h3>
    <p>每篇文档保存为 Markdown，保留层级、标签和双链。图片随库复制，离线也能阅读。</p>
    <div className="pt-tree" aria-label="备份结构示例">
      <div><FolderOpen size={16} /><strong>{name}</strong><span>导出结构预览</span></div>
      <div><FileText size={15} />文档.md<span>含 YAML 元数据</span></div>
      <div><Folder size={15} />文档 /<span>嵌套子页面</span></div>
      <div><Image size={15} />assets /<span>本地附件 · 自动去重</span></div>
    </div>
  </section>
}

function Transfer({ currentDocument: doc, initialTab = 'import', api, pickSavePath, flush, onImported,
  vaultName, busy, setBusy, pickDirectory = () => window.hjmnote.vault.openDirectoryDialog() }: ImportExportModalProps & {
    busy: string; setBusy: (state: string) => void
  }) {
  const [tab, setTab] = useState<TransferTab>(initialTab)
  const [mode, setMode] = useState<ImportMode>('auto')
  const [format, setFormat] = useState<ExportFormat>('markdown')
  const [name, setName] = useState(suggestedName(doc?.title || ''))
  const [source, setSource] = useState('')
  const [summary, setSummary] = useState<ImportReport>()
  const [error, setError] = useState('')
  const [toast, setToast] = useState('')
  const locked = useRef(false)
  const spring = useEntrance()
  const id = useId()
  const importing = tab === 'import'
  const single = tab === 'document'
  const invalid = !name.trim() || /[\\/:*?"<>|\u0000-\u001f\u007f]/.test(name) || /[. ]$/.test(name)

  function resetFeedback() { setToast(''); setError('') }
  async function run(action: 'choose' | 'submit') {
    if (locked.current) return
    resetFeedback()
    locked.current = true
    setBusy('选择位置…')
    try {
      if (action === 'choose') {
        const path = await pickDirectory()
        if (path) setSource(path)
      } else if (importing) {
        if (summary) { setSource(''); setSummary(undefined); return }
        if (!source) return
        setBusy('正在导入…')
        await ensureSaved(flush)
        const report = await transferApi(api).importFolder({ sourceDir: source, mode })
        setSummary(report)
        try { await onImported?.(report) }
        catch { setError('文档已导入，列表刷新失败。请重新打开知识库，无需再次导入。') }
      } else if (single && doc) {
        const file = name.trim() + extension[format]
        const path = pickSavePath ? await pickSavePath(file, format) : await pickDirectory().then(dir =>
          dir && joinPickedDirectory(dir, file))
        if (!path) return
        setBusy('正在导出…')
        await ensureSaved(flush)
        const result = await transferApi(api).exportDocument({ docId: doc.id, format, targetPath: path })
        setToast('已导出 ' + filename(result.filePath))
      } else if (!single) {
        const targetDir = await pickDirectory()
        if (!targetDir) return
        setBusy('正在备份…')
        await ensureSaved(flush)
        const result = await transferApi(api).exportVaultMarkdown({ targetDir })
        setToast('已导出 ' + result.exportedDocs + ' 篇文档和 ' + result.exportedAssets + ' 个附件')
      }
    } catch (error) { setError(failureMessage(error)) }
    finally { locked.current = false; setBusy('') }
  }

  const action = importing ? (summary ? '继续导入' : '开始导入') : single ? '选择保存位置并导出' : '选择文件夹并导出'
  const disabled = !!busy || (importing ? !summary && !source : single && (!doc || invalid))
  return <>
    <Segments<TransferTab> items={tabs} label="导入与导出" value={tab} disabled={!!busy} panelId={id}
      onChange={next => { resetFeedback(); setTab(next) }} />
    <form onSubmit={event => { event.preventDefault(); if (!disabled) void run('submit') }}>
      <div className="pt-transfer-body" id={id} role="tabpanel" aria-labelledby={id + '-' + tab}>
        <AnimatePresence mode="wait" initial={false}>
          <motion.div key={tab + (importing && summary ? '-done' : '')} {...spring}>
            {importing && (summary ? <ImportSummary report={summary} /> : <>
              <h3>来源格式</h3>
              <Cards items={modes} label="来源格式" value={mode} disabled={!!busy} onChange={next => { resetFeedback(); setMode(next) }} />
              <h3>源文件夹</h3>
              <Button className="pt-folder" disabled={!!busy} onClick={() => void run('choose')} title={source || undefined}>
                <FolderOpen size={17} /><span>{source || '选择文件夹'}</span>
                {source && <small>更换</small>}<ChevronRight size={15} />
              </Button>
              <p>{mode === 'notion' ? '请先解压 Notion 导出的 Markdown 与 CSV 文件。' :
                '按原目录层级导入文档和表格，引用的本地图片将自动复制。'}</p>
            </>)}
            {single && (doc ? <>
              <h3>导出格式<span title={doc.title}>{displayTitle(doc.title)}</span></h3>
              <Cards items={formats} label="导出格式" suffix={extension} value={format}
                disabled={!!busy} onChange={next => { resetFeedback(); setFormat(next) }} />
              <h3><label htmlFor={id + '-name'}>文件名</label></h3>
              <div className="pt-name" data-invalid={invalid}>
                <FileText size={16} /><input id={id + '-name'} value={name} disabled={!!busy}
                  aria-invalid={invalid} maxLength={80} onChange={event => { resetFeedback(); setName(event.target.value) }} />
                <span>{extension[format]}</span>
              </div>
              <p>{invalid ? '请填写有效文件名，避免路径符号、末尾空格或句点。' : format === 'markdown' ?
                '引用的图片保存在同级 assets 文件夹，使用相对路径。' :
                format === 'html' ? '文字、排版与本地图片保存在一个文件中，可离线打开。' : '按 A4 纸张排版，保留背景与本地图片。'}</p>
            </> : <div className="pt-empty"><FileText size={24} />打开一篇文档后，即可选择导出格式。</div>)}
            {tab === 'vault' && <VaultPreview name={vaultName || '我的知识库'} />}
          </motion.div>
        </AnimatePresence>
      </div>
      {error && <p className="pt-error" role="alert"><CircleAlert size={15} />{error}</p>}
      <footer className="pt-footer">
        <div className="pt-feedback" role="status" aria-live="polite">
          {toast ? <motion.span key={toast} {...spring} className="pt-toast" title={toast}><CheckCircle2 size={15} />
            <span>{toast}</span></motion.span> : tab === 'vault' ? <><LockKeyholeOpen size={14} />零数据锁定</> :
            <><ShieldCheck size={14} />{importing ? '仅复制，不修改源文件' : '仅保存在本机'}</>}
        </div>
        <Button className="pt-primary" type="submit" disabled={disabled}>{busy || action}
          {!busy && <ArrowRight size={14} aria-hidden />}</Button>
      </footer>
    </form>
  </>
}

export function ImportExportModal(props: ImportExportModalProps) {
  const [busy, setBusy] = useState('')
  // Keep the frame mounted for its exit spring. A fresh content instance owns
  // the file selection on each opening or document switch.
  return <Frame open={props.open} title="导入与导出" icon={ArrowRightLeft} onClose={props.onClose}
    busy={!!busy} className="pt-transfer">
    <Transfer key={props.currentDocument?.id} {...props} busy={busy} setBusy={setBusy} />
  </Frame>
}
