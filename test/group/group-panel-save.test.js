import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createFakeDsh } from '../helpers/fake-dsh.js'
import { runBuiltin } from '../helpers/community-command-functions.js'
import { cleanupDir } from '../helpers/cleanup.js'

let fake, app, dir
const G = '30000003'
const key = JSON.stringify(['qq', 'group', G])
const groupMsg = {
  kind: 'group',
  chatId: `group:${G}#qq/adapter-onebot`,
  groupId: G,
  userId: '10000001',
}
const save = async (body) => (await fake.call('/save', body)).json()
const snapshot = () => structuredClone(app.getConfig())
const command = (name) =>
  runBuiltin(name.replace(/^\//, ''), '', groupMsg, {
    getConfig: app.getConfig,
    setConfig: app.setConfig,
    commands: () => [],
  })
before(async () => {
  dir = mkdtempSync(join(tmpdir(), 'aurabot-group-save-'))
  process.env.AURABOT_DATA_DIR = dir
  process.env.AURABOT_WORKSPACE = join(dir, 'workspace')
  writeFileSync(
    join(dir, 'config.json'),
    JSON.stringify({
      enabled: false,
      setupDone: true,
      owners: [{ platform: 'qq', userId: '10000001' }],
      voice: { enabled: false },
      onebot: {},
    }),
  )
  fake = createFakeDsh({
    brain: async () => {
      throw new Error('设置保存不应开启对话')
    },
  })
  app = (await import('../../packages/app/index.ts')).apply(fake.ctx)
  await app.ready
})
after(async () => {
  fake?.dispose()
  await app?.dispose?.()
  cleanupDir(dir)
})

test('面板草稿早于 /quiet：整次保存拒绝，不写其他字段', async () => {
  await command('/normal')
  const old = snapshot()
  await command('/quiet')
  const quiet = snapshot()
  const r = await save({
    chatRooms: old.chatRooms,
    approvalTimeoutSec: 600,
    _groupSettingsBase: { chatRooms: old.chatRooms },
  })
  assert.equal(r.ok, false)
  assert.equal(r.code, 'group_settings_conflict')
  assert.deepEqual(app.getConfig(), quiet)
  assert.match(r.message, /读取最新设置/)
})
test('其他页面不携带未改的群设置：不妨碍 /quiet，也可保存其他项', async () => {
  const rooms = snapshot().chatRooms
  assert.notEqual((await save({ approvalTimeoutSec: 600 })).ok, false)
  assert.deepEqual(app.getConfig().chatRooms, rooms)
  assert.equal(app.getConfig().approvalTimeoutSec, 600)
})
test('基线匹配可改窗口接话，空 overrides 可恢复继承；元数据不入配置', async () => {
  let base = snapshot().group
  let r = await save({
    group: { ...base, overrides: { [G]: { proactiveEnabled: false, engagedEnabled: true } } },
    _groupSettingsBase: { group: base },
  })
  assert.notEqual(r.ok, false)
  assert.equal(app.getConfig().group.overrides[G].engagedEnabled, true)
  assert.equal(Object.hasOwn(app.getConfig(), '_groupSettingsBase'), false)
  base = snapshot().group
  r = await save({ group: { ...base, overrides: {} }, _groupSettingsBase: { group: base } })
  assert.notEqual(r.ok, false)
  assert.deepEqual(app.getConfig().group.overrides, {})
})
test('拒绝过时的旁听设置，也不写同次群改动', async () => {
  const old = snapshot()
  assert.equal((await save({ memory: { passiveGroups: [G] } })).code, 'obsolete_group_settings')
  const current = snapshot()
  const r = await save({
    group: { ...old.group, proactiveEnabled: false },
    memory: { passiveGroups: [] },
    _groupSettingsBase: { group: old.group, passiveGroups: old.memory.passiveGroups },
  })
  assert.equal(r.code, 'obsolete_group_settings')
  assert.deepEqual(app.getConfig(), current)
})
test('改接话不重新引入旧名单', async () => {
  const base = snapshot().group
  const r = await save({
    group: { ...base, proactiveEnabled: false },
    _groupSettingsBase: { group: base },
  })
  assert.notEqual(r.ok, false)
  assert.equal(snapshot().memory.passiveGroups, undefined)
})
test('读取最新设置后可继续保存，/chatty /normal 仍可覆盖新开关', async () => {
  const base = snapshot()
  assert.notEqual(
    (
      await save({
        group: { ...base.group, engagedEnabled: true },
        _groupSettingsBase: { group: base.group },
      })
    ).ok,
    false,
  )
  await command('/chatty')
  assert.equal(app.getConfig().chatRooms[key].group.proactiveEnabled, true)
  await command('/normal')
  assert.equal(app.getConfig().chatRooms[key], undefined)
  assert.equal(fake.agents.size, 0)
})
test('旧版和模块不带基线的局部保存继续可用', async () => {
  const r = await save({ group: { overrides: { [G]: { engagedEnabled: true } } } })
  assert.notEqual(r.ok, false)
  assert.equal(app.getConfig().group.overrides[G].engagedEnabled, true)
})

test('过时的群设置无法同时写入总开关或名单', async () => {
  const before = snapshot()
  for (const value of [[G], null, ['非法|字符'], ['30000003/../40000004']]) {
    for (const patch of [{ memory: { passiveGroups: value } }, { group: { moduleOnlyGroups: value } }, { group: { disabledGroups: value } }]) {
      const r = await save({ ...patch, enabled: !before.enabled })
      assert.equal(r.code, 'obsolete_group_settings')
      assert.deepEqual(snapshot(), before)
    }
  }
})

test('旧草稿不能撤销其他入口在根过滤器中放行的群', async () => {
  const old = snapshot()
  const access = { ...old.inboundAccess, groups: [{ platform: 'qq', id: G }] }
  app.setConfig({ ...old, inboundAccess: access })
  const current = snapshot()
  assert.notDeepEqual(current.inboundAccess, old.inboundAccess)
  const r = await save({ inboundAccess: old.inboundAccess, _groupSettingsBase: { inboundAccess: old.inboundAccess } })
  assert.equal(r.code, 'group_settings_conflict')
  assert.deepEqual(snapshot(), current)
})
