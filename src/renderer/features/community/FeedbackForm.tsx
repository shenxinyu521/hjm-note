import { useEffect, useId, useRef, useState, type FormEvent } from 'react'
import { Bug, Check, Ellipsis, Lightbulb, MousePointer2, Send } from 'lucide-react'
import {
  createFeedbackInputSchema, feedbackCategories, feedbackDiagnosticsSchema,
  type CommunityApi, type FeedbackCategory, type FeedbackDiagnostics, type FeedbackTicket
} from '../../../shared/contracts/community'
import { FeedbackImages, type useFeedbackImages } from './FeedbackImages'
import { Button, categoryLabels, Choice } from './ui'

const categoryIcons = { bug: Bug, feature: Lightbulb, ux: MousePointer2, other: Ellipsis }

function preview(info: FeedbackDiagnostics) {
  const version = 'HJM·NOTE v' + info.appVersion.replace(/^v/, '')
  const system = [info.platform, info.osRelease, info.arch].filter(Boolean).join(' ')
  return '将附带：' + version + ' · ' + system + '（不含任何笔记内容）'
}

interface FormProps {
  api: CommunityApi
  active: boolean
  images: ReturnType<typeof useFeedbackImages>
  submitting: boolean
  setSubmitting: (busy: boolean) => void
  onCreated: (ticket: FeedbackTicket) => void
}

export function FeedbackForm({ api, active, images, submitting, setSubmitting, onCreated }: FormProps) {
  const id = useId()
  const [category, setCategory] = useState<FeedbackCategory>('bug')
  const [title, setTitle] = useState('')
  const [description, setDescription] = useState('')
  const [includeDiagnostics, setIncludeDiagnostics] = useState(true)
  const [diagnostics, setDiagnostics] = useState<FeedbackDiagnostics | null>()
  const [error, setError] = useState('')
  const [invalid, setInvalid] = useState<string>()
  const sending = useRef(false)
  const waiting = includeDiagnostics && diagnostics === undefined

  useEffect(() => {
    if (!active || diagnostics !== undefined) return
    let current = true
    void api.getDiagnostics().then(value => {
      if (current) setDiagnostics(feedbackDiagnosticsSchema.parse(value))
    }).catch(() => {
      if (!current) return
      setDiagnostics(null)
      setIncludeDiagnostics(false)
    })
    return () => { current = false }
  }, [active, api, diagnostics])

  function resetError() {
    setInvalid(undefined)
    setError('')
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (sending.current || images.busy || waiting) return
    const input = createFeedbackInputSchema.safeParse({
      title, description, category, includeDiagnostics,
      ...(includeDiagnostics && diagnostics ? { diagnostics } : {}),
      attachments: images.attachments
    })
    if (!input.success) {
      const issue = input.error.issues[0]!
      const field = String(issue.path[0])
      setInvalid(field)
      setError(issue.message)
      const target = event.currentTarget.elements.namedItem(field)
      if (target instanceof HTMLElement) target.focus()
      return
    }
    sending.current = true
    setSubmitting(true)
    resetError()
    try {
      const ticket = await api.submitFeedback(input.data)
      onCreated(ticket)
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '提交失败，请稍后重试')
    } finally {
      sending.current = false
      setSubmitting(false)
    }
  }

  // Keep the draft in memory when the user checks an earlier reply.
  if (!active) return null
  return <form className="cm-form" noValidate onSubmit={submit} aria-busy={submitting}
    onKeyDown={event => {
      if (event.key !== 'Enter' || !(event.metaKey || event.ctrlKey) || event.nativeEvent.isComposing || event.keyCode === 229) return
      event.preventDefault()
      event.currentTarget.requestSubmit()
    }}>
    <div className="cm-fields">
      <div className="cm-categories" role="radiogroup" aria-label="反馈分类">
        {feedbackCategories.map(value => {
          const Icon = categoryIcons[value]
          return <Choice key={value} name={id} label={categoryLabels[value]} checked={value === category}
            disabled={submitting} onChange={() => setCategory(value)}>
            <Icon size={15} aria-hidden />{categoryLabels[value]}
          </Choice>
        })}
      </div>
      <div className="cm-field">
        <div className="cm-field-caption">
          <label htmlFor={id + '-title'}>标题</label>
          <span>{title.length} / 120</span>
        </div>
        <input id={id + '-title'} name="title" type="text" required minLength={2} maxLength={120}
          placeholder="用一句话概括问题或建议" value={title} disabled={submitting} data-cm-initial
          aria-invalid={invalid === 'title'} aria-describedby={invalid === 'title' ? id + '-error' : undefined}
          onChange={event => { setTitle(event.target.value); resetError() }} />
      </div>
      <div className="cm-field">
        <div className="cm-field-caption">
          <label htmlFor={id + '-description'}>详细描述</label>
          <span>{description.length} / 10000</span>
        </div>
        <textarea id={id + '-description'} name="description" required minLength={5} maxLength={10000}
          placeholder={category === 'bug' ? '做了哪些操作？实际结果和预期有什么不同？' : '说说使用场景和你希望改进的地方…'}
          value={description} disabled={submitting}
          aria-invalid={invalid === 'description'} aria-describedby={invalid === 'description' ? id + '-error' : undefined}
          onChange={event => { setDescription(event.target.value); resetError() }} />
      </div>
      <FeedbackImages images={images} />
    </div>
    <footer className="cm-form-footer">
      {error && <p className="cm-error" id={id + '-error'} role="alert">{error}</p>}
      <div className="cm-submit-row">
        <div className="cm-diagnostics">
          <label>
            <input className="sr-only" type="checkbox" checked={includeDiagnostics} aria-describedby={id + '-privacy'}
              onChange={event => setIncludeDiagnostics(event.target.checked)} disabled={submitting || diagnostics === null} />
            <span className="cm-check" aria-hidden>{includeDiagnostics && <Check size={12} />}</span>
            附带脱敏环境信息
          </label>
          <p className="cm-caption" id={id + '-privacy'}>
            {diagnostics === null ? '暂时无法读取环境信息，本次不会附带。' : !includeDiagnostics ? '本次不附带环境信息。'
              : diagnostics ? preview(diagnostics) : '正在读取应用版本与系统信息…'}
          </p>
        </div>
        <Button className="cm-primary" type="submit" disabled={submitting || images.busy || waiting}
          aria-keyshortcuts="Meta+Enter Control+Enter" title="提交反馈（⌘↵）">
          <Send size={14} aria-hidden />{submitting ? '正在提交…' : '提交反馈'}
        </Button>
      </div>
    </footer>
  </form>
}
