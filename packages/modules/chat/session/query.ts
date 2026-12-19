import { mappedIds, sameLogin } from './ownership.ts'
import { isPrivateRoom, scopeOfRoom, userOf } from '../../../../src/core/bot/room.ts'
import { OPERATOR } from './authority.ts'

export interface SessionQueryDeps {
  getConfig: () => any
  isOwner: (cfg: any, userId: string, where?: any) => boolean
  sessionKey: (id: string) => string
  turnState: any
  sessionAccounts?: Map<string, string>
  sessionToChat: any
  sessionPersona: any
  mounted: any
  busy: any
  isBusy: (chatId: string) => boolean
  running: any
  systemStarting: any
  map: () => any
  scope?: { platform: string; botId: string }
  bot?: () => { selfId?: string }
}

export function createSessionQuery(deps: SessionQueryDeps) {
  const {
    getConfig,
    isOwner,
    sessionKey,
    turnState,
    sessionToChat,
    sessionPersona,
    mounted,
    busy,
    isBusy,
    running,
    systemStarting,
    map,
    scope,
  } = deps

  function ownRoom(chatId: string, entry): boolean {
    if (!scope) return true
    const owner = entry?.account || scopeOfRoom(chatId)
    return sameLogin(owner, { ...scope, selfId: deps.bot?.()?.selfId })
  }

  function chatOfSession(sessionId: string): string {
    const key = sessionKey(sessionId)
    const live = sessionToChat.get(key)
    const login = deps.sessionAccounts?.get(key)
    if (live && (!login || deps.bot?.()?.selfId === login)) return live
    return findSession(key)?.chatId || ''
  }

  function findSession(key: string): { chatId: string; persona: string } | null {
    for (const [chatId, entry] of Object.entries<any>(map().chats || {})) {
      if (!ownRoom(chatId, entry) || !mappedIds(entry).some((sid) => sessionKey(sid) === key))
        continue
      const mode = Object.keys(entry.sessions || {}).find(
        (m) => sessionKey(entry.sessions[m]) === key,
      )
      const persona =
        entry.personas?.[mode]?.id || entry.personaId || getConfig().persona?.current || ''
      sessionPersona.set(key, persona)
      return { chatId, persona }
    }
    return null
  }

  // Principals whose input the session has taken this turn. DSH lists a step's tools before
  // that step's input lands, so until then the senders the turn is about to take. Turn end
  // moves the next turn's senders in, or nobody.
  function turnPrincipals(sessionId: string): string[] {
    const st = turnState.get(sessionKey(sessionId))
    if (!st) return []
    if (st.accepted) return [...st.accepted]
    return [...new Set([...(st.senders || []), ...(st.authoritySenders || [])].map(String))]
  }

  // For tool lists only; execution checks the accepted set. Before anything is accepted, the
  // senders the turn is about to accept. Between turns, the person a private chat is with.
  function visiblePrincipals(sessionId: string): string[] {
    const st = turnState.get(sessionKey(sessionId))
    if (st?.accepted?.size) return [...st.accepted]
    const pending = [...new Set([...(st?.senders || []), ...(st?.authoritySenders || [])].map(String))]
    if (pending.length) return pending
    const chatId = chatOfSession(sessionId)
    return isPrivateRoom(chatId) ? [String(userOf(chatId))] : []
  }

  const ownerLike = (sessionId: string) => (u: string) =>
    u === OPERATOR || isOwner(getConfig(), u, { chatId: chatOfSession(sessionId) })

  // For acting, not listing: everyone whose input this turn has actually taken is an owner.
  function acceptedFromOwner(sessionId: string): boolean {
    const all = [...(turnState.get(sessionKey(sessionId))?.accepted || [])]
    return all.length > 0 && all.every(ownerLike(sessionId))
  }

  function turnHasOwner(sessionId: string): boolean {
    return turnPrincipals(sessionId).some(ownerLike(sessionId))
  }

  function turnSenders(sessionId: string): string[] {
    return [...(turnState.get(sessionKey(sessionId))?.senders || [])]
  }

  function turnSendersAllOwner(sessionId: string): boolean {
    const all = turnPrincipals(sessionId)
    return all.length > 0 && all.every(ownerLike(sessionId))
  }

  function turnDirectFromOwner(sessionId: string): boolean {
    const st = turnState.get(sessionKey(sessionId))
    const uid = String(st?.directRequester?.uid || '')
    return Boolean(uid && turnPrincipals(sessionId).includes(uid) && ownerLike(sessionId)(uid))
  }

  function levelOfSession(key: string): string {
    const live = mounted.get(key)?.level
    if (live) return live
    const chatId = findSession(key)?.chatId
    return (chatId && map().chats?.[chatId]?.level) || ''
  }

  function personaOf(sessionId: string): string {
    const key = sessionKey(sessionId)
    return sessionPersona.get(key) || findSession(key)?.persona || ''
  }

  function hubBusy(): boolean {
    return (
      [...busy.keys()].some(isBusy) ||
      running.size > 0 ||
      systemStarting.size > 0 ||
      [...turnState.values()].some((st: any) => st.system && st.system.timedOutAt == null)
    )
  }

  function isOwnedSession(sessionId: string): boolean {
    if (chatOfSession(sessionId)) return true
    return mounted.has(sessionKey(sessionId))
  }

  return {
    chatOfSession,
    findSession,
    turnPrincipals,
    visiblePrincipals,
    levelOfSession,
    turnHasOwner,
    turnSenders,
    turnSendersAllOwner,
    turnDirectFromOwner,
    acceptedFromOwner,
    personaOf,
    hubBusy,
    isOwnedSession,
  }
}
