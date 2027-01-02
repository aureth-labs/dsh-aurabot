import test from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { writeFileSync } from 'node:fs'
import { tempV2Dir } from '../helpers/v2-data.js'
import { createFakeDsh } from '../helpers/fake-dsh.js'
import { modelProxy } from '../../src/core/llm/usage/proxy.ts'

test('请求日志只向当前宿主所有者提供，清空须确认，连接失效后无法查看', async t => {
  const root = tempV2Dir(join(tmpdir(), 'aurabot-requests-'))
  process.env.AURABOT_DATA_DIR = root
  process.env.AURABOT_WORKSPACE = join(root, 'workspace')
  writeFileSync(join(root, 'config.json'), JSON.stringify({ enabled: true, setupDone: true }))
  const fake = createFakeDsh({})
  t.after(() => fake.dispose())
  const controller = new AbortController()
  let kind = 'owner'
  fake.ctx.provide('connection', {
    admit: () => ({ peer: { principal: { kind }, signal: controller.signal } }),
  })
  const { apply } = await import('../../packages/app/index.ts')
  const api = apply(fake.ctx)
  await api.ready
  const path = '/logs/requests'
  const request = async (suffix = '', data) => (await fake.call(path + suffix, data)).json()
  const proxy = modelProxy({ async *stream() {
    yield { type: 'text-delta', text: 'owner-only reply' }
  } }, { module: '测试请求日志', model: 'local-model' })
  const invoke = () => Array.fromAsync(proxy.stream({ system: 'owner-only prompt' }))
  await invoke()
  const list = await request()
  assert.equal(list.ok, true, list.message)
  assert.doesNotMatch(JSON.stringify(list), /owner-only/)
  const row = list.rows.find(row => row.model === 'local-model')
  assert.ok(row)
  const where = '?id=' + row.id
  const { detail } = await request(where)
  assert.equal(detail.body.system, 'owner-only prompt')
  assert.equal(detail.reply, 'owner-only reply')
  assert.equal((await request('?revision=' + list.revision)).rows, undefined)
  kind = 'guest'
  for (const result of [await request(), await request(where), await request('/clear', { confirm: true })]) {
    assert.equal(result.ok, false)
    assert.doesNotMatch(JSON.stringify(result), /local-model|owner-only/)
  }
  kind = 'owner'
  assert.equal((await request('/clear')).ok, false)
  assert.equal((await request('/clear', { confirm: 'true' })).ok, false)
  assert.equal((await request(where)).detail.id, row.id)
  assert.equal((await request('/clear', { confirm: true })).ok, true)
  assert.equal((await request(where)).ok, false)
  assert.deepEqual((await request()).rows, [])
  await invoke()
  controller.abort()
  assert.equal((await request()).ok, false)
})
