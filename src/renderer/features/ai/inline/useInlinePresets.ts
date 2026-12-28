import { useEffect, useState } from 'react'
import { aiInlinePresetSchema, type AiApi, type AiInlinePreset } from '../../../../shared/contracts/ai'
import { uuidv7 } from '../../../../shared/ids'

export interface InlinePresetProps {
  customPresets?: AiInlinePreset[]
  onSavePresets?: (presets: AiInlinePreset[]) => Promise<void> | void
}

type PresetApi = Partial<Pick<AiApi, 'getSettings' | 'updateSettings'>>

export function useInlinePresets(api: PresetApi, { customPresets, onSavePresets }: InlinePresetProps) {
  const [items, setItems] = useState<AiInlinePreset[]>(customPresets ?? [])
  const [ready, setReady] = useState(!!customPresets || !api.getSettings)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    setError('')
    if (customPresets || !api.getSettings) {
      setItems(customPresets ?? [])
      setReady(true)
      return
    }
    let stale = false
    setReady(false)
    void api.getSettings().then(settings => {
      if (!stale) { setItems(settings.customInlinePresets ?? []); setReady(true) }
    }, () => {
      if (!stale) setError('无法读取常用指令，暂时不能收藏。')
    })
    return () => { stale = true }
  }, [api, customPresets])

  const writable = !!onSavePresets || !!(api.updateSettings && (api.getSettings || customPresets))
  async function save(next: AiInlinePreset[]) {
    if (!writable || !ready || saving) return
    setSaving(true)
    setError('')
    setItems(next)
    try {
      if (onSavePresets) await onSavePresets(next)
      else await api.updateSettings?.({ customInlinePresets: next })
    } catch {
      setItems(items)
      setError('未能保存常用指令，请重试。')
    } finally {
      setSaving(false)
    }
  }

  function add(value: string) {
    const prompt = value.trim()
    if (!prompt || items.some(item => item.prompt === prompt)) return
    if (items.length >= 20) { setError('最多收藏 20 条指令，请先移除一条。'); return }
    const label = prompt.replace(/\s+/g, ' ').slice(0, 32).replace(/[\uD800-\uDBFF]$/, '')
    const preset = aiInlinePresetSchema.safeParse({ id: uuidv7(), label, prompt })
    if (!preset.success) { setError('请检查指令内容，常用指令最多 1,000 个字符。'); return }
    void save([...items, preset.data])
  }

  return { items, writable, busy: !ready || saving, error, add,
    remove: (id: string) => save(items.filter(item => item.id !== id)) }
}
