import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { tempV2Dir } from '../helpers/v2-data.js'
import { createFakeDsh } from '../helpers/fake-dsh.js'
import { prepareStorage } from '../../src/core/store/layout.ts'
import { canvasTree, writeSettings } from '../../src/core/config/state/files.ts'
import { savePersona } from '../../src/persona/personas.ts'
import { provideChatPolicy, policyContributor } from '../../src/core/module/kernel/chat-policy.ts'

test('策略只在 scoped 实例启动时注册一次，配置快照不可变，旧回合不接收新一代工具', () => {
  const rec = () => ({ key: 'policy', def: { scoped: true }, exports: null })
  const model = { provider: 'fake', model: 'one' }
  assert.throws(() => provideChatPolicy({ ...rec(), def: {} }, { model }), /scoped/)
  assert.throws(() => provideChatPolicy({ ...rec(), exports: {} }, { model }), /启动/)
  assert.throws(() => provideChatPolicy({ ...rec(), stopped: true }, { model }), /启动/)
  for (const bad of [{}, { model: {} }, { model: { ...model, reasoningEffort: 'extra' } },
    { personaId: '../unsafe' }, { model, extra: true }])
    assert.throws(() => provideChatPolicy(rec(), bad))
  const previous = rec()
  provideChatPolicy(previous, { model })
  model.model = 'changed'
  assert.equal(previous.chatDefaults.values.model.model, 'one')
  assert.throws(() => provideChatPolicy(previous, { model }), /一次/)
  const where = { modelInstance: previous.key, modelGeneration: previous.chatDefaults.generation }
  const current = rec()
  provideChatPolicy(current, { model })
  assert.ok(policyContributor(previous, where))
  assert.ok(!policyContributor(current, where))
})

test('社区策略在沙盒按分组顺序提供人格、模型、工具和提示词，不借用根模型覆盖', async t => {
  const previous = process.env.AURABOT_DATA_DIR
  const root = tempV2Dir(join(tmpdir(), 'canvas-community-policy-'))
  process.env.AURABOT_DATA_DIR = root
  const calls = []
  const fake = createFakeDsh({ brain: async ({ persona, ctxText, toolNames, callTool }) => {
    const tools = toolNames.filter(name => name.startsWith('aura-tool-policy_lookup'))
    const answer = tools.length === 1 && await callTool(tools[0], {})
    calls.push({ persona, ctxText, tools, answer })
    return '<message>已收到</message>'
  } })
  t.after(async () => {
    await fake.dispose()
    if (previous === undefined) delete process.env.AURABOT_DATA_DIR
    else process.env.AURABOT_DATA_DIR = previous
  })
  fake.ctx.llm.listModels = async () => ['fake-1', 'model-a', 'model-b', 'root-api'].map(id => ({ id, name: id }))
  prepareStorage()
  const name = 'custom-policy'
  const folder = join(root, 'data', 'modules', name)
  mkdirSync(folder, { recursive: true })
  writeFileSync(join(folder, 'package.json'), JSON.stringify({
    name, type: 'module', main: 'index.mjs', aurabot: { api: 3 },
  }))
  writeFileSync(join(folder, 'index.mjs'), `
    import { Schema } from 'aurabot'
    export const scoped = true
    export const reusable = true
    export const Config = Schema.object({ role: Schema.string() })
    export function apply(ctx, config) {
      const role = config.role
      ctx.chat.providePolicy({ personaId: role, model: { provider: 'fake', model: 'model-' + role } })
      ctx.prompt.section('identity', '分组提示-' + role)
      ctx.tool({ name: 'policy_lookup', description: '查询当前分组标记',
        execute: () => ({ ok: true, role }) })
    }
  `)
  for (const id of ['home', 'a', 'b']) savePersona(id, { name: id, body: '分组人格-' + id })
  const instance = config => [{ id: 'b', enabled: true, detached: true, config }]
  const match = (field, value) => ({ rule: { field, op: 'eq', value } })
  writeSettings({
    enabled: true, ownerLevel: 'full', owners: [{ platform: 'sandbox', userId: '10001' }],
    modules: { [name]: { enabled: true }, filter: { enabled: true },
      chat: { enabled: true }, persona: { enabled: true }, llm: { enabled: true } },
    persona: { current: 'home' },
    ext: {
      [name]: { role: 'a', instances: instance({ role: 'b' }) },
      filter: { ...match('platform', 'sandbox'), instances: instance(match('userId', '10001')) },
      persona: { personaId: 'home' },
    },
    chat: { maxInputWaitSec: 1 },
  }, {})
  const rootId = canvasTree().rootId
  const groups = {}
  const edit = change => canvasTree(change, canvasTree().revision)
  for (const label of ['a', 'b']) {
    const tree = edit({ type: 'add', parentId: rootId, label })
    const groupId = groups[label] = tree.groups.find(row => row.label === label).id
    for (const row of tree.instances.filter(row => [name, 'filter'].includes(row.moduleId) && (row.instance || 'a') === label))
      edit({ type: 'move', id: row.id, groupId })
  }
  const app = (await import('../../packages/app/index.ts')).apply(fake.ctx)
  await app.ready
  const debug = () => JSON.stringify(fake.logs.slice(-12))
  assert.ok(app.modules.running(name) && app.modules.running(name + '@b'), debug())
  let state
  for (let i = 0; i < 120; ++i) {
    state = (await fake.call('/sandbox/status')).json()
    if (state.connected) break
    await delay(100)
  }
  assert.ok(state.connected, debug())
  const bot = app.bots.list().find(row => row.platform === 'sandbox')
  const userId = '10001'
  const target = { platform: bot.platform, botId: bot.id, type: 'private', id: userId }
  app.modules.services.get('llm').config.model.set(target, bot.selfId, { provider: 'fake', model: 'root-api' })
  async function check(role, model) {
    const text = '分组验收' + calls.length
    const res = await fetch(state.url + '/_sandbox/send', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ kind: 'private', userId, userName: userId, text }),
    })
    assert.ok(res.ok)
    const turn = () => fake.turns.find(row => row.inputText.includes(text))
    for (let i = 0; i < 180 && !turn(); i++) await delay(100)
    assert.ok(turn(), debug())
    const seen = calls.at(-1)
    assert.match(seen.persona, new RegExp('分组人格-' + role))
    assert.deepEqual(seen.ctxText.match(/分组提示-[ab]/g) ?? [], role === 'home' ? [] : ['分组提示-' + role])
    assert.equal(seen.tools.length, role === 'home' ? 0 : 1)
    if (role !== 'home') assert.equal(seen.answer?.role, role, JSON.stringify(seen.answer))
    const actual = fake.agents.get(turn().sessionId).events.findLast(event => event.type === 'model/selection')
    assert.equal(actual?.data.model, model)
  }
  const change = edit => app.modules.changeGroup(edit, canvasTree().revision)
  await check('a', 'model-a')
  const inUse = (await fake.call('/persona/delete', { id: 'a' })).json()
  assert.equal(inUse.ok, false)
  assert.match(inUse.message, /分组策略/)

  await change({ type: 'move', id: groups.b, groupId: rootId, before: groups.a })
  await check('b', 'model-b')
  const cfg = app.getConfig()
  app.setConfig({ ...cfg, ext: { ...cfg.ext, [name]: { ...cfg.ext[name], role: 'b' } } })
  const active = () => app.modules.chatInstances()[0].policy({ bot, target, userId, type: 'private', platform: 'sandbox' })
  await change({ type: 'update', id: groups.b, enabled: false })
  for (let i = 0; i < 100 && active().model?.model !== 'model-b'; ++i) await delay(50)
  assert.equal(active().modelInstance, name)
  assert.equal(active().model?.model, 'model-b')
  assert.equal(active().personaId, 'b')
  await change({ type: 'update', id: groups.a, enabled: false })
  await check('home', 'root-api')
})
