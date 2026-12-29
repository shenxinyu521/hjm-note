import { join } from 'node:path'
import {
  byokPresetDefaults, defaultAgentAiPreferences, defaultAiSettings, updateAiSettingsSchema,
  type ActiveAiProviderMode, type AiSettings, type UpdateAiSettingsInput
} from '../../../../shared/contracts/ai'
import { directory, publish, readLocal, stat } from '../../desktop/extensionFiles'
import { AiKeyVault, apiKeyHint, type SecretCipher } from './aiKeyVault'

export type AiPreferences = Required<Omit<AiSettings,
  'byokApiKeyHint' | 'byokApiKeyConfigured' | 'ollamaBaseUrl' | 'ollamaModel' | 'provider' | 'cloudModel' | 'reasoningEffort'>> &
  { provider: ActiveAiProviderMode; cloudModel?: string; reasoningEffort?: AiSettings['reasoningEffort'] }

// 20 multilingual presets and MCP environments can exceed the v1.3 limit of 32 KiB.
const maxSettingsBytes = 4 * 1024 * 1024
const retired = '已取消本地 Ollama 支持，请选择 HJM·Cloud 或自带 API Key'

export function normalizeEndpoint(value: string): string {
  const url = new URL(value)
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || /[?#]/.test(url.href)) {
    throw new Error('请填写不含凭据和查询参数的接口地址')
  }
  const endpoint = url.href.replace(/\/+$/, '')
  if (endpoint.length > 256) throw new Error('接口地址过长')
  return endpoint
}

function preferences(input: unknown, current: AiPreferences = {
  ...defaultAiSettings, ...defaultAgentAiPreferences, provider: 'cloud'
}): AiPreferences {
  const parsed = updateAiSettingsSchema.safeParse(input)
  if (!parsed.success) throw new Error('AI 设置无效，请检查接口地址、模型与生成参数')
  const patch = parsed.data
  if (patch.provider === 'ollama') throw new Error(retired)
  const preset = patch.byokPreset && patch.byokPreset !== current.byokPreset
    ? byokPresetDefaults[patch.byokPreset] : undefined
  const mcpServers = patch.mcpServers ?? current.mcpServers
  const customInlinePresets = patch.customInlinePresets ?? current.customInlinePresets
  for (const entries of [mcpServers, customInlinePresets]) {
    if (new Set(entries.map(item => item.id)).size !== entries.length) throw new Error('预设或 MCP 服务的 ID 不能重复')
  }
  const cloudModel = patch.cloudModel !== undefined ? patch.cloudModel.trim() : current.cloudModel
  const reasoningEffort = patch.reasoningEffort ?? current.reasoningEffort
  return {
    enabled: patch.enabled ?? current.enabled,
    provider: patch.provider ?? current.provider,
    byokPreset: patch.byokPreset ?? current.byokPreset,
    byokBaseUrl: normalizeEndpoint(patch.byokBaseUrl ?? preset?.baseUrl ?? current.byokBaseUrl),
    byokModel: (patch.byokModel ?? preset?.model ?? current.byokModel).trim(),
    ...(cloudModel ? { cloudModel } : {}),
    ...(reasoningEffort ? { reasoningEffort } : {}),
    temperature: patch.temperature ?? current.temperature,
    customSystemPrompt: patch.customSystemPrompt ?? current.customSystemPrompt,
    trustMode: patch.trustMode ?? current.trustMode,
    maxStepsPerRun: patch.maxStepsPerRun ?? current.maxStepsPerRun,
    customInlinePresets: [...customInlinePresets],
    mcpServers: [...mcpServers]
  }
}

export class AiSettingsStore {
  private readonly keys: AiKeyVault

  constructor(private readonly vaultRoot: string, cipher?: SecretCipher) {
    this.keys = new AiKeyVault(vaultRoot, cipher)
  }

  private get file() {
    return join(directory(this.vaultRoot, '.hjmnote', true), 'ai-settings.json')
  }

  private snapshot() {
    try {
      const text = stat(this.file) ? readLocal(this.file, maxSettingsBytes).text : '{}'
      const data: unknown = JSON.parse(text)
      if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error()
      // Ignore retired fields even if their values no longer validate.
      const {
        ollamaBaseUrl: _url, ollamaModel: _model, byokApiKeyConfigured: _configured, byokApiKeyHint: _hint, ...patch
      } = data as Record<string, unknown>
      const legacy = patch.provider === 'ollama'
      if (legacy) patch.provider = stat(join(this.vaultRoot, '.hjmnote', 'ai-key.enc')) ? 'byok' : 'cloud'
      return { settings: preferences(patch), legacy, text }
    } catch {
      // Don't silently re-enable cloud processing when the local settings file is damaged.
      throw new Error('无法读取 AI 设置，请检查 .hjmnote/ai-settings.json')
    }
  }

  read(): AiPreferences { return this.snapshot().settings }

  async resolvePreferences(): Promise<AiPreferences> {
    const { settings, legacy } = this.snapshot()
    if (!legacy) return settings
    await this.getSettings()
    return this.read()
  }

  private save(next: AiPreferences) {
    const text = JSON.stringify(next, null, 2) + '\n'
    if (Buffer.byteLength(text) > maxSettingsBytes) throw new Error('AI 设置过大，请减少预设或 MCP 配置')
    try { publish(this.file, text) }
    catch { throw new Error('无法保存 AI 设置，请检查知识库写入权限') }
  }

  async getSettings(): Promise<AiSettings> {
    const { settings, legacy, text } = this.snapshot()
    // A locked Keychain is different from a missing or endpoint-mismatched
    // credential. Do not redirect a configured vault to Cloud on a transient lock.
    const hint = legacy
      ? await this.keys.getKey(settings.byokBaseUrl).then(key => key ? apiKeyHint(key) : null, () => undefined)
      : await this.keys.hint(settings.byokBaseUrl)
    if (legacy && hint !== undefined) {
      // Check the endpoint-bound key before persisting the migration. A Keychain
      // prompt can outlive a concurrent settings edit, which must take precedence.
      if (this.snapshot().text !== text) return this.getSettings()
      settings.provider = hint ? 'byok' : 'cloud'
      this.save(settings)
    }
    return { ...defaultAiSettings, ...settings, byokApiKeyConfigured: !!hint, byokApiKeyHint: hint ?? null }
  }

  async updateSettings(patch: UpdateAiSettingsInput) {
    if (patch.provider === 'ollama') throw new Error(retired)
    const { settings, legacy } = this.snapshot()
    this.save(preferences(patch, legacy ? await this.resolvePreferences() : settings))
    return this.getSettings()
  }

  async setByokApiKey(apiKey: string) {
    await this.keys.setKey(apiKey, this.read().byokBaseUrl)
    return this.getSettings()
  }

  getProviderKey(endpoint: string) {
    return this.keys.getKey(endpoint)
  }
}
