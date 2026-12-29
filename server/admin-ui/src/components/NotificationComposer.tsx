import { useEffect } from 'react'
import { Megaphone, Send } from 'lucide-react'
import type {
  AdminCreateNotificationInput, AdminNotificationRow, NotificationActionType, NotificationKind
} from '../../../../src/shared/contracts/community'
import type { AdminClient } from '../api/adminClient'
import { broadcastKindLabels } from '../utils/community'
import { Overlay } from './Overlay'
import { useDraft } from './settingsForm'
import { Button, FormError, SelectField, useNotice } from './ui'
import { useAction } from './useRequest'

const types = (['announcement', 'release', 'system'] as const).map(value => ({ value, label: broadcastKindLabels[value] }))
const actions = [
  { value: 'none', label: '无动作' }, { value: 'open_update', label: '打开更新检查' },
  { value: 'open_ai_settings', label: '打开 AI 设置' }, { value: 'open_url', label: '打开外部链接' }
] as const
const durations = [
  { value: '', label: '永久' }, { value: '7', label: '7 天' }, { value: '30', label: '30 天' }, { value: '90', label: '90 天' }
] as const

interface Fields {
  title: string
  body: string
  kind: NotificationKind
  actionType: NotificationActionType
  url: string
  days: string
}

type ComposerProps = { client: AdminClient } & (
  | { scope: 'broadcast'; published: (row: AdminNotificationRow) => void; onDirty?: (dirty: boolean) => void }
  | { scope: 'user'; target: { id: string; email: string }; close: () => void }
)

export function NotificationComposer(props: ComposerProps) {
  const action = useAction()
  const notify = useNotice()
  const { draft, edit, dirty, reset } = useDraft<Fields>({
    title: '', body: '', kind: 'announcement', actionType: 'none', url: '', days: ''
  }, action.setError)
  const direct = props.scope === 'user'
  const onDirty = direct ? undefined : props.onDirty
  const label = direct ? '发送站内信' : '发布全站公告'

  useEffect(() => { onDirty?.(dirty) }, [dirty, onDirty])
  useEffect(() => () => onDirty?.(false), [onDirty])

  function submit() {
    const message = { title: draft.title.trim(), body: draft.body.trim() }
    const input: AdminCreateNotificationInput = props.scope === 'user'
      ? { ...message, scope: 'user', targetUserId: props.target.id, kind: 'system', actionType: 'none' }
      : {
        ...message, scope: 'broadcast', kind: draft.kind, actionType: draft.actionType,
        actionPayload: draft.actionType === 'open_url' ? draft.url.trim() : null,
        expiresInDays: draft.days ? Number(draft.days) : null
      }
    void action.run(async () => {
      const row = await props.client.createNotification(input)
      if (props.scope === 'user') {
        notify(`站内信已发送至 ${props.target.email}`)
        props.close()
      } else {
        reset()
        props.published(row)
        notify('全站公告已发布')
      }
    })
  }

  const form = <form className="notification-form" noValidate onSubmit={event => { event.preventDefault(); submit() }}>
    <fieldset className="stack" disabled={action.pending}>
      <div className={direct ? 'field' : 'announcement-title'}>
        <label className="field">
          标题
          <input id={direct ? undefined : 'announcement-title'} placeholder={direct ? '站内信标题' : '公告标题'}
            required minLength={2} maxLength={120} value={draft.title} onChange={event => edit('title', event.target.value)} />
        </label>
        {!direct && <SelectField label="通知类型" options={types} value={draft.kind} onChange={kind => edit('kind', kind)} />}
      </div>
      <label className="field">
        <span className="field-head">内容正文<small>{draft.body.length.toLocaleString()} / 4,000</small></span>
        <textarea aria-label="内容正文" className="ops-text" placeholder={direct ? '输入发给该用户的消息' : '输入公告正文'}
          required minLength={2} maxLength={4000} value={draft.body} onChange={event => edit('body', event.target.value)} />
      </label>
      {!direct && <>
        <div className="form-grid">
          <SelectField label="点击动作" value={draft.actionType} options={actions} onChange={type => edit('actionType', type)} />
          <SelectField label="有效期" value={draft.days} options={durations} onChange={days => edit('days', days)} />
        </div>
        {draft.actionType === 'open_url' && <label className="field">
          外部链接
          <input type="url" value={draft.url} required maxLength={500} placeholder="https://"
            spellCheck={false} onChange={event => edit('url', event.target.value)} />
        </label>}
      </>}
      <FormError message={action.error} />
      <div className="dialog-actions">
        {direct ? <Button className="secondary" onClick={props.close}>取消</Button>
          : dirty && <Button className="secondary" onClick={reset}>还原</Button>}
        <Button type="submit" className="primary" disabled={action.pending || !draft.title.trim() || !draft.body.trim()}>
          <Send size={14} />{action.pending ? '发送中…' : label}
        </Button>
      </div>
    </fieldset>
  </form>

  if (direct) return <Overlay title={label} description={`收件人 · ${props.target.email}`}
    close={props.close} pending={action.pending}>{form}</Overlay>
  return <section className="card settings-wide">
    <div className="ai-card-header">
      <div>
        <h2><Megaphone size={18} />发布全站公告</h2>
        <p>所有用户都将在消息中心收到这条公告。</p>
      </div>
    </div>
    {form}
  </section>
}
