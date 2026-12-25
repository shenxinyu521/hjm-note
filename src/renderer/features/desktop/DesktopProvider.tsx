import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react'
import { Command } from 'cmdk'
import type { Editor } from '@tiptap/react'
import { ArrowUpCircle, Feather, Images, Puzzle, Sparkles } from 'lucide-react'
import { z } from 'zod'
import type { DocumentDetail } from '../../../shared/types'
import { changelogEntries } from '../../../shared/changelog'
import type { UpdateState } from '../../../shared/contracts/desktop'
import { richDocToMarkdown } from '../../../shared/contracts/portability'
import { usePage } from '../../stores/workspaceStore'
import { shortcutFromKey, shortcutKeys } from './capture'
import { ChangelogModal } from './ChangelogModal'
import { errorText } from './client'
import { pluginCommands, runPluginCommand } from './contributions'
import { QuickCaptureSurface, type TodayPulse } from './QuickCaptureSurface'
import { sections, SettingsView, type SettingsSection } from './SettingsModal'
import { ShareCardModal } from './ShareCardModal'
import type { ShareContent } from './shareCard'
import { UpdatePromptModal } from './UpdatePromptModal'
import { useDesktopState, type DesktopOptions, type DesktopState } from './useDesktopState'

const LAST_SEEN_VERSION_KEY = 'hjm:last-seen-version'

function readLastSeenVersion(): string | null {
  try { return window.localStorage.getItem(LAST_SEEN_VERSION_KEY) }
  catch { return null }
}

function writeLastSeenVersion(version: string) {
  try { window.localStorage.setItem(LAST_SEEN_VERSION_KEY, version) }
  catch { /* ignore storage restrictions */ }
}

interface DesktopContextValue {
  state: DesktopState
  updateState?: UpdateState
  openCapture: () => void
  openShareCard: (content: ShareContent) => void
  shareDocument: (page: DocumentDetail) => void
  openSettings: (section?: SettingsSection) => void
  openChangelog: () => void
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
  onOpenImportExport?: (tab: 'import' | 'backup') => void
  todayPulse?: TodayPulse
}

/** Mount with key={vaultId} so no styles, pending mutations or drafts ever
 * cross a vault switch. The provider owns the single live style element. */
export function DesktopProvider({
  children, beforeCapture, onCaptured, onOpenImportExport, todayPulse, settingsOpen, onSettingsClose, ...options
}: DesktopProviderProps) {
  const state = useDesktopState(options)
  const [panel, setPanel] = useState<SettingsSection>()
  const [capture, setCapture] = useState(false)
  const [share, setShare] = useState<ShareContent>()
  const [updateState, setUpdateState] = useState<UpdateState>()
  const [changelog, setChangelog] = useState<{ open: boolean; upgraded: boolean }>({ open: false, upgraded: false })
  const [updatePromptOpen, setUpdatePromptOpen] = useState(false)
  const checkedAutoChangelog = useRef(false)
  const promptedAvailable = useRef<string | undefined>(undefined)
  const promptedDownloaded = useRef<string | undefined>(undefined)
  const settingsVisible = !!panel || !!settingsOpen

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
    const offState = window.hjmnote?.window?.onUpdateState?.(next => { if (active) setUpdateState(next) })
    const offOpen = window.hjmnote?.window?.onOpenUpdates?.(() => {
      setUpdatePromptOpen(false)
      setChangelog(prev => prev.open ? { open: false, upgraded: false } : prev)
      setPanel('updates')
      void state.api?.checkForUpdates().then(next => { if (active && next) setUpdateState(next) }).catch(() => undefined)
    })
    const offChangelog = window.hjmnote?.window?.onOpenChangelog?.(() => {
      setChangelog({ open: true, upgraded: false })
    })
    // The first read also lets a tray action waiting on a newly opened workspace proceed.
    if (state.api) {
      void state.api.getUpdateState().then(next => { if (active) setUpdateState(next) }).catch(() => undefined)
    }
    return () => {
      active = false
      offState?.()
      offOpen?.()
      offChangelog?.()
    }
  }, [state.api])

  // Show What's New modal once after upgrading to a newly packaged version.
  useEffect(() => {
    if (checkedAutoChangelog.current || !updateState?.feedConfigured) return
    checkedAutoChangelog.current = true
    const current = updateState.currentVersion
    const hasEntry = changelogEntries.some(entry => entry.version === current)
    const lastSeen = readLastSeenVersion()
    if (hasEntry && lastSeen !== current) {
      writeLastSeenVersion(current)
      setChangelog({ open: true, upgraded: true })
    }
  }, [updateState?.feedConfigured, updateState?.currentVersion])

  // Proactively present a clean update modal when background auto-check discovers or finishes downloading a release.
  useEffect(() => {
    const version = updateState?.availableVersion
    if (!version || settingsVisible) return
    if (updateState.status === 'available' && promptedAvailable.current !== version) {
      promptedAvailable.current = version
      setUpdatePromptOpen(true)
    } else if (updateState.status === 'downloaded' && promptedDownloaded.current !== version) {
      promptedDownloaded.current = version
      setUpdatePromptOpen(true)
    }
  }, [updateState?.status, updateState?.availableVersion, settingsVisible])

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

  const currentVersion = updateState?.currentVersion ?? changelogEntries[0]!.version

  return <DesktopContext.Provider value={{
    state, updateState, checkForUpdates,
    openCapture: () => setCapture(true),
    openShareCard: setShare,
    shareDocument: page => setShare({
      title: page.title, markdown: richDocToMarkdown(page.content, page.plainText),
      tags: page.tags.map(tag => tag.name), updatedAt: page.updatedAt, wordCount: page.wordCount
    }),
    openSettings: (section = 'appearance') => {
      setUpdatePromptOpen(false)
      setPanel(section)
    },
    openChangelog: () => setChangelog({ open: true, upgraded: false })
  }}>
    {children}
    <SettingsView open={settingsVisible} initialSection={panel} state={state}
      updateState={updateState} onCheckUpdates={checkForUpdates}
      onDownloadUpdate={downloadUpdate} onInstallUpdate={installUpdate}
      onOpenChangelog={() => setChangelog({ open: true, upgraded: false })}
      onOpenImportExport={onOpenImportExport}
      onClose={() => {
        setPanel(undefined)
        if (settingsOpen) onSettingsClose?.()
      }} />
    <ChangelogModal
      open={changelog.open}
      currentVersion={currentVersion}
      upgraded={changelog.upgraded}
      onClose={() => {
        writeLastSeenVersion(currentVersion)
        setChangelog({ open: false, upgraded: false })
      }}
      onOpenUpdates={() => setPanel('updates')}
    />
    <UpdatePromptModal
      open={updatePromptOpen && !settingsVisible}
      updateState={updateState}
      onDismiss={() => setUpdatePromptOpen(false)}
      onDownload={downloadUpdate}
      onInstall={installUpdate}
    />
    <ShareCardModal open={!!share} onClose={() => setShare(undefined)} {...(share ?? { title: '', markdown: '' })} />
    <QuickCaptureSurface open={capture} standalone={false} api={state.api} isMac={state.isMac}
      defaultTarget={state.preferences.defaultCaptureTarget} beforeCapture={beforeCapture} todayPulse={todayPulse}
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
  const { state, openCapture, shareDocument, openSettings, openChangelog, checkForUpdates } = useDesktop()
  const page = usePage()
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
      {page && page.kind !== 'folder' && <Command.Item value="生成精美分享卡片…"
        keywords={['分享为长图', '分享卡片', '复制图片', '保存 PNG', 'share', 'card', 'image']}
        onSelect={() => select(() => shareDocument(page))}>
        <Images size={16} /><span className="grow">生成精美分享卡片…</span>
      </Command.Item>}
      <Command.Item value="检查软件更新" keywords={['update', 'upgrade', 'version', '检查更新', '版本']}
        onSelect={() => select(() => { openSettings('updates'); void checkForUpdates() })}>
        <ArrowUpCircle size={16} /><span className="grow">检查更新…</span>
      </Command.Item>
      <Command.Item value="查看更新日志" keywords={['changelog', 'whats new', 'release notes', '更新日志', '版本记录']}
        onSelect={() => select(openChangelog)}>
        <Sparkles size={16} /><span className="grow">查看更新日志…</span>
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
