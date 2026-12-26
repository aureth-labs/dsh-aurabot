export const PERM_LEVELS = ['owner'] as const
export const whitelistLevel = () => 'owner'
export { createMutes } from '../../chat/policy/mutes.ts'
export { chatSettingsKey, roomSettings, withRoomGroup } from '../../chat/policy/room-settings.ts'
export {
  GROUP_RESPONSE_LABELS,
  isOwner,
} from '../../chat/policy/rules/access.ts'
export {
  groupSettingsKey,
  isGroupSettingsId,
  planGroupSettings,
} from '../../chat/policy/rules/group-settings.ts'
import { readSettings as inspectSettings } from '../../chat/policy/rules/group-settings.ts'

// 旧版社区指令使用这两个只读字段展示会话限制。运行时只有根过滤器能决定放行。
export function readSettings(...args: Parameters<typeof inspectSettings>) {
  const result = inspectSettings(...args)
  const state = { ...result.state, response_mode: result.state.chat_whitelisted ? 'chat' : 'off', passive_memory: false }
  return { ...result, state }
}
export { DEFAULT_GROUP_POLICY, policyFor } from '../../chat/policy/rules/group.ts'
export { changePermissions, privatePermissionCatalog } from '../../chat/policy/rules/permission.ts'
export { isChatId } from '../bot/id.ts'
export { scopeOfRoom, targetOfRoom } from '../bot/room.ts'
export { chatEffortFor, chatKey, effortId, saveEffort } from '../config/chat-effort.ts'
export { ownerId } from '../config/owners.ts'
export { ownerAuthorizationRevision } from '../config/owner-authorization.ts'
