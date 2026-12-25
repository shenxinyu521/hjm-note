import { useState } from 'react'
import { AnimatePresence, motion, useReducedMotion } from 'motion/react'
import { ChevronDown, CircleAlert, Puzzle, RefreshCw, ShieldCheck } from 'lucide-react'
import type { DesktopState } from './useDesktopState'
import { Toggle, useSnappy } from './controls'
import './extensions.css'

export function PluginsPanel({ state }: { state: DesktopState }) {
  const { busy, loading, plugins, togglePlugin } = state
  const [expanded, setExpanded] = useState(!plugins.length)
  const transition = useSnappy()
  const reduced = useReducedMotion()
  return <>
    <div className="ds-card-heading">
      <h3>本地插件 <span className="ds-count">{plugins.length}</span></h3>
      <button type="button" className="ds-button ds-bordered" disabled={busy} onClick={() => void state.refresh()}>
        <RefreshCw size={14} />重新扫描
      </button>
    </div>
    {loading ? <p>正在读取插件清单…</p> : plugins.length ?
      <div className="ds-group">
        {plugins.map(({ manifest, enabled, error, css, dirPath }) => <div key={dirPath} className="ds-row ds-plugin">
          <span className="ds-extension-icon">{error ? <CircleAlert size={16} /> : <Puzzle size={16} />}</span>
          <div className="ds-grow">
            <div className="ds-plugin-name">
              <strong className="ds-clip" title={manifest.name}>{manifest.name}</strong>
              {!error && <span className="ds-clip">v{manifest.version}</span>}
              <span className="ds-badge" data-status={error ? 'error' : enabled ? 'enabled' : 'off'}>
                {error ? '已隔离' : enabled ? '已启用' : '已停用'}
              </span>
            </div>
            {error ? <p>{error}</p> : <>
              {manifest.description && <p>{manifest.description}</p>}
              <p className="ds-contributions">
                {[manifest.author, (manifest.commands?.length ?? 0) + ' 条命令', css && '自定义样式'].filter(Boolean).join(' · ')}
              </p>
            </>}
          </div>
          <Toggle disabled={!!error || busy} label={manifest.name} checked={enabled && !error}
            onChange={value => void togglePlugin(manifest.id, value)} />
        </div>)}
      </div> : <p>还没有本地插件。添加插件后，点按「重新扫描」。</p>}
    <div className="ds-group ds-guide">
      <button type="button" className="ds-guide-heading" aria-expanded={expanded}
        onClick={() => setExpanded(!expanded)}>
        <span>编写本地插件</span><span className="ds-count">v1</span>
        <motion.span initial={false} animate={{ rotate: expanded ? 180 : 0 }} transition={transition}>
          <ChevronDown size={15} />
        </motion.span>
      </button>
      <AnimatePresence initial={false}>
        {expanded && <motion.div className="ds-guide-body"
          initial={reduced ? false : { height: 0, opacity: 0 }} animate={{ height: 'auto', opacity: 1 }}
          exit={{ height: 0, opacity: 0 }} transition={transition}>
          <p>在知识库里新建 <code>.hjmnote/plugins/reader/manifest.json</code>。</p>
          <p>填写 <code>id</code>、<code>name</code> 和 <code>version</code>。此处的 <code>id</code> 应为 <code>reader</code>，
            与目录同名。将 <code>styles</code> 设为同目录下的 <code>reader.css</code> 即可添加配色。</p>
          <p>在 <code>commands</code> 数组中声明每条命令的 <code>id</code>、<code>label</code> 和 <code>action</code>。
            例如，用下面的命令打开今日日记。</p>
          <pre><code>{'{"id":"today","label":"写日记","action":{"type":"open_daily"}}'}</code></pre>
          <p>还可以用 <code>insert_text</code> 插入文字，用 <code>create_note</code> 新建文档，或用
            <code> toggle_theme</code> 切换主题。在 <code>action.payload</code> 中填写文字、标题或主题 ID。
            启用后按 <kbd>{state.isMac ? '⌘K' : 'Ctrl K'}</kbd> 搜索命令。</p>
        </motion.div>}
      </AnimatePresence>
    </div>
    <div className="ds-local-note">
      <ShieldCheck size={16} />
      <div><strong>声明式扩展</strong><p>插件只能提供样式和四种预定义操作。不会执行 JavaScript，异常插件会单独停用。</p></div>
    </div>
  </>
}
