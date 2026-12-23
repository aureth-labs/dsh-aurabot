import test from 'node:test'
import assert from 'node:assert/strict'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { mkdirSync, writeFileSync } from 'node:fs'
import { setTimeout as delay } from 'node:timers/promises'
import { tempV2Dir } from '../helpers/v2-data.js'
import { createFakeDsh } from '../helpers/fake-dsh.js'
import { loadConfig } from '../../src/core/config/index.ts'

test('空档案只装入框架预设，按分组添加、删除本地配置，沙盒分别停用人格、聊天、模型', async (t) => {
  const dir = tempV2Dir(join(tmpdir(), 'canvas-clean-'))
  const plugins = join(dir, '..', 'plugins')
  const repo = join(plugins, 'example', 'demo')
  const folder = join(repo, 'data/modules/probe')
  mkdirSync(join(repo, '.git'), { recursive: true })
  mkdirSync(folder, { recursive: true })
  writeFileSync(
    join(folder, 'package.json'),
    JSON.stringify({
      name: 'probe',
      type: 'module',
      main: 'index.mjs',
      aurabot: { api: 3 },
    }),
  )
  writeFileSync(
    join(folder, 'index.mjs'),
    "import { Schema } from 'aurabot'\nexport const reusable = true\nexport const config = Schema.object({ token: Schema.string().required() })\nexport function apply(){throw Error('不应被调用')}",
  )
  const env = {
    AURABOT_DATA_DIR: dir,
    AURABOT_WORKSPACE: join(dir, '..', 'ws'),
    AURABOT_DEV: '1',
    AURABOT_DEV_PLUGINS: plugins,
  }
  for (const [k, v] of Object.entries(env)) {
    const old = process.env[k]
    process.env[k] = v
    t.after(() => {
      if (old == null) delete process.env[k]
      else process.env[k] = old
    })
  }
  const seen = []
  const fake = createFakeDsh({
    brain: async ({ persona }) => {
      seen.push(persona)
      return '<message>好的</message>'
    },
  })
  t.after(() => fake.dispose())
  const app = (await import('../../packages/app/index.ts')).apply(fake.ctx)
  await app.ready
  const call = async (route, body) =>
    (await fake.call(route, body, { 'content-type': 'application/json' })).json()
  const tree = () => call('/modules/tree')
  const list = async () => (await call('/modules')).list
  const debug = () => JSON.stringify(fake.logs.slice(-12))
  const wait = async (fn) => {
    for (let n = 0; n < 120; n++) {
      if (await fn()) return
      await delay(100)
    }
    assert.fail(debug())
  }
  const initial = await tree()
  const root = initial.rootId
  const ids = initial.instances.map((row) => row.moduleId)
  for (const id of ['hook', 'http', 'llm', 'persona', 'chat', 'adapter-sandbox'])
    assert.ok(ids.includes(id), id + JSON.stringify(ids))
  for (const id of ['server-satori', 'imagegen', 'video', 'song', 'example/probe'])
    assert.ok(!ids.includes(id), id)
  assert.equal(loadConfig().ext.http.mode, 'direct')
  assert.equal(loadConfig().ext.http.githubProxy, true)
  const probe = (await list()).find((row) => row.localDevelopment)
  assert.ok(probe, debug())
  assert.equal(probe.configured, false)
  assert.equal(probe.running, null)
  assert.equal(probe.settings[0].key, 'token')
  const change = async (change) => {
    const result = await call('/modules/tree/edit', { revision: (await tree()).revision, change })
    assert.equal(result.ok, true, result.message)
  }
  const persona = initial.instances.find(row => row.moduleId === 'persona')
  await change({ type: 'reload', id: persona.id })
  assert.ok((await list()).find(row => row.id === 'persona').services.includes('persona'))
  await change({ type: 'add', label: '测试', parentId: root })
  const groupId = (await tree()).groups.find((g) => g.label === '测试').id
  await change({ type: 'instance', moduleId: probe.id, groupId })
  await change({ type: 'instance', moduleId: probe.id, groupId })
  const remove = async (id, remaining = 0) => {
    const current = await tree()
    const item = current.instances.find(
      (row) => row.moduleId === id && (!remaining || !row.instance),
    )
    assert.ok(item, id)
    if (id === probe.id) assert.equal(item.groupId, groupId)
    const removed = await call('/modules/instance/remove', {
      id,
      uuid: item.id,
      instance: item.instance,
      revision: current.revision,
    })
    assert.equal(removed.ok, true, removed.message)
    const after = (await tree()).instances.filter((row) => row.moduleId === id)
    assert.equal(after.length, remaining)
    assert.ok(!after.some((row) => row.id === item.id))
  }
  await remove(probe.id, 1)
  assert.equal(loadConfig().ext[probe.id].instances.length, 1)
  await remove(probe.id)
  await remove('voice')
  const set = async (modules) => {
    const change = await call('/save', { modules, chat: { maxInputWaitSec: 1 } })
    assert.equal(change.ok, true, change.message)
  }
  const reversible = ['stickers', 'gallery', 'mood', 'memory', 'purpose', 'autotelic']
  for (const enabled of [false, true]) {
    await set(Object.fromEntries(reversible.map((id) => [id, { enabled }])))
    const entries = await list()
    for (const id of reversible) {
      const entry = entries.find((item) => item.id === id)
      assert.equal(entry?.enabled, enabled, id)
      assert.equal(!!entry?.running, enabled, id + ' ' + entry?.error)
    }
  }
  await set({ persona: { enabled: false } })
  assert.equal(fake.variables.get('aurabot_persona')(), '')
  let state
  await wait(async () => (state = await call('/sandbox/status')).connected)
  const send = async (text) => {
    const res = await fetch(state.url + '/_sandbox/send', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ kind: 'private', userId: '10001', userName: 'A', text }),
    })
    assert.ok(res.ok)
  }
  await send('没有人格')
  await wait(() => seen.length)
  assert.equal(seen[0], '')
  await set({ persona: { enabled: true }, chat: { enabled: false } })
  assert.ok(fake.variables.get('aurabot_persona')())
  const requests = []
  fake.ctx.llm.stream = async function* (request) {
    requests.push(request)
    yield { type: 'text-delta', text: '单次回答' }
    yield { type: 'finish', reason: { kind: 'stop' } }
  }
  await send('普通问答')
  const messages = async () =>
    JSON.stringify((await (await fetch(state.url + '/_sandbox/state')).json()).messages)
  await wait(async () => (await messages()).includes('单次回答'))
  assert.equal(requests.at(-1).messages.length, 1)
  await set({ llm: { enabled: false }, chat: { enabled: true } })
  assert.ok((await call('/models')).list.length)
  await send('没有模型')
  await wait(() => JSON.stringify(fake.logs).includes('没有可响应的模型'))
  assert.equal(seen.length, 1)
  await set({ llm: { enabled: true } })
  await send('再次开启模型')
  await wait(() => seen.length === 2)
  assert.ok(seen[1])
  assert.ok(
    !(await tree()).instances.some((row) => row.moduleId === 'voice' || row.moduleId === probe.id),
  )
})
