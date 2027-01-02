import test from 'node:test'
import assert from 'node:assert/strict'
import { feedDelivery } from '../helpers/feed-delivery.js'
import { OneBotBot } from '../../packages/adapters/qq/onebot-v11/src/bot.ts'
import { groupMessages } from '../../client/tabs/system/feed-model.ts'

const login = { platform: 'discord', id: 'bot-1', selfId: 'me', status: 'online' }
const dm = { type: 'private', userId: '42', channelId: 'dm-7', messageId: 'm1', content: '私聊' }
const post = { type: 'channel', userId: 'alice', channelId: '42', messageId: 'm1', content: '频道', guildId: 'A' }
const body = { text: '答复' }

test('OneBot 同号私聊和群聊分别投递，私聊引用先于正文和文件，回执可以再引用', async () => {
  const route = feedDelivery()
  const calls = []
  const adapter = new OneBotBot({ id: 'qq-1', selfId: '10000', isConnected: () => true,
    call: async (action, params) => {
      calls.push({ action, params })
      return { message_id: 100 + calls.length }
    } })
  adapter.markOnline()
  route.wrap(adapter)
  const peer = route.receive({ ...dm, channelId: '42', messageId: '123' })
  const group = route.receive({ ...post, type: 'group', guildId: '42', messageId: '123' })
  const file = { name: '笔记.txt', data: 'data:text/plain;base64,YWJj' }
  assert.deepEqual(await route.send(peer, { text: '<at id="9"/>', quoteSeq: peer.seq, files: [file] }), { ok: true })
  const receipt = route.feed.read('', 0).rows.at(-1)
  assert.deepEqual([receipt.outgoing, receipt.type, receipt.room], [true, 'private', '42'])
  assert.deepEqual(await route.send(receipt, { text: '补充', quoteSeq: receipt.seq }), { ok: true })
  assert.deepEqual(await route.send(group, body), { ok: true })
  assert.deepEqual(calls, [
    { action: 'send_private_msg', params: { user_id: '42', message: [
      { type: 'reply', data: { id: '123' } }, { type: 'text', data: { text: '<at id="9"/>' } },
      { type: 'file', data: { file: 'base64://YWJj', name: '笔记.txt' } },
    ] } },
    { action: 'send_private_msg', params: { user_id: '42', message: [
      { type: 'reply', data: { id: '101' } }, { type: 'text', data: { text: '补充' } },
    ] } },
    { action: 'send_group_msg', params: { group_id: '42', message: [{ type: 'text', data: { text: '答复' } }] } },
  ])
})

test('私聊按联系人发信，查询引用用原生私信通道，不能伪造目标或跨账号、跨类型、跨服务器引用', async () => {
  const route = feedDelivery()
  const calls = [], queries = []
  const logSend = async (id, parts, options) => {
    calls.push({ id, parts, options })
    return ['confirmed']
  }
  const adapter = { ...login, sendMessage: logSend, sendPrivateMessage: logSend, supports: () => true,
    async getMessage(channelId, id) {
      queries.push([channelId, id])
      return { id, channelId, channelType: 'private', userName: '甲', content: '原始消息' }
    } }
  route.wrap(adapter)
  const peer = route.receive(dm)
  const channel = route.receive(post)
  const others = [
    route.receive({ ...post, type: 'group' }), route.receive({ ...post, guildId: 'B' }),
    route.receive({ ...dm, userId: 'another' }), route.receive({ ...dm, messageId: '0' }),
  ]
  for (const field of ['platform', 'id', 'selfId']) {
    route.wrap({ ...adapter, [field]: 'other' })
    others.push(route.receive(dm))
    assert.equal((await route.send(peer, body)).ok, false)
  }
  route.wrap(adapter)
  for (const row of [peer, channel]) {
    assert.equal((await route.send(row, body, 'guest')).ok, false)
    for (const change of [{ room: 'other' }, { type: 'group' }, { guildId: 'B' }, { epoch: 'stale' }])
      assert.equal((await route.send(row, { ...body, ...change })).ok, false)
    for (const original of [...others, row === peer ? channel : peer])
      assert.equal((await route.send(row, { ...body, quoteSeq: original.seq })).ok, false)
  }
  adapter.status = 'offline'
  assert.equal((await route.send(peer, body)).ok, false)
  assert.equal((await route.send(channel, body)).ok, false)
  adapter.status = 'online'
  assert.equal(calls.length, 0)
  assert.deepEqual(await route.send(peer, { ...body, quoteSeq: peer.seq }), { ok: true })
  assert.equal(calls[0].id, '42')
  const { epoch, seq } = route.feed.read('', 0)
  const detail = await route.request(`/panel/messages/detail?epoch=${epoch}&seq=${seq}&index=0`)
  assert.equal(detail.text, '原始消息')
  assert.deepEqual(queries, [['dm-7', 'm1']])
})

test('频道连续发送沿用原线程，手动引用覆盖线程提示，回执保留服务器和主动发送身份', async () => {
  const route = feedDelivery()
  const calls = []
  route.wrap({ ...login, supports: () => true, sendMessage: async (id, nodes, options) => {
    calls.push([id, options.guildId, options.replyTo, options.messageId, nodes.map(e => e.type)])
    return ['out-' + calls.length]
  } })
  const row = route.receive({ ...post, replyTo: 'thread-1' })
  route.receive({ ...post, guildId: 'B', replyTo: 'thread-2' })
  assert.deepEqual(await route.send(row, body), { ok: true })
  const receipt = route.feed.read('', 0).rows.at(-1)
  assert.deepEqual(await route.send(receipt, body), { ok: true })
  assert.deepEqual(await route.send(receipt, { ...body, quoteSeq: row.seq }), { ok: true })
  assert.deepEqual(calls, [
    ['42', 'A', 'thread-1', undefined, ['text']], ['42', 'A', 'thread-1', undefined, ['text']],
    ['42', 'A', 'm1', undefined, ['quote', 'text']],
  ])
  assert.equal(route.events.length, 3)
  for (const event of route.events) {
    assert.equal(event.type, 'channel')
    assert.equal(event.guildId, 'A')
    assert.equal(event.isProactive, true)
  }
  const rooms = [...groupMessages([login], route.feed.read('', 0).rows).values()][0].rooms
  assert.deepEqual([...rooms.values()].map(r => [r.guildId, r.messages.length]), [['B', 1], ['A', 4]])
})

test('频道缺少服务器的回执只归属唯一服务器，滚动淘汰后也不能改投另一个同号频道', async () => {
  const route = feedDelivery(), calls = []
  const bot = route.wrap({ ...login, supports: () => true, async sendMessage(id, nodes, options) {
    calls.push([id, options.guildId])
    return ['ok']
  } })
  const unscoped = id => {
    route.feed.sent({ bot, type: 'channel', target: { id: '42' }, messageId: id,
      elements: [{ type: 'text', attrs: { content: '来自插件' } }] })
    return route.feed.read('', 0).rows.at(-1)
  }
  route.receive(post)
  const old = unscoped('old')
  assert.deepEqual(await route.send(old, { ...body, guildId: 'A' }), { ok: true })
  const other = route.receive({ ...post, guildId: 'B' })
  const ambiguous = unscoped('ambiguous')
  for (const row of [old, ambiguous]) {
    assert.equal((await route.send(row, body)).ok, false)
    assert.equal((await route.send(other, { ...body, quoteSeq: row.seq })).ok, false)
  }
  for (let i = 0; i < 498; i++) route.feed.receive(bot, { ...dm, messageId: 'later-' + i })
  const { rows } = route.feed.read('', 0)
  assert.equal(rows[0].seq, other.seq)
  const rooms = [...groupMessages([login], rows).values()][0].rooms
  assert.equal([...rooms.values()].find(r => r.last === ambiguous).unresolvedGuild, true)
  assert.equal((await route.send(ambiguous, body)).ok, false)
  assert.equal((await route.send(other, { ...body, quoteSeq: ambiguous.seq })).ok, false)
  assert.deepEqual(calls, [['42', 'A']])
})

test('关总开关、过滤器拒绝、无有效回执和平台报错均不能显示发送成功或误重发', async () => {
  for (const input of [dm, post]) {
    const route = feedDelivery()
    let attempts = 0
    const send = async () => {
      if (++attempts === 1) return []
      throw Error('平台失败')
    }
    const adapter = { ...login, supports: () => true, sendMessage: send, sendPrivateMessage: send }
    route.wrap(adapter)
    const row = route.receive(input)
    for (const options of [{ allowed: () => false }, { inRange: () => false }, { canSend: () => false }]) {
      route.wrap(adapter, options)
      assert.equal((await route.send(row, body)).ok, false)
    }
    assert.equal(attempts, 0)
    route.wrap(adapter)
    assert.equal((await route.send(row, body)).ok, false)
    assert.equal((await route.send(row, body)).ok, false)
    assert.equal(attempts, 2)
    assert.equal(route.events.length, 0)
    assert.equal(route.feed.read('', 0).rows.length, 1)
  }
})
