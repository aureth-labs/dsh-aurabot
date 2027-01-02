import type { TargetType } from './target.ts'

export const messageFeedLimit = 500

export interface FeedAttachment {
  kind: 'image' | 'audio' | 'video'
  id: string
  ratio?: number
}

export type FeedPart = string | FeedAttachment
  | { kind: 'quote'; id: string; sender?: string; text?: string }
  | { kind: 'at'; id: string; name: string }
  | { kind: 'face'; id: string; name: string; emoji?: string }

/** Public task reference. The goal, inputs and worker session never enter the live feed. */
export interface FeedWork {
  id: string
  started: number
  platform: string
  botId: string
  selfId: string
  type: TargetType
  room: string
  state: string
}

export interface FeedMessage {
  seq: number
  time: number
  platform: string
  botId: string
  selfId: string
  type: TargetType
  room: string
  guildId?: string
  /** Server inferred when the receipt arrived. Null marks an ambiguous destination. */
  guildHint?: string | null
  name: string
  sender: string
  userId: string
  outgoing: boolean
  /** The server can resolve this row to an unmodified platform message ID. */
  quotable?: true
  text: string
  parts?: FeedPart[]
}
