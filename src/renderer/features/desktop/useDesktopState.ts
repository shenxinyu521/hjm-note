import { useCallback, useEffect, useRef, useState } from 'react'
import {
  defaultDesktopPreferences, type CssSnippet, type DesktopApi, type DesktopPreferences, type InstalledPlugin,
  type SaveSnippetInput
} from '../../../shared/contracts/desktop'
import { defaultSettings, type AppSettings } from '../../../shared/types'
import { desktopApi, errorText } from './client'
import { useStyleInjector, type StylePreview } from './useStyleInjector'

export interface DesktopOptions {
  api?: DesktopApi
  settings?: AppSettings
  onUpdateSettings?: (patch: Partial<AppSettings>) => void
  isMac?: boolean
  vaultName?: string
}

interface Library {
  preferences: DesktopPreferences
  snippets: CssSnippet[]
  plugins: InstalledPlugin[]
}

export function useDesktopState(options: DesktopOptions) {
  const api = options.api ?? desktopApi()
  const [local, setLocal] = useState(defaultSettings)
  const settings = options.settings ?? local
  const [library, setLibrary] = useState<Library>({ preferences: defaultDesktopPreferences, snippets: [], plugins: [] })
  const [busy, setBusy] = useState(false)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [preview, setPreview] = useState<StylePreview>()
  const version = useRef(0)
  const writing = useRef(false)
  const { preferences, snippets, plugins } = library
  useStyleInjector(snippets, plugins, preview)

  const refresh = useCallback(async () => {
    if (writing.current) return
    const request = ++version.current
    if (!api) {
      setError('桌面服务未连接')
      setLoading(false)
      return
    }
    const [prefs, styles, extensions] = await Promise.allSettled([
      api.getPreferences(), api.listSnippets(), api.listPlugins()
    ])
    if (version.current !== request) return
    const failure = [prefs, styles, extensions].find(item => item.status === 'rejected')
    setError(failure ? errorText(failure.reason) : '')
    const snippets = styles.status === 'fulfilled' ? styles.value : []
    const plugins = extensions.status === 'fulfilled' ? extensions.value : []
    setLibrary({
      snippets, plugins, preferences: {
        ...(prefs.status === 'fulfilled' ? prefs.value : defaultDesktopPreferences),
        enabledSnippets: snippets.filter(item => item.enabled).map(item => item.id),
        enabledPlugins: plugins.filter(item => item.enabled).map(item => item.manifest.id)
      }
    })
    setLoading(false)
  }, [api])

  useEffect(() => {
    void refresh()
    window.addEventListener('focus', refresh)
    return () => {
      version.current++
      window.removeEventListener('focus', refresh)
    }
  }, [refresh])

  const standalone = !options.settings
  useEffect(() => {
    if (!standalone || !window.hjmnote?.settings) return
    let active = true
    void window.hjmnote.settings.get().then(current => { if (active) setLocal(current) },
      reason => { if (active) setError(errorText(reason)) })
    return () => { active = false }
  }, [standalone])

  useEffect(() => {
    if (standalone) document.documentElement.dataset.theme = local.theme
  }, [local.theme, standalone])

  function appearance(patch: Partial<AppSettings>) {
    if (options.onUpdateSettings) return options.onUpdateSettings(patch)
    const next = { ...local, ...patch }
    setLocal(next)
    if (!window.hjmnote?.settings) return
    void window.hjmnote.settings.update(patch).catch(reason => {
      setLocal(value => value === next ? local : value)
      setError(errorText(reason))
    })
  }

  async function mutate(optimistic: Partial<Library>, write: (client: DesktopApi) => Promise<Partial<Library>>) {
    if (!api || writing.current || loading) return false
    writing.current = true
    const request = ++version.current
    setError('')
    setBusy(true)
    setLibrary({ ...library, ...optimistic })
    try {
      const committed = await write(api)
      if (version.current === request) setLibrary({ ...library, ...committed })
      return true
    } catch (reason) {
      if (version.current === request) {
        setLibrary(library)
        setError(errorText(reason))
      }
      return false
    } finally {
      writing.current = false
      setBusy(false)
    }
  }

  function configure(patch: Partial<DesktopPreferences>) {
    return mutate({ preferences: { ...preferences, ...patch } }, async client => ({
      preferences: await client.updatePreferences(patch)
    }))
  }

  function withSnippets(items: CssSnippet[]) {
    return { snippets: items, preferences: {
      ...preferences, enabledSnippets: items.filter(item => item.enabled).map(item => item.id)
    } }
  }

  // Re-check at commit as an external editor can save without changing focus.
  async function currentFiles(client: DesktopApi, name: string) {
    const files = await client.listSnippets()
    const previous = snippets.find(item => item.name === name)
    const file = files.find(item => item.name === name)
    if (file?.id !== previous?.id || file?.updatedAt !== previous?.updatedAt || file?.css !== previous?.css) {
      throw new Error('本地文件已改变，请重新扫描后再试')
    }
    return files
  }

  function saveSnippet(input: SaveSnippetInput) {
    return mutate({}, async client => {
      const files = await currentFiles(client, input.name)
      const saved = await client.saveSnippet(input)
      return withSnippets([saved, ...files.filter(item => item.id !== saved.id)])
    })
  }

  function deleteSnippet(id: string) {
    return mutate(withSnippets(snippets.filter(item => item.id !== id)), async client => {
      const item = snippets.find(item => item.id === id)
      if (!item) throw new Error('样式已移除，请重新扫描')
      await currentFiles(client, item.name)
      return withSnippets(await client.deleteSnippet(id))
    })
  }

  function toggleSnippet(id: string, enabled: boolean) {
    return mutate(withSnippets(snippets.map(item => item.id === id ? { ...item, enabled } : item)),
      async client => withSnippets(await client.toggleSnippet({ id, enabled })))
  }

  function togglePlugin(id: string, enabled: boolean) {
    return mutate({ plugins: plugins.map(item => item.manifest.id === id ? { ...item, enabled } : item) },
      async client => {
        const items = await client.togglePlugin({ id, enabled })
        return { plugins: items, preferences: {
          ...preferences, enabledPlugins: items.filter(item => item.enabled).map(item => item.manifest.id)
        } }
      })
  }

  return {
    api, settings, appearance, ...library, error, setError, busy: busy || loading || !api, loading,
    isMac: options.isMac ?? true, vaultName: options.vaultName, refresh, configure,
    setPreview, saveSnippet, toggleSnippet, deleteSnippet, togglePlugin
  }
}

export type DesktopState = ReturnType<typeof useDesktopState>
