import { useState } from 'react'
import { motion, useReducedMotion } from 'motion/react'
import { Globe, Plus, Terminal, X } from 'lucide-react'
import { mcpServerConfigSchema, type McpServerConfig, type McpServerStatus } from '../../../../shared/contracts/ai'
import { uuidv7 } from '../../../../shared/ids'
import { SPRING_SNAPPY } from '../../../motion'
import { ChoiceCards, Switch } from './SettingsControls'
import { McpConnection, useMcpTest, type McpApi } from './McpConnection'

const transports = [
  { id: 'stdio', label: 'stdio · 本地命令', Icon: Terminal },
  { id: 'http', label: 'HTTP · 远程地址', Icon: Globe }
] as const

interface Pair { id: string; key: string; value: string }

function pairs(record?: Record<string, string>): Pair[] {
  return Object.entries(record ?? {}).map(([key, value]) => ({ id: uuidv7(), key, value }))
}

function PairFields({ rows, http, onChange }: {
  rows: Pair[]; http: boolean; onChange: (rows: Pair[]) => void
}) {
  const label = http ? '请求头' : '环境变量'
  return <div className="ai-mcp-pairs" role="group" aria-label={label}>
    <div className="ai-row">
      <strong>{label}<small> · 可选</small></strong>
      <button type="button" onClick={() => onChange([...rows, { id: uuidv7(), key: '', value: '' }])}>
        <Plus size={14} />添加{label}
      </button>
    </div>
    {rows.map((row, i) => <div key={row.id} className="ai-row">
      <label className="ai-field">
        <input type="text" value={row.key} spellCheck={false} aria-label={label + '名称 ' + (i + 1)}
          autoComplete="off" placeholder={http ? 'Authorization' : 'API_KEY'} maxLength={http ? 64 : undefined}
          onChange={event => onChange(rows.map(item => item === row ? { ...row, key: event.target.value } : item))} />
      </label>
      <label className="ai-field">
        <input type="password" value={row.value} spellCheck={false} aria-label={label + '值 ' + (i + 1)}
          autoComplete="off" placeholder="值" maxLength={1024}
          onChange={event => onChange(rows.map(item => item === row ? { ...row, value: event.target.value } : item))} />
      </label>
      <button type="button" aria-label={'移除' + label + ' ' + (i + 1)} onClick={() => onChange(rows.filter(item => item !== row))}>
        <X size={14} />
      </button>
    </div>)}
  </div>
}

function createDraft(server: McpServerConfig) {
  return {
    ...server, command: server.command ?? '', args: server.args?.join('\n') ?? '', url: server.url ?? '',
    env: pairs(server.env), headers: pairs(server.headers)
  }
}

function validate(draft: ReturnType<typeof createDraft>) {
  const { id, name, enabled, transport, requireApproval } = draft
  const http = transport === 'http'
  const rows = http ? draft.headers : draft.env
  const keys = new Set<string>()
  const entries: [string, string][] = []
  for (const row of rows) {
    const key = row.key.trim()
    if (!key && !row.value) continue
    if (http && (!/^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/.test(key) || /[\r\n]/.test(row.value))) {
      return { error: '请输入有效的请求头名称和值。' }
    }
    if (!http && !/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) return { error: '环境变量名需以字母或下划线开头，只能包含字母、数字和下划线。' }
    const unique = http ? key.toLowerCase() : key
    if (keys.has(unique)) return { error: http ? '请求头名称重复。' : '环境变量名称重复。' }
    keys.add(unique)
    entries.push([key, row.value])
  }
  const values = entries.length ? Object.fromEntries(entries) : undefined
  const args = draft.args.split(/\r?\n/).filter(line => line.trim())
  const parsed = mcpServerConfigSchema.safeParse({
    id, name, enabled, transport, requireApproval,
    ...(http ? { url: draft.url.trim(), headers: values }
      : { command: draft.command.trim(), args, env: values })
  })
  if (parsed.success) return { config: parsed.data }
  const field = parsed.error.issues[0]?.path[0]
  if (field === 'name') return { error: '请填写服务名称。' }
  if (field === 'command') return { error: '请填写启动命令。' }
  if (field === 'url') return { error: '请输入有效的 http:// 或 https:// 服务地址。' }
  if (field === 'args') return { error: '最多填写 32 个参数，每个参数不超过 256 个字符。' }
  return { error: '请检查服务配置，移除无效字符。' }
}

export function McpServerForm({ initial, agentApi, busy, onSave, onCancel }: {
  initial: McpServerConfig; agentApi?: McpApi; busy: boolean
  onSave: (server: McpServerConfig, status?: McpServerStatus | null) => void
  onCancel: () => void
}) {
  const reduced = useReducedMotion()
  const [draft, setDraft] = useState(() => createDraft(initial))
  const [error, setError] = useState('')
  const [status, setStatus] = useState<McpServerStatus | null>()
  const probe = useMcpTest(agentApi, setStatus)
  const http = draft.transport === 'http'
  function change(patch: Partial<typeof draft>) {
    probe.reset()
    setStatus(undefined)
    setError('')
    setDraft(current => ({ ...current, ...patch }))
  }
  function submit(test: boolean) {
    const { config, error } = validate(draft)
    if (!config) { setError(error); return }
    if (test) void probe.test(config)
    else onSave(config, status)
  }
  return <motion.form className="ai-mcp-form" aria-label="MCP 服务配置" data-testid="ai-mcp-form"
    initial={reduced ? false : { opacity: 0, y: 4, scale: .97 }} animate={{ opacity: 1, y: 0, scale: 1 }}
    transition={reduced ? { duration: 0 } : SPRING_SNAPPY}
    onSubmit={event => { event.preventDefault(); submit(false) }}>
    <fieldset disabled={busy}>
      <label className="ai-field">
        <span>服务名称</span>
        <input type="text" autoFocus value={draft.name} maxLength={64} placeholder="例如，项目资料库"
          data-testid="ai-mcp-name" onChange={event => change({ name: event.target.value })} />
      </label>
      <ChoiceCards label="传输方式" id="ai-mcp-transport" value={draft.transport} options={transports}
        onChange={transport => { if (transport !== draft.transport) change({ transport }) }} />
      {http ? <label className="ai-field">
        <span>服务地址 · URL</span>
        <input type="text" value={draft.url} maxLength={256} placeholder="https://example.com/mcp"
          spellCheck={false} data-testid="ai-mcp-url" onChange={event => change({ url: event.target.value })} />
      </label> : <>
        <label className="ai-field">
          <span>启动命令</span>
          <input type="text" value={draft.command} maxLength={256} placeholder="npx" spellCheck={false}
            data-testid="ai-mcp-command" onChange={event => change({ command: event.target.value })} />
        </label>
        <label className="ai-field">
          <span>启动参数 · 每行一个，保留参数中的空格</span>
          <textarea value={draft.args} rows={3} placeholder={'-y\n@modelcontextprotocol/server-filesystem\n/Users/me/Notes'}
            spellCheck={false} data-testid="ai-mcp-args" onChange={event => change({ args: event.target.value })} />
        </label>
        <p>测试或启用服务会在本机运行该命令，请仅使用可信来源。</p>
      </>}
      <PairFields http={http} rows={http ? draft.headers : draft.env}
        onChange={rows => change(http ? { headers: rows } : { env: rows })} />
      <div className="ai-row ai-mcp-approval">
        <div><strong>工具调用前需人工审批</strong>
          {!draft.requireApproval && <p>已关闭此服务的单独审批要求，请确认你信任它提供的工具。</p>}
        </div>
        <Switch label="工具调用前需人工审批" id="ai-mcp-approval" checked={draft.requireApproval}
          onChange={requireApproval => change({ requireApproval })} />
      </div>
      {error && <div role="alert" className="ai-settings-error">{error}</div>}
      {(probe.testing || status !== undefined) && <McpConnection testing={probe.testing} status={status} enabled={draft.enabled} />}
      <div className="ai-row ai-mcp-actions">
        <button type="button" data-testid="ai-mcp-test" className="ai-secondary" disabled={!agentApi || probe.testing}
          onClick={() => submit(true)}>测试连接</button>
        <button type="button" onClick={onCancel}>取消</button>
        <button type="submit" data-testid="ai-mcp-save" className="ai-primary">保存服务</button>
      </div>
    </fieldset>
  </motion.form>
}
