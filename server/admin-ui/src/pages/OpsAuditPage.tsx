import { useState } from 'react'
import { AnimatePresence } from 'motion/react'
import { CircleCheck, DatabaseBackup, History, Trash2 } from 'lucide-react'
import type { AdminAuditEntry, AdminBackupResult, AdminGcResult } from '../../../../src/shared/contracts/sync'
import type { AdminClient } from '../api/adminClient'
import { ConfirmDialog } from '../components/Overlay'
import { Badge, Button, FormError, LoadNotice, PageTitle, RefreshButton } from '../components/ui'
import { useAction, useResource } from '../components/useRequest'
import { formatBytes, formatDate } from '../utils/format'

const actions: Record<string, string> = {
  'user.update': '更新用户', 'user.reset_password': '重置密码', 'device.revoke': '踢出设备',
  'config.update': '修改策略', 'invite.create': '生成邀请码', 'invite.revoke': '作废邀请码',
  'ops.backup': '在线热备份', 'ops.gc': '清理附件'
}
const targets: Record<string, string> = {
  user: '用户', device: '设备', config: '运行策略', invite: '邀请码', database: '数据库', storage: '存储'
}

function Timeline({ entries }: { entries: AdminAuditEntry[] }) {
  if (!entries.length) return <p className="empty">暂无管理员操作记录</p>
  return <ol className="timeline">
    {entries.map(entry => <li key={entry.id}>
      <div className="timeline-head">
        <b>{entry.actorEmail}</b>
        <Badge tone="accent">{actions[entry.action] ?? entry.action}</Badge>
        <time>{formatDate(entry.createdAt)}</time>
      </div>
      <div className="timeline-target">
        {targets[entry.targetType] ?? entry.targetType}
        {entry.targetId && <code>{entry.targetId}</code>}
      </div>
      {entry.detail && <p>{entry.detail}</p>}
    </li>)}
  </ol>
}

export function OpsAuditPage({ client }: { client: AdminClient }) {
  const audit = useResource(() => client.getAudit(100), [client])
  const [backup, setBackup] = useState<AdminBackupResult | null>(null)
  const [gc, setGc] = useState<AdminGcResult | null>(null)
  const [confirmGc, setConfirmGc] = useState(false)
  const save = useAction()
  const clean = useAction()
  const busy = save.pending || clean.pending

  function runBackup() {
    void save.run(async () => {
      setBackup(await client.backup())
      audit.reload()
    })
  }

  function runGc() {
    void clean.run(async () => {
      setGc(await client.gc())
      setConfirmGc(false)
      audit.reload()
    })
  }

  return <>
    <PageTitle title="运维与审计" />
    <div className="two-columns">
      <section className="card operation">
        <h2><DatabaseBackup size={19} />数据库热备份</h2>
        <p>在线备份 cloud.db，文件将存入服务器的 backups 目录。</p>
        <FormError message={save.error} />
        {backup && <div className="result" role="status">
          <CircleCheck size={16} />
          <div>已生成 <code>{backup.filename}</code><small>{formatBytes(backup.sizeBytes)} · {formatDate(backup.createdAt)}</small></div>
        </div>}
        <Button id="backup" className="primary" disabled={busy} onClick={runBackup}>
          {save.pending ? '正在备份…' : '立即在线热备份'}
        </Button>
      </section>
      <section className="card operation">
        <h2><Trash2 size={18} />清理孤儿附件</h2>
        <p>移除没有引用或仅被已删除记录引用的附件，释放服务器磁盘空间。</p>
        {gc && <div className="result" role="status">
          <CircleCheck size={16} />
          <div>已回收 <b>{formatBytes(gc.reclaimedBytes)}</b><small>移除了 {gc.removedBlobs} 个附件</small></div>
        </div>}
        <Button id="gc" className="secondary" disabled={busy} onClick={() => { clean.setError(''); setConfirmGc(true) }}>
          {clean.pending ? '正在清理…' : '清理孤儿附件'}
        </Button>
      </section>
    </div>
    <section className="card audit" id="audit" tabIndex={-1}>
      <div className="card-heading">
        <h2><History size={18} />审计时间线</h2>
        <div className="flex gap-3 items-center"><span className="hint">最近 100 条</span><RefreshButton {...audit} /></div>
      </div>
      <LoadNotice state={audit} />
      {audit.data && <Timeline entries={audit.data} />}
    </section>
    <AnimatePresence>
      {confirmGc && <ConfirmDialog title="清理孤儿附件？" close={() => setConfirmGc(false)}
        pending={clean.pending} error={clean.error} action="确认清理" danger onAccept={runGc}>
        清理会永久删除孤儿附件。若之后恢复已删除的记录，相关附件可能无法找回。
      </ConfirmDialog>}
    </AnimatePresence>
  </>
}
