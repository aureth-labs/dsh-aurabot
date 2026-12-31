import type { BotLike, Message } from '../../../src/types/adapter/bot.ts'
import type { Target } from '../../../src/types/core/target.ts'
import { roomOf } from '../../../src/core/bot/room.ts'
import { redact } from '../../../src/core/support/log/redact.ts'
import { formatLocalDateTime } from '../../../src/core/support/time/local-clock.ts'

type Row = Record<string, any>
type Journal = { chatLogDays(): string[]; chatLogOf(day: string): Row[] }

// Cross-room reads stay in the filtered local journal. Do not fetch other rooms through the platform.
export function readSharedRoom(hub: Journal, address: string, allow: (row: Row) => boolean,
  limit: number, before: string) {
  if (!roomOf(address)) return { ok: false, message: '会话标识无效' }
  const lines: string[] = []
  let found = !before
  let oldest = ''
  for (const day of [...hub.chatLogDays()].reverse()) {
    const rows = hub.chatLogOf(day)
    for (let i = rows.length - 1; i >= 0 && lines.length < limit; i--) {
      const row = rows[i]
      if (row.chatId !== address || !allow(row)) continue
      const ids = Array.isArray(row.messageIds) ? row.messageIds : []
      if (!found) {
        found = String(row.mid || '') === before || ids.includes(before)
        continue
      }
      oldest = String(row.mid || ids[0] || '')
      lines.push(redact(JSON.stringify([formatLocalDateTime(row.t), oldest, row.who, row.uid || '', row.text])))
    }
    if (lines.length >= limit) break
  }
  if (!found) return { ok: false, message: '未找到这条消息' }
  return { ok: true, oldest_message_id: oldest || undefined, message: lines.reverse().join('\n') || '没有可用的记录' }
}

export async function readHistory(
  bot: BotLike,
  target: Target,
  limit: number,
  before: string,
  visible?: (rows: Message[]) => Message[],
) {
  const rows = await bot.getMessageList(target.id, {
    address: target.type === 'private' ? 'user' : 'channel',
    channelType: target.type,
    limit: before ? limit + 1 : limit,
    next: before || undefined,
  })
  const messages = (visible ? visible(rows) : rows).filter((row) => row.id !== before).slice(-limit)
  if (!messages.length) return { ok: true, message: '没翻到聊天记录' }
  const lines = messages.map((row) => {
    const who = row.userId === bot.selfId ? '你' : row.userName || row.userId
    const time = row.createdAt ? new Date(row.createdAt).toTimeString().slice(0, 5) : ''
    return `${time} ${who}：${(row.content || '（图片/表情）').slice(0, 150)}`
  })
  const oldest = messages[0].id
  return {
    ok: true,
    oldest_message_id: oldest,
    message: [...lines, '最早消息 ID：' + oldest].join('\n'),
  }
}
