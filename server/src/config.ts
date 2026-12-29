import { randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import { z } from 'zod'
import { byokPresetDefaults } from '../../src/shared/contracts/ai.js'
import {
  DEFAULT_AI_BILLING_CURRENCY, DEFAULT_AI_CACHE_HIT_PRICE_PER_MILLION, DEFAULT_AI_DAILY_QUOTA,
  DEFAULT_AI_DAILY_TOKEN_QUOTA, DEFAULT_AI_DEFAULT_CREDIT_BALANCE, DEFAULT_AI_INPUT_PRICE_PER_MILLION_CNY,
  DEFAULT_AI_MAX_STEPS_PER_RUN, DEFAULT_AI_OUTPUT_PRICE_PER_MILLION_CNY, DEFAULT_AI_OUTPUT_TOKEN_WEIGHT,
  DEFAULT_MAX_ASSET_SIZE_BYTES, DEFAULT_STORAGE_QUOTA_BYTES, adminUpdateRuntimeConfigSchema,
  emailSchema, registrationModes, type AdminRuntimeConfig
} from '../../src/shared/contracts/sync.js'

export type RuntimeSettings = Required<AdminRuntimeConfig>
export type InitialConfig = Omit<RuntimeSettings, 'aiUpstreamApiKeyConfigured' | 'aiProviders' | 'aiModels'> & { aiUpstreamApiKey: string }

const meteringSchema = adminUpdateRuntimeConfigSchema.pick({
  aiBillingCurrency: true, aiDefaultCreditBalance: true,
  aiDefaultDailyTokenQuota: true, aiOutputTokenWeight: true, aiInputPricePerMillionCny: true,
  aiCacheHitPricePerMillion: true, aiOutputPricePerMillionCny: true, aiMaxStepsPerRun: true
}).required()

export interface ServerConfig {
  port: number
  bindHost: string
  dataDir: string
  jwtSecret: string
  adminEmails: ReadonlySet<string>
  adminPath: string
  adminDistDir: string
  initial: InitialConfig
}

export function normalizeAdminPath(value: string): string {
  const path = value.trim().replace(/^\/+|\/+$/g, '')
  if (!/^[\w-]+(?:\/[\w-]+)*$/.test(path) || /^api(?:\/|$)/i.test(path)) {
    throw new Error('ADMIN_PATH 需要独立的路径段，不能包含特殊字符或占用 /api')
  }
  return '/' + path
}

export function validUpstream(value: string): boolean {
  if (!value) return true
  try {
    const url = new URL(value)
    const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
    return (url.protocol === 'https:' || (local && url.protocol === 'http:')) &&
      !url.username && !url.password && !url.search && !url.hash && !/[\s\\]/.test(value)
  } catch {
    return false
  }
}

function secretFor(env: NodeJS.ProcessEnv, dir: string): string {
  const secret = env.JWT_SECRET?.trim()
  if (env.NODE_ENV === 'production' && (!secret || secret.length < 32)) {
    throw new Error('生产环境 JWT_SECRET 必须至少为 32 个字符')
  }
  if (secret) return secret

  // Keep the development key stable across restarts without a shared default password.
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  const path = join(dir, '.dev-secret')
  if (!existsSync(path)) writeFileSync(path, randomBytes(48).toString('base64url'), { flag: 'wx', mode: 0o600 })
  return z.string().min(32).parse(readFileSync(path, 'utf8').trim())
}

export function loadConfig(env: NodeJS.ProcessEnv): ServerConfig {
  const dataDir = resolve(env.DATA_DIR || './data')
  const root = resolve(import.meta.dirname, '..')
  // tsc preserves the paths of server/src and the two read-only shared contracts under dist/.
  const dist = basename(dirname(root)) === 'dist' ? dirname(root) : join(root, 'dist')
  const admins = (env.ADMIN_EMAILS ?? '').split(',').filter(email => email.trim()).map(email => emailSchema.parse(email))
  const ai = byokPresetDefaults.deepseek
  return {
    port: z.coerce.number().int().min(1).max(65535).parse(env.PORT || 18780),
    bindHost: env.BIND_HOST?.trim() || '127.0.0.1',
    dataDir,
    jwtSecret: secretFor(env, dataDir),
    adminEmails: new Set(admins),
    adminPath: normalizeAdminPath(env.ADMIN_PATH ?? '/admin'),
    adminDistDir: resolve(env.ADMIN_DIST_DIR || join(dist, 'admin')),
    initial: {
      registrationMode: z.enum(registrationModes).parse(env.DEFAULT_REGISTRATION_MODE || 'open'),
      defaultStorageQuotaBytes: z.coerce.number().int().min(0).max(100 * 1024 ** 3)
        .parse(env.DEFAULT_STORAGE_QUOTA_BYTES || DEFAULT_STORAGE_QUOTA_BYTES),
      maxAssetSizeBytes: z.coerce.number().int().positive().max(256 * 1024 ** 2)
        .parse(env.DEFAULT_MAX_ASSET_SIZE_BYTES || DEFAULT_MAX_ASSET_SIZE_BYTES),
      aiProxyEnabled: z.stringbool().parse(env.AI_PROXY_ENABLED || 'false'),
      aiUpstreamBaseUrl: z.string().trim().max(256).refine(validUpstream).parse(env.AI_UPSTREAM_BASE_URL || ai.baseUrl),
      aiUpstreamModel: z.string().trim().max(128).parse(env.AI_UPSTREAM_MODEL || ai.model),
      aiUpstreamApiKey: z.string().trim().max(512).regex(/^[\x21-\x7e]*$/).parse(env.AI_UPSTREAM_API_KEY ?? ''),
      aiDefaultDailyQuota: z.coerce.number().int().min(0).max(10000)
        .parse(env.AI_DEFAULT_DAILY_QUOTA || DEFAULT_AI_DAILY_QUOTA),
      ...meteringSchema.parse({
        aiBillingCurrency: (env.AI_BILLING_CURRENCY?.trim().toUpperCase() || DEFAULT_AI_BILLING_CURRENCY),
        aiDefaultCreditBalance: Number(env.AI_DEFAULT_CREDIT_BALANCE ?? DEFAULT_AI_DEFAULT_CREDIT_BALANCE),
        aiDefaultDailyTokenQuota: Number(env.AI_DEFAULT_DAILY_TOKEN_QUOTA || DEFAULT_AI_DAILY_TOKEN_QUOTA),
        aiOutputTokenWeight: Number(env.AI_OUTPUT_TOKEN_WEIGHT || DEFAULT_AI_OUTPUT_TOKEN_WEIGHT),
        aiInputPricePerMillionCny: Number(env.AI_INPUT_PRICE_PER_MILLION_CNY ?? DEFAULT_AI_INPUT_PRICE_PER_MILLION_CNY),
        aiCacheHitPricePerMillion: Number(env.AI_CACHE_HIT_PRICE_PER_MILLION ?? DEFAULT_AI_CACHE_HIT_PRICE_PER_MILLION),
        aiOutputPricePerMillionCny: Number(env.AI_OUTPUT_PRICE_PER_MILLION_CNY ?? DEFAULT_AI_OUTPUT_PRICE_PER_MILLION_CNY),
        aiMaxStepsPerRun: Number(env.AI_MAX_STEPS_PER_RUN || DEFAULT_AI_MAX_STEPS_PER_RUN)
      })
    }
  }
}
