import assert from 'node:assert/strict'
import test from 'node:test'
import { normalize } from '../../src/core/config/index.ts'
import { createExtraction } from '../../packages/modules/memory/engine/extract.ts'
import { createCompression } from '../../packages/modules/memory/engine/compress.ts'
import { createProfileViews } from '../../packages/modules/memory/engine/profile-views.ts'

const uid = '30000001'
const chatId = 'private:' + uid + '#qq/adapter-onebot'
const noop = () => {}

function setup() {
  const now = Date.now()
  const cfg = normalize({ enabled: true, owners: [{ platform: 'qq', userId: '10000001' }],
    memory: { enabled: true, shortTerm: false, dailyConsolidate: true } })
  const items = ['喜欢红茶', '经常散步', '会画画'].map((text, i) =>
    ({ id: 'f' + i, at: now - 86400000, source: 'auto', text, about: uid, chatId }))
  const state = { items, profiles: { [uid]: { text: ' ', name: '测试人' } }, dirtyProfiles: {} }
  const deps = {
    dayKey: (d = new Date()) => new Date(d).toISOString().slice(0, 10),
    shared: { forgetVersion: () => 1, closed: () => false, begin: noop, commit: noop, end: noop },
    isSelf: () => false, selfIds: () => new Set(), load: () => state, save: s => Object.assign(state, s),
    rememberedRow: () => true, rememberedItem: () => true, canProfile: () => true, personTags: () => [],
    currentForgetVersion: () => 0, getConfig: () => cfg, hub: {}, log: { info: noop, warn: noop, debug: noop },
    remembers: () => true, shortTermOf: () => '',
    generate: async req => req.usageTask === '更新人物卡' ? '喜欢红茶和画画。'
      : JSON.stringify({ facts: [], people: [{ qq: uid, style: '习惯用短句' }] }),
  }
  const { buildProfile } = createProfileViews(deps)
  return { now, state, extract: createExtraction(deps), ...createCompression({ ...deps, buildProfile }) }
}

test('#612 提取表达风格后仍需重建人物印象，完成后才移除待刷新标志', async () => {
  const { now, state, extract, refreshProfiles } = setup()
  state.dirtyProfiles[uid] = true
  const saved = await extract.extractLines(chatId, [
    { chatId, uid, who: '测试人', text: '我平时习惯用短句', t: now },
  ], noop, true)
  assert.ok(saved.ok, saved.message)
  assert.equal(state.profiles[uid].style, '习惯用短句')
  assert.equal(state.dirtyProfiles[uid], true)
  assert.equal(await refreshProfiles(now), 1)
  assert.equal(state.profiles[uid].text, '喜欢红茶和画画。')
  assert.equal(state.profiles[uid].style, '习惯用短句')
  assert.equal(state.dirtyProfiles[uid], undefined)
  assert.equal(await refreshProfiles(now + 1000), 0)
})

test('#612 修复已有空白人物卡，保留手工字段，排除群聊及推测', async () => {
  const { now, state, refreshProfiles } = setup()
  state.profiles[uid].ownerFields = ['text']
  assert.equal(await refreshProfiles(now), 0)
  state.profiles[uid].ownerFields = ['name']
  state.items[2].chatId = 'group:1#qq/adapter-onebot'
  assert.equal(await refreshProfiles(now), 0)
  state.items[2].chatId = chatId
  state.items[2].status = 'guess'
  assert.equal(await refreshProfiles(now), 0)
  state.items[2].status = 'fact'
  assert.equal(await refreshProfiles(now), 1)
  assert.equal(state.profiles[uid].name, '测试人')
  assert.equal(await refreshProfiles(now + 1000), 0)
})
