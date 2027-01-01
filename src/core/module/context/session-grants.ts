import { randomUUID } from 'node:crypto'
import { dataDir, readJson, writeJson } from '../../store/index.ts'
import { isOwnerOf } from '../../config/owners.ts'

// Kept outside editable plugin configuration. A revoked grant cannot revive
// an in-flight turn even if the same plugin is immediately re-authorized.
type Grant = {
  id: string; plugin: string; pluginId: string; adapterId: string
  platform: string; botId: string; selfId: string; userId: string; tools: string[]
}
const file = () => dataDir('session-grants.json')
let cached: { path: string; rows: Grant[] } | undefined
export function sessionGrants(): readonly Grant[] {
  const path = file()
  if (cached?.path !== path) {
    const rows = readJson(path, [])
    cached = { path, rows: Array.isArray(rows) ? rows.filter(r => r?.id && Array.isArray(r.tools)) : [] }
  }
  return cached.rows
}

export function updateSessionGrant(mods, bots, cfg, input) {
  const { platform, botId, selfId, userId, plugin, pluginId, remove } = input
  let rows = sessionGrants().slice()
  if (remove) {
    rows = rows.filter(r => r.id !== remove)
  } else {
    const bot = bots.get(botId, platform)
    const adapterId = mods.adapterUuid(platform, botId)
    if (!bot || bot.status !== 'online' || !selfId || bot.selfId !== selfId || !adapterId)
      throw Error('请先连接目标机器人并刷新页面')
    if (!pluginId || mods.pluginUuid(plugin) !== pluginId) throw Error('请先启用该插件并刷新列表')
    if (!userId || input.channelId || !isOwnerOf(cfg, userId, platform, botId))
      throw Error('仅允许绑定当前机器人的主人私聊')
    const tools = [...new Set<string>(String(input.tools || '').split(/[\s,，]+/).filter(Boolean))]
    if (tools.length > 32 || tools.some(n => !/^[a-zA-Z0-9_-]{1,100}$/.test(n)))
      throw Error('请填写具体的宿主工具名称，用逗号隔开')
    rows = rows.filter(r => !(r.plugin === plugin && r.platform === platform && r.botId === botId && r.userId === userId))
    rows.push({ id: randomUUID(), plugin, pluginId, adapterId, platform, botId, selfId, userId, tools })
  }
  writeJson(file(), rows)
  cached = { path: file(), rows }
}

export function sessionGrant(mods, cfg, caller, bot, target) {
  if (!caller || caller.stopped || !mods?.pluginUuid || target.type !== 'private' ||
      !isOwnerOf(cfg, target.id, bot.platform, bot.id)) return
  return sessionGrants().find(r => r.plugin === caller.key && r.pluginId === mods.pluginUuid(caller.key) &&
    r.userId === target.id && r.botId === bot.id && r.platform === bot.platform && r.selfId === bot.selfId &&
    r.adapterId === mods.adapterUuid(bot.platform, bot.id))
}
