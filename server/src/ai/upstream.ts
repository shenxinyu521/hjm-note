import { z } from 'zod'

const completion = z.object({
  choices: z.array(z.object({
    delta: z.object({ content: z.string().nullish() }).optional(),
    finish_reason: z.string().nullish()
  }))
})

function dataField(event: string): string {
  return event.split(/\r\n|\r|\n/).filter(line => line.startsWith('data:'))
    .map(line => line.slice(5).trimStart()).join('\n').trim()
}

// One provider event can span TCP chunks, including a split UTF-8 character.
async function* events(body: NonNullable<Response['body']>): AsyncGenerator<string> {
  const decoder = new TextDecoder('utf-8', { fatal: true })
  let pending = ''
  for await (const bytes of body) {
    pending += decoder.decode(bytes, { stream: true })
    const frames = pending.split(/\r\n\r\n|\n\n|\r\r/)
    pending = frames.pop()!
    if (pending.length > 1024 * 1024) throw new Error('AI 事件过大')
    for (const frame of frames) {
      const data = dataField(frame)
      if (data) yield data
    }
  }
  const tail = dataField(pending + decoder.decode())
  if (tail) yield tail
}

export async function* deltas(body: NonNullable<Response['body']>): AsyncGenerator<string> {
  let finished = false
  for await (const data of events(body)) {
    if (data === '[DONE]') return
    const frame = completion.parse(JSON.parse(data))
    const choice = frame.choices[0]
    if (choice?.delta?.content) yield choice.delta.content
    if (choice?.finish_reason) finished = true
  }
  if (!finished) throw new Error('AI 响应提前结束')
}
