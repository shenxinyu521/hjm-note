import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { AnimatePresence, motion, useReducedMotion } from 'motion/react'
import { Check, Copy, Download, X } from 'lucide-react'
import { DesktopDialog, Segments, Toggle, useSnappy } from './controls'
import {
  copyShareCard, renderShareCard, saveShareCard, shareTemplates, type ShareContent, type ShareTemplate, type ShareWidth
} from './shareCard'
import './share.css'

export interface ShareCardModalProps extends ShareContent {
  open: boolean
  onClose: () => void
}

const sizes = { phone: 440, standard: 560, wide: 680 } as const
const widthOptions = [
  { id: 'phone', label: '手机竖图', icon: <span>440 px</span> },
  { id: 'standard', label: '标准卡片', icon: <span>560 px</span> },
  { id: 'wide', label: '宽屏长图', icon: <span>680 px</span> }
] as const
const papers = shareTemplates.map(item => ({
  ...item, icon: <span className="ds-paper" data-paper={item.id} aria-hidden="true">
    <span>Aa</span>
  </span>
}))

function ShareStudio({ title, markdown, updatedAt, wordCount, tags, onClose }: Omit<ShareCardModalProps, 'open'>) {
  const [template, setTemplate] = useState<ShareTemplate>('warm-paper')
  const [size, setSize] = useState<keyof typeof sizes>('standard')
  const [showMeta, setShowMeta] = useState(true)
  const [showBrand, setShowBrand] = useState(true)
  const [pixels, setPixels] = useState('')
  const [renderError, setRenderError] = useState('')
  const [actionError, setActionError] = useState('')
  const [busy, setBusy] = useState(false)
  const [done, setDone] = useState<'copy' | 'save'>()
  const preview = useRef<HTMLDivElement>(null)
  const canvas = useRef<HTMLCanvasElement | null>(null)
  const transition = useSnappy()
  const reduced = useReducedMotion()
  const width: ShareWidth = sizes[size]
  const key = [template, width, showMeta, showBrand].join('-')

  useLayoutEffect(() => {
    const host = preview.current
    if (!host) return
    setActionError('')
    setDone(undefined)
    try {
      const sheet = renderShareCard({ title, markdown, updatedAt, wordCount, tags, template, width, showMeta, showBrand })
      canvas.current = sheet
      // Fit short cards in the viewport, but keep a readable type size on long, scrollable notes.
      host.style.width = `clamp(${width * .84}px, ${100 * sheet.width / sheet.height}cqh, ${width}px)`
      host.replaceChildren(sheet)
      setPixels(sheet.width + ' × ' + sheet.height + ' px')
      setRenderError('')
      return () => {
        canvas.current = null
        sheet.remove()
        sheet.width = sheet.height = 0
      }
    } catch (error) {
      setPixels('')
      setRenderError(error instanceof Error ? error.message : '无法生成长图，请重试。')
    }
  }, [title, markdown, updatedAt, wordCount, tags, template, width, showMeta, showBrand])

  useEffect(() => {
    if (!done) return
    const timer = window.setTimeout(() => setDone(undefined), 1800)
    return () => window.clearTimeout(timer)
  }, [done])

  async function exportImage(action: 'copy' | 'save') {
    const sheet = canvas.current
    if (!sheet || busy) return
    setBusy(true)
    setDone(undefined)
    setActionError('')
    try {
      if (action === 'copy') await copyShareCard(sheet)
      else await saveShareCard(sheet, title)
      if (canvas.current === sheet) setDone(action)
    } catch (error) {
      setActionError(error instanceof DOMException ? '无法写入剪贴板，请保存 PNG。' :
        error instanceof Error ? error.message : '导出图片失败，请重试。')
    } finally { setBusy(false) }
  }

  return <>
    <section className="ds-share-stage" aria-label="长图预览" tabIndex={0}>
      <motion.div className="ds-share-proof" key={key} ref={preview} role="img"
        aria-label={title + ' · 卡片预览'} hidden={!!renderError}
        initial={reduced ? false : { opacity: 0, scale: .985, y: 4 }} animate={{ opacity: 1, scale: 1, y: 0 }}
        transition={transition} />
      {renderError && <p role="alert">{renderError}</p>}
    </section>
    <section className="ds-share-tools" aria-label="卡片设置">
      <header>
        <h2>分享为长图</h2>
        <button type="button" className="ds-icon" aria-label="关闭分享" onClick={onClose}><X size={17} /></button>
      </header>
      <div className="ds-share-options">
        <div className="ds-share-templates">
          <h3>卡片样式</h3>
          <Segments label="卡片样式" options={papers} value={template} onChange={setTemplate} disabled={busy} />
        </div>
        <div className="ds-share-width">
          <h3>画布宽度</h3>
          <Segments label="画布宽度" options={widthOptions} value={size} onChange={setSize} disabled={busy} />
        </div>
        <div className="ds-share-flags">
          <div>显示元信息<Toggle label="显示元信息" checked={showMeta} onChange={setShowMeta} disabled={busy} /></div>
          <div>显示 HJM·NOTE 印记<Toggle label="显示 HJM·NOTE 印记" checked={showBrand} onChange={setShowBrand} disabled={busy} /></div>
        </div>
      </div>
      <footer aria-busy={busy}>
        {actionError ? <p role="alert">{actionError}</p> : <p>{pixels}</p>}
        <button type="button" data-ds-focus className="ds-button ds-primary" onClick={() => void exportImage('copy')}
          disabled={busy || !!renderError} aria-live="polite">
          <AnimatePresence mode="wait" initial={false}>
            <motion.span key={done === 'copy' ? 'copied' : 'copy'} initial={{ opacity: 0 }} animate={{ opacity: 1 }}
              exit={{ opacity: 0 }} transition={transition}>
              {done === 'copy' ? <><Check size={15} />已复制</> : <><Copy size={15} />复制图片</>}
            </motion.span>
          </AnimatePresence>
        </button>
        <button type="button" className="ds-button ds-bordered" onClick={() => void exportImage('save')}
          disabled={busy || !!renderError} aria-live="polite">
          {done === 'save' ? <><Check size={15} />已开始下载</> : <><Download size={15} />保存 2x PNG</>}
        </button>
      </footer>
    </section>
  </>
}

export function ShareCardModal({ open, ...props }: ShareCardModalProps) {
  return <DesktopDialog open={open} onClose={props.onClose} title="分享为长图" className="ds-share">
    <ShareStudio {...props} />
  </DesktopDialog>
}
