import type { ZodType } from 'zod'
import {
  communityArgValidators as args, type CommunityChannel, type CommunityIpcContract
} from '../../../shared/contracts/community'
import type { CommunityService } from './communityService'

export type CommunityHandlers = {
  [K in CommunityChannel]: (...args: Parameters<CommunityIpcContract[K]>) => Promise<ReturnType<CommunityIpcContract[K]>>
}

function checked<A extends unknown[], R>(schema: ZodType<A>, handle: (...args: A) => R) {
  return async (...values: A): Promise<Awaited<R>> => {
    const parsed = schema.safeParse(values)
    if (!parsed.success) throw new Error('请求参数无效')
    return await handle(...parsed.data)
  }
}

export function createCommunityHandlers(service: CommunityService): CommunityHandlers {
  return {
    'community:listNotifications': checked(args['community:listNotifications'], () => service.listNotifications()),
    'community:markNotificationRead': checked(args['community:markNotificationRead'], id => service.markNotificationRead(id)),
    'community:markAllNotificationsRead': checked(args['community:markAllNotificationsRead'], () => service.markAllNotificationsRead()),
    'community:listMyFeedback': checked(args['community:listMyFeedback'], () => service.listMyFeedback()),
    'community:submitFeedback': checked(args['community:submitFeedback'], input => service.submitFeedback(input)),
    'community:pickFeedbackImages': checked(args['community:pickFeedbackImages'], () => service.pickFeedbackImages()),
    'community:getFeedbackAttachmentDataUrl': checked(args['community:getFeedbackAttachmentDataUrl'],
      id => service.getFeedbackAttachmentDataUrl(id)),
    'community:getDiagnostics': checked(args['community:getDiagnostics'], () => service.getDiagnostics())
  }
}
