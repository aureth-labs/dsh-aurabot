import type { Element } from '../../../src/types/core/element.ts'

export const companionRoles = ['admin', 'user', 'guest', 'other'] as const
export type CompanionRoom = { kind: 'private' | 'group'; role: typeof companionRoles[number] }
export const HISTORY_LIMIT = 500

export interface SandboxMessage {
  elements?: Element[]
  id: string
  at: number
  channelId: string
  channelName: string
  kind: 'private' | 'group'
  userId: string
  userName: string
  content: string
  rich?: boolean
  direction: 'in' | 'out'
}

export interface SandboxSnapshot {
  url: string
  self: { id: string; name: string }
  user: { id: string; name: string }
  hasEarlier: boolean
  messages: SandboxMessage[]
}
