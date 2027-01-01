import type { ConnectedBot as BotLike } from '../adapter/protocol.ts'
import type { SendOptions } from '../adapter/bot.ts'
import type { Element } from './element.ts'
import type { Target, TargetType } from './target.ts'
import type { PipelineResult, PipelineRunner } from '../plugin/pipeline.ts'

export interface MessageQuote {
  id: string
  channelId: string
  userId?: string
  content?: string
  createdAt?: number
  incomplete?: boolean
  deletedAt?: number
}

export interface MessageEvent {
  id: string
  sn?: number
  type: 'message-created'
  timestamp: number
  login: import('../adapter/protocol.ts').Login
  user: import('../adapter/bot.ts').User
  channel: { id: string; type: 0 | 1; name?: string }
  guild?: { id: string; name?: string }
  member?: import('../adapter/satori.ts').SatoriMessageInput['member']
  message: { id?: string; created_at?: number; content: string; elements: Element[]; quote?: MessageQuote }
}

/** Rehydrating a location never restores rights or a transport reply handle. */
export interface SessionLocation {
  platform?: string
  botId?: string
  selfId?: string
  adapterId?: string
  pluginId?: string
  type?: TargetType
  channelId?: string
  guildId?: string
  userId?: string
  messageId?: string
  content?: string
  channel?: { id: string; type?: number }
  guild?: { id: string }
  user?: { id: string }
  message?: { id?: string; content?: string }
}

export interface SessionInit {
  event?: MessageEvent
  memberName?: string
  eventId?: string
  channelName?: string
  guildName?: string
  author?: import('../adapter/bot.ts').User
  authority?: number
  grant?: (userId: string, level: number) => void
  quote?: MessageQuote
  bot: BotLike
  type: TargetType
  channelId: string
  userId: string
  userName?: string
  content: string
  messageId?: string
  replyTo?: string
  sn?: number
  guildId?: string

  elements?: Element[]
  raw?: unknown
  timestamp?: number

  pipeline?: PipelineRunner
}

export interface SessionLike {
  readonly selfId: string
  readonly author: import('../adapter/bot.ts').User
  readonly channelName?: string
  readonly guildName?: string
  readonly event: MessageEvent
  sendQueued(content: unknown, delay?: number): Promise<string[]>
  cancelQueued(delay?: number): void
  readonly authority: number
  authorize(userId: string, level: number): Promise<void>
  readonly quote?: MessageQuote
  readonly bot: BotLike
  readonly type: TargetType
  readonly channelId: string
  readonly userId: string
  readonly userName: string
  readonly content: string
  /** 仅平台消息触发时存在。事件、定时任务和主动推送没有来源消息。 */
  readonly messageId?: string
  readonly sourceMessageId?: string
  toJSON(): SessionLocation
  readonly isProactive?: boolean
  readonly replyTo?: string
  readonly sn?: number
  readonly id?: string
  readonly guildId?: string
  readonly elements: Element[]
  readonly timestamp: number
  readonly target: Target
  readonly platform: string
  readonly isDirect: boolean
  readonly isPrivate: boolean

  send(content: unknown, options?: SendOptions): Promise<string[]>

  sendPrivateMessage(userId: string, content: unknown, options?: SendOptions): Promise<string[]>

  sendMessage(channelId: string, content: unknown, options?: SendOptions): Promise<string[]>

  prompt(
    timeoutMs: number,
    options: { elements: true; signal?: AbortSignal; question?: string },
  ): Promise<SessionLike['elements'] | null>
  prompt(
    timeoutMs?: number,
    options?: { signal?: AbortSignal; question?: string },
  ): Promise<string | null>
  promptMessage(
    timeoutMs?: number,
    options?: { signal?: AbortSignal; accept?: (session: SessionLike) => boolean },
  ): Promise<SessionLike | null>
  execute(text: string): Promise<PipelineResult>
}
