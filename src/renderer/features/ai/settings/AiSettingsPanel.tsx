import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react'
import * as Menu from '@radix-ui/react-dropdown-menu'
import { motion, useReducedMotion } from 'motion/react'
import { Check, ChevronDown, CircleAlert, CircleCheck, Cloud, HardDrive, KeyRound, RefreshCw, ShieldCheck } from 'lucide-react'
import {
  byokPresetDefaults, byokPresets, type AiApi, type AiCloudQuota, type AiProviderMode,
  type AiSettings, type AiStreamEvent, type OllamaModelInfo, type UpdateAiSettingsInput
} from '../../../../shared/contracts/ai'
import { SPRING_SNAPPY } from '../../../motion'
import './ai-settings.css'

type SettingsApi = Pick<AiApi, 'getSettings' | 'updateSettings' | 'setByokApiKey' | 'getCloudQuota'
  | 'listOllamaModels' | 'testConnection'>

export interface AiSettingsPanelProps {
  api: SettingsApi
  initialSettings?: AiSettings
  onSettingsChange?: (settings: AiSettings) => void
  onStreamEvent?: (listener: (event: AiStreamEvent) => void) => () => void
}

const modes = [
  { id: 'cloud', label: 'HJM·Cloud', detail: '免费体验', Icon: Cloud },
  { id: 'byok', label: '自带 API Key', detail: '自选模型服务', Icon: KeyRound },
  { id: 'ollama', label: '本地 Ollama', detail: '离线运行', Icon: HardDrive }
] as const

function useSpring() {
  return useReducedMotion() ? { duration: 0 } : SPRING_SNAPPY
}

function submitKey(event: KeyboardEvent<HTMLInputElement | HTMLTextAreaElement>, submit: () => void) {
  if (event.key !== 'Enter' || event.nativeEvent.isComposing || event.keyCode === 229) return
  if (event.currentTarget.tagName === 'TEXTAREA' && !event.metaKey && !event.ctrlKey) return
  event.preventDefault()
  submit()
}

function Picker<T extends string>({ label, id, value, items, onChange }: {
  label: string; id: string; value: T; items: { value: T; label: string; detail?: string }[]
  onChange: (next: T) => void
}) {
  const transition = useSpring()
  const reduced = useReducedMotion()
  const selected = items.find(item => item.value === value)
  return <div className="ai-field">
    <span>{label}</span>
    <Menu.Root modal={false}>
      <Menu.Trigger type="button" aria-label={label} disabled={!items.length} data-testid={id} className="ai-picker">
        <span>{selected?.label || (items.length ? '选择模型' : '暂无本地模型')}</span><ChevronDown size={14} />
      </Menu.Trigger>
      <Menu.Portal>
        <Menu.Content asChild sideOffset={5} collisionPadding={12}>
          <motion.div className="ai-options" initial={reduced ? false : { opacity: 0, y: 4, scale: .97 }}
            animate={{ opacity: 1, y: 0, scale: 1 }} transition={transition}>
            {items.map(item => <Menu.Item key={item.value} className="ai-option" textValue={item.label}
              data-testid={id + '-' + item.value} onSelect={() => onChange(item.value)}>
              <span>{item.label}</span>{item.detail && <small>{item.detail}</small>}
              {item.value === value && <Check size={14} />}
            </Menu.Item>)}
          </motion.div>
        </Menu.Content>
      </Menu.Portal>
    </Menu.Root>
  </div>
}

function Field({ label, id, value, onSave, multiline = false, maxLength, placeholder }: {
  label: string; id: string; value: string; onSave: (value: string) => void
  multiline?: boolean; maxLength: number; placeholder?: string
}) {
  const props = {
    defaultValue: value, maxLength, placeholder, 'data-testid': id, spellCheck: false,
    onKeyDown(event: KeyboardEvent<HTMLInputElement | HTMLTextAreaElement>) {
      submitKey(event, () => event.currentTarget.blur())
    },
    onBlur({ currentTarget }: { currentTarget: HTMLInputElement | HTMLTextAreaElement }) {
      if (currentTarget.value !== value) onSave(currentTarget.value)
    }
  }
  return <label className="ai-field">
    <span>{label}</span>
    {multiline ? <textarea rows={2} key={value} {...props} /> : <input type="text" key={value} {...props} />}
  </label>
}

function CloudPane({ api, onStreamEvent }: Pick<AiSettingsPanelProps, 'api' | 'onStreamEvent'>) {
  const [quota, setQuota] = useState<AiCloudQuota>()
  const [refresh, setRefresh] = useState(0)
  const [status, setStatus] = useState('')
  const transition = useSpring()
  useEffect(() => {
    let stale = false
    setStatus('正在读取今日额度…')
    void api.getCloudQuota().then(next => {
      if (!stale) { setQuota(next); setStatus('') }
    }, error => {
      if (stale) return
      setQuota(undefined)
      setStatus(error instanceof Error && error.message.includes('登录')
        ? '请先登录 HJM·Cloud 账号，登录后即可使用免费额度。' : '未能获取额度，请检查网络后刷新。')
    })
    const unsubscribe = onStreamEvent?.(event => {
      if (event.type !== 'done' || !event.quota) return
      stale = true
      setQuota(event.quota)
      setStatus('')
    })
    return () => { stale = true; unsubscribe?.() }
  }, [api, refresh, onStreamEvent])
  const fraction = quota?.dailyLimit ? Math.min(1, quota.usedToday / quota.dailyLimit) : 0
  return <div className="ai-quota" data-testid="ai-cloud-quota">
    <div className="ai-row">
      <strong>今日免费额度</strong>
      {quota?.enabled && <span className="ai-count">{quota.usedToday} / {quota.dailyLimit} 次</span>}
      <button type="button" aria-label="刷新今日额度" data-testid="ai-quota-refresh"
        onClick={() => setRefresh(n => n + 1)}><RefreshCw size={14} /></button>
    </div>
    {quota?.enabled && <div className="ai-meter" role="progressbar" aria-label="今日已用额度"
      aria-valuemin={0} aria-valuenow={Math.round(fraction * 100)} aria-valuemax={100}>
      <motion.span initial={false} animate={{ scaleX: fraction }} transition={transition} />
    </div>}
    <p role="status">{status || (quota?.enabled
      ? (quota.model + ' · ' + (quota.usedToday >= quota.dailyLimit ? '今日额度已用完，明天可继续使用' : '由 HJM·Cloud 处理本次发送的内容'))
      : '云端 AI 暂未开放，可切换自带 API Key 或本地 Ollama。')}</p>
  </div>
}

type Save = (patch: UpdateAiSettingsInput) => void

function ByokPane({ settings, save, saveKey, busy }: {
  settings: AiSettings; save: Save; saveKey: (key: string) => void; busy: boolean
}) {
  const keyField = useRef<HTMLInputElement>(null)
  // No key in React state, defaults, hints or errors. Hand the entry to IPC once and clear the field.
  function submit(clear = false) {
    const field = keyField.current
    if (!field || busy || (!clear && !field.value.trim())) return
    saveKey(clear ? '' : field.value)
    field.value = ''
  }
  return <div className="ai-config" data-testid="ai-byok-config">
    <div className="ai-pair">
      <Picker label="服务商" id="ai-byok-preset" value={settings.byokPreset}
        items={byokPresets.map(value => ({ value, label: byokPresetDefaults[value].label }))}
        onChange={byokPreset => {
          if (byokPreset === settings.byokPreset) return
          const { model, baseUrl } = byokPresetDefaults[byokPreset]
          save({ byokPreset, byokModel: model, byokBaseUrl: baseUrl })
        }} />
      <Field label="模型" value={settings.byokModel} id="ai-byok-model" maxLength={128}
        onSave={byokModel => save({ byokModel })} placeholder="输入模型名称" />
    </div>
    <Field label="接口地址 · Base URL" id="ai-byok-url" value={settings.byokBaseUrl}
      maxLength={256} onSave={byokBaseUrl => save({ byokBaseUrl })} />
    <div className="ai-row ai-key-row">
      <label className="ai-field">
        <span>API Key</span>
        <input type="password" ref={keyField} key={settings.byokBaseUrl} data-testid="ai-byok-key"
          autoComplete="off" maxLength={512} spellCheck={false}
          placeholder={settings.byokApiKeyHint ?? '粘贴密钥后按回车保存'}
          onKeyDown={event => submitKey(event, submit)} />
      </label>
      <button className="ai-secondary" type="button" data-testid="ai-key-save" disabled={busy}
        onClick={() => submit()}>保存密钥</button>
      <button type="button" data-testid="ai-key-clear" disabled={busy || !settings.byokApiKeyConfigured}
        onClick={() => submit(true)}>清除</button>
    </div>
    <p className="ai-privacy"><ShieldCheck size={14} />密钥由系统钥匙串加密，仅用于保存时的接口地址。</p>
  </div>
}

function OllamaPane({ api, settings, save }: { api: SettingsApi; settings: AiSettings; save: Save }) {
  const [models, setModels] = useState<OllamaModelInfo[]>([])
  const [refresh, setRefresh] = useState(0)
  const [status, setStatus] = useState('')
  const { ollamaBaseUrl, ollamaModel } = settings
  useEffect(() => {
    let stale = false
    setStatus('正在探测 Ollama…')
    setModels([])
    void api.listOllamaModels(ollamaBaseUrl).then(list => {
      if (stale) return
      setModels(list)
      setStatus(list.length ? '' : '没有已安装的本地模型，请先在 Ollama 下载模型。')
    }, () => {
      if (!stale) setStatus('无法连接 Ollama，请启动服务并检查地址。')
    })
    return () => { stale = true }
  }, [api, ollamaBaseUrl, refresh])
  return <div className="ai-config" data-testid="ai-ollama-config">
    <div className="ai-row ai-model-row">
      <Field label="Ollama 地址" id="ai-ollama-url" value={ollamaBaseUrl} maxLength={256}
        onSave={value => save({ ollamaBaseUrl: value })} />
      <button type="button" className="ai-secondary" data-testid="ai-ollama-refresh"
        onClick={() => setRefresh(n => n + 1)}><RefreshCw size={14} />刷新模型</button>
    </div>
    <Picker label="本地模型" id="ai-ollama-model" value={ollamaModel}
      items={models.map(model => ({
        value: model.name, label: model.name, detail: model.sizeBytes ? (model.sizeBytes / 1e9).toFixed(1) + ' GB' : ''
      }))} onChange={value => save({ ollamaModel: value })} />
    <p role="status">{status || '仅向所选的本机或局域网 Ollama 服务发送内容。'}</p>
  </div>
}

function Temperature({ value, save }: { value: number; save: Save }) {
  const [draft, setDraft] = useState(value)
  useEffect(() => setDraft(value), [value])
  function commit() {
    if (draft !== value) save({ temperature: draft })
  }
  return <label className="ai-row ai-temperature">
    <span>生成温度</span>
    <small>严谨</small>
    <input type="range" min={0} max={1.5} step={0.05} value={draft} aria-label="生成温度"
      data-testid="ai-temperature" onChange={event => setDraft(event.currentTarget.valueAsNumber)}
      onPointerUp={commit} onPointerCancel={commit} onKeyUp={commit} onBlur={commit} />
    <small>灵活</small><output>{draft.toFixed(2)}</output>
  </label>
}

function Controls({ api, initial, onSettingsChange, onStreamEvent }: AiSettingsPanelProps & { initial: AiSettings }) {
  const [settings, setSettings] = useState(initial)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const saved = useRef(initial)
  const revision = useRef(0)
  const writes = useRef(Promise.resolve(true))
  const [testing, setTesting] = useState(false)
  const [result, setResult] = useState<Awaited<ReturnType<SettingsApi['testConnection']>>>()
  const transition = useSpring()
  const reduced = useReducedMotion()
  const group = useId()
  const { enabled, provider } = settings

  // Optimistic fields remain responsive even when an earlier IPC call resolves late.
  // Apply patches in order and roll back to the last acknowledged snapshot on failure.
  function enqueue(operation: () => Promise<AiSettings>, message: string) {
    const seq = ++revision.current
    setError('')
    setBusy(true)
    setTesting(false)
    setResult(undefined)
    writes.current = writes.current.then(operation).then(next => {
      saved.current = next
      if (seq === revision.current) setSettings(next)
      onSettingsChange?.(next)
      return true
    }, () => {
      setError(message)
      if (seq === revision.current) setSettings(saved.current)
      return false
    }).finally(() => {
      if (seq === revision.current) {
        writes.current = Promise.resolve(true)
        setBusy(false)
      }
    })
  }

  function save(patch: UpdateAiSettingsInput) {
    const changeUrl = patch.byokBaseUrl !== undefined && patch.byokBaseUrl !== settings.byokBaseUrl
    setSettings(current => ({
      ...current, ...patch, ...(changeUrl && { byokApiKeyConfigured: false, byokApiKeyHint: null })
    }))
    enqueue(() => api.updateSettings(patch), '设置未保存，请检查接口地址和生成参数。')
  }

  async function test() {
    const seq = revision.current
    setTesting(true)
    setResult(undefined)
    // Clicking the button may itself blur and commit a field. Test its new value,
    // and ignore the reply if the user has already switched configuration.
    if (!await writes.current) {
      if (seq === revision.current) setTesting(false)
      return
    }
    if (seq !== revision.current) return
    const start = performance.now()
    try {
      const next = await api.testConnection()
      if (seq === revision.current) setResult(next)
    } catch {
      if (seq === revision.current) setResult({
        ok: false, message: '测试失败，请检查配置后重试', latencyMs: Math.round(performance.now() - start)
      })
    } finally {
      if (seq === revision.current) setTesting(false)
    }
  }

  function choose(id: AiProviderMode) {
    if (provider !== id) save({ provider: id })
  }

  return <section className="ai-settings" aria-label="AI 知识副驾驶" data-testid="ai-settings-panel">
    <div className="ai-master ai-row">
      <div>
        <strong>AI 知识副驾驶</strong>
        <p>{enabled ? '在编辑器按 ⌘J 或输入 /ai 开始写作。' : '已关闭，编辑器和命令面板中将隐藏相关入口。'}</p>
      </div>
      <motion.button type="button" aria-label="AI 知识副驾驶" role="switch" aria-checked={enabled}
        className="ai-switch" data-testid="ai-enabled" onClick={() => save({ enabled: !enabled })}
        whileTap={reduced ? undefined : { scale: .97 }} transition={transition}>
        <motion.span initial={false} animate={{ x: enabled ? 16 : 0 }} transition={transition} />
      </motion.button>
    </div>
    {error && <div role="alert" className="ai-settings-error">{error}</div>}
    {enabled && <motion.div className="ai-preferences" initial={reduced ? false : { opacity: 0, y: 4 }}
      animate={{ opacity: 1, y: 0 }} transition={transition}>
      <div role="radiogroup" aria-label="模型服务" className="ai-modes" onKeyDown={event => {
        const delta = ['ArrowUp', 'ArrowLeft'].includes(event.key) ? -1 :
          ['ArrowDown', 'ArrowRight'].includes(event.key) ? 1 : 0
        if (!delta) return
        event.preventDefault()
        const index = (modes.findIndex(mode => mode.id === provider) + delta + modes.length) % modes.length
        choose(modes[index]!.id)
        event.currentTarget.querySelectorAll('button')[index]?.focus()
      }}>
        {modes.map(({ id, Icon, label, detail }) => <motion.button key={id} type="button" role="radio"
          data-testid={'ai-provider-' + id} aria-checked={provider === id} tabIndex={provider === id ? 0 : -1}
          onClick={() => choose(id)} whileTap={reduced ? undefined : { scale: .97 }} transition={transition}>
          {provider === id && <motion.span className="ai-mode-fill" layoutId={group} transition={transition} />}
          <Icon size={17} /><strong>{label}</strong><small>{detail}</small>
        </motion.button>)}
      </div>
      <motion.div className="ai-service" key={provider} initial={reduced ? false : { opacity: 0, y: 4 }}
        animate={{ opacity: 1, y: 0 }} transition={transition}>
        {provider === 'cloud' && <CloudPane api={api} onStreamEvent={onStreamEvent} />}
        {provider === 'byok' && <ByokPane settings={settings} save={save} busy={busy}
          saveKey={value => enqueue(() => api.setByokApiKey(value), '无法更改密钥，请检查系统钥匙串。')} />}
        {provider === 'ollama' && <OllamaPane api={api} settings={settings} save={save} />}
      </motion.div>
      <div className="ai-generation">
        <Temperature value={settings.temperature} save={save} />
        <Field label="系统风格提示" id="ai-system-prompt" value={settings.customSystemPrompt}
          placeholder="例如，使用简洁短句，保留原文的专业术语。" multiline maxLength={1000}
          onSave={customSystemPrompt => save({ customSystemPrompt })} />
      </div>
      <div className="ai-row ai-connection">
        <button type="button" data-testid="ai-test-connection" className="ai-secondary" disabled={testing}
          onClick={() => void test()}>{testing ? '正在测试…' : '测试连接'}</button>
        <span role="status" data-testid="ai-connection-result" data-ok={result?.ok}>
          {result && <>{result.ok ? <CircleCheck size={14} /> : <CircleAlert size={14} />}
            {result.message}<small>{result.latencyMs} ms</small></>}
        </span>
      </div>
    </motion.div>}
  </section>
}

export function AiSettingsPanel(props: AiSettingsPanelProps) {
  const { api, initialSettings } = props
  const [initial, setInitial] = useState(initialSettings)
  const [failed, setFailed] = useState(false)
  const [retry, setRetry] = useState(0)
  useEffect(() => {
    if (initialSettings) return
    let stale = false
    setFailed(false)
    void api.getSettings().then(value => { if (!stale) setInitial(value) }, () => { if (!stale) setFailed(true) })
    return () => { stale = true }
  }, [api, initialSettings, retry])
  if (!initial) return <div className="ai-settings" role="status">
    {failed ? <button type="button" className="ai-secondary" onClick={() => setRetry(n => n + 1)}>
      无法读取设置，点击重试
    </button> : '正在读取设置…'}
  </div>
  return <Controls {...props} initial={initial} />
}
