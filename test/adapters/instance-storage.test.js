import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, writeFileSync, existsSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { tempV2Dir } from '../helpers/v2-data.js'
import { cleanupDir } from '../helpers/cleanup.js'
import { stickerPanel } from '../../packages/modules/stickers/panel.ts'
import { stickerLibraries, libraryDir } from '../../packages/modules/stickers/library.ts'
import { normalize } from '../../src/core/config/state/normalize.ts'
import { readSettings, writeSettings, backupSettings } from '../../src/core/config/state/files.ts'
import { boundPersona } from '../../src/persona/bindings.ts'
import { createSessionStore } from '../../packages/modules/chat/store/sessions.ts'
import { sessionKey } from '../../packages/modules/chat/context/context.ts'

function isolate(t) {
  const folder = tempV2Dir(join(tmpdir(), 'ab-profiles-'))
  const prev = process.env.AURABOT_DATA_DIR
  process.env.AURABOT_DATA_DIR = folder
  t.after(() => {
    if (prev === undefined) delete process.env.AURABOT_DATA_DIR
    else process.env.AURABOT_DATA_DIR = prev
    cleanupDir(folder)
  })
  return folder
}

test('两个相同配置落盘，换号和切模式不改变实例 UUID、人格、频道或另一实例', t => {
  isolate(t)
  const ids = [randomUUID(), randomUUID()]
  const keys = ids.map(id => 'adapter-onebot@' + id)
  const cfg = normalize({
    modules: { 'adapter-onebot': { enabled: true, baseDisabled: true, instanceBotIds: keys } },
    ext: { 'adapter-onebot': {
      connectionMode: 'notrainmeow',
      instances: ids.map(id => ({ id, enabled: true, config: { selfId: '100', wsToken: 'fixture' } })),
    } },
    persona: { current: 'root-card', bindings: keys.map((botId, i) => ({ botId, platform: 'qq', persona: 'card' + i })) },
    adapterRanges: Object.fromEntries(keys.map((key, i) => [key, {
      mode: 'allow', channels: [String(123 + i)], private: false,
    }])),
  })
  writeSettings(cfg, normalize({}))
  const before = normalize(readSettings())
  const next = structuredClone(before)
  const rows = next.ext['adapter-onebot'].instances
  assert.deepEqual(rows.map(row => row.config.connectionMode), ['external', 'external'])
  Object.assign(rows[0].config, { selfId: '101', connectionMode: 'notrainmeow' })
  writeSettings(next, before)
  const after = normalize(readSettings())
  assert.deepEqual(after.adapterRanges, cfg.adapterRanges)
  assert.deepEqual(after.ext['adapter-onebot'].instances, rows)
  const mapping = backupSettings().$pluginInstances
  for (const [i, id] of ids.entries()) {
    assert.equal(mapping.find(row => row.instance === id).uuid, id)
    for (const type of ['private', 'group'])
      assert.equal(boundPersona(after, { platform: 'qq', botId: keys[i], type, id: 'same' }), 'root-card')
  }
})

test('旧外置表情库仅由对应实例接管，换号不重建，旧内置库保留原位', t => {
  const dir = isolate(t)
  const bot = { platform: 'qq', id: 'adapter-onebot', selfId: '100' }
  const path = (id, login) => join(dir, 'accounts', libraryDir('qq', id, login))
  const old = path(bot.id, bot.selfId)
  const retired = path('adapter-onebot-notrainmeow', bot.selfId)
  for (const home of [old, retired]) {
    mkdirSync(home, { recursive: true })
    writeFileSync(join(home, 'fixture.txt'), 'keep')
  }
  const libs = stickerLibraries({
    dataDir: (...parts) => join(dir, ...parts), scope: { isActive: true },
    root: { config: {} }, on() {}, get() {}, bots: { get: () => bot },
  })
  libs.of(bot)
  assert.equal(existsSync(old), false)
  assert.ok(existsSync(join(path(bot.id), 'fixture.txt')))
  assert.ok(existsSync(join(retired, 'fixture.txt')))
  bot.selfId = '101'
  libs.of(bot)
  assert.ok(existsSync(join(path(bot.id), 'fixture.txt')))
  assert.equal(libs.pick(bot.id, 'qq', '100'), undefined)
  for (const store of libs.stores()) store.dispose()
})

test('旧表情库页面的请求不能误删当前实例的素材', async () => {
  const handlers = new Map()
  const register = (route, fn) => handlers.set(route, fn)
  let removed = 0
  stickerPanel({ server: { get: register, post: register, query: req => req, body: async () => ({ md5: 'old' }) } }, {
    pick: () => ({ id: 'b' }),
    of: () => ({ remove: () => ++removed }),
  })
  const remove = handlers.get('/sticker/delete')
  await assert.rejects(remove({ profileId: 'old-profile' }), /重新选择/)
  assert.equal(removed, 0)
  await remove({ platform: 'qq', botId: 'b' })
  assert.equal(removed, 1)
})

test('拒绝批次在重启后仍被过滤，新会话成功只清计数，迟到回执不能断开新会话', t => {
  isolate(t)
  const scope = { platform: 'qq', botId: 'adapter-onebot@' + randomUUID() }
  const chat = 'group:22#qq/' + scope.botId
  const open = () => createSessionStore({ scope, getConfig: () => normalize({}) })
  const first = open()
  first.updateMap((state) => {
    state.chats[chat] = { sessionId: 'bad' }
    return true
  })
  const batch = { ids: ['10', '11'], evidence: ['e1', 'e2'] }
  const peer = createSessionStore({ scope: { ...scope, botId: 'second' }, getConfig: () => normalize({}) })
  assert.equal(peer.excluded(chat, '11'), false)
  first.rejectInput(chat, sessionKey('bad'), batch)
  assert.equal(peer.excluded(chat, '11'), true, '已经打开的另一实例也必须立即过滤拒绝批次')
  const second = open()
  assert.equal(second.archiveNamespace('100'), first.archiveNamespace('100'))
  assert.notEqual(second.archiveNamespace('99'), first.archiveNamespace('100'))
  assert.deepEqual(second.rejection(chat), { ...batch, failures: 1 })
  assert.deepEqual(second.filterHistory(chat, [{ id: '9' }, { id: '10' }, { id: '11' }]), [{ id: '9' }])
  const restored = second.map()
  assert.equal(restored.chats[chat], undefined)
  second.updateMap((state) => {
    state.chats[chat] = { sessionId: 'good' }
    return true
  })
  assert.equal(second.rejectInput(chat, sessionKey('bad'), batch), undefined)
  second.accepted(chat, sessionKey('good'))
  assert.deepEqual(open().rejection(chat), { ...batch, failures: 0 })
  assert.deepEqual(peer.rejection(chat), { ...batch, failures: 0 })
})
