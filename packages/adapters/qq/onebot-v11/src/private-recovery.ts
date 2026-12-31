import { type createOneBotClient, messageDedupeKey } from './client.ts'
import type { GatewayEvent } from './heartbeat.ts'

type Raw = GatewayEvent & {
  message_type?: string
  sub_type?: string
  user_id?: string | number
  group_id?: string | number
  target_id?: string | number
  sender?: { user_id?: string | number }
  time?: number
  message_id?: string | number
  message?: unknown
  raw_message?: string
}

const RECENT_MS = 24 * 3600_000
const MAX_FRIENDS = 20
const LIMIT = 50
const GRACE_MS = 2000
const MAX_WAIT_MS = 2500

function friend(event: Raw, self: string) {
  const id = String(event.user_id ?? event.sender?.user_id ?? '')
  if (!/^[1-9]\d*$/.test(id) || id === self) return
  if (event.sender?.user_id != null && String(event.sender.user_id) !== id) return
  if (event.self_id != null && String(event.self_id) !== self) return
  if (event.target_id != null && String(event.target_id) !== self) return
  if (event.group_id && String(event.group_id) !== '0') return
  if (event.sub_type && event.sub_type !== 'friend') return
  return id
}

function historyEvent(row: Raw, self: string, id: string, from: number, to: number): Raw | undefined {
  if (!row || (row.post_type && row.post_type !== 'message')) return
  if (row.message_type && row.message_type !== 'private') return
  if (friend(row, self) !== id) return
  if (typeof row.message_id !== 'string' && typeof row.message_id !== 'number') return
  const mid = String(row.message_id)
  if (!mid || mid !== mid.trim() || mid === '0') return
  const time = Number(row.time)
  if (!Number.isFinite(time) || time <= 0 || time * 1000 < from - GRACE_MS || time * 1000 > to + GRACE_MS) return
  if (Array.isArray(row.message) && row.message.some(segment =>
    !segment || typeof segment.type !== 'string' || !segment.type.trim())) return
  if (!(Array.isArray(row.message) && row.message.length) &&
      !(typeof row.message === 'string' && row.message.trim()) &&
      !(typeof row.raw_message === 'string' && row.raw_message.trim())) return
  return {
    ...row, time, post_type: 'message', message_type: 'private', sub_type: 'friend',
    self_id: self, user_id: row.user_id ?? id,
  }
}

// 每个已核对的连接独立保存联系人和消息编号，不持久化聊天内容。
export function createPrivateRecovery(
  client: ReturnType<typeof createOneBotClient>,
  emit: (event: Raw) => void,
  log: { debug(message: string): void; warn(message: string, detail?: unknown): void },
) {
  const contacts = new Map<string, { at: number; seen: Set<string> }>()
  let self = ''
  let offlineAt: number | undefined
  let live: Raw[] = []
  let batch: { ids: Set<string>; finish(): void; timer?: ReturnType<typeof setTimeout> } | undefined

  function deliver(event: Raw, id: string) {
    const key = messageDedupeKey(event)
    const contact = contacts.get(id) ?? { at: 0, seen: new Set<string>() }
    if (key && contact.seen.has(key)) return
    if (key) {
      contact.seen.add(key)
      if (contact.seen.size > LIMIT * 3) contact.seen.delete(contact.seen.values().next().value)
    }
    contact.at = Date.now()
    contacts.delete(id)
    contacts.set(id, contact)
    if (contacts.size > MAX_FRIENDS) contacts.delete(contacts.keys().next().value)
    emit(event)
  }

  function receive(event: Raw) {
    const id = event.post_type === 'message' && event.message_type === 'private' && friend(event, self)
    if (!id) return emit(event)
    if (batch?.ids.has(id)) {
      live.push(event)
      if (live.length >= 200) batch.finish()
      return
    }
    deliver(event, id)
  }

  function offline() {
    offlineAt ??= Date.now()
    clearTimeout(batch?.timer)
    // 二次断开时丢弃旧请求，已核对的实时私聊留给同账号下一次合并。
    batch = undefined
  }

  function online(account: string) {
    const until = Date.now()
    if (account !== self || (offlineAt != null && until - offlineAt > RECENT_MS)) {
      self = account
      contacts.clear()
      live = []
      offlineAt = undefined
    }
    if (offlineAt == null) return
    const since = offlineAt
    for (const [id, contact] of contacts) if (until - contact.at > RECENT_MS) contacts.delete(id)
    const queue = [...contacts.keys()].reverse()
    const history: Raw[] = []
    const current = { ids: new Set(queue), finish }
    batch = current
    function finish() {
      if (batch !== current) return
      clearTimeout(batch.timer)
      batch = undefined
      offlineAt = undefined
      const buffered = live
      live = []
      // 网关推送与历史重合时优先采用推送的原始事件，秒级时间戳相同则保持原序。
      const pushed = new Set(buffered.map(messageDedupeKey))
      const events = history.filter(row => !pushed.has(messageDedupeKey(row))).concat(buffered)
      events.sort((a, b) => (Number(a.time) || Infinity) - (Number(b.time) || Infinity))
      for (const event of events) {
        if (offlineAt != null) break
        try {
          receive(event)
        } catch (error) {
          log.warn('处理补收私聊时出现错误', error)
        }
      }
    }
    if (!queue.length) return finish()
    async function worker() {
      while (batch === current && queue.length) {
        const id = queue.shift()!
        try {
          const result = await client.call('get_friend_msg_history', { user_id: id, count: LIMIT },
            { retries: 0, timeoutMs: 1500 })
          if (batch !== current) return
          const rows = Array.isArray(result) ? result : result?.messages
          if (!Array.isArray(rows)) continue
          for (const row of rows.slice(0, LIMIT)) {
            const event = historyEvent(row, account, id, since, until)
            if (event) history.push(event)
          }
        } catch {
          if (batch === current) log.debug('私聊历史不可用，继续接收实时消息')
        }
      }
    }
    // 限制请求并发和整体等待。心跳、上线回调、群聊及其他会话不等待历史接口。
    batch.timer = setTimeout(finish, MAX_WAIT_MS)
    void Promise.all(Array.from({ length: Math.min(4, queue.length) }, worker)).then(finish, finish)
  }

  return { online, offline, receive }
}
