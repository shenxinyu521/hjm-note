import { useEffect, useRef, useState, type KeyboardEvent } from 'react'
import * as Menu from '@radix-ui/react-dropdown-menu'
import { motion, useReducedMotion } from 'motion/react'
import { Check, ChevronDown, CircleAlert, CircleCheck, Cloud, Eye, EyeOff, KeyRound, ShieldCheck, ShieldHalf } from 'lucide-react'
import {
  byokPresetDefaults, byokPresets, defaultAgentAiPreferences, type AiApi, type AiLocalUsageStats,
  type AiSettings, type AiStreamEvent, type UpdateAiSettingsInput
} from '../../../../shared/contracts/ai'
import type { AgentApi } from '../../../../shared/contracts/agent'
import { SPRING_SNAPPY } from '../../../motion'
import { ChoiceCards, RangeField, Switch } from './SettingsControls'
import { CloudPane, LocalUsage } from './TokenUsage'
import { McpSettingsSection } from './McpSettingsSection'
import './ai-settings.css'

type SettingsApi = Pick<AiApi, 'getSettings' | 'updateSettings' | 'setByokApiKey' | 'getCloudQuota' | 'testConnection'>

export interface AiSettingsPanelProps {
  api: SettingsApi
  agentApi?: Pick<AgentApi, 'listMcpStatus' | 'testMcpServer' | 'getUsageStats'>
  initialSettings?: AiSettings
  localUsageStats?: AiLocalUsageStats | null
  usageStats?: AiLocalUsageStats | null
  cloudLoggedIn?: boolean
  onOpenCloudLogin?: () => void
  onSettingsChange?: (settings: AiSettings) => void
  onStreamEvent?: (listener: (event: AiStreamEvent) => void) => () => void
}

const modes = [
  { id: 'cloud', label: 'HJM·Cloud', detail: '官方代理', Icon: Cloud },
  { id: 'byok', label: 'BYOK', detail: '自带 API Key', Icon: KeyRound }
] as const

const trustModes = [
  { id: 'strict', label: '严格审批（推荐）', Icon: ShieldCheck,
    detail: '每次写入知识库前都显示预览，确认后执行并自动保存快照。' },
  { id: 'light_trust', label: '轻信任模式', Icon: ShieldHalf,
    detail: '可自动新建文档、打标签和补双链。修改已有文档、多维表、白板及外部 MCP 调用仍需确认。' }
] as const

function submitKey(event: KeyboardEvent<HTMLInputElement | HTMLTextAreaElement>, submit: () => void) {
  if (event.key !== 'Enter' || event.nativeEvent.isComposing || event.keyCode === 229) return
  if (event.currentTarget.tagName === 'TEXTAREA' && !event.metaKey && !event.ctrlKey) return
  event.preventDefault()
  submit()
}

function Picker<T extends string>({ label, id, value, items, onChange }: {
  label: string; id: string; value: T; items: { value: T; label: string }[]
  onChange: (next: T) => void
}) {
  const reduced = useReducedMotion()
  const transition = reduced ? { duration: 0 } : SPRING_SNAPPY
  const selected = items.find(item => item.value === value)
  return <div className="ai-field">
    <span>{label}</span>
    <Menu.Root modal={false}>
      <Menu.Trigger type="button" aria-label={label} disabled={!items.length} data-testid={id} className="ai-picker">
        <span>{selected?.label ?? '选择服务商'}</span><ChevronDown size={14} />
      </Menu.Trigger>
      <Menu.Portal>
        <Menu.Content asChild sideOffset={5} collisionPadding={12}>
          <motion.div className="ai-options" initial={reduced ? false : { opacity: 0, y: 4, scale: .97 }}
            animate={{ opacity: 1, y: 0, scale: 1 }} transition={transition}>
            {items.map(item => <Menu.Item key={item.value} className="ai-option" textValue={item.label}
              data-testid={id + '-' + item.value} onSelect={() => onChange(item.value)}>
              <span>{item.label}</span>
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

type Save = (patch: UpdateAiSettingsInput) => void

function ByokPane({ settings, save, saveKey, busy }: {
  settings: AiSettings; save: Save; saveKey: (key: string) => void; busy: boolean
}) {
  const keyField = useRef<HTMLInputElement>(null)
  const [showKey, setShowKey] = useState(false)
  useEffect(() => { setShowKey(false) }, [settings.byokBaseUrl])
  // No key in React state, defaults, hints or errors. Hand the entry to IPC once and clear the field.
  function submit(clear = false) {
    const field = keyField.current
    if (!field || busy || (!clear && !field.value.trim())) return
    saveKey(clear ? '' : field.value)
    field.value = ''
    setShowKey(false)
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
        <span className="ai-secret-wrap">
          <input type={showKey ? 'text' : 'password'} ref={keyField} key={settings.byokBaseUrl} data-testid="ai-byok-key"
            autoComplete="off" maxLength={512} spellCheck={false}
            placeholder={settings.byokApiKeyHint ?? '粘贴密钥后按回车保存'}
            onKeyDown={event => submitKey(event, submit)} />
          <button type="button" className="ai-secret-toggle"
            aria-label={showKey ? '隐藏 API Key' : '显示 API Key'}
            aria-pressed={showKey}
            onClick={() => setShowKey(v => !v)}>
            {showKey ? <EyeOff size={15} /> : <Eye size={15} />}
          </button>
        </span>
      </label>
      <button className="ai-secondary" type="button" data-testid="ai-key-save" disabled={busy}
        onClick={() => submit()}>保存密钥</button>
      <button type="button" data-testid="ai-key-clear" disabled={busy || !settings.byokApiKeyConfigured}
        onClick={() => submit(true)}>清除</button>
    </div>
    <p className="ai-privacy"><ShieldCheck size={14} />密钥由 macOS 钥匙串加密，仅用于保存时的接口地址。</p>
  </div>
}

function Controls({ api, agentApi, initial, onSettingsChange, onStreamEvent, cloudLoggedIn,
  onOpenCloudLogin, localUsageStats, usageStats }: AiSettingsPanelProps & { initial: AiSettings }) {
  const [settings, setSettings] = useState(initial)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const saved = useRef(initial)
  const revision = useRef(0)
  const writes = useRef(Promise.resolve(true))
  const [testing, setTesting] = useState(false)
  const [result, setResult] = useState<Awaited<ReturnType<SettingsApi['testConnection']>>>()
  const reduced = useReducedMotion()
  const transition = reduced ? { duration: 0 } : SPRING_SNAPPY
  const { enabled, trustMode = defaultAgentAiPreferences.trustMode,
    maxStepsPerRun = defaultAgentAiPreferences.maxStepsPerRun } = settings
  const provider = settings.provider === 'cloud' || settings.provider === 'byok'
    ? settings.provider : settings.byokApiKeyConfigured ? 'byok' : 'cloud'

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
    return writes.current
  }

  function save(patch: UpdateAiSettingsInput) {
    const changeUrl = patch.byokBaseUrl !== undefined && patch.byokBaseUrl !== settings.byokBaseUrl
    setSettings(current => ({
      ...current, ...patch, ...(changeUrl && { byokApiKeyConfigured: false, byokApiKeyHint: null })
    }))
    return enqueue(() => api.updateSettings(patch), '设置未保存，请检查输入后重试。')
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

  return <section className="ai-settings" aria-label="AI 知识副驾驶" data-testid="ai-settings-panel">
    <div className="ai-master ai-row">
      <div>
        <strong>AI 知识副驾驶</strong>
        <p>{enabled ? '在编辑器按 ⌘J 或输入 /ai 开始写作。' : '已关闭，编辑器和命令面板中将隐藏相关入口。'}</p>
      </div>
      <Switch label="AI 知识副驾驶" id="ai-enabled" checked={enabled} onChange={next => save({ enabled: next })} />
    </div>
    {error && <div role="alert" className="ai-settings-error">{error}</div>}
    {enabled && <motion.div className="ai-preferences" initial={reduced ? false : { opacity: 0, y: 4 }}
      animate={{ opacity: 1, y: 0 }} transition={transition}>
      <ChoiceCards label="模型服务" id="ai-provider" options={modes} value={provider}
        onChange={next => { if (settings.provider !== next) void save({ provider: next }) }} />
      <motion.div className="ai-service" key={provider} initial={reduced ? false : { opacity: 0, y: 4 }}
        animate={{ opacity: 1, y: 0 }} transition={transition}>
        {provider === 'cloud' ? <CloudPane api={api} onStreamEvent={onStreamEvent}
          cloudLoggedIn={cloudLoggedIn} onOpenCloudLogin={onOpenCloudLogin} /> : <>
          <LocalUsage agentApi={agentApi} localUsageStats={localUsageStats ?? usageStats} onStreamEvent={onStreamEvent} />
          <ByokPane settings={settings} save={save} busy={busy}
            saveKey={value => enqueue(() => api.setByokApiKey(value), '无法更改密钥，请检查系统钥匙串。')} />
        </>}
        <div className="ai-row ai-connection">
          <button type="button" data-testid="ai-test-connection" className="ai-secondary"
            disabled={testing || (provider === 'cloud' && cloudLoggedIn === false)}
            onClick={() => void test()}>{testing ? '正在测试…' : '测试连接'}</button>
          <span role="status" data-testid="ai-connection-result" data-ok={result?.ok}>
            {result && <>{result.ok ? <CircleCheck size={14} /> : <CircleAlert size={14} />}
              {result.message}<small>{result.latencyMs} ms</small></>}
          </span>
        </div>
      </motion.div>
      <section className="ai-group" aria-label="Agent 行为与安全">
        <h3>Agent 行为与安全</h3>
        <ChoiceCards id="ai-trust" label="写入审批模式" value={trustMode} options={trustModes}
          onChange={next => { if (next !== trustMode) void save({ trustMode: next }) }} />
        <div>
          <RangeField label="单次任务最大步数" id="ai-max-steps" min={2} max={25} step={1} captions={['2', '25']}
            value={maxStepsPerRun} onSave={next => save({ maxStepsPerRun: next })} />
          <p>达到上限时 Agent 会停止任务。调低上限可减少多步检索和改写的 Token 消耗。</p>
        </div>
      </section>
      <McpSettingsSection servers={settings.mcpServers ?? defaultAgentAiPreferences.mcpServers}
        agentApi={agentApi} onChange={mcpServers => save({ mcpServers })} />
      <section className="ai-group" aria-label="写作偏好">
        <h3>写作偏好</h3>
        <RangeField label="生成温度" id="ai-temperature" min={0} max={1.5} step={0.05}
          value={settings.temperature} captions={['严谨', '灵活']} onSave={temperature => save({ temperature })} />
        <Field label="系统风格提示" id="ai-system-prompt" value={settings.customSystemPrompt}
          placeholder="例如，使用简洁短句，保留原文的专业术语。" multiline maxLength={1000}
          onSave={customSystemPrompt => save({ customSystemPrompt })} />
      </section>
    </motion.div>}
  </section>
}

export function AiSettingsPanel(props: AiSettingsPanelProps) {
  const { api, initialSettings } = props
  const [loaded, setLoaded] = useState<AiSettings>()
  const initial = initialSettings ?? loaded
  const [failed, setFailed] = useState(false)
  const [retry, setRetry] = useState(0)
  useEffect(() => {
    if (initialSettings) return
    let stale = false
    setFailed(false)
    void api.getSettings().then(value => { if (!stale) setLoaded(value) }, () => { if (!stale) setFailed(true) })
    return () => { stale = true }
  }, [api, initialSettings, retry])
  if (!initial) return <div className="ai-settings" role="status">
    {failed ? <button type="button" className="ai-secondary" onClick={() => setRetry(n => n + 1)}>
      无法读取设置，点击重试
    </button> : '正在读取设置…'}
  </div>
  return <Controls {...props} initial={initial} />
}
