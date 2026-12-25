import { useState, type KeyboardEvent } from 'react'
import { AnimatePresence, motion } from 'motion/react'
import { Keyboard, RotateCcw } from 'lucide-react'
import { DEFAULT_CAPTURE_SHORTCUT } from '../../../shared/contracts/desktop'
import { captureTargets, shortcutFromKey, shortcutKeys } from './capture'
import { Segments, Toggle, useSnappy } from './controls'
import type { DesktopState } from './useDesktopState'
import './maintenance.css'

function Keys({ keys }: { keys: string[] }) {
  return <span className="ds-keycaps">{keys.map(key => <kbd key={key}>{key}</kbd>)}</span>
}

export function ShortcutPanel({ state }: { state: DesktopState }) {
  const [recording, setRecording] = useState(false)
  const [invalid, setInvalid] = useState(false)
  const { busy, preferences, configure, isMac } = state
  const { defaultCaptureTarget, quickCaptureShortcut } = preferences
  const transition = useSnappy()
  function stop() {
    setRecording(false)
    setInvalid(false)
  }
  function record(event: KeyboardEvent<HTMLButtonElement>) {
    if (!recording || event.key === 'Tab' || event.nativeEvent.isComposing) return
    event.preventDefault()
    event.stopPropagation()
    if (event.key === 'Escape') return stop()
    if (event.repeat || ['Meta', 'Control', 'Alt', 'Shift'].includes(event.key)) return
    const shortcut = shortcutFromKey(event, isMac)
    if (!shortcut) { setInvalid(true); return }
    stop()
    void configure({ quickCaptureShortcut: shortcut })
  }

  const modifier = isMac ? '⌘' : 'Ctrl'
  return <>
    <h3>全局速记</h3>
    <div className="ds-group ds-capture-settings">
      {isMac && <div className="ds-row">
        <span className="ds-grow ds-row-title">在顶部状态栏显示快速记录图标</span>
        <Toggle label="在顶部状态栏显示快速记录图标" checked={preferences.showTrayIcon} disabled={busy}
          onChange={showTrayIcon => void configure({ showTrayIcon })} />
      </div>}
      <div className="ds-row">
        <div className="ds-grow"><strong>唤起浮窗</strong><p>应用运行时，在任何窗口中按下组合键。</p></div>
        {quickCaptureShortcut !== DEFAULT_CAPTURE_SHORTCUT && <button type="button" className="ds-icon"
          aria-label="恢复默认快捷键" title="恢复默认快捷键" disabled={busy}
          onClick={() => void configure({ quickCaptureShortcut: DEFAULT_CAPTURE_SHORTCUT })}><RotateCcw size={14} /></button>}
        <button type="button" className="ds-recorder" aria-label="录制全局速记快捷键" aria-pressed={recording}
          data-recording={recording || undefined} title="点按后录制新的组合键" disabled={busy} onKeyDown={record} onBlur={stop}
          onClick={() => recording ? stop() : setRecording(true)}>
          <Keyboard size={15} />
          {recording ? '请按下组合键…' : <Keys keys={shortcutKeys(quickCaptureShortcut, isMac)} />}
        </button>
      </div>
      <div className="ds-row">
        <span className="ds-row-title">默认保存位置</span>
        <Segments label="默认保存位置" options={captureTargets} value={defaultCaptureTarget} disabled={busy}
          onChange={next => void configure({ defaultCaptureTarget: next })} />
      </div>
    </div>
    <AnimatePresence mode="wait" initial={false}>
      <motion.p key={recording ? 'record' : 'idle'} className="ds-shortcut-hint" role="status"
        initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={transition}>
        {recording ? (invalid ? '请加入修饰键，再按字母、数字、空格或功能键。' :
          '按下含修饰键的组合，例如 ' + (isMac ? '⌘⌥J' : 'Ctrl + Alt + J') + '。按 Esc 取消。') :
          '点按快捷键即可更改。若组合键已被占用，原快捷键会保留。'}
      </motion.p>
    </AnimatePresence>
    <h3>浮窗内操作</h3>
    <div className="ds-group ds-shortcut-guide">
      <div className="ds-row">保存速记<Keys keys={[modifier, '↵']} /></div>
      <div className="ds-row">粘贴截图或图片<Keys keys={[modifier, 'V']} /></div>
      <div className="ds-row">切换保存位置<Keys keys={[modifier, '1 / 2 / 3']} /></div>
      <div className="ds-row">将行尾的 #标签 转为标签<Keys keys={['空格']} /></div>
      <div className="ds-row">收起浮窗<Keys keys={['esc']} /></div>
    </div>
  </>
}
