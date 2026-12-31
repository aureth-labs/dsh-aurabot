import test from 'node:test'
import assert from 'node:assert/strict'
import { createOneBotConnection } from '../../packages/adapters/qq/onebot-v11/src/connection.ts'
import { heartbeatMs } from '../../packages/adapters/heartbeat.ts'
import { isMessageEvent, inboundOf } from '../../packages/adapters/qq/onebot-v11/src/inbound.ts'
import { createOneBotSchema } from '../../packages/adapters/qq/onebot-v11/src/runtime.ts'
import { schemaDefaults } from '../../src/core/config/shape/schema.ts'

const flush = () => new Promise(resolve => setImmediate(resolve))

function setup(t, heartbeatSeconds, options = {}) {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 100000 })
  const original = globalThis.WebSocket
  const sockets = []
  const warnings = []
  const events = []
  globalThis.WebSocket = class {
    readyState = 0
    calls = []
    constructor() { sockets.push(this) }
    send(body) {
      const call = JSON.parse(body)
      this.calls.push(call)
      if (call.action === 'get_supported_actions') this.reply({ actions: [] })
    }
    close() { this.readyState = 3 }
    reply(data, retcode = 0) {
      const echo = this.calls.at(-1).echo
      this.onmessage({ data: JSON.stringify({ echo, data, retcode }) })
    }
    async login() {
      this.readyState = 1
      this.onopen()
      assert.equal(this.calls.at(-1).action, 'get_login_info')
      this.reply({ user_id: 1234 })
      await flush()
    }
  }
  const connection = createOneBotConnection({
    heartbeatSeconds,
    endpoint: () => ({ wsUrl: 'ws://localhost' }),
    enabled: () => true, expectedAccount: () => '1234',
    log: { info() {}, debug() {}, warn: line => warnings.push(line) },
    onOnline() {}, onState() {}, onOffline() {}, onEvent: event => events.push(event),
    ...options,
  })
  t.after(() => {
    connection.client.stop()
    globalThis.WebSocket = original
  })
  connection.client.start()
  return { connection, sockets, warnings, events }
}

test('OneBot 即使状态正常也定期复核账号，换号立即离线且重连不会绑定新账号', async t => {
  const { connection, sockets } = setup(t, 30)
  const socket = sockets[0]
  await socket.login()
  for (const user_id of [1234, 5678]) {
    t.mock.timers.tick(30000)
    assert.equal(socket.calls.at(-1).action, 'get_status')
    socket.reply({ good: true, online: true })
    await flush()
    assert.equal(socket.calls.at(-1).action, 'get_login_info')
    socket.reply({ user_id })
    await flush()
    assert.equal(connection.verified, user_id === 1234)
  }
  t.mock.timers.tick(5000)
  sockets[1].readyState = 1
  sockets[1].onopen()
  sockets[1].reply({ user_id: 5678 })
  await flush()
  assert.equal(connection.verified, false)
  assert.equal(connection.wrongAccount, '5678')
})

test('OneBot 不转发其他账号消息，离线通知立即停止当前连接', async t => {
  const { connection, sockets, events } = setup(t)
  for (const event of [
    { post_type: 'message', self_id: 5678 },
    { post_type: 'notice', notice_type: 'bot_offline', self_id: 1234 },
    { post_type: 'meta_event', meta_event_type: 'heartbeat', status: { online: false } },
  ]) {
    const socket = sockets.at(-1)
    await socket.login()
    socket.onmessage({ data: JSON.stringify(event) })
    await flush()
    assert.equal(connection.verified, false)
    assert.deepEqual(events.splice(0), event.notice_type === 'bot_offline' ? [event] : [])
    t.mock.timers.tick(5000)
  }
})

test('OneBot 默认五秒探测，健康回执清零，连续两次异常断开并重新核对账号', async t => {
  const { connection, sockets } = setup(t)
  const socket = sockets[0]
  await socket.login()
  for (const status of [{ good: false }, { good: true }, { online: false }, { good: false }]) {
    assert.equal(connection.verified, true)
    const count = socket.calls.length
    t.mock.timers.tick(4999)
    assert.equal(socket.calls.length, count)
    t.mock.timers.tick(1)
    assert.equal(socket.calls.at(-1).action, 'get_status')
    socket.reply(status)
    await flush()
  }
  assert.equal(connection.verified, false)
  assert.equal(socket.readyState, 3)
  t.mock.timers.tick(5000)
  await sockets[1].login()
  assert.equal(connection.verified, true)
  socket.reply({ good: false })
  connection.client.stop()
  t.mock.timers.tick(60000)
  assert.equal(sockets.length, 2)
  assert.equal(sockets[1].calls.some(call => call.action === 'get_status'), false)
})

test('OneBot 心跳超时不并发，手动停用后不再重连', async t => {
  const { connection, sockets } = setup(t, 1)
  const socket = sockets[0]
  await socket.login()
  t.mock.timers.tick(1000)
  t.mock.timers.tick(1000)
  await flush()
  assert.equal(connection.verified, true)
  t.mock.timers.tick(1)
  t.mock.timers.tick(1000)
  await flush()
  assert.equal(socket.calls.filter(c => c.action === 'get_status').length, 2)
  assert.equal(connection.verified, false)
  connection.client.stop()
  t.mock.timers.tick(60000)
  assert.equal(sockets.length, 1)
})

test('OneBot 旧网关不支持状态接口时改用登录账号，支持 1 至 30 秒', async t => {
  assert.deepEqual([0, 1, 30, 31, 1.5].map(heartbeatMs), [5000, 1000, 30000, 5000, 5000])
  const { connection, sockets } = setup(t, 30)
  const socket = sockets[0]
  await socket.login()
  t.mock.timers.tick(30000)
  socket.reply(null, 1404)
  await flush()
  assert.equal(socket.calls.at(-1).action, 'get_login_info')
  socket.reply({ user_id: '1234' })
  await flush()
  t.mock.timers.tick(30000)
  assert.equal(socket.calls.at(-1).action, 'get_login_info')
  assert.equal(connection.verified, true)
})

test('OneBot 连接失败前五次等五秒，之后每分钟一次，健康后重置', async t => {
  const { sockets } = setup(t)
  for (const delay of [...Array(5).fill(5000), 60000, 60000]) {
    const count = sockets.length
    sockets.at(-1).onerror()
    t.mock.timers.tick(delay - 1)
    assert.equal(sockets.length, count)
    t.mock.timers.tick(1)
    assert.equal(sockets.length, count + 1)
  }
  const socket = sockets.at(-1)
  await socket.login()
  t.mock.timers.tick(5000)
  socket.reply({ good: true })
  await flush()
  socket.onerror()
  t.mock.timers.tick(5000)
  assert.notEqual(sockets.at(-1), socket)
})

test('OneBot 事件连接卡在关闭状态且没有 close 通知时主动重连', async t => {
  const { connection, sockets } = setup(t)
  await sockets[0].login()
  sockets[0].readyState = 2
  t.mock.timers.tick(5000)
  assert.equal(connection.verified, false)
  t.mock.timers.tick(5000)
  assert.equal(sockets.length, 2)
  await sockets[1].login()
  assert.equal(connection.verified, true)
})

test('OneBot 已声明推送心跳后，即使状态请求正常也能发现推送中断', async t => {
  const { connection, sockets, warnings } = setup(t)
  const socket = sockets[0]
  await socket.login()
  socket.onmessage({ data: JSON.stringify({
    post_type: 'meta_event', meta_event_type: 'heartbeat', interval: 5000,
  }) })
  for (let i = 0; i < 5; i++) {
    t.mock.timers.tick(5000)
    socket.reply({ online: true, good: true })
    await flush()
  }
  assert.equal(connection.verified, false)
  assert.ok(warnings.some(line => line.includes('停止推送心跳')))
})

test('OneBot 发送回执连续超时只告警，不自动重发', async t => {
  const { connection, sockets, warnings } = setup(t)
  const socket = sockets[0]
  await socket.login()
  for (let i = 0; i < 2; i++) {
    const send = connection.bot.internal('send_private_msg', {}, { timeoutMs: 100 })
    t.mock.timers.tick(100)
    await assert.rejects(send, /超时/)
  }
  assert.equal(socket.calls.filter(c => c.action === 'send_private_msg').length, 2)
  assert.ok(warnings.some(line => line.includes('连续两次发送消息超时')))
})

const priv = (id, time, user = 5678) => ({
  post_type: 'message', self_id: 1234, user_id: user, sender: { user_id: user },
  message_type: 'private', sub_type: 'friend', message_id: id, time,
  message: [{ type: 'text', data: { text: '消息' + id } }],
})
const push = (socket, event) => socket.onmessage({ data: JSON.stringify(event) })
const histories = socket => socket.calls.filter(x => x.action === 'get_friend_msg_history')
const recover = { recoverPrivateMessages: true }

test('#845 只对显式开启补收的同账号重连查询历史，旧配置仍直接接收实时消息', async t => {
  assert.equal(schemaDefaults(createOneBotSchema()).recoverPrivateMessages, false)
  const { sockets, events } = setup(t, 30)
  await sockets[0].login()
  push(sockets[0], priv(1, 100))
  sockets[0].onerror()
  t.mock.timers.tick(5000)
  await sockets[1].login()
  assert.deepEqual(histories(sockets[1]), [])
  push(sockets[1], priv(3, 105))
  assert.deepEqual(events.map(e => e.message_id), [1, 3])
})

test('#845 断线中、核对中、补收中的私聊按时间进入原入站流程，过滤重复和无效记录', async t => {
  let ready = 0
  const { sockets, events, connection } = setup(t, 30, { ...recover, onReady: async () => { ready++ } })
  const first = sockets[0]
  await first.login()
  assert.equal(histories(first).length, 0)
  push(first, priv(1, 100))
  first.onerror()
  t.mock.timers.tick(5000)
  const second = sockets[1]
  second.readyState = 1
  second.onopen()
  push(second, priv(3, 104))
  assert.equal(histories(second).length, 0)
  second.reply({ user_id: 1234 })
  await flush()
  assert.equal(ready, 2)
  assert.equal(connection.verified, true)
  assert.deepEqual(histories(second).map(c => c.params), [{ user_id: '5678', count: 50 }])
  push(second, priv(4, 105))
  const two = priv(2, 102)
  second.reply({ messages: [
    priv(3, 104), priv(1, 100), two, two, priv(5, 88), priv(6, 200), priv(7, 101, 1234),
    priv(8, 102, 5679), { ...priv(9, 103), self_id: 5555 }, { ...priv(10, 101), group_id: 321 },
    { ...priv(11, 101), message_type: 'group' }, { ...priv(12, 101), post_type: 'message_sent' },
    { ...priv(13, 101), sender: { user_id: 1234 } }, { ...priv(14, 101), target_id: 9999 },
    { ...priv(15, 101), message: [] }, priv(0, 101), priv(16, undefined), null,
    { ...priv(17, 101), message: [null] }, priv(' 0 ', 101), priv(' ', 101),
  ] })
  await flush()
  push(second, two)
  assert.ok(events.every(isMessageEvent))
  assert.deepEqual(events.map(inboundOf).map(m => m.messageId), ['1', '2', '3', '4'])
  assert.equal(inboundOf(events[1]).elements[0].attrs.content, '消息2')
})

test('#845 两位好友的相同编号互不冲突，协议端自行重放时采用原始消息', async t => {
  const { sockets, events } = setup(t, 30, recover)
  await sockets[0].login()
  for (const id of [5678, 5679]) push(sockets[0], priv(1, 100, id))
  sockets[0].onerror()
  t.mock.timers.tick(5000)
  await sockets[1].login()
  push(sockets[1], { ...priv(2, 102), marker: '推送' })
  for (const { echo, params } of histories(sockets[1])) {
    const user = Number(params.user_id)
    push(sockets[1], { echo, retcode: 0, data: [priv(2, user === 5678 ? 102 : 103, user)] })
  }
  await flush()
  assert.equal(events.length, 4)
  assert.equal(events[2].marker, '推送')
  assert.equal(events[3].user_id, 5679)
})

for (const reason of ['超时', '不支持']) {
  test('#845 历史接口' + reason + '时正常放行私聊，群消息和心跳照常处理', async t => {
    const { sockets, events, connection } = setup(t, 30, recover)
    await sockets[0].login()
    push(sockets[0], priv(1, 100))
    sockets[0].onerror()
    t.mock.timers.tick(5000)
    await sockets[1].login()
    push(sockets[1], priv(3, 105))
    push(sockets[1], { ...priv(4, 105), message_type: 'group', group_id: 4321 })
    assert.equal(events.at(-1).message_id, 4)
    if (reason === '超时') t.mock.timers.tick(2500)
    else sockets[1].reply(null, 1404)
    await flush()
    assert.deepEqual(events.map(e => e.message_id), [1, 4, 3])
    assert.equal(connection.verified, true)
    assert.equal(histories(sockets[1]).length, 1)
  })
}

test('#845 补收中又断线时保留首个时间窗，旧连接结果无效，账号不匹配绝不查询', async t => {
  const { sockets, events, connection } = setup(t, 30, recover)
  await sockets[0].login()
  push(sockets[0], priv(1, 100))
  sockets[0].onerror()
  t.mock.timers.tick(5000)
  await sockets[1].login()
  push(sockets[1], priv(3, 105))
  sockets[1].onerror()
  t.mock.timers.tick(5000)
  await sockets[2].login()
  sockets[1].reply([priv(999, 103)])
  sockets[2].reply([priv(2, 101)])
  await flush()
  assert.deepEqual(events.map(e => e.message_id), [1, 2, 3])
  sockets[2].onerror()
  t.mock.timers.tick(5000)
  sockets[3].readyState = 1
  sockets[3].onopen()
  sockets[3].reply({ user_id: 9988 })
  await flush()
  assert.equal(connection.wrongAccount, '9988')
  assert.equal(histories(sockets[3]).length, 0)
})

test('#845 账号核对先于补收，同一联系人同编号的异号事件不能被去重掩盖', async t => {
  const { sockets, events, connection } = setup(t, 30, recover)
  await sockets[0].login()
  push(sockets[0], priv(1, 100))
  push(sockets[0], { ...priv(1, 100), self_id: 9999 })
  assert.equal(connection.verified, false)
  assert.deepEqual(events.map(e => e.message_id), [1])
})

test('#845 只保留近期 20 位联系人，限制并发、单人数量和过期范围', async t => {
  const { sockets, events } = setup(t, 30, recover)
  await sockets[0].login()
  for (let i = 0; i < 25; i++) push(sockets[0], priv(1, 100, 6000 + i))
  sockets[0].onerror()
  t.mock.timers.tick(5000)
  const socket = sockets[1]
  await socket.login()
  for (let batch = 0; batch < 5; batch++) {
    const group = histories(socket).slice(batch * 4)
    assert.equal(group.length, 4)
    for (const { echo, params } of group) {
      const user = Number(params.user_id)
      assert.ok(user >= 6005 && user <= 6024)
      const data = user === 6024 ? Array.from({ length: 60 }, (_, i) => priv(2 + i, 101, user)) : []
      push(socket, { echo, retcode: 0, data })
    }
    await flush()
  }
  assert.equal(histories(socket).length, 20)
  assert.equal(events.length, 25 + 50)
  socket.onerror()
  t.mock.timers.tick(25 * 3600_000)
  await sockets[2].login()
  assert.equal(histories(sockets[2]).length, 0)
})
