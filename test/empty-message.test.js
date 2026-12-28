import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { normalize } from '../src/core/config.js'
import { createHub } from '../src/chat/hub.js'
import { createFakeDsh } from './helpers/fake-dsh.js'

const OWNER = '10000001'
const BOT = '20000002'

function setup(t) {
  const dir = mkdtempSync(join(tmpdir(), 'aurabot-empty-message-'))
  process.env.AURABOT_DATA_DIR = dir
  const cfg = normalize({
    enabled: true,
    dryRun: true,
    ownerQQ: OWNER,
    botQQ: BOT,
    workspaceDir: join(dir, 'ws'),
    allow: { groups: [], private: [OWNER] },
    memory: { enabled: true },
    stickers: { collect: false },
    voice: { asr: true },
    merge: { enabled: false },
  })
  const hooks = []
  const calls = []
  const fake = createFakeDsh({ brain: async () => { throw Error('此测试不应调用模型') } })
  const hub = createHub({
    getConfig: () => cfg,
    dsh: fake.ctx,
    log: { debug() {}, info() {}, warn() {}, error() {} },
    onebot: { connected: true, call: async action => { calls.push(action); return {} } },
    hooks: { message: m => { hooks.push(m); return true }, poke: () => true },
  })
  t.after(() => { hub.dispose(); fake.dispose(); rmSync(dir, { recursive: true, force: true }) })
  const event = (extra = {}) => ({
    post_type: 'message',
    message_type: 'private',
    self_id: +BOT,
    user_id: +OWNER,
    message_id: 1,
    sender: { user_id: +OWNER, nickname: '主人' },
    message: [{ type: 'text', data: { text: '在吗' } }],
    raw_message: '在吗',
    ...extra,
  })
  return { hub, hooks, calls, fake, event, rows: () => hub.chatLogDays().flatMap(d => hub.chatLogOf(d)) }
}

test('空的 OneBot message 事件不作为用户消息处理', async t => {
  const s = setup(t)
  await s.hub.onMessage(s.event({ message_id: 2, message: [], raw_message: '' }))
  await s.hub.onMessage(s.event({ message_id: 3, message: '', raw_message: '' }))
  await s.hub.onMessage(s.event({ message_id: 4, message: [{ type: 'text', data: { text: '  ' } }], raw_message: '  ' }))
  assert.deepEqual(s.hooks, [])
  assert.deepEqual(s.calls, [])
  assert.deepEqual(s.rows(), [])
  assert.equal(s.fake.agents.size, 0)

  await s.hub.onMessage(s.event())
  assert.equal(s.hooks.length, 1)
  await s.hub.onMessage(s.event({ message_id: 5, message: [{ type: 'face', data: { id: '1' } }], raw_message: '[表情]' }))
  assert.equal(s.hooks.length, 2)
})
