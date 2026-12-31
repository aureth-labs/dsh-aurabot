import { test } from 'node:test'
import assert from 'node:assert/strict'
import { connectionOwners, onlineOwnerTargets } from '../../src/core/bot/owner-targets.ts'
import { ownerTargets } from '../../packages/modules/purpose/owners.ts'

const owner = { platform: 'telegram', botId: 'tg', userId: '42' }
const bot = { platform: 'telegram', id: 'tg', selfId: '100', status: 'online' }
const targets = (account) =>
  ownerTargets({ root: { config: { owners: [owner] } }, bots: { list: () => [account] } })

test('主动搭话忽略断开或尚未取得身份的账号', () => {
  assert.deepEqual(targets({ ...bot, status: 'offline' }), [])
  assert.deepEqual(targets({ ...bot, selfId: '' }), [])
})
test('主动搭话识别在线非 QQ 适配器的主人', () => {
  assert.deepEqual(targets(bot), [{ platform: 'telegram', botId: 'tg', type: 'private', id: '42' }])
  assert.deepEqual(targets({ ...bot, id: 'other' }), [])
})

test('绑定页面、主动私聊和定时任务一致隔离新实例，同时保留旧版未分实例的主人', () => {
  const shared = { platform: bot.platform, userId: '@legacy:example.org', role: 5 }
  const admin = { ...owner, role: 4 }
  const config = { owners: [shared, admin], modules: { telegram: { instanceBotIds: ['tg'] } } }
  const ctx = { root: { config }, bots: { list: () => [bot] } }
  assert.deepEqual(connectionOwners({ owners: config.owners }, { ...bot, instanceScoped: true }), [admin])
  assert.deepEqual(connectionOwners(config, bot), [admin])
  assert.deepEqual(ownerTargets(ctx), onlineOwnerTargets(config, [bot]))
  assert.deepEqual(ownerTargets(ctx).map(t => t.id), [admin.userId])
  assert.deepEqual(onlineOwnerTargets(config, [{ ...bot, id: 'legacy' }]).map(t => t.id), [shared.userId])
  config.owners = [shared]
  assert.deepEqual(ownerTargets(ctx), [])
})
