import { useEffect, useLayoutEffect, useRef, useState, type PointerEvent } from 'react'
import { AnimatePresence, motion, useReducedMotion } from 'motion/react'
import { Check, ImageOff, Images, MoveVertical, Trash2, Upload } from 'lucide-react'
import { SPRING_SNAPPY } from '../../motion'
import { isComposing, Popover } from './components/Popover'
import { clampCoverPosition, coverPresets, decodeCover, encodeCover, type CoverValue } from './covers'
import { CoverArt } from './covers/CoverArt'
import { imageTypes, readImage, type UploadAsset } from './uploads'

export interface CoverStudioProps {
  anchor: HTMLElement | null
  cover: string | null
  onChange: (cover: string) => void
  onClose: () => void
  onUploadAsset?: UploadAsset
}

/** Can also be anchored to an external “添加封面” action on a page without a cover. */
export function CoverStudio({ anchor, cover, onChange, onClose, onUploadAsset }: CoverStudioProps) {
  const value = decodeCover(cover)
  const file = useRef<HTMLInputElement>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const request = useRef(0)
  useEffect(() => {
    setBusy(false)
    setError('')
    return () => { request.current++ }
  }, [anchor, cover])

  function select(next: CoverValue) {
    onChange(encodeCover(next))
    onClose()
    anchor?.focus({ preventScroll: true })
  }
  async function upload(image: File) {
    const token = ++request.current
    setBusy(true)
    setError('')
    try {
      const input = await readImage(image)
      if (token !== request.current) return
      const save = onUploadAsset ?? window.hjmnote?.assets.save
      if (!save) throw new Error('当前知识库暂不支持上传图片')
      const asset = await save(input)
      if (token === request.current) select({ kind: 'asset', id: asset.id, pos: 50 })
    } catch (error) {
      if (token === request.current) setError(error instanceof Error ? error.message : '保存封面失败，请重试')
    } finally {
      if (token === request.current) setBusy(false)
    }
  }
  return <Popover anchor={anchor} label="封面工作室" className="ed-cover-studio" focusFirst placement="bottom-end"
    onDismiss={onClose}>
    <div className="ed-micro">封面工作室</div>
    <div className="ed-cover-grid">
      {coverPresets.map(({ id, name }) => {
        const active = value?.kind === 'preset' && value.id === id
        return <button key={id} type="button" disabled={busy} aria-pressed={active}
          onClick={() => select({ kind: 'preset', id, pos: active ? value.pos : 50 })}>
          <span className="ed-cover-sample"><CoverArt preset={id} /></span>
          <span>{name}{active && <Check size={13} />}</span>
        </button>
      })}
    </div>
    <input type="file" hidden ref={file} aria-label="选择封面图片" accept={imageTypes}
      onChange={event => {
        const selected = event.target.files?.[0]
        event.target.value = ''
        if (selected) void upload(selected)
      }} />
    <button className="ed-item ed-cover-upload" type="button" disabled={busy} onClick={() => file.current?.click()}>
      <Upload size={15} />{busy ? '正在保存图片…' : '上传本地图片'}<span>≤ 25 MB</span>
    </button>
    {error && <div className="ed-error" role="alert">{error}</div>}
  </Popover>
}

export interface CoverBannerProps {
  cover: string | null
  onChange?: (cover: string | null) => void
  onUploadAsset?: UploadAsset
}

export function CoverBanner({ cover, ...props }: CoverBannerProps) {
  const value = decodeCover(cover)
  return value && <Banner cover={cover} value={value} {...props} />
}

function Banner({ cover, value, onChange, onUploadAsset }: CoverBannerProps & { value: CoverValue }) {
  const [anchor, setAnchor] = useState<HTMLElement | null>(null)
  const [draft, setDraft] = useState<number | null>(null)
  const [failedId, setFailedId] = useState<string>()
  const failed = failedId === value.id
  const viewport = useRef<HTMLDivElement>(null)
  const adjust = useRef<HTMLButtonElement>(null)
  const drag = useRef<{ id: number; y: number; start: number; range: number } | null>(null)
  const editing = draft !== null
  const pos = draft ?? value.pos
  const reduced = useReducedMotion()
  const rest = reduced ? { opacity: 0 } : { opacity: 0, scale: .97, y: 4 }
  const transition = reduced ? { duration: 0 } : SPRING_SNAPPY

  useLayoutEffect(() => {
    drag.current = null
    setDraft(null)
    setAnchor(null)
  }, [cover])
  useLayoutEffect(() => {
    if (editing) viewport.current?.focus({ preventScroll: true })
  }, [editing])

  function start(event: PointerEvent<HTMLDivElement>) {
    if (!editing || event.button !== 0 || drag.current) return
    event.preventDefault()
    const element = event.currentTarget
    element.setPointerCapture(event.pointerId)
    const image = element.querySelector('img')
    const height = image?.naturalWidth ? element.clientWidth * image.naturalHeight / image.naturalWidth : 0
    // object-fit: cover can crop more than the overscan on a portrait image.
    const range = Math.max(height, element.firstElementChild?.clientHeight ?? 0) - element.clientHeight
    drag.current = { id: event.pointerId, y: event.clientY, start: pos, range: Math.max(1, range) }
  }
  function move(event: PointerEvent<HTMLDivElement>) {
    const current = drag.current
    if (current?.id !== event.pointerId) return
    setDraft(clampCoverPosition(current.start + (current.y - event.clientY) * 100 / current.range))
  }
  function finish(save: boolean) {
    drag.current = null
    if (save && pos !== value.pos) onChange?.(encodeCover({ ...value, pos }))
    setDraft(null)
    requestAnimationFrame(() => adjust.current?.focus({ preventScroll: true }))
  }
  return <div className="ed-cover-banner" data-editing={editing} data-open={!!anchor}
    onKeyDown={event => {
      if (!editing || isComposing(event.nativeEvent)) return
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        finish(false)
      }
    }}>
    <div ref={viewport} className="ed-cover-viewport" tabIndex={editing ? 0 : undefined}
      role={editing ? 'slider' : undefined} aria-label={editing ? '封面垂直位置' : undefined}
      aria-orientation={editing ? 'vertical' : undefined} aria-valuenow={draft ?? undefined}
      aria-valuemin={editing ? 0 : undefined} aria-valuemax={editing ? 100 : undefined}
      onPointerDown={start} onPointerMove={move} onLostPointerCapture={() => { drag.current = null }}
      onPointerCancel={() => { if (drag.current) setDraft(drag.current.start); drag.current = null }}
      onKeyDown={event => {
        if (!editing || isComposing(event.nativeEvent)) return
        const step = event.shiftKey ? 5 : 1
        switch (event.key) {
          case 'ArrowDown': setDraft(clampCoverPosition(pos - step)); break
          case 'ArrowUp': setDraft(clampCoverPosition(pos + step)); break
          case 'Home': setDraft(0); break
          case 'End': setDraft(100); break
          case 'Enter': finish(true); break
          default: return
        }
        event.preventDefault()
        event.stopPropagation()
      }}>
      <div className="ed-cover-art" data-kind={value.kind} style={{ top: pos + '%', translate: '0 -' + pos + '%' }}>
        {value.kind === 'preset' ? <CoverArt preset={value.id} /> : !failed &&
          <img src={'hjm-asset://' + value.id} alt="" draggable={false} style={{ objectPosition: '50% ' + pos + '%' }}
            onError={() => setFailedId(value.id)} />}
      </div>
      {failed && <span className="ed-cover-missing"><ImageOff size={16} /> 无法读取封面图片</span>}
    </div>
    {onChange && <>
      <AnimatePresence initial={false}>
        {editing ? <motion.div key="position" className="ed-cover-controls" initial={rest}
          animate={{ opacity: 1, y: 0, scale: 1 }} exit={rest} transition={transition}>
          <button className="ed-text-btn" type="button" onClick={() => finish(false)}>取消</button>
          <button className="ed-primary" type="button" onClick={() => finish(true)}>保存位置</button>
        </motion.div> : <div key="tools" className="ed-cover-controls ed-cover-actions">
          <button type="button" className="ed-text-btn" aria-expanded={!!anchor} aria-haspopup="dialog"
            onClick={event => setAnchor(anchor ? null : event.currentTarget)}><Images size={14} />更换封面</button>
          <button ref={adjust} type="button" className="ed-text-btn" disabled={failed}
            onClick={() => setDraft(value.pos)}><MoveVertical size={14} />调整位置</button>
          <button type="button" className="ed-text-btn ed-danger" onClick={() => onChange(null)}><Trash2 size={14} />移除</button>
        </div>}
        {editing && <motion.div key="hint" className="ed-cover-hint" initial={rest}
          animate={{ opacity: 1, y: 0, scale: 1 }} exit={rest} transition={transition}>
          <MoveVertical size={14} />拖动调整构图<span>{pos}%</span>
        </motion.div>}
      </AnimatePresence>
      <CoverStudio anchor={anchor} cover={cover} onChange={onChange} onClose={() => setAnchor(null)} onUploadAsset={onUploadAsset} />
    </>}
  </div>
}
