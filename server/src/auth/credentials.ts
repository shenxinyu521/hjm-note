import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import { z } from 'zod'
import { userRoles, type UserRole } from '../../../src/shared/contracts/sync.js'
import { ApiError } from '../middleware/http.js'

export function refreshHash(token: string): string {
  return createHash('sha256').update(token).digest('hex')
}

export function newRefresh(): string {
  return randomBytes(32).toString('base64url')
}

const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url')
const claims = z.strictObject({ sub: z.uuidv7(), deviceId: z.uuidv7(), role: z.enum(userRoles), exp: z.int() })

function sign(input: string, secret: string): string {
  return createHmac('sha256', secret).update(input).digest('base64url')
}

export function issueAccess(sub: string, deviceId: string, role: UserRole, now: number, secret: string) {
  const exp = Math.floor(now / 1000) + 15 * 60
  const body = Buffer.from(JSON.stringify({ sub, deviceId, role, exp })).toString('base64url')
  const input = `${header}.${body}`
  return { accessToken: `${input}.${sign(input, secret)}`, expiresAt: exp * 1000 }
}

export function verifyAccess(authorization: string | undefined, now: number, secret: string) {
  const invalid = new ApiError(401, '登录已失效，请重新登录')
  const match = authorization?.match(/^Bearer ([A-Za-z0-9_-]+)\.([A-Za-z0-9_-]+)\.([A-Za-z0-9_-]{43})$/i)
  if (!match || match[1] !== header) throw invalid
  const expected = sign(`${header}.${match[2]}`, secret)
  if (!timingSafeEqual(Buffer.from(match[3]!), Buffer.from(expected))) throw invalid
  try {
    const value: unknown = JSON.parse(Buffer.from(match[2]!, 'base64url').toString('utf8'))
    const payload = claims.parse(value)
    if (payload.exp * 1000 > now) return payload
  } catch {
    // Invalid claims and malformed tokens have the same public error.
  }
  throw invalid
}
