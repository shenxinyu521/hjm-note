import type { Tag } from '../../../shared/types'
import { decodeCover } from '../editor/covers'
import { CoverArt } from '../editor/covers/CoverArt'

const exactDate = new Intl.DateTimeFormat('zh-CN', { dateStyle: 'long', timeStyle: 'short' })
function since(time: number, now: number) {
  const minutes = Math.floor((now - time) / 60_000)
  if (minutes < 1) return '刚刚'
  if (minutes < 60) return minutes + ' 分钟前'
  if (minutes < 1440) return Math.floor(minutes / 60) + ' 小时前'
  const days = Math.floor(minutes / 1440)
  if (days < 30) return days + ' 天前'
  return days < 365 ? Math.floor(days / 30) + ' 个月前' : Math.floor(days / 365) + ' 年前'
}

export function MiniCover({ cover }: { cover: string | null }) {
  const value = decodeCover(cover)
  const image = value?.kind === 'asset' ? 'hjm-asset://' + value.id : cover?.startsWith('hjm-asset://') ? cover : null
  if (!value && !image) return null
  return <span className="wb-mini-cover" aria-hidden>
    {value?.kind === 'preset' ? <CoverArt preset={value.id} /> : image &&
      <img src={image} style={{ objectPosition: '50% ' + (value?.pos ?? 50) + '%' }} loading="lazy" alt="" />}
  </span>
}

export function TagStrip({ tags }: { tags: readonly (Pick<Tag, 'name'> | string)[] }) {
  if (!tags.length) return null
  return <span className="wb-tag-strip">
    {tags.map((tag, index) => {
      const name = typeof tag === 'string' ? tag : tag.name
      return <span key={index} className="wb-clip" title={name}>{name}</span>
    })}
  </span>
}

export function DocumentMeta({ label, updatedAt, now = Date.now() }: {
  label: string; updatedAt: number; now?: number
}) {
  return <span className="wb-doc-meta">
    <span>{label}</span>
    <time dateTime={new Date(updatedAt).toISOString()} title={exactDate.format(updatedAt)}>
      {since(updatedAt, now)}更新
    </time>
  </span>
}
