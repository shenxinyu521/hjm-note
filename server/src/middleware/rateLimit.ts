import { isIP } from 'node:net'
import type { Context, MiddlewareHandler } from 'hono'
import type { CloudEnv, CloudOptions, RateScope } from '../types.js'
import { ApiError } from './http.js'

const perMinute: Record<RateScope, number> = {
  register: 6, login: 12, refresh: 60, sync: 180, assets: 600, ai: 60
}

function clientIp(c: Context<CloudEnv>): string {
  const forwarded = c.req.header('x-forwarded-for')?.split(',', 1)[0]?.trim()
  for (const ip of [forwarded, c.req.header('x-real-ip')?.trim(), c.env?.incoming?.socket.remoteAddress]) {
    if (ip && isIP(ip)) return ip
  }
  return 'local'
}

export function rateLimit(scope: RateScope, now: () => number, overrides?: CloudOptions['rateLimits']): MiddlewareHandler<CloudEnv> {
  const { limit, windowMs } = overrides?.[scope] ?? { limit: perMinute[scope], windowMs: 60_000 }
  if (!Number.isSafeInteger(limit) || limit < 1 || !(windowMs > 0)) throw new Error('限流设置无效')
  const byIp = scope === 'register' || scope === 'login' || scope === 'refresh'
  const windows = new Map<string, number[]>()

  return async (c, next) => {
    const time = now()
    const cutoff = time - windowMs
    const key = byIp ? clientIp(c) : c.get('principal').userId

    // Insertion order is also the order of the last accepted request.
    for (const [id, times] of windows) {
      if (times.at(-1)! > cutoff) break
      windows.delete(id)
    }
    const history = windows.get(key) ?? []
    while (history.length && history[0]! <= cutoff) history.shift()
    if (history.length >= limit || (!history.length && windows.size >= 50_000)) {
      c.header('Retry-After', String(Math.ceil(((history[0] ?? time) - cutoff) / 1000)))
      throw new ApiError(429, '请求过于频繁，请稍后再试')
    }
    history.push(time)
    windows.delete(key)
    windows.set(key, history)
    await next()
  }
}
