import type { FeedbackStatus, NotificationKind } from '../../../../src/shared/contracts/community'

export const feedbackStatusLabels: Record<FeedbackStatus, string> = {
  open: '待处理', in_progress: '处理中', resolved: '已解决', closed: '已关闭'
}

export const notificationKindLabels: Record<NotificationKind, string> = {
  announcement: '公告', release: '版本更新', system: '系统消息', feedback_reply: '反馈回复', billing: '余额变动'
}

export const broadcastKindLabels = { ...notificationKindLabels, system: '维护提醒' }
