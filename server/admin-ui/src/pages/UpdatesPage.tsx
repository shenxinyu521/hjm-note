import { useEffect, useState } from 'react'
import { AnimatePresence } from 'motion/react'
import { ChartBar, ChevronDown, Copy, HardDrive, Package, RefreshCw, SlidersHorizontal, Trash2 } from 'lucide-react'
import type {
  AdminUpdateGovernancePatch, AdminUpdatesStatus, ClientVersionDistribution, UpdatePolicy
} from '../../../../src/shared/contracts/community'
import type { AdminClient } from '../api/adminClient'
import { ConfirmDialog } from '../components/Overlay'
import { SaveBar, useDraft } from '../components/settingsForm'
import { Badge, Button, FormError, IconButton, LoadNotice, PageTitle, SelectField, Switch, useNotice } from '../components/ui'
import { useAction, useResource } from '../components/useRequest'
import { formatBytes, formatDate } from '../utils/format'

function ReleaseOverview({ status }: { status: AdminUpdatesStatus }) {
  const { activeRelease: release, feedUrl, policy, repo } = status
  const [copyFailed, setCopyFailed] = useState(false)
  const notify = useNotice()
  const version = release?.tag ?? (policy.pinnedTag ? null : policy.latestVersion)

  async function copyFeed() {
    try {
      await navigator.clipboard.writeText(feedUrl)
      setCopyFailed(false)
      notify('已复制加速 Feed 地址')
    } catch {
      setCopyFailed(true)
    }
  }

  return <section className="card release-overview" aria-label="当前发布状态">
    <div className="release-strip">
      <div>
        <small>加速 Feed 地址</small>
        <div className="feed-address">
          <code>{feedUrl}</code>
          <IconButton id="updates-feed" label="复制加速 Feed 地址" onClick={() => void copyFeed()}><Copy size={14} /></IconButton>
        </div>
        {copyFailed && <small role="status">浏览器未允许复制，请手动选择上方地址。</small>}
      </div>
      <div>
        <small>当前对外版本</small>
        <strong>{version || (policy.pinnedTag ? '锁定版本不可用' : '暂无发布版本')}</strong>
      </div>
      <div>
        <small>推送状态</small>
        <Badge dot tone={policy.paused ? 'neutral' : policy.pinnedTag ? 'accent' : 'success'}>
          {policy.paused ? '已暂停' : policy.pinnedTag ? '已锁定旧版' : '正常推送'}
        </Badge>
      </div>
    </div>
    <div className="release-source">
      <span><Package size={14} />{repo}</span>
      <span>{policy.syncedAt === null ? '尚未同步' : `上次同步 ${formatDate(policy.syncedAt)}`}</span>
    </div>
    {release && <details className="release-details">
      <summary>
        <ChevronDown size={14} />发布详情
        <span className="truncate">{release.name || release.tag}</span>
        {release.publishedAt && <small>{formatDate(Date.parse(release.publishedAt))} 发布</small>}
      </summary>
      <p className="ops-copy">{policy.customNotes || release.notes || '暂无更新说明'}</p>
      {release.assets.length > 0 && <ul aria-label="发布文件">
        {release.assets.map(asset => <li key={asset.name}>
          <code>{asset.name}</code>
          <small>{formatBytes(asset.size)}</small>
          <Badge tone={asset.cached ? 'success' : 'neutral'}>{asset.cached ? '已缓存' : '未缓存'}</Badge>
        </li>)}
      </ul>}
    </details>}
  </section>
}

function policyFields(policy: UpdatePolicy) {
  return {
    paused: policy.paused, pinnedTag: policy.pinnedTag ?? '',
    minRequiredVersion: policy.minRequiredVersion ?? '', customNotes: policy.customNotes ?? ''
  }
}

export function policyPatch(policy: UpdatePolicy, draft: ReturnType<typeof policyFields>): AdminUpdateGovernancePatch {
  const patch: AdminUpdateGovernancePatch = {}
  const minimum = draft.minRequiredVersion.trim() || null
  const notes = draft.customNotes.trim() || null
  if (draft.paused !== policy.paused) patch.paused = draft.paused
  if ((draft.pinnedTag || null) !== policy.pinnedTag) patch.pinnedTag = draft.pinnedTag || null
  if (minimum !== (policy.minRequiredVersion?.trim() || null)) patch.minRequiredVersion = minimum
  if (notes !== (policy.customNotes?.trim() || null)) patch.customNotes = notes
  return patch
}

function VersionDistribution({ versions }: { versions: ClientVersionDistribution[] }) {
  const largest = versions.reduce((max, row) => Math.max(max, row.devices), 1)
  return <section className="version-chart">
    <h2><ChartBar size={18} />客户端版本分布</h2>
    {!versions.length ? <p className="muted">暂无客户端版本数据</p> : <>
      <div className="chart-key hint"><span>近 7 日活跃</span><span>设备总数</span></div>
      <ul>
        {versions.map(({ version, devices, active7d }) => <li key={version}>
          <code>{version}</code>
          <svg width="100%" height="8" role="img" aria-label={`${version}：${devices} 台设备，近 7 日活跃 ${active7d} 台`}>
            <rect width={`${devices / largest * 100}%`} height="8" rx="4" />
            <rect width={`${Math.min(active7d, devices) / largest * 100}%`} height="8" rx="4" />
          </svg>
          <span><b>{active7d.toLocaleString()}</b> / {devices.toLocaleString()} 台</span>
        </li>)}
      </ul>
    </>}
  </section>
}

function PolicyForm({ status, disabled, save, onDirty, submit }: {
  status: AdminUpdatesStatus; disabled: boolean; save: ReturnType<typeof useAction>
  onDirty?: (dirty: boolean) => void; submit: (patch: AdminUpdateGovernancePatch) => Promise<void>
}) {
  const { policy, availableReleases } = status
  const { draft, dirty, edit, reset } = useDraft(policyFields(policy), save.setError)
  useEffect(() => { onDirty?.(dirty) }, [dirty, onDirty])
  useEffect(() => () => onDirty?.(false), [onDirty])

  const choices = [{ value: '', label: '自动跟随最新正式版' }, ...availableReleases.map(({ tag, name }) => ({
    value: tag, label: name && name !== tag ? `${tag} · ${name}` : tag
  }))]
  if (draft.pinnedTag && !choices.some(choice => choice.value === draft.pinnedTag)) {
    const match = choices.find(choice => choice.value.replace(/^v/, '') === draft.pinnedTag.replace(/^v/, ''))
    if (match) match.value = draft.pinnedTag
    else choices.push({ value: draft.pinnedTag, label: `${draft.pinnedTag}（不在当前发布列表中）` })
  }

  return <form className="card settings-wide" id="updates-policy" tabIndex={-1} noValidate onSubmit={event => {
    event.preventDefault()
    if (disabled || !dirty) return
    void save.run(async () => {
      const changes = policyPatch(policy, draft)
      if (Object.keys(changes).length) await submit(changes)
      reset()
    })
  }}>
    <div className="ai-card-header">
      <div>
        <h2><SlidersHorizontal size={18} />发布治理策略</h2>
        <p>保存后，客户端下次检查更新时将使用新策略。</p>
      </div>
      <label className="master-switch">
        <Switch label="暂停对外推送更新" checked={draft.paused} disabled={disabled}
          onChange={paused => edit('paused', paused)} />
        <span>暂停对外推送更新</span>
      </label>
    </div>
    <fieldset className="stack" disabled={disabled}>
      <div className="form-grid">
        <SelectField label="版本选择" options={choices} value={draft.pinnedTag} onChange={tag => edit('pinnedTag', tag)} />
        <label className="field">
          最低强制/建议版本
          <input value={draft.minRequiredVersion} placeholder="例如 1.5.0，留空不限制" spellCheck={false}
            maxLength={64} onChange={event => edit('minRequiredVersion', event.target.value)} />
        </label>
      </div>
      <label className="field">
        自定义中文更新公告
        <textarea className="ops-text" value={draft.customNotes} maxLength={16000}
          placeholder="留空使用 GitHub 上的发布说明" onChange={event => edit('customNotes', event.target.value)} />
      </label>
      <SaveBar dirty={dirty} error={save.error} pending={save.pending} reset={reset} label="保存发布策略" />
    </fieldset>
  </form>
}

export function UpdatesPage({ client, onDirty }: { client: AdminClient; onDirty?: (dirty: boolean) => void }) {
  const state = useResource(() => client.getUpdatesStatus(), [client])
  const [confirm, setConfirm] = useState(false)
  const save = useAction()
  const sync = useAction()
  const clear = useAction()
  const notify = useNotice()
  const busy = state.loading || sync.pending || save.pending || clear.pending
  const status = state.data

  function syncNow() {
    void sync.run(async () => {
      state.setData(await client.syncUpdates())
      state.setError('')
      notify('已同步 GitHub 正式版')
    })
  }

  async function savePolicy(patch: AdminUpdateGovernancePatch) {
    state.setData(await client.updateUpdatesPolicy(patch))
    state.setError('')
    notify('发布策略已生效')
  }

  function clearCache() {
    void clear.run(async () => {
      const result = await client.clearUpdatesCache()
      setConfirm(false)
      notify(`已清理 ${result.removedFiles} 个文件，释放 ${formatBytes(result.reclaimedBytes)}`)
      state.reload()
    })
  }

  return <>
    <PageTitle title="版本与更新">
      <Button id="updates-sync" className="secondary" disabled={busy} onClick={syncNow}>
        <RefreshCw size={14} />{sync.pending ? '正在同步…' : '立即同步 GitHub'}
      </Button>
    </PageTitle>
    <LoadNotice state={state} />
    <FormError message={sync.error} />
    {status && <>
      <ReleaseOverview status={status} />
      <PolicyForm status={status} disabled={busy} save={save} submit={savePolicy} onDirty={onDirty} />
      <div className="card settings-wide updates-usage">
        <VersionDistribution versions={status.clientVersions} />
        <section className="update-cache" id="updates-cache" tabIndex={-1}>
          <h2><HardDrive size={18} />本地缓存</h2>
          <div>
            <strong>{formatBytes(status.cacheBytes)}</strong>
            <span className="muted">共 {status.cacheFilesCount.toLocaleString()} 个缓存文件</span>
          </div>
          <Button className="secondary" disabled={busy || !status.cacheFilesCount}
            onClick={() => { clear.setError(''); setConfirm(true) }}>
            <Trash2 size={14} />清理更新缓存
          </Button>
        </section>
      </div>
      <AnimatePresence>
        {confirm && <ConfirmDialog title="清理更新缓存？" action="确认清理" danger error={clear.error}
          pending={clear.pending} close={() => setConfirm(false)} onAccept={clearCache}>
          将删除服务器上的 {status.cacheFilesCount.toLocaleString()} 个缓存文件（{formatBytes(status.cacheBytes)}）。
          下次下载时需重新从 GitHub 获取文件，可能会慢一些。
        </ConfirmDialog>}
      </AnimatePresence>
    </>}
  </>
}
