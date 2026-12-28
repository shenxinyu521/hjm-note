import { useEffect, useId, useState, type KeyboardEvent } from 'react'
import { AnimatePresence, motion, useReducedMotion } from 'motion/react'
import { Activity, AlertCircle, ArrowUpCircle, Code2, Folder, Keyboard, Palette, Puzzle, Sparkles, X } from 'lucide-react'
import type { UpdateState } from '../../../shared/contracts/desktop'
import { AiSettingsPanel } from '../ai/settings'
import { useCloudAiStore } from '../../stores/cloudAiStore'
import { SPRING_PANEL } from '../../motion'
import { AppearancePanel } from './AppearancePanel'
import { DesktopDialog, useSnappy } from './controls'
import { HealthPanel } from './HealthPanel'
import { PluginsPanel } from './PluginsPanel'
import { ShortcutPanel } from './ShortcutPanel'
import { SnippetsPanel } from './SnippetsPanel'
import { UpdatePanel } from './UpdatePanel'
import { useDesktopState, type DesktopOptions, type DesktopState } from './useDesktopState'
import './settings.css'

export const sections = [
  { id: 'appearance', label: '外观与排版', icon: Palette, keyword: 'appearance theme font' },
  { id: 'ai', label: 'AI 与 Agent', icon: Sparkles, keyword: 'ai agent mcp token llm deepseek openai claude 人工智能 助手 密钥' },
  { id: 'snippets', label: '自定义样式', icon: Code2, keyword: 'css snippets' },
  { id: 'plugins', label: '扩展插件', icon: Puzzle, keyword: 'plugin extensions' },
  { id: 'capture', label: '速记与快捷键', icon: Keyboard, keyword: 'capture shortcut' },
  { id: 'health', label: '知识库健康', icon: Activity, keyword: '维护 重建索引与压缩优化 导入 导出 备份 迁移 health vacuum import export' },
  { id: 'updates', label: '软件更新', icon: ArrowUpCircle, keyword: 'update version 检查更新 升级 版本' }
] as const
export type SettingsSection = typeof sections[number]['id']
interface ModalProps {
  open: boolean
  onClose: () => void
  initialSection?: SettingsSection
  updateState?: UpdateState
  onCheckUpdates?: () => Promise<void>
  onDownloadUpdate?: () => Promise<void>
  onInstallUpdate?: () => Promise<void>
  onOpenChangelog?: () => void
  onOpenImportExport?: (tab: 'import' | 'backup') => void
}
export type SettingsModalProps = ModalProps & DesktopOptions

/** May be mounted on its own, or hosted by DesktopProvider alongside ⌘K. */
export function SettingsModal(props: SettingsModalProps) {
  const state = useDesktopState(props)
  return <SettingsView {...props} state={state} />
}
export { SettingsModal as AppearancePluginsModal }

export function SettingsView({
  open, onClose, initialSection = 'appearance', state, updateState, onCheckUpdates, onDownloadUpdate, onInstallUpdate, onOpenChangelog, onOpenImportExport
}: ModalProps & { state: DesktopState }) {
  const [current, setCurrent] = useState(initialSection)
  const [dirty, setDirty] = useState(false)
  const [leaving, setLeaving] = useState<SettingsSection | 'close'>()
  const id = useId()
  const aiSettings = useCloudAiStore(store => store.aiSettings)
  const syncUser = useCloudAiStore(store => store.syncState.user)
  const localUsageStats = useCloudAiStore(store => store.localUsageStats)
  const setAiSettings = useCloudAiStore(store => store.setAiSettings)
  const openAccount = useCloudAiStore(store => store.openAccount)
  const reduced = useReducedMotion()
  const transition = useSnappy()
  const selected = sections.find(item => item.id === current)!
  useEffect(() => {
    if (!open) return
    setCurrent(initialSection)
    setDirty(false)
    setLeaving(undefined)
    void state.refresh()
  }, [open, initialSection, state.refresh])

  function navigate(next: SettingsSection | 'close', discard = false) {
    if (next === current) return
    if (dirty && !discard) {
      setLeaving(next)
      return
    }
    setLeaving(undefined)
    setDirty(false)
    if (next === 'close') onClose()
    else setCurrent(next)
  }

  function keyboard(event: KeyboardEvent<HTMLElement>) {
    if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return
    event.preventDefault()
    const index = (sections.indexOf(selected) + (event.key === 'ArrowUp' ? -1 : 1) + sections.length) % sections.length
    const next = sections[index]!.id
    event.currentTarget.querySelectorAll('button')[index]?.focus()
    navigate(next)
  }

  return <>
    <DesktopDialog title="偏好设置" className="ds-settings" open={open} onClose={() => navigate('close')}>
      <aside className="ds-rail">
        <h2>偏好设置</h2>
        <nav role="tablist" aria-orientation="vertical" aria-label="偏好设置" onKeyDown={keyboard}>
          {sections.map(({ id: key, label, icon: Icon }) => <button type="button" key={key} role="tab"
            aria-controls={id + '-panel'} aria-selected={current === key} id={id + key}
            tabIndex={current === key ? 0 : -1} data-ds-focus={current === key || undefined}
            onClick={() => navigate(key)}>
            {current === key && <motion.span className="ds-nav-fill" layoutId="desktop-nav" transition={transition} />}
            <Icon size={16} /><span className="ds-grow ds-clip" style={{ textAlign: 'left' }}>{label}</span>
            {key === 'updates' && (updateState?.status === 'available' || updateState?.status === 'downloaded') && (
              <span className="ds-nav-dot" aria-label="有可用更新" />
            )}
          </button>)}
        </nav>
        <div className="ds-vault"><Folder size={15} /><span title={state.vaultName}>{state.vaultName || '当前知识库'}</span></div>
      </aside>
      <section className="ds-pane" role="tabpanel" id={id + '-panel'} aria-labelledby={id + current}>
        <header>
          <h2>{selected.label}</h2>
          <button type="button" className="ds-icon" aria-label="关闭偏好设置" onClick={() => navigate('close')}><X size={17} /></button>
        </header>
        {state.error && <div role="alert" className="ds-notice"><AlertCircle size={15} /><span>{state.error}</span>
          <button type="button" className="ds-icon" aria-label="关闭提示" onClick={() => state.setError('')}><X size={14} /></button>
        </div>}
        <motion.div key={current} className="ds-panel" initial={reduced ? false : { opacity: 0, y: 4 }}
          animate={{ opacity: 1, y: 0 }} transition={reduced ? { duration: 0 } : SPRING_PANEL}>
          {current === 'appearance' && <AppearancePanel state={state} />}
          {current === 'ai' && window.hjmnote?.ai && <AiSettingsPanel api={window.hjmnote.ai}
            agentApi={window.hjmnote.agent}
            initialSettings={aiSettings} onSettingsChange={setAiSettings}
            localUsageStats={localUsageStats}
            cloudLoggedIn={!!syncUser}
            onOpenCloudLogin={() => {
              navigate('close')
              openAccount()
            }}
            onStreamEvent={window.hjmnote.window.onAiStreamEvent} />}
          {current === 'snippets' && <SnippetsPanel state={state} onDirty={setDirty} />}
          {current === 'plugins' && <PluginsPanel state={state} />}
          {current === 'capture' && <ShortcutPanel state={state} />}
          {current === 'health' && <HealthPanel api={state.api} onOpenImportExport={onOpenImportExport ? tab => {
            navigate('close')
            onOpenImportExport(tab)
          } : undefined} />}
          {current === 'updates' && <UpdatePanel state={state} updateState={updateState}
            onCheck={onCheckUpdates ?? (async () => { await state.api?.checkForUpdates() })}
            onDownload={onDownloadUpdate ?? (async () => { await state.api?.downloadUpdate() })}
            onInstall={onInstallUpdate ?? (async () => { await state.api?.installUpdate() })}
            onOpenChangelog={onOpenChangelog ? () => { navigate('close'); onOpenChangelog() } : undefined} />}
        </motion.div>
      </section>
    </DesktopDialog>
    <AnimatePresence>
      {leaving && <DesktopDialog title="放弃未保存的修改？" className="ds-discard" open onClose={() => setLeaving(undefined)}>
        <h2>放弃未保存的修改？</h2>
        <p>离开后，样式将恢复为上次保存的版本。</p>
        <footer>
          <button type="button" className="ds-button ds-danger" onClick={() => navigate(leaving, true)}>放弃修改</button>
          <button type="button" data-ds-focus className="ds-button ds-primary" onClick={() => setLeaving(undefined)}>继续编辑</button>
        </footer>
      </DesktopDialog>}
    </AnimatePresence>
  </>
}
