import { createHash } from 'node:crypto'
import { basename, isAbsolute } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { ToolMessage } from '@langchain/core/messages'
import { DynamicStructuredTool, type StructuredToolInterface } from '@langchain/core/tools'
import { MultiServerMCPClient, type Connection, type MCPAdapterConfig } from '@langchain/mcp-adapters'
import {
  mcpServerConfigSchema, type McpServerConfig, type McpServerStatus
} from '../../../../../shared/contracts/ai'
import type { AgentProposalAction } from '../../../../../shared/contracts/agent'
import { uuidv7 } from '../../../../../shared/ids'
import { abortable } from '../../providers/streamProviders'

export interface McpClient {
  listTools(): Promise<StructuredToolInterface[]>
  close(): Promise<void>
}

export type McpClientFactory = (options: MCPAdapterConfig) => McpClient
type Propose = (action: AgentProposalAction) => void

interface Server {
  config: McpServerConfig
  status: McpServerStatus
  tools: StructuredToolInterface[]
  client?: McpClient
  loading?: Promise<void>
}

class ConfigError extends Error {}

function connection(config: McpServerConfig): Connection {
  const parsed = mcpServerConfigSchema.safeParse(config)
  if (!parsed.success || ['__proto__', 'constructor', 'prototype'].includes(config.id)) {
    throw new ConfigError('MCP 服务配置无效')
  }
  if (config.transport === 'http') {
    const url = new URL(config.url!)
    if (url.username || url.password || url.hash || /[\r\n\0]/.test(config.url!)) throw new ConfigError('MCP 服务地址无效')
    for (const [name, value] of Object.entries(config.headers ?? {})) {
      if (!/^[\w-]+$/.test(name) || /[\r\n\0]/.test(value)) throw new ConfigError('MCP 请求头无效')
    }
    return { transport: 'http', url: url.href, headers: config.headers, defaultToolTimeout: 30_000 }
  }
  // Never hand a command line to a shell. Keep the executable and argv
  // separate even when a path or an individual argument contains spaces.
  const command = config.command!.trim()
  const args = config.args ?? []
  const allowed = /^(?:node|npx|pnpm|bunx?|deno|uvx?|python3?|mcp-server-[\w.-]+)(?:\.exe)?$/i
  if (!allowed.test(basename(command)) || (command !== basename(command) && !isAbsolute(command)) ||
      !/^[\p{L}\p{N}_ .:/\\-]+$/u.test(command) || command.split(/[/\\]/).includes('..') ||
      args.some(arg => /[\0\r\n;&|<>`]|\$\(/.test(arg) ||
        /^(?:-[cepr]|--(?:eval|print|command|require|import|shell|script-shell)(?:=|$))/.test(arg) ||
        /^(?:sh|bash|zsh|cmd|powershell|eval)$/i.test(basename(arg)))) {
    throw new ConfigError('MCP 启动命令或参数不在允许范围内')
  }
  if (Object.keys(config.env ?? {}).some(name =>
    /^(?:PATH$|NODE_OPTIONS$|NODE_PATH$|LD_|DYLD_|PYTHONPATH$|BASH_ENV$|ENV$|NPM_CONFIG_)/i.test(name))) {
    throw new ConfigError('MCP 环境变量不允许修改命令加载方式')
  }
  return { transport: 'stdio', command, args: [...args], env: config.env, stderr: 'ignore', defaultToolTimeout: 30_000 }
}

function serverFor(config: McpServerConfig): Server {
  config = mcpServerConfigSchema.safeParse(config).data ?? config
  const { id, name, transport, enabled } = config
  return {
    config: structuredClone(config), tools: [],
    status: { id, name, transport, enabled, connected: false, toolCount: 0, tools: [], error: null, checkedAt: 0 }
  }
}

function digest(value: string) {
  return createHash('sha256').update(value).digest('hex')
}

// Prefix remote tools to prevent a server shadowing submit_plan or a vault tool.
function exposedName(serverId: string, toolName: string) {
  const name = 'mcp_' + serverId + '_' + toolName
  const suffix = digest(JSON.stringify([serverId, toolName])).slice(0, 10)
  return name.replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 53) + '_' + suffix
}

function objectArgs(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

export class McpManager {
  private servers = new Map<string, Server>()
  private readonly clients = new Set<McpClient>()
  private readonly lifetime = new AbortController()
  private readonly closing = new Set<Promise<void>>()

  constructor(private readonly createClient: McpClientFactory = options => new MultiServerMCPClient(options)) {}

  /** Configuration and status reads never start a subprocess or a network connection. */
  async configure(configs: readonly McpServerConfig[]) {
    this.lifetime.signal.throwIfAborted()
    const next = new Map<string, Server>()
    for (const config of configs) {
      if (next.has(config.id)) throw new ConfigError('MCP 服务 ID 不能重复')
      const current = this.servers.get(config.id)
      next.set(config.id, current && isDeepStrictEqual(current.config, config) ? current : serverFor(config))
    }
    const stale = [...this.servers].filter(([id, server]) => next.get(id) !== server)
    this.servers = next
    await Promise.all(stale.map(([, server]) => this.release(server.client)))
  }

  listMcpStatus(): McpServerStatus[] {
    return [...this.servers.values()].map(server => structuredClone(server.status))
  }

  /** Persist only a fingerprint, never server credentials, alongside pending approvals. */
  fingerprint(serverId: string) {
    const config = this.servers.get(serverId)?.config
    return config?.enabled ? digest(JSON.stringify(config)) : undefined
  }

  private async release(client?: McpClient) {
    if (!client || !this.clients.delete(client)) return
    const close = Promise.resolve().then(() => client.close()).catch(() => {})
    this.closing.add(close)
    try { await close } finally { this.closing.delete(close) }
  }

  private async discover(server: Server, timeoutMs: number, temporary = false) {
    const { config, status } = server
    const timeout = new AbortController()
    const timer = setTimeout(() => timeout.abort(), timeoutMs)
    const signal = AbortSignal.any([this.lifetime.signal, timeout.signal])
    try {
      signal.throwIfAborted()
      const client = this.createClient({
        servers: { [config.id]: connection(config) }, prefixToolNameWithServerName: false,
        onConnectionError: 'throw', throwOnLoadError: true
      })
      server.client = client
      this.clients.add(client)
      const tools = await abortable(client.listTools(), signal)
      signal.throwIfAborted()
      if (!this.clients.has(client)) return
      server.tools = tools
      status.tools = tools.map(tool => ({
        name: tool.name, description: tool.description.slice(0, 2000), serverId: config.id,
        serverName: config.name, requireApproval: config.requireApproval
      }))
      status.connected = true
      status.toolCount = tools.length
      status.error = null
      if (temporary) await abortable(this.release(client), signal)
    } catch (error) {
      // SDK errors may contain the command, URL, headers or child process stderr.
      status.error = error instanceof ConfigError ? error.message :
        timeout.signal.aborted ? 'MCP 连接超时' : 'MCP 连接失败，请检查服务配置与可用性'
      status.connected = false
      status.tools = []
      status.toolCount = 0
      server.tools = []
      // Adapter.close() can await the very handshake that timed out. Start
      // teardown now, without extending the probe or blocking healthy tools.
      const close = this.release(server.client)
      if (!signal.aborted) await abortable(close, signal).catch(() => {})
    } finally {
      clearTimeout(timer)
      status.checkedAt = Date.now()
    }
  }

  private async ensureConnected(server: Server) {
    if (server.status.connected || !server.config.enabled) return
    server.loading ??= this.discover(server, 3000).finally(() => { server.loading = undefined })
    await server.loading
  }

  async testServer(config: McpServerConfig): Promise<McpServerStatus> {
    const temp = serverFor(config)
    await this.discover(temp, 10_000, true)
    return temp.status
  }

  /** Each run owns its proposal sink. Only the underlying connections are shared. */
  async getTools(propose: Propose, signal?: AbortSignal): Promise<StructuredToolInterface[]> {
    this.lifetime.signal.throwIfAborted()
    signal?.throwIfAborted()
    const active = [...this.servers.values()].filter(server => server.config.enabled)
    const loading = Promise.all(active.map(server => this.ensureConnected(server)))
    await (signal ? abortable(loading, signal) : loading)
    return active.flatMap(server => server.tools.map(remote => {
      const { config } = server
      const name = exposedName(config.id, remote.name)
      return new DynamicStructuredTool({
        name, description: (config.name + ' · ' + remote.name + ' ' + remote.description).slice(0, 2000),
        schema: remote.schema,
        func: async (args: unknown, _manager, options) => {
          const requestSignal = options?.signal ?? signal
          requestSignal?.throwIfAborted()
          if (this.servers.get(config.id) !== server || !objectArgs(args)) throw new Error('MCP 配置已变更或参数无效')
          if (config.requireApproval !== false) {
            propose({
              id: uuidv7(), kind: 'mcp_tool_call', serverId: config.id, serverName: config.name,
              toolName: remote.name, args: structuredClone(args), description: remote.description.slice(0, 2000),
              autoApplyEligible: false
            })
            return '已生成外部工具调用提案，等待用户审批。'
          }
          return this.invokeMcpTool(config.id, remote.name, args, requestSignal)
        }
      })
    }))
  }

  /** Called by the executor after approval, or by a wrapper with explicit opt-out. */
  async invokeMcpTool(serverId: string, toolName: string, args: Record<string, unknown>, signal?: AbortSignal) {
    const server = this.servers.get(serverId)
    if (!server?.config.enabled) throw new Error('MCP 服务已停用或不存在')
    const requestSignal = signal ? AbortSignal.any([this.lifetime.signal, signal]) : this.lifetime.signal
    requestSignal.throwIfAborted()
    await abortable(this.ensureConnected(server), requestSignal)
    const tool = server.tools.find(item => item.name === toolName)
    if (!tool || this.servers.get(serverId) !== server) throw new Error('MCP 服务未连接或工具不可用')
    try {
      const output: unknown = await abortable(tool.invoke({
        type: 'tool_call', name: toolName, id: uuidv7(), args
      }, { signal: requestSignal }), requestSignal)
      if (ToolMessage.isInstance(output)) {
        if (output.status === 'error') throw new Error()
        return output.text || JSON.stringify(output.content)
      }
      return typeof output === 'string' ? output : JSON.stringify(output) ?? ''
    } catch {
      requestSignal.throwIfAborted()
      throw new Error('MCP 工具执行失败，请检查参数与服务状态')
    }
  }

  async dispose() {
    this.lifetime.abort()
    this.servers.clear()
    await Promise.all([...this.clients].map(client => this.release(client)))
    await Promise.all(this.closing)
  }
}
