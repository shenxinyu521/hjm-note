import { join } from 'node:path'
import {
  byokPresetDefaults, defaultAiSettings, updateAiSettingsSchema, type AiSettings, type UpdateAiSettingsInput
} from '../../../../shared/contracts/ai'
import { directory, publish, readLocal, stat } from '../../desktop/extensionFiles'
import { AiKeyVault, type SecretCipher } from './aiKeyVault'

export type AiPreferences = Omit<AiSettings, 'byokApiKeyHint' | 'byokApiKeyConfigured'>

export function normalizeEndpoint(value: string, local = false): string {
  const url = new URL(value)
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || /[?#]/.test(url.href)) {
    throw new Error('请填写不含凭据和查询参数的接口地址')
  }
  // Match actual LAN IP addresses, never a DNS name starting with e.g. "10.".
  if (local && !/^(localhost|127\.0\.0\.1|10\.\d+\.\d+\.\d+|192\.168\.\d+\.\d+)$/.test(url.hostname)) {
    throw new Error('Ollama 地址需指向本机或局域网服务')
  }
  const endpoint = url.href.replace(/\/+$/, '')
  if (endpoint.length > 256) throw new Error('接口地址过长')
  return endpoint
}

function preferences(input: unknown, current: AiPreferences = defaultAiSettings): AiPreferences {
  const parsed = updateAiSettingsSchema.safeParse(input)
  if (!parsed.success) throw new Error('AI 设置无效，请检查接口地址、模型与生成参数')
  const patch = parsed.data
  const preset = patch.byokPreset && patch.byokPreset !== current.byokPreset
    ? byokPresetDefaults[patch.byokPreset] : undefined
  // Explicit projection excludes the two derived Key fields even when writing defaults.
  return {
    enabled: patch.enabled ?? current.enabled,
    provider: patch.provider ?? current.provider,
    byokPreset: patch.byokPreset ?? current.byokPreset,
    byokBaseUrl: normalizeEndpoint(patch.byokBaseUrl ?? preset?.baseUrl ?? current.byokBaseUrl),
    byokModel: (patch.byokModel ?? preset?.model ?? current.byokModel).trim(),
    ollamaBaseUrl: normalizeEndpoint(patch.ollamaBaseUrl ?? current.ollamaBaseUrl, true),
    ollamaModel: (patch.ollamaModel ?? current.ollamaModel).trim(),
    temperature: patch.temperature ?? current.temperature,
    customSystemPrompt: patch.customSystemPrompt ?? current.customSystemPrompt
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

  read(): AiPreferences {
    try {
      return preferences(stat(this.file) ? JSON.parse(readLocal(this.file, 32_768).text) : {})
    } catch {
      // Don't silently re-enable cloud processing when the local settings file is damaged.
      throw new Error('无法读取 AI 设置，请检查 .hjmnote/ai-settings.json')
    }
  }

  async getSettings(): Promise<AiSettings> {
    const settings = this.read()
    const hint = await this.keys.hint(settings.byokBaseUrl)
    return { ...settings, byokApiKeyConfigured: !!hint, byokApiKeyHint: hint }
  }

  async updateSettings(patch: UpdateAiSettingsInput) {
    const next = preferences(patch, this.read())
    try {
      publish(this.file, JSON.stringify(next, null, 2) + '\n')
    } catch {
      throw new Error('无法保存 AI 设置，请检查知识库写入权限')
    }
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
