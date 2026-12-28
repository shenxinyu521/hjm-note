import { useEffect, useRef, useState } from 'react'
import type { AgentApi } from '../../../../shared/contracts/agent'
import type { McpServerConfig, McpServerStatus } from '../../../../shared/contracts/ai'

export type McpApi = Pick<AgentApi, 'listMcpStatus' | 'testMcpServer'>

export function useMcpTest(api: McpApi | undefined, onResult: (status: McpServerStatus | null) => void) {
  const revision = useRef(0)
  const [testing, setTesting] = useState(false)
  useEffect(() => () => { revision.current++ }, [])

  function reset() {
    revision.current++
    setTesting(false)
  }

  async function test(config: McpServerConfig) {
    if (!api || testing) return
    const seq = ++revision.current
    setTesting(true)
    try {
      const status = await api.testMcpServer(config)
      if (revision.current === seq) onResult(status)
    } catch {
      // A transport exception may contain the command line, URL or credentials.
      if (revision.current === seq) onResult(null)
    } finally {
      if (revision.current === seq) setTesting(false)
    }
  }
  return { testing, test, reset }
}

export function McpConnection({ testing, status, enabled }: {
  testing: boolean; status?: McpServerStatus | null; enabled: boolean
}) {
  return <div className="ai-mcp-status" role="status" data-connected={testing || status === undefined ? undefined : !!status?.connected}>
    {!enabled && '已停用'}
    {!enabled && (testing || status !== undefined) && ' · '}
    {testing ? '正在测试连接…' : status === undefined ? (enabled ? '尚未测试' : '')
      : !status?.connected ? '连接失败，请检查配置后重试' : <>
        <span title={'上次测试 ' + new Date(status.checkedAt).toLocaleString('zh-CN')}>
          {enabled ? '已连接' : '上次测试通过'} · {status.toolCount} 个工具
        </span>
        {status.tools.length > 0 && <ul aria-label="发现的工具">
          {status.tools.map(tool => <li key={tool.name} title={tool.description}>{tool.name}</li>)}
        </ul>}
      </>}
  </div>
}
