import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import { AnimatePresence, motion, useReducedMotion } from 'motion/react'
import { ArrowLeft, Braces, FileCode2, Pencil, Plus, Quote, RefreshCw, ShieldCheck, Trash2 } from 'lucide-react'
import {
  cssByteLength, MAX_CSS_BYTES, sanitizeCustomCss, snippetInputNameSchema, starterSnippet, type CssSnippet
} from '../../../shared/contracts/desktop'
import { Toggle, useSnappy } from './controls'
import type { DesktopState } from './useDesktopState'
import './extensions.css'

interface PanelProps {
  state: DesktopState
  onDirty: (value: boolean) => void
}

function Editor({ state, onDirty, item, onBack }: PanelProps & { item?: CssSnippet; onBack: () => void }) {
  const [name, setName] = useState(item?.name ?? '')
  const [css, setCss] = useState(item?.css ?? '')
  const [enabled, setEnabled] = useState(item?.enabled ?? true)
  const numbers = useRef<HTMLPreElement>(null)
  const transition = useSnappy()
  const reduced = useReducedMotion()
  const { setPreview, busy, snippets } = state
  const bytes = cssByteLength(css)
  const sanitized = useMemo(() => sanitizeCustomCss(css), [css])
  const parsed = snippetInputNameSchema.safeParse(name)
  const duplicate = !item && parsed.success && snippets.some(other => parsed.data === other.name)
  const latest = item && snippets.find(current => current.id === item.id)
  const conflict = !!item && (latest?.updatedAt !== item.updatedAt || latest.css !== item.css)
  const dirty = css !== (item?.css ?? '') || (item ? item.enabled !== enabled : !!name)
  const valid = !busy && parsed.success && !duplicate && !conflict && bytes <= MAX_CSS_BYTES && (!!sanitized.trim() || !css.trim())
  const hint = conflict ? '本地文件已改变，请取消并重新打开' : duplicate ? '已有同名片段，请更换名称' : name && !parsed.success ? '名称不能包含路径或特殊符号' :
    bytes > MAX_CSS_BYTES ? '样式不能超过 100 KB' : css !== sanitized ? '已过滤受限内容，预览和保存仅使用净化后的样式。' : ''
  const lines = useMemo(() => css.split('\n').map((_, i) => i + 1).join('\n'), [css])

  useLayoutEffect(() => {
    setPreview({ id: item?.id, css: sanitized, enabled })
    return () => setPreview(undefined)
  }, [item?.id, enabled, sanitized, setPreview])
  useLayoutEffect(() => {
    onDirty(dirty)
    return () => onDirty(false)
  }, [dirty, onDirty])

  async function save() {
    if (!parsed.success || !valid) return
    if (await state.saveSnippet({ name: parsed.data, css: sanitized, enabled })) onBack()
  }

  return <motion.div className="ds-css-editor" initial={reduced ? false : { opacity: 0, y: 4, scale: .98 }}
    animate={{ opacity: 1, y: 0, scale: 1 }} transition={transition}
    onKeyDown={event => {
      if ((event.metaKey || event.ctrlKey) && event.key === 'Enter' && !event.nativeEvent.isComposing && !event.repeat) {
        event.preventDefault()
        void save()
      }
    }}>
    <div className="ds-card-heading">
      <div className="ds-actions"><button type="button" className="ds-icon" aria-label="取消编辑并返回样式列表"
        disabled={busy} onClick={onBack}><ArrowLeft size={16} /></button>{item ? '编辑片段' : '新建片段'}</div>
      <div className="ds-actions"><span>启用样式</span>
        <Toggle label="启用样式" checked={enabled} disabled={busy} onChange={setEnabled} />
      </div>
    </div>
    <label className="ds-filename">
      <FileCode2 size={15} />
      <input type="text" aria-label="片段名称" autoFocus={!item} maxLength={80} value={name} readOnly={!!item || busy}
        placeholder="片段名称" onChange={event => setName(event.target.value)} />
      {!/\.css$/i.test(name) && <span>.css</span>}
    </label>
    <div className="ds-code">
      <pre aria-hidden="true" ref={numbers}>{lines}</pre>
      <textarea aria-label="CSS 代码" autoFocus={!!item} value={css} placeholder={'.ed-content {\n  line-height: 1.8;\n}'}
        readOnly={busy} spellCheck={false} autoCorrect="off" autoCapitalize="off" wrap="off"
        onChange={event => setCss(event.target.value)}
        onScroll={event => { if (numbers.current) numbers.current.scrollTop = event.currentTarget.scrollTop }} />
    </div>
    <div className="ds-code-meta">
      <span aria-live="polite" className={hint ? 'ds-warning' : undefined}>
        {hint || (enabled ? '正在实时预览' : '已暂停预览')}
      </span>
      <span>{(bytes / 1024).toFixed(1)} / 100 KB</span>
    </div>
    <div className="ds-css-sample" aria-label="引用样式预览">
      <div className="hjm-editor"><div className="ed-content">
        <blockquote>好的笔记，总能留下继续思考的空间。</blockquote>
      </div></div>
    </div>
    <div className="ds-editor-footer">
      <button type="button" className="ds-button" disabled={busy} onClick={onBack}>取消</button>
      <button type="button" disabled={!valid} className="ds-button ds-primary" onClick={() => void save()}>
        保存片段 <span>{state.isMac ? '⌘↵' : 'Ctrl ↵'}</span>
      </button>
    </div>
  </motion.div>
}

export function SnippetsPanel({ state, onDirty }: PanelProps) {
  const [editing, setEditing] = useState<CssSnippet | 'new'>()
  const [deleting, setDeleting] = useState<string>()
  const { snippets, busy, loading, toggleSnippet, saveSnippet, deleteSnippet } = state
  const transition = useSnappy()
  const reduced = useReducedMotion()
  const hasStarter = snippets.some(item => item.name === starterSnippet.name)
  if (editing) return <Editor state={state} onDirty={onDirty} item={editing === 'new' ? undefined : editing}
    onBack={() => { setEditing(undefined); setDeleting(undefined) }} />

  return <>
    <div className="ds-card-heading">
      <h3>CSS 片段 <span className="ds-count">{snippets.length}</span></h3>
      <div className="ds-actions">
        <button type="button" className="ds-icon" aria-label="重新扫描样式" title="重新扫描样式" disabled={busy}
          onClick={() => void state.refresh()}><RefreshCw size={14} /></button>
        <button type="button" className="ds-button ds-bordered" disabled={busy} onClick={() => setEditing('new')}>
          <Plus size={14} />新建片段
        </button>
      </div>
    </div>
    {loading ? <p>正在读取本地样式…</p> : <>
      {snippets.length > 0 && <div className="ds-group">
        <AnimatePresence initial={false}>
          {snippets.map(item => <motion.div key={item.id} layout={!reduced} className="ds-row ds-extension"
            initial={{ opacity: 0, y: reduced ? 0 : 4 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }} transition={transition}>
            <span className="ds-extension-icon"><Braces size={16} /></span>
            <div className="ds-grow"><strong className="ds-clip">{item.name}</strong>
              <p className="ds-clip">{deleting === item.id ? '确认删除本地样式文件？' : item.filename}</p>
            </div>
            {deleting === item.id ? <motion.div className="ds-actions" initial={{ opacity: 0 }} animate={{ opacity: 1 }}
              transition={transition}>
              <button type="button" className="ds-button" disabled={busy} autoFocus onClick={() => setDeleting(undefined)}>取消</button>
              <button type="button" className="ds-button ds-danger" disabled={busy} onClick={async () => {
                if (await deleteSnippet(item.id)) setDeleting(undefined)
              }}>确认删除</button>
            </motion.div> : <>
              <div className="ds-actions ds-reveal">
                <button type="button" className="ds-icon" disabled={busy} aria-label={'编辑 ' + item.name} title="编辑片段"
                  onClick={() => setEditing(item)}><Pencil size={14} /></button>
                <button type="button" className="ds-icon ds-danger" disabled={busy} aria-label={'删除 ' + item.name} title="删除片段"
                  onClick={() => setDeleting(item.id)}><Trash2 size={14} /></button>
              </div>
              <Toggle label={item.name} disabled={busy} checked={item.enabled}
                onChange={enabled => void toggleSnippet(item.id, enabled)} />
            </>}
          </motion.div>)}
        </AnimatePresence>
      </div>}
      {!hasStarter && <div className="ds-group ds-starter">
        <div className="ds-row">
          <span className="ds-extension-icon"><Quote size={16} /></span>
          <div className="ds-grow"><strong>{starterSnippet.name}</strong><p>用细边线和衬线字突出正文里的引用。</p></div>
          <button type="button" className="ds-button ds-bordered" disabled={busy}
            onClick={() => void saveSnippet(starterSnippet)}>使用示例</button>
        </div>
        <blockquote>好的笔记，总能留下继续思考的空间。</blockquote>
      </div>}
    </>}
    <div className="ds-local-note">
      <ShieldCheck size={16} />
      <div><strong>仅在本地生效</strong><p>样式保存在 <code>.hjmnote/snippets/</code>，每份最多 100 KB。
        自动过滤外部导入与资源请求。只启用你信任的样式。</p></div>
    </div>
  </>
}
