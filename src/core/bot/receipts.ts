import { DeliveryError } from './delivery.ts'

// Satori exposes Message[] on the wire and string[] at the bot/session boundary.
// Keep the channel associated with an ID across separately bundled adapters without
// changing the enumerable array or passing platform responses to plugins.
const channels = Symbol.for('aurabot.receipt.channels')
const actions = Symbol.for('aurabot.receipt.actions')
const receipt = Symbol.for('aurabot.receipt')

// Protocol actions (e.g. send_poke) can succeed without creating a message.
// Keep their confirmation separate from IDs, sent counters and message events.
export function confirmedActions(result: unknown): readonly string[] {
  return Array.isArray(result) && Array.isArray(result[actions]) ? result[actions] : []
}

export function actionReceipt(action: string): string[] {
  return sentIds([], [action])
}
export type SentMessage = { id: string; channelId?: string }

function identifier(value: unknown) {
  if (typeof value === 'number') return Number.isSafeInteger(value) ? String(value) : ''
  if (typeof value !== 'string') return ''
  const id = value.trim()
  return /^(?:undefined|null|\[object Object\])$|^sim-|[\u0000-\u001f]/i.test(id) ? '' : id
}

export function messageIds(result: unknown): SentMessage[] {
  const messages: SentMessage[] = []
  const broadcast = Array.isArray(result) && result[receipt] === 'broadcast'
  const seen = new Set<string>()
  const visited = new WeakSet<object>()
  function visit(value: unknown, channel?: unknown) {
    if (value == null || typeof value === 'boolean') return
    if (typeof value === 'object') {
      const item = value as Record<string, unknown>
      if (item.ok === false || item.simulated || item.queued || item.skipped || item.cancelled ||
          item.failed || item.uncertain || item.status === 'failed' || item.outcome === 'unknown' ||
          item.outcome === 'rejected') return
      if (Array.isArray(value)) {
        if (visited.has(value)) return
        visited.add(value)
        const byId: Map<string, string> | undefined = value[channels]
        for (const child of value) visit(child, byId?.get(child))
        return
      }
      channel = (item.channel as { id?: unknown })?.id ?? item.channelId ?? item.channel_id
      value = item.message_id ?? item.id
    }
    const id = identifier(value)
    if (!id || (!broadcast && seen.has(id))) return
    seen.add(id)
    const channelId = identifier(channel)
    messages.push(channelId ? { id, channelId } : { id })
  }
  visit(result)
  return messages
}

export function acknowledged(result: unknown): boolean {
  return messageIds(result).length > 0
}

export function sentIds(result: unknown, confirmed = confirmedActions(result)): string[] {
  const messages = messageIds(result)
  const ids = messages.map(m => m.id)
  if (messages.some(m => m.channelId)) {
    const byId = new Map(messages.filter(m => m.channelId).map(m => [m.id, m.channelId]))
    Object.defineProperty(ids, channels, { value: byId })
  }
  if (confirmed.length) Object.defineProperty(ids, actions, { value: [...new Set(confirmed)] })
  if (Array.isArray(result) && result[receipt] === 'broadcast') return broadcastIds(ids)
  Object.defineProperty(ids, receipt, { value: wasBlocked(result) ? 'blocked' : 'sent' })
  return ids
}

export function isSendReceipt(value: unknown) {
  return Array.isArray(value) && Boolean(value[receipt])
}

export function blockedReceipt(): string[] {
  return Object.defineProperty([], receipt, { value: 'blocked' })
}

export function wasBlocked(value: unknown) {
  return Array.isArray(value) && value[receipt] === 'blocked'
}

// Message IDs may be local to a channel. Concatenate normalized per-target
// arrays without dropping the same ID for two different broadcast recipients.
export function broadcastIds(ids: string[]): string[] {
  return Object.defineProperty(ids, receipt, { value: 'broadcast' })
}

// Use structural checks since adapters can run from a different JS bundle.
export function partialIds(error: unknown): string[] {
  const e = error as { code?: string; outcome?: string; sentIds?: unknown }
  return e?.code === 'AURABOT_DELIVERY' && e.outcome === 'unknown' && Array.isArray(e.sentIds)
    ? sentIds(e.sentIds)
    : []
}

export function partialDelivery(error: unknown, confirmed: unknown) {
  const ids = Array.isArray(confirmed) && confirmed[receipt] === 'broadcast'
    ? broadcastIds([...confirmed, ...partialIds(error)])
    : sentIds([confirmed, partialIds(error)])
  return incompleteDelivery(error, ids)
}

// Use the complete, ordered list when independent sends have already settled.
export function incompleteDelivery(error: unknown, ids: string[]) {
  if (!ids.length) return error
  const prefix = '部分消息已发送，未自动重发。'
  const reason = error instanceof Error ? error.message : '后续消息未确认'
  const message = reason.startsWith(prefix) ? reason : prefix + reason
  return Object.assign(new DeliveryError(message, 'unknown'), { sentIds: ids })
}

// Stop a multipart sender as soon as the platform fails to acknowledge a part.
// This is local control flow, never a rejection that would justify a retry.
class MissingReceipt extends DeliveryError {
  readonly blocked: boolean

  constructor(blocked: boolean) {
    super('未收到有效消息编号', 'unknown')
    this.blocked = blocked
  }
}

// Once a part is accepted, a later failure must not cause the entire send to be replayed.
export async function collectSends(
  send: (record: (result: unknown) => void) => Promise<void>,
  warn?: (message: string) => void,
) {
  const delivered: SentMessage[] = []
  const performed: string[] = []
  try {
    await send(result => {
      const parts = messageIds(result)
      const completed = confirmedActions(result)
      if (!parts.length && !completed.length) throw new MissingReceipt(wasBlocked(result))
      delivered.push(...parts)
      performed.push(...completed)
    })
  } catch (error) {
    if (!delivered.length && error instanceof MissingReceipt) return error.blocked ? blockedReceipt() : sentIds([])
    if (!delivered.length) throw error
    warn?.('部分消息已确认，后续发送中断，未自动重发')
    throw partialDelivery(error, delivered)
  }
  return sentIds(delivered, performed)
}
