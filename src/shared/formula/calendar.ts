import { localDateKey } from '../text'

export const weekdays = ['一', '二', '三', '四', '五', '六', '日']

export function monthGrid(month: Date) {
  // Local noon keeps the civil date stable when a daylight-saving transition crosses midnight.
  const first = new Date(month.getFullYear(), month.getMonth(), 1, 12)
  const offset = (first.getDay() + 6) % 7
  const count = new Date(month.getFullYear(), month.getMonth() + 1, 0, 12).getDate()
  const today = localDateKey()
  return Array.from({ length: Math.ceil((count + offset) / 7) * 7 }, (_, i) => {
    const date = new Date(month.getFullYear(), month.getMonth(), 1 - offset + i, 12)
    const key = localDateKey(date)
    return { key, day: date.getDate(), outside: date.getMonth() !== month.getMonth(), today: key === today }
  })
}
export type Day = ReturnType<typeof monthGrid>[number]

export function changeMonth(date: Date, by: number) {
  return new Date(date.getFullYear(), date.getMonth() + by, 1, 12)
}
export function monthLabel(date: Date) { return `${date.getFullYear()} 年 ${date.getMonth() + 1} 月` }

export function shortDate(value: string) {
  const [year, month, day] = value.split('-')
  const prefix = year === String(new Date().getFullYear()) ? '' : `${year}年`
  return `${prefix}${Number(month)}月${Number(day)}日`
}
