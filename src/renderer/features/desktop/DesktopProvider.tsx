import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react'
import { Command } from 'cmdk'
import type { Editor } from '@tiptap/react'
import { ArrowUpCircle, Feather, Puzzle } from 'lucide-react'
import { z } from 'zod'
import type { UpdateState } from '../../../shared/contracts/desktop'
import { shortcutFromKey, shortcutKeys } from './capture'
import { errorText } from './client'
import { pluginCommands, runPluginCommand } from './contributions'
import { QuickCaptureSurface } from './QuickCaptureSurface'
import { sections, SettingsView, type SettingsSection } from './SettingsModal'
import { useDesktopState, type DesktopOptions, type DesktopState } from './useDesktopState'

interface DesktopContextValue {
  state: DesktopState
  updateState?: UpdateState
  openCapture: () => void
  openSettings: (section?: SettingsSection) => void
  checkForUpdates: () => Promise<void>
}
const DesktopContext = createContext<DesktopContextValue | null>(null)

export function useDesktop() {
  const desktop = useContext(DesktopContext)
  if (!desktop) throw new Error('请在 DesktopProvider 内使用桌面命令')
  return desktop
}

export interface DesktopProviderProps extends DesktopOptions {
  children: ReactNode
  settingsOpen?: boolean
  onSettingsClose?: () => void
  beforeCapture?: () => Promise<boolean>
  onCaptured?: (docId: string) => void
}

/** Mount with key={vaultId} so no styles, pending mutations or drafts ever
 * cross a vault switch. The provider owns the single live style element. */
export function DesktopProvider({ children, beforeCapture, onCaptured, settingsOpen, onSettingsClose, ...options }: DesktopProviderProps) {
  const state = useDesktopState(options)
  const [panel, setPanel] = useState<SettingsSection>()
  const [capture, setCapture] = useState(false)
  const [updateState, setUpdateState] = useState<UpdateState>()

  const checkForUpdates = useCallback(async () => {
    if (!state.api) return
    const next = await state.api.checkForUpdates()
    setUpdateState(next)
  }, [state.api])

  const downloadUpdate = useCallback(async () => {
    if (!state.api) return
    const next = await state.api.downloadUpdate()
    setUpdateState(next)
  }, [state.api])

  const installUpdate = useCallback(async () => {
    if (!state.api) return
    if (beforeCapture) {
      const saved = await beforeCapture()
      if (!saved) throw new Error('当前文档尚未保存成功，请先保存后再重启更新')
    }
    await state.api.installUpdate()
  }, [state.api, beforeCapture])

  useEffect(() => {
    let active = true
    if (state.api) {
      void state.api.getUpdateState().then(next => { if (active) setUpdateState(next) }).catch(() => undefined)
    }
    const offState = window.hjmnote?.window?.onUpdateState?.(next => { if (active) setUpdateState(next) })
    const offOpen = window.hjmnote?.window?.onOpenUpdates?.(() => {
      setPanel('updates')
      void state.api?.checkForUpdates().then(next => { if (active && next) setUpdateState(next) }).catch(() => undefined)
    })
    return () => {
      active = false
      offState?.()
      offOpen?.()
    }
  }, [state.api])

  useEffect(() => {
    // Local fallback for disabled global registration and desktop automation.
    function shortcut(event: KeyboardEvent) {
      if (event.defaultPrevented || event.isComposing || event.keyCode === 229 ||
          !(event.ctrlKey || event.altKey || event.metaKey) ||
          (event.target instanceof Element && event.target.closest('[data-recording]'))) return
      if (shortcutFromKey(event, state.isMac) !== state.preferences.quickCaptureShortcut) return
      event.preventDefault()
      event.stopPropagation()
      if (!event.repeat) void window.hjmnote.window.openQuickCapture().catch(() => setCapture(true))
    }
    window.addEventListener('keydown', shortcut, true)
    return () => window.removeEventListener('keydown', shortcut, true)
  }, [state.isMac, state.preferences.quickCaptureShortcut])
  useEffect(() => {
    const channel = new BroadcastChannel('hjm-desktop-theme')
    channel.postMessage(state.settings.theme)
    channel.close()
  }, [state.settings.theme])
  useEffect(() => {
    if (!onCaptured) return
    const channel = new BroadcastChannel('hjm-desktop-captured')
    channel.onmessage = event => {
      const parsed = z.uuidv7().safeParse(event.data)
      if (parsed.success) onCaptured(parsed.data)
    }
    return () => channel.close()
  }, [onCaptured])
  useEffect(() => {
    if (!beforeCapture) return
    const flush = () => { void beforeCapture() }
    window.addEventListener('blur', flush)
    return () => window.removeEventListener('blur', flush)
  }, [beforeCapture])
  return <DesktopContext.Provider value={{
    state, updateState, checkForUpdates,
    openCapture: () => setCapture(true),
    openSettings: (section = 'appearance') => setPanel(section)
  }}>
    {children}
    <SettingsView open={!!panel || !!settingsOpen} initialSection={panel} state={state}
      updateState={updateState} onCheckUpdates={checkForUpdates}
      onDownloadUpdate={downloadUpdate} onInstallUpdate={installUpdate}
      onClose={() => {
        setPanel(undefined)
        if (settingsOpen) onSettingsClose?.()
      }} />
    <QuickCaptureSurface open={capture} standalone={false} api={state.api} isMac={state.isMac}
      defaultTarget={state.preferences.defaultCaptureTarget} beforeCapture={beforeCapture}
      onClose={() => setCapture(false)} onCaptured={result => onCaptured?.(result.docId)} />
  </DesktopContext.Provider>
}

export interface DesktopCommandsProps {
  onDismiss: () => void
  onCreateNote: (title: string) => void | Promise<void>
  onOpenDaily: () => void | Promise<void>
  onError: (message: string) => void
  editor?: Editor | null
}

/** Place in the existing cmdk list. The shell remains the sole owner of ⌘K. */
export function DesktopCommands({ onDismiss, editor, onCreateNote, onOpenDaily, onError }: DesktopCommandsProps) {
  const { state, openCapture, openSettings, checkForUpdates } = useDesktop()
  const commands = pluginCommands(state.plugins)
  function select(run: () => void | Promise<void>) {
    onDismiss()
    requestAnimationFrame(() => {
      void Promise.resolve().then(run).catch(reason => onError(errorText(reason)))
    })
  }
  return <>
    <Command.Group heading="桌面与偏好设置">
      <Command.Item value="闪念速记" keywords={['quick', 'capture', '灵感收集箱']} onSelect={() => select(openCapture)}>
        <Feather size={16} /><span className="grow">闪念速记</span>
        <kbd>{shortcutKeys(state.preferences.quickCaptureShortcut, state.isMac).join(state.isMac ? '' : '+')}</kbd>
      </Command.Item>
      <Command.Item value="检查软件更新" keywords={['update', 'upgrade', 'version', '检查更新', '版本']}
        onSelect={() => select(() => { openSettings('updates'); void checkForUpdates() })}>
        <ArrowUpCircle size={16} /><span className="grow">检查更新…</span>
      </Command.Item>
      {sections.map(({ label, id, icon: Icon, keyword }) => <Command.Item key={id} value={id === 'health' ? '知识库健康检查' : '偏好设置 ' + label}
        keywords={keyword.split(' ')} onSelect={() => select(() => openSettings(id))}>
        <Icon size={16} /><span className="grow">{id === 'appearance' ? '偏好设置 · ' + label :
          id === 'health' ? '知识库健康检查' : label}</span>
        {id === 'appearance' && <kbd>{state.isMac ? '⌘,' : 'Ctrl+,'}</kbd>}
      </Command.Item>)}
    </Command.Group>
    {!!commands.length && <Command.Group heading="插件命令">
      {commands.map(({ key, name, command }) => <Command.Item key={key} value={'插件 ' + key}
        keywords={[name, command.label, command.description ?? '']} title={command.description}
        onSelect={() => select(() => runPluginCommand(command, {
          createNote: onCreateNote, openDaily: onOpenDaily,
          theme: state.settings.theme, applyTheme: theme => state.appearance({ theme }),
          insertText: editor && !editor.isDestroyed && editor.isEditable ? text => {
            editor.view.dispatch(editor.state.tr.insertText(text))
            editor.view.focus()
          } : undefined
        }))}>
        <Puzzle size={16} /><span className="grow ds-clip">{command.label}</span>
        <span className="caption ds-clip">{name}</span>
      </Command.Item>)}
    </Command.Group>}
  </>
}
