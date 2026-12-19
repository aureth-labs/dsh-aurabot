import { fullHost, permits } from '../../../core/config/permissions.ts'
import { computerOf, directComputer } from '../../../core/config/computer.ts'
import { acceptsInbound } from '../../inbound/filter/global-access.ts'
import { roomOf, scopeOfRoom } from '../../../core/bot/room.ts'
import { isOwnerOf, ownerId } from '../../../core/config/owners.ts'

const scopeOf = (where) => {
  if (where?.platform && where?.botId)
    return { platform: String(where.platform), botId: String(where.botId) }
  return where?.chatId ? scopeOfRoom(where.chatId) : null
}
export const LEVELS = ['full', 'social', 'chat']

export function checkAllowed(cfg, msg) {
  const scope = scopeOf(msg) ?? { platform: msg.platform || '', botId: msg.botId || '' }
  const allowed = acceptsInbound(
    cfg.inboundAccess,
    { platform: scope.platform, id: scope.botId },
    {
      type: msg.kind,
      channelId: String(msg.groupId || msg.channelId || ''),
      userId: String(msg.userId || ''),
    },
  )
  if (
    msg.kind !== 'private' &&
    cfg.group?.disabledGroups?.includes(String(msg.groupId || msg.channelId))
  )
    return { allowed: false, reason: '群响应已关闭' }
  return { allowed, reason: allowed ? '允许响应' : '会话限制' }
}

export function groupResponseMode(cfg, groupId, where?) {
  const id = String(groupId)
  if (!checkAllowed(cfg, { ...where, kind: 'group', groupId: id }).allowed) return 'off'
  return (cfg.group?.moduleOnlyGroups || []).map(String).includes(id) ? 'modules' : 'chat'
}
export const GROUP_RESPONSE_LABELS = {
  off: '不响应群消息',
  modules: '仅模块',
  chat: '允许 AI 聊天',
}

export function shouldObserveGroup(cfg, msg) {
  return (
    cfg.enabled === true &&
    !cfg.debug &&
    cfg.memory?.enabled === true &&
    msg.kind === 'group' &&
    !checkAllowed(cfg, msg).allowed &&
    Array.isArray(cfg.memory.passiveGroups) &&
    cfg.memory.passiveGroups.includes(String(msg.groupId))
  )
}

export const GROUP_OWNER_TOOLS = ['off', 'owner', 'members']

export function groupOwnerTools(cfg, chat) {
  if (!chat || chat.kind !== 'group') return 'off'
  const mode = cfg?.group?.ownerTools
  if (mode !== 'owner' && mode !== 'members') return 'off'
  const list = (cfg?.group?.ownerToolsGroups || []).map(String).filter(Boolean)
  if (list.length && !list.includes(String(chat.groupId || ''))) return 'off'
  return mode
}

export function levelFor(cfg, chat) {
  if (chat.kind === 'private' && isOwner(cfg, chat.userId, chat)) {
    if (!fullHost(cfg) && cfg.ownerLevel !== 'chat') return 'social'
    const level = LEVELS.includes(cfg.ownerLevel) ? cfg.ownerLevel : 'full'
    // 'host': the owner's chat itself runs commands. Other levels never mount host tools.
    return level === 'full' && directComputer(computerOf(cfg, scopeOf(chat))) ? 'host' : level
  }

  if (chat.kind === 'group' && groupOwnerTools(cfg, chat) !== 'off' && fullHost(cfg)) return 'group-full'
  return 'social'
}

export function presetFor(level, _cfg, _chat?) {
  if (level === 'host') return 'aurabot-owner'
  if (level === 'group-full') return 'aurabot-group-owner'
  if (level !== 'full') return 'aurabot-social'
  // 保留既有预设 ID：隔离执行和不用电脑的主人私聊继续使用原会话。
  return 'aurabot-private-long'
}

// Who may hand local work to an isolated worker from this chat. The owner's chat
// with direct computer access spawns its own children instead.
export function workerAccess(cfg, chatId: string, user: string, rank: number): boolean {
  const room = roomOf(chatId)
  const scope = scopeOfRoom(chatId)
  if (!room || !scope || !cfg.enabled || !fullHost(cfg) || !permits(cfg, rank, 'chat') ||
      !permits(cfg, rank, 'tools')) return false
  const computer = computerOf(cfg, scope).mode
  if (computer === 'off') return false
  const owner = rank === 5 && isOwner(cfg, user, { chatId })
  const admin = rank === 4 && cfg.delegateAdminHost === true &&
    (['localRead', 'localSend', 'localWrite', 'web'] as const).every((k) => permits(cfg, rank, k))
  if (room.kind === 'private') return cfg.ownerLevel === 'full' && (owner ? computer === 'isolated' : admin)
  return groupOwnerTools(cfg, { kind: 'group', groupId: room.id }) !== 'off' && (owner || admin)
}

export function isOwner(cfg, userId, where?) {
  if (String(userId || '') === '') return false
  const scope = scopeOf(where)
  if (!scope) return String(userId) === String(ownerId(cfg) || '')
  return isOwnerOf(cfg, String(userId), scope.platform, scope.botId)
}

