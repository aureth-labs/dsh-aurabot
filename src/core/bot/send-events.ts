import { sourceMessageId } from '../message/source-id.ts'
import type { SessionLocation } from '../../types/core/session.ts'
import { blockedReceipt, collectSends, messageIds, partialIds } from './receipts.ts'
export { acknowledged, isSendReceipt, messageIds, sentIds } from './receipts.ts'
import { isOwnerVerification } from './owner-pairing.ts'
import { adapterMessage, messageEvent } from '../message/satori/event.ts'
import type { MessageEvent } from '../../types/core/session.ts'
import { AsyncLocalStorage } from 'node:async_hooks'
import type { BotLike, SendOptions } from '../../types/adapter/bot.ts'
import type { Target } from '../../types/core/target.ts'
import type { SessionLike } from '../../types/core/session.ts'
import type { Element } from '../../types/core/element.ts'
import type { ReviewCategory } from './review.ts'
import { synthesisFailure, voiceFallbackText, type VoiceReason } from './voice-feedback.ts'

export interface SendEvent {
  bot: BotLike
  platform: string
  botId: string
  type: Target['type']
  channelId?: string
  guildId?: string
  userId?: string
  authority?: number
  review?: ReviewCategory
  target: Target
  elements: Element[]
  messageId?: string
  sourceMessageId?: string
  isProactive?: boolean
  execute?: SessionLike['execute']
  toJSON?: () => SessionLocation
  event?: MessageEvent
}

type SendContext = { bot: BotLike } & Pick<
  SessionLike,
  'platform' | 'target' | 'type' | 'channelId' | 'isPrivate'
> & Partial<Pick<SessionLike, 'userId' | 'authority' | 'guildId'>>

const conversations = new WeakMap<BotLike, Map<string, Target | null>>()
export function observeChannel(bot: BotLike, channel: string, target: Target) {
  let rooms = conversations.get(bot)
  if (!rooms) conversations.set(bot, (rooms = new Map()))
  const old = rooms.get(channel)
  rooms.delete(channel)
  rooms.set(
    channel,
    old === undefined || (old?.type === target.type && old.id === target.id) ? { ...target } : null,
  )
  if (rooms.size > 4096) rooms.delete(rooms.keys().next().value)
}
export function knownChannel(bot: BotLike, id: string) {
  return conversations.get(bot)?.get(id)
}

type DeliveredContent = { bot: BotLike; id: string; elements?: Element[]; review?: ReviewCategory; voiceReason?: VoiceReason }
const deliveryContent = new AsyncLocalStorage<DeliveredContent>()
// 将失败阶段只关联到这一次发送。保留静态原因，不向消息元素写入异常或文件路径。
export function renderVoiceFallback(text: string, error: unknown) {
  const reason = synthesisFailure(error)
  const record = deliveryContent.getStore()
  if (record) record.voiceReason = reason
  return voiceFallbackText(text, reason)
}
export async function captureSentContent<T>(bot: BotLike, id: string, send: () => Promise<T>) {
  const record: DeliveredContent = { bot, id }
  const result = await deliveryContent.run(record, send)
  return { result, elements: record.elements, review: record.review, voiceReason: record.voiceReason }
}

const current = new AsyncLocalStorage<SendContext>()
export function withSendTarget<T>(bot: BotLike, target: Target, send: () => T, guildId?: string): T {
  return current.run(
    {
      bot,
      platform: target.platform,
      target,
      type: target.type,
      channelId: target.type === 'private' ? undefined : target.id,
      guildId,
      isPrivate: target.type === 'private',
    },
    send,
  )
}

// Private targets address a person. A platform can map that person to a
// different direct channel, so never pass the observed DM channel as a user.
export function sendToTarget(bot: BotLike, target: Target, content: unknown, options?: SendOptions) {
  const send = () => target.type === 'private'
    ? bot.sendPrivateMessage(target.id, content, options)
    : bot.sendMessage(target.id, content, options)
  return withSendTarget(bot, target, send, options?.guildId)
}

export const currentSendSession = () => current.getStore()
export const withSendSession = <T>(session: SessionLike, send: () => T): T =>
  current.run(session, send)

export function createSendEvents(
  claim: (event: string, data: SendEvent) => Promise<boolean>,
  emit: (event: string, data: SendEvent) => void,
) {
  return async function deliver(
    bot: BotLike,
    type: Target['type'],
    id: string,
    elements: Element[],
    send: (elements: Element[], changed: boolean) => Promise<unknown>,
    prepare?: (data: SendEvent) => Promise<Element[][]>,
    options?: SendOptions,
  ) {
    const context = current.getStore()
    const same =
      context?.bot.id === bot.id &&
      context.platform === bot.platform &&
      context.target.id === id &&
      context.isPrivate === (type === 'private')
    const known = !same && type === 'channel' ? knownChannel(bot, id) : null
    const target: Target = {
      platform: bot.platform,
      botId: bot.id,
      id,
      type: same ? context.type : known?.type === 'group' ? 'group' : type,
    }
    const source = options?.proactive ? undefined : sourceMessageId(options?.messageId)
    const data: SendEvent = {
      sourceMessageId: source, isProactive: !source,
      bot,
      target,
      platform: bot.platform,
      botId: bot.id,
      type: target.type,
      channelId: same ? context.channelId : type === 'private' ? undefined : id,
      userId: type === 'private' ? id : same ? context.userId : undefined,
      ...(same && context.guildId && { guildId: context.guildId }),
      ...(same && context.authority !== undefined && { authority: context.authority }),
      elements: structuredClone(elements),
    }
    const event: SendEvent = {
      ...data,
      target: { ...target },
      elements: structuredClone(data.elements),
    }
    const login = bot.selfId
    const verification = isOwnerVerification(event)
    const before = JSON.stringify(event.elements)
    if (await claim('before-send', event)) {
      const observer = deliveryContent.getStore()
      if (event.review && observer?.bot.id === bot.id && observer.bot.platform === bot.platform && observer.id === id)
        observer.review = event.review
      return blockedReceipt()
    }
    const after = JSON.stringify(event.elements)
    const changed = before !== after
    if (verification && (changed || !isOwnerVerification(event))) return blockedReceipt()
    if (changed) {
      data.elements = structuredClone(event.elements)
      if (!data.elements.length) return blockedReceipt()
    }
    if (bot.selfId !== login) return blockedReceipt()
    const batches = prepare ? await prepare(data) : [data.elements]
    if (!batches.length) return blockedReceipt()
    const emitted = new Set<string>()
    return collectSends(async record => {
      for (const elements of batches) {
        if (bot.selfId !== login) return record([])
        if (verification && !isOwnerVerification({ ...data, elements })) return record(blockedReceipt())
        let result: unknown
        try {
          result = await send(elements, changed)
        } catch (error) {
          if (bot.selfId !== login) return record([])
          const ids = messageIds(partialIds(error)).filter(item => !emitted.has(item.id))
          // Do not describe an unconfirmed attachment as delivered.
          if (ids.length) await report({ ...data, elements: [] }, ids)
          throw error
        }
        if (bot.selfId !== login) return record([])
        record(result)
        const ids = messageIds(result).filter(receipt => !emitted.has(receipt.id))
        if (!ids.length) continue
        await report({ ...data, elements }, ids)
      }
    })

    async function report(data: SendEvent, ids: ReturnType<typeof messageIds>) {
      if (bot.selfId === login) {
        // Observers and message history receive the receipt without the login code.
        if (verification) data = { ...data, elements: [{ type: 'text', attrs: { content: '【绑定主人验证码已隐藏】' } }] }
        const observer = deliveryContent.getStore()
        if (
          observer &&
          observer.bot.id === bot.id &&
          observer.bot.platform === bot.platform &&
          observer.id === id
        )
          observer.elements = [...(observer.elements ?? []), ...data.elements]
        for (const receipt of ids) {
          if (bot.selfId !== login) break
          const channelId = receipt.channelId ?? data.channelId
          emitted.add(receipt.id)
          const sent = adapterMessage({
            type: target.type,
            channelId: channelId ?? target.id,
            ...(channelId === data.channelId && data.guildId && { guildId: data.guildId }),
            userId: login,
            author: { id: login, isBot: true },
            elements: data.elements,
            messageId: receipt.id,
          })
          const event: SendEvent = {
            ...data, channelId, ...(channelId !== data.channelId && { guildId: undefined }), messageId: receipt.id,
            event: messageEvent(bot, sent.event, sent.context),
          }
          // The platform receipt is never a reply handle for a future task.
          const location = { platform: bot.platform, botId: bot.id, selfId: login, type: target.type,
            channelId: target.id, userId: data.userId, guildId: event.guildId }
          Object.defineProperties(event, {
            toJSON: { value: () => ({ ...location }) },
            execute: { value: (text: string) =>
              (bot as import('../../types/adapter/protocol.ts').ConnectedBot).session(location).execute(text) },
          })
          await emit('send', event)
        }
      }
    }
  }
}
