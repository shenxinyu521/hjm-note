import { release } from 'node:os'
import { z } from 'zod'
import {
  createFeedbackInputSchema, feedbackDiagnosticsSchema, feedbackListResponseSchema, feedbackTicketSchema,
  notificationInboxResponseSchema, type CreateFeedbackInput, type FeedbackDiagnostics, type FeedbackListResponse,
  type FeedbackTicket, type NotificationInboxResponse, type PickedFeedbackImage
} from '../../../shared/contracts/community'
import { serverAddress } from '../sync/cloudClient'
import { attachmentDataUrl, pickLocalImages, validateUpload } from './feedbackImages'

interface CloudAuth { serverUrl: string; accessToken: string }

export interface CommunityServiceOptions {
  getCloudAuth: () => Promise<CloudAuth | null>
  appVersion: string
  platform?: string
  osRelease?: string
  arch?: string
  fetchImpl?: typeof fetch
  pickImages?: () => Promise<PickedFeedbackImage[]>
}

const markedAllSchema = z.object({ ok: z.literal(true), markedCount: z.int().nonnegative() })
const messages: Record<number, string> = {
  400: '请求参数无效，请检查提交的内容',
  401: '登录已失效，请重新登录 HJM·Cloud',
  403: '没有权限访问该内容',
  404: '未找到该内容，可能已被移除',
  413: '反馈截图过大，请减小图片后重试',
  429: '请求过于频繁，请稍后再试'
}

async function readJson<T>(response: Response, schema: z.ZodType<T>): Promise<T> {
  const parsed = schema.safeParse(await response.json().catch(() => null))
  if (!parsed.success) throw new Error('云端响应格式无效，请检查服务器地址或版本')
  return parsed.data
}

export class CommunityService {
  constructor(private readonly options: CommunityServiceOptions) {}

  // Resolve the active session on every call. Never cache a previous account's token.
  private async auth() {
    try {
      const auth = await this.options.getCloudAuth()
      return auth?.accessToken ? auth : null
    } catch {
      throw new Error('无法获取 HJM·Cloud 登录信息，请稍后重试')
    }
  }

  private async request(auth: CloudAuth, path: string, method: 'GET' | 'POST' = 'GET', body?: CreateFeedbackInput) {
    const headers: Record<string, string> = {
      Authorization: 'Bearer ' + auth.accessToken,
      'X-HJM-App-Version': this.options.appVersion
    }
    if (body) headers['Content-Type'] = 'application/json'
    const signal = AbortSignal.timeout(15_000)
    let response: Response
    try {
      const url = serverAddress(auth.serverUrl) + '/api/v1' + path
      response = await (this.options.fetchImpl ?? fetch)(url, {
        method, headers, signal, redirect: 'error', credentials: 'omit',
        body: body ? JSON.stringify(body) : undefined
      })
    } catch {
      throw new Error(signal.aborted ? '连接 HJM·Cloud 超时，请稍后重试' : '无法连接 HJM·Cloud，请检查网络或服务器地址')
    }
    if (response.ok) return response
    await response.body?.cancel().catch(() => {})
    throw new Error(messages[response.status] ?? 'HJM·Cloud 服务暂不可用，请稍后重试')
  }

  async listNotifications(): Promise<NotificationInboxResponse> {
    const auth = await this.auth()
    if (!auth) return { items: [], unreadCount: 0 }
    return readJson(await this.request(auth, '/notifications'), notificationInboxResponseSchema)
  }

  async markNotificationRead(id: string) {
    const auth = await this.auth()
    if (auth) {
      const response = await this.request(auth, '/notifications/' + encodeURIComponent(id) + '/read', 'POST')
      await response.body?.cancel()
    }
    return { ok: true } as const
  }

  async markAllNotificationsRead() {
    const auth = await this.auth()
    if (!auth) return { ok: true, markedCount: 0 } as const
    return readJson(await this.request(auth, '/notifications/read-all', 'POST'), markedAllSchema)
  }

  async listMyFeedback(): Promise<FeedbackListResponse> {
    const auth = await this.auth()
    if (!auth) return { items: [] }
    return readJson(await this.request(auth, '/feedback/mine'), feedbackListResponseSchema)
  }

  async submitFeedback(input: CreateFeedbackInput): Promise<FeedbackTicket> {
    const auth = await this.auth()
    if (!auth) throw new Error('请先登录 HJM·Cloud 账号后再提交问题反馈')
    const parsed = createFeedbackInputSchema.safeParse(input)
    if (!parsed.success) throw new Error('反馈内容或截图格式无效')
    const data = parsed.data
    data.attachments?.forEach(validateUpload)
    // Only the main process supplies diagnostics, even if a caller includes its own copy.
    data.diagnostics = data.includeDiagnostics === false ? undefined : this.getDiagnostics()
    return readJson(await this.request(auth, '/feedback', 'POST', data), feedbackTicketSchema)
  }

  pickFeedbackImages(): Promise<PickedFeedbackImage[]> {
    return this.options.pickImages ? this.options.pickImages() : pickLocalImages()
  }

  async getFeedbackAttachmentDataUrl(attachmentId: string): Promise<string | null> {
    const auth = await this.auth()
    if (!auth) return null
    const response = await this.request(auth, '/feedback/attachments/' + encodeURIComponent(attachmentId))
    return attachmentDataUrl(response)
  }

  getDiagnostics(): FeedbackDiagnostics {
    return feedbackDiagnosticsSchema.parse({
      appVersion: this.options.appVersion,
      platform: this.options.platform ?? process.platform,
      osRelease: this.options.osRelease ?? release(),
      arch: this.options.arch ?? process.arch
    })
  }
}
