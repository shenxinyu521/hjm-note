import { randomUUIDv7 } from 'node:crypto'
import { closeSync, createReadStream, read } from 'node:fs'
import { Readable } from 'node:stream'
import { promisify } from 'node:util'
import type { UpdateCache } from './cache.js'
import type { ReleaseAsset } from './github.js'

type ByteRange = { start: number; end: number }
const readAt = promisify(read)

function rangesFor(header: string, size: number): ByteRange[] | null {
  if (!/^bytes=/i.test(header) || !size) return null
  const parts = header.slice(6).split(',')
  // electron-updater batches up to 1000 ordered differential download operations.
  if (parts.length > 1000) return null
  const ranges: ByteRange[] = []
  let previousEnd = -1
  for (const part of parts) {
    const match = /^(\d*)-(\d*)$/.exec(part.trim())
    if (!match || (!match[1] && !match[2])) return null
    const start = match[1] ? Number(match[1]) : Math.max(0, size - Number(match[2]))
    const end = match[1] && match[2] ? Math.min(size - 1, Number(match[2])) : size - 1
    if (start <= previousEnd || start > end || start >= size) return null
    ranges.push({ start, end })
    previousEnd = end
  }
  return ranges
}

function contentRange({ start, end }: ByteRange, total: number): string {
  return `bytes ${start}-${end}/${total}`
}

function contentType(name: string): string {
  if (name.endsWith('.zip')) return 'application/zip'
  if (name.endsWith('.dmg')) return 'application/x-apple-diskimage'
  if (name.endsWith('.yml')) return 'text/yaml; charset=utf-8'
  return 'application/octet-stream'
}

function multipart(fd: number, ranges: ByteRange[], prefixes: Buffer[], trailer: Buffer): Readable {
  // Keep a single descriptor for the whole response, even if the cache is cleared mid-stream.
  async function* chunks() {
    for (const [index, { start, end }] of ranges.entries()) {
      yield prefixes[index]!
      for (let pos = start; pos <= end;) {
        const buffer = Buffer.allocUnsafe(Math.min(64 * 1024, end + 1 - pos))
        const { bytesRead } = await readAt(fd, buffer, 0, buffer.length, pos)
        if (!bytesRead) throw new Error('更新缓存文件不完整')
        yield buffer.subarray(0, bytesRead)
        pos += bytesRead
      }
    }
    yield trailer
  }
  const stream = Readable.from(chunks())
  stream.once('close', () => closeSync(fd))
  return stream
}

export async function fileResponse(request: Request, asset: ReleaseAsset, cache: UpdateCache): Promise<Response> {
  const { size, name, etag } = asset
  const type = contentType(name)
  const headers = new Headers({
    'Accept-Ranges': 'bytes', ETag: etag, 'Content-Type': type, 'X-Content-Type-Options': 'nosniff'
  })
  const ifRange = request.headers.get('if-range')
  const header = ifRange && ifRange !== etag ? null : request.headers.get('range')
  const ranges = header === null ? [] : rangesFor(header, size)
  if (!ranges) {
    headers.set('Content-Range', `bytes */${size}`)
    headers.set('Content-Length', '0')
    return new Response(null, { status: 416, headers })
  }

  let length = size
  let stream: (fd: number) => Readable = fd => createReadStream('', { fd, ...ranges[0] })
  if (ranges.length === 1) {
    const range = ranges[0]!
    length = range.end - range.start + 1
    headers.set('Content-Range', contentRange(range, size))
  } else if (ranges.length > 1) {
    const boundary = randomUUIDv7()
    const prefixes = ranges.map((range, i) => Buffer.from(
      `${i ? '\r\n' : ''}--${boundary}\r\nContent-Type: ${type}\r\nContent-Range: ${contentRange(range, size)}\r\n\r\n`))
    const trailer = Buffer.from(`\r\n--${boundary}--\r\n`)
    length = ranges.reduce((sum, { start, end }, i) => sum + prefixes[i]!.length + end - start + 1, trailer.length)
    headers.set('Content-Type', 'multipart/byteranges; boundary=' + boundary)
    stream = fd => multipart(fd, ranges, prefixes, trailer)
  }
  headers.set('Content-Length', String(length))
  const body = request.method === 'HEAD' ? null :
    Readable.toWeb(stream(await cache.open(asset)), { strategy: { highWaterMark: 1 } })
  return new Response(body, { status: ranges.length ? 206 : 200, headers })
}
