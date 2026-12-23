import { botKey } from './instance/registry.ts'
import { roomOf } from './room.ts'

export interface ResolvedBotRef {
  platform: string
  botId: string
  key: string
  adapterInstance?: string
}

export type BotRef =
  | string
  | null
  | undefined
  | {
      platform?: string
      botId?: string
      id?: string
      selfId?: string
      adapterInstance?: string
      chatId?: string
      bot?: {
        platform?: string
        botId?: string
        id?: string
        selfId?: string
        adapterInstance?: string
      }
      target?: { platform?: string; botId?: string }
      chat?: { chatId?: string }
      session?: BotRef
    }

export function parseBotKey(key: string): { platform: string; botId: string } | null {
  if (typeof key !== 'string' || !key.startsWith('[')) return null
  try {
    const parsed = JSON.parse(key)
    if (
      Array.isArray(parsed) &&
      parsed.length === 2 &&
      typeof parsed[0] === 'string' &&
      typeof parsed[1] === 'string'
    ) {
      const [platform, botId] = parsed
      if (platform && botId) return { platform, botId }
    }
  } catch {
    return null
  }
  return null
}

export function resolveBotRef(bot: BotRef): ResolvedBotRef | null {
  if (!bot) return null
  if (typeof bot === 'string') {
    const parsed = parseBotKey(bot)
    if (parsed) return { ...parsed, key: botKey(parsed.platform, parsed.botId) }
    const room = roomOf(bot)
    if (room?.platform && room.botId) {
      return { platform: room.platform, botId: room.botId, key: botKey(room.platform, room.botId) }
    }
    return null
  }
  if (typeof bot !== 'object') return null
  if (bot.bot && typeof bot.bot === 'object') {
    const nested = resolveBotRef(bot.bot)
    if (nested) return { ...nested, adapterInstance: nested.adapterInstance || bot.adapterInstance }
  }
  if (bot.session && typeof bot.session === 'object') {
    const nested = resolveBotRef(bot.session)
    if (nested) return { ...nested, adapterInstance: nested.adapterInstance || bot.adapterInstance }
  }
  if (bot.target && typeof bot.target === 'object') {
    const nested = resolveBotRef(bot.target)
    if (nested) return { ...nested, adapterInstance: bot.adapterInstance }
  }
  const platform = typeof bot.platform === 'string' ? bot.platform.trim() : ''
  const botId =
    typeof bot.botId === 'string' && bot.botId.trim()
      ? bot.botId.trim()
      : typeof bot.id === 'string' && bot.id.trim()
        ? bot.id.trim()
        : typeof bot.selfId === 'string' && bot.selfId.trim()
          ? bot.selfId.trim()
          : ''
  if (platform && botId) {
    return {
      platform,
      botId,
      key: botKey(platform, botId),
      ...(typeof bot.adapterInstance === 'string' && bot.adapterInstance.trim()
        ? { adapterInstance: bot.adapterInstance.trim() }
        : {}),
    }
  }
  if (typeof bot.chatId === 'string') return resolveBotRef(bot.chatId)
  if (bot.chat && typeof bot.chat.chatId === 'string') return resolveBotRef(bot.chat.chatId)
  return null
}
