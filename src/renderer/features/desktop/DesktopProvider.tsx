import { createContext, useContext, useEffect, useState, type ReactNode } from 'react'
import { Command } from 'cmdk'
import type { Editor } from '@tiptap/react'
import { Feather, Puzzle } from 'lucide-react'
import { z } from 'zod'
import { shortcutKeys } from './capture'
import { errorText } from './client'
import { pluginCommands, runPluginCommand } from './contributions'
import { QuickCaptureSurface } from './QuickCaptureSurface'
import { sections, SettingsView, type SettingsSection } from './SettingsModal'
import { useDesktopState, type DesktopOptions, type DesktopState } from './useDesktopState'

interface DesktopContextValue {
  state: DesktopState
  openCapture: () => void
  openSettings: (section?: SettingsSection) => void
}
const DesktopContext = createContext<DesktopContextValue | null>(null)

export function useDesktop() {
  const desktop = useContext(DesktopContext)
  if (!desktop) throw new Error('请在 DesktopProvider 内使用桌面命令')
  return desktop
}

export interface DesktopProviderProps extends DesktopOptions {
  children: ReactNode
  beforeCapture?: () => Promise<boolean>
  onCaptured?: (docId: string) => void
}

/** Mount with key={vaultId} so no styles, pending mutations or drafts ever
 * cross a vault switch. The provider owns the single live style element. */
export function DesktopProvider({ children, beforeCapture, onCaptured, ...options }: DesktopProviderProps) {
  const state = useDesktopState(options)
  const [panel, setPanel] = useState<SettingsSection>()
  const [capture, setCapture] = useState(false)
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
    state, openCapture: () => setCapture(true), openSettings: (section = 'appearance') => setPanel(section)
  }}>
    {children}
    <SettingsView open={!!panel} initialSection={panel} state={state} onClose={() => setPanel(undefined)} />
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
  const { state, openCapture, openSettings } = useDesktop()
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
      {sections.map(({ label, id, icon: Icon, keyword }) => <Command.Item key={id} value={'偏好设置 ' + label}
        keywords={keyword.split(' ')} onSelect={() => select(() => openSettings(id))}>
        <Icon size={16} /><span>{label}</span>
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
