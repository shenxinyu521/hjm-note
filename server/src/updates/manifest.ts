import { semverTagSchema } from '../../../src/shared/contracts/community.js'
import { ApiError } from '../middleware/http.js'

export function validTag(tag: string): boolean {
  // The shared schema trims form input. URL path segments must match literally.
  return tag === tag.trim() && semverTagSchema.safeParse(tag).success
}

export function validFilename(name: string): boolean {
  return name.length <= 200 && !name.includes('..') &&
    /^[A-Za-z0-9][A-Za-z0-9._-]{0,199}\.(?:zip|dmg|blockmap|yml)$/.test(name)
}

/** Patch only electron-builder's scalar values, preserving quoting, comments and line endings. */
export function rewriteLatestMacYaml(rawYaml: string, tag: string): string {
  if (!validTag(tag)) throw new ApiError(400, '更新版本无效')
  const invalid = () => new ApiError(400, '更新清单中的文件路径无效')
  let blockIndent: number | undefined
  let filenameIndent: number | undefined
  return rawYaml.replace(/^[^\r\n]*/gm, line => {
    const indent = line.length - line.trimStart().length
    const content = line.slice(indent)
    if (!content || content.startsWith('#')) return line
    if (blockIndent !== undefined && indent > blockIndent) return line
    // A plain YAML scalar can continue onto a more deeply indented line.
    if (filenameIndent !== undefined && indent > filenameIndent) throw invalid()
    filenameIndent = undefined
    blockIndent = undefined

    const entry = content.replace(/^-[ \t]+/, '')
    const keyIndent = line.length - entry.length
    const field = /^(["']?)([\w.-]+)\1[ \t]*:[ \t]*(.*)$/.exec(entry)
    if (!field) {
      // Reject complex keys, merges and flow-style entries that could hide a download URL.
      if (/^(?:["'?!&*{\[%]|<<|---\s)/.test(entry)) throw invalid()
      return line
    }
    const key = field[2]!
    const value = field[3]!
    if (key === 'files' && value && !value.startsWith('#')) throw invalid()
    if (key !== 'url' && key !== 'path') {
      if (/^[>|][+-]?\d?[+-]?[ \t]*(?:#.*)?$/.test(value)) blockIndent = keyIndent
      return line
    }

    const scalar = /^(["']?)([^"'\s#]+)\1([ \t]+#.*|[ \t]*)$/.exec(value)
    if (!scalar || !validFilename(scalar[2]!)) throw invalid()
    filenameIndent = keyIndent
    const path = `files/${encodeURIComponent(tag)}/${encodeURIComponent(scalar[2]!)}`
    return line.slice(0, line.length - value.length) + scalar[1] + path + scalar[1] + scalar[3]
  })
}
