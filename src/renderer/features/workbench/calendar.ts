export const weekdays = ['一', '二', '三', '四', '五', '六', '日']

// A civil day is independent of the local offset. UTC arithmetic also avoids DST gaps.
function dateOf(key: string) { return new Date(key + 'T00:00:00Z') }
function keyOf(date: Date) { return date.toISOString().slice(0, 10) }
function mondayIndex(date: Date) { return (date.getUTCDay() + 6) % 7 }

export function dayOffset(key: string, days: number) {
  const date = dateOf(key)
  date.setUTCDate(date.getUTCDate() + days)
  return keyOf(date)
}

export function monthOffset(key: string, months: number) {
  const date = dateOf(key)
  const day = date.getUTCDate()
  date.setUTCMonth(date.getUTCMonth() + months + 1, 0)
  date.setUTCDate(Math.min(day, date.getUTCDate()))
  return keyOf(date)
}

export function calendarRows(month: string) {
  const first = dateOf(month + '-01')
  const offset = mondayIndex(first)
  const end = dateOf(month + '-01')
  end.setUTCMonth(end.getUTCMonth() + 1, 0)
  const weeks = Math.ceil((offset + end.getUTCDate()) / 7)
  return Array.from({ length: weeks }, (_, week) => Array.from({ length: 7 },
    (_, index) => dayOffset(keyOf(first), week * 7 + index - offset)))
}

export function monthLabel(month: string) {
  return month.slice(0, 4) + '年' + Number(month.slice(5, 7)) + '月'
}

export function dayLabel(key: string) {
  const date = dateOf(key)
  return monthLabel(key) + date.getUTCDate() + '日 周' + weekdays[mondayIndex(date)]
}

export function shortDayTag(key: string, today: string) {
  if (key === today) return '今天'
  if (key === dayOffset(today, -1)) return '昨天'
  if (key === dayOffset(today, 1)) return '明天'
  return '周' + weekdays[mondayIndex(dateOf(key))]
}
