import test from 'node:test'
import assert from 'node:assert/strict'
import { setImmediate as drain } from 'node:timers/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { tempV2Dir } from '../helpers/v2-data.js'
import { qqBot, SCOPE } from '../helpers/hub.js'
import { normalize } from '../../src/core/config/index.ts'
import { createTransport } from '../../packages/app/runtime/transport.ts'
import { inboundOf } from '../../packages/adapters/qq/onebot-v11/src/inbound.ts'
import { emitAdapterMessage } from '../../src/core/message/satori/event.ts'

async function fixture(t) {
  const prev = process.env.AURABOT_DATA_DIR
  process.env.AURABOT_DATA_DIR = tempV2Dir(join(tmpdir(), 'qq-replay-'))
  const config = normalize({ enabled: true, owners: [{ ...SCOPE, userId: '10001' }],
    inboundAccess: { allBots: [SCOPE] } })
  const feed = [], turns = [], errors = []
  const transport = createTransport({
    getConfig: () => config,
    directory: { authority: () => 5, observe: async () => 5 },
    log: { info() {}, debug() {}, warn() {}, error: msg => errors.push(msg) },
    emit() {}, hasListeners: () => false, beforeMessage() {},
    onReceive: (_, m) => feed.push(m.messageId),
    respond: session => { turns.push([session.messageId, session.content]) },
  })
  let handle
  t.after(async () => {
    await handle?.dispose()
    transport.closeQuoteHistory()
    if (prev == null) delete process.env.AURABOT_DATA_DIR
    else process.env.AURABOT_DATA_DIR = prev
    assert.deepEqual(errors, [])
  })
  async function connect(self = '10002') {
    await handle?.dispose()
    let wire
    handle = await transport.adapterRegistry.start({ platform: 'qq',
      connect(_, runtime) { wire = runtime; return qqBot({}, self) } })
    return (id, user = '10001', text = '哦') => emitAdapterMessage(wire, inboundOf({
      post_type: 'message', message_type: 'private', user_id: user,
      message_id: id, time: 1798290000, message: text,
    }))
  }
  return { connect, feed, turns }
}

test('OneBot 重新加载后重放同一条私聊，只进一次实时消息和一次模型入口', async t => {
  const { connect, feed, turns } = await fixture(t)
  const first = await connect()
  first(41)
  await drain()
  assert.deepEqual(turns, [['41', '哦']])
  const next = await connect()
  next('41')
  next(42, '10001', '下一条')
  await drain()
  assert.deepEqual(turns, [['41', '哦'], ['42', '下一条']])
  assert.deepEqual(feed, ['41', '42'])
})

test('并发重放只受理一次，用户主动重复、不同私聊、切换账号和无有效 ID 均保留', async t => {
  const { connect, feed, turns } = await fixture(t)
  const send = await connect()
  send(100)
  send('100')
  send(101)
  send(100, '10003')
  send(0)
  send(0)
  send(undefined)
  send(undefined)
  await drain()
  const other = await connect('10009')
  other(100)
  await drain()
  assert.equal(turns.length, 8)
  assert.equal(feed.length, 8)
})

test('QQ 重放保护以首次受理时间为准，过期后允许平台复用同一个 ID', async t => {
  const { connect, feed, turns } = await fixture(t)
  const send = await connect()
  let now = Date.now()
  t.mock.method(Date, 'now', () => now)
  send(77)
  await drain()
  now += 299_999
  send(77)
  await drain()
  assert.deepEqual(feed, ['77'])
  now++
  send(77, '10001', '稍后的新消息')
  await drain()
  assert.deepEqual(turns, [['77', '哦'], ['77', '稍后的新消息']])
})
