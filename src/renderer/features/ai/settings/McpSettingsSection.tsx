import { useEffect, useRef, useState } from 'react'
import { motion, useReducedMotion } from 'motion/react'
import { Pencil, Plus, Trash2 } from 'lucide-react'
import type { McpServerConfig, McpServerStatus } from '../../../../shared/contracts/ai'
import { uuidv7 } from '../../../../shared/ids'
import { SPRING_SNAPPY } from '../../../motion'
import { Switch } from './SettingsControls'
import { McpConnection, useMcpTest, type McpApi } from './McpConnection'
import { McpServerForm } from './McpServerForm'

interface McpSettingsProps {
  agentApi?: McpApi
  servers: McpServerConfig[]
  onChange: (next: McpServerConfig[]) => Promise<boolean>
}

function ServerRow({ server, agentApi, status, disabled, onEdit, onToggle, onDelete, onStatus }: {
  server: McpServerConfig; agentApi?: McpApi; status?: McpServerStatus | null; disabled: boolean
  onStatus: (status: McpServerStatus | null) => void
  onEdit: () => void; onToggle: (enabled: boolean) => void; onDelete: () => void
}) {
  const reduced = useReducedMotion()
  const probe = useMcpTest(agentApi, onStatus)
  const [confirming, setConfirming] = useState(false)
  const { name, id, transport, enabled, requireApproval } = server
  return <div className="ai-mcp-row" data-testid={'ai-mcp-server-' + id}>
    <div className="ai-row">
      <Switch id={'ai-mcp-enabled-' + id} label={'启用 ' + name} checked={enabled}
        disabled={disabled || confirming} onChange={next => { probe.reset(); onToggle(next) }} />
      <div className="ai-mcp-info">
        <div className="ai-row"><strong>{name}</strong>
          <span className="ai-badge">{transport === 'http' ? 'HTTP' : 'stdio'}</span>
          <small>{requireApproval ? '调用前审批' : '未要求审批'}</small>
        </div>
        <McpConnection enabled={enabled} testing={probe.testing} status={status} />
      </div>
      <div className="ai-row ai-mcp-tools">
        <button type="button" disabled={!agentApi || disabled || probe.testing || confirming}
          onClick={() => void probe.test(server)}>测试连接</button>
        <button type="button" aria-label={'编辑 ' + name} title="编辑" disabled={disabled || confirming} onClick={onEdit}>
          <Pencil size={14} />
        </button>
        <button type="button" aria-label={'删除 ' + name} title="删除" disabled={disabled || confirming}
          onClick={() => setConfirming(true)}><Trash2 size={14} /></button>
      </div>
    </div>
    {confirming && !disabled && <motion.div role="group" aria-label="删除服务" className="ai-row ai-mcp-confirm"
      initial={reduced ? false : { opacity: 0, y: 4 }} animate={{ opacity: 1, y: 0 }}
      transition={reduced ? { duration: 0 } : SPRING_SNAPPY}>
      <span>删除「{name}」及其配置？</span>
      <button type="button" autoFocus onClick={() => setConfirming(false)}>取消</button>
      <button type="button" className="ai-secondary" onClick={onDelete}>确认删除</button>
    </motion.div>}
  </div>
}

export function McpSettingsSection({ servers, agentApi, onChange }: McpSettingsProps) {
  const [editing, setEditing] = useState<McpServerConfig>()
  const [statuses, setStatuses] = useState(new Map<string, McpServerStatus | null | undefined>())
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)
  const add = useRef<HTMLButtonElement>(null)
  const configured = servers.length > 0
  const full = servers.length >= 20

  useEffect(() => {
    if (!agentApi || !configured) return
    let stale = false
    void agentApi.listMcpStatus().then(list => {
      if (stale) return
      // An edited or removed service invalidates its earlier snapshot, even if the list arrives late.
      setStatuses(current => new Map([...list.map(item => [item.id, item] as const), ...current]))
    }, () => { /* Individual tests remain available. */ })
    return () => { stale = true }
  }, [agentApi, configured])

  function updateStatus(id: string, status?: McpServerStatus | null) {
    setStatuses(current => new Map(current).set(id, status))
  }

  function finish() {
    setEditing(undefined)
    setFailed(false)
    requestAnimationFrame(() => add.current?.focus({ preventScroll: true }))
  }

  async function persist(next: McpServerConfig[], id: string, status?: McpServerStatus | null) {
    setBusy(true)
    setFailed(false)
    const ok = await onChange(next)
    setBusy(false)
    if (!ok) { setFailed(true); return }
    updateStatus(id, status)
    if (editing || next.length < servers.length) finish()
  }

  function save(server: McpServerConfig, status?: McpServerStatus | null) {
    const next = servers.some(item => item.id === server.id)
      ? servers.map(item => item.id === server.id ? server : item) : [...servers, server]
    void persist(next, server.id, status)
  }

  return <section className="ai-group" aria-label="外部 MCP 服务" data-testid="ai-mcp-settings">
    <div className="ai-row ai-mcp-heading">
      <h3>外部 MCP 服务</h3>
      <button type="button" ref={add} className="ai-secondary" data-testid="ai-mcp-add" disabled={!!editing || busy || full}
        onClick={() => setEditing({ id: uuidv7(), name: '', transport: 'stdio', enabled: true, requireApproval: true })}>
        <Plus size={14} />新增服务
      </button>
    </div>
    {!configured && !editing && <p>连接本地命令或 HTTP 服务，让 Agent 使用外部工具。</p>}
    {!agentApi && <p role="status">当前无法测试连接。配置保存后，将在 Agent 接入时生效。</p>}
    {full && <p>已达到 20 个服务的上限。</p>}
    {editing && <McpServerForm initial={editing} agentApi={agentApi} busy={busy} onCancel={finish} onSave={save} />}
    {failed && <div role="alert" className="ai-settings-error">服务配置未保存，请重试。</div>}
    {servers.map(server => server.id !== editing?.id && <ServerRow key={server.id} server={server} agentApi={agentApi}
      status={statuses.get(server.id)} onStatus={status => updateStatus(server.id, status)}
      disabled={!!editing || busy} onEdit={() => setEditing(server)}
      onToggle={enabled => save({ ...server, enabled })}
      onDelete={() => void persist(servers.filter(item => item.id !== server.id), server.id)} />)}
  </section>
}
