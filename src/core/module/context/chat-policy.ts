import { AsyncLocalStorage } from 'node:async_hooks'

export type ChatPolicy = {
  chatUuid?: string
  account?: { platform: string; botId: string; selfId: string }
  personaInstance: string | null
  personaGeneration?: symbol
  personaId?: string
  modelInstance: string | null
  modelGeneration?: symbol
  model?: { provider: string; model: string; reasoningEffort?: string }
  signature: string
}

export const chatPolicy = new AsyncLocalStorage<ChatPolicy>()

export type SessionPrincipal = { userId: string; authority: number; tools: string[]; plugin: string }
export const backgroundTurn = new AsyncLocalStorage<{
  principal?: SessionPrincipal
  namespace: string
  room: string
  persona: string
  current: () => boolean
}>()

export function inChatHistory(row: { chatUuid?: string }, uuid?: string, primary = false) {
  return !uuid || (row.chatUuid ? row.chatUuid === uuid : primary)
}
