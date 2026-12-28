import type { Context } from 'hono'
import type { ClientErrorStatusCode, ServerErrorStatusCode } from 'hono/utils/http-status'
import type { z } from 'zod'
import type { CloudEnv } from '../types.js'

// v1.3 JSON clients can require the exact original response shape. A normal
// fetch sends Accept (even */*), and Agent requests always negotiate v1.4.
export function legacyJson(c: Context<CloudEnv>): boolean {
  c.header('Vary', 'Accept, Content-Type')
  return !c.req.header('Accept') && c.req.header('Content-Type') === 'application/json'
}

export class ApiError extends Error {
  constructor(readonly status: ClientErrorStatusCode | ServerErrorStatusCode, message: string) {
    super(message)
  }
}

export function parse<T>(schema: z.ZodType<T>, value: unknown): T {
  const result = schema.safeParse(value)
  if (!result.success) throw new ApiError(400, '请求参数无效，请检查输入内容')
  return result.data
}

export async function jsonBody<T>(c: Context<CloudEnv>, schema: z.ZodType<T>, limit = 64 * 1024): Promise<T> {
  const body = c.req.raw.body
  if (!body) throw new ApiError(400, '缺少请求内容')
  if (Number(c.req.header('content-length')) > limit) throw new ApiError(413, '请求内容过大')
  const chunks: Uint8Array[] = []
  let size = 0
  for await (const chunk of body) {
    size += chunk.byteLength
    if (size > limit) throw new ApiError(413, '请求内容过大')
    chunks.push(chunk)
  }
  let value: unknown
  try {
    value = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks, size)))
  } catch {
    throw new ApiError(400, '请求需要有效的 JSON')
  }
  return parse(schema, value)
}
