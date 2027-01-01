import test from 'node:test'
import assert from 'node:assert/strict'
import { AsyncLocalStorage } from 'node:async_hooks'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { tempV2Dir } from '../helpers/v2-data.js'
import { cleanupDir } from '../helpers/cleanup.js'
import { createOneBotConnection } from '../../packages/adapters/qq/onebot-v11/src/connection.ts'
import { createOutbound } from '../../packages/modules/chat/delivery/outbound.ts'
import { broadcastMessages } from '../../src/core/bot/instance/protocol.ts'
import { assignedBroadcast } from '../../src/core/module/context/context-events.ts'
import { wrapAdapterBot } from '../../src/core/bot/instance/bot.ts'
import { createSendEvents, isSendReceipt } from '../../src/core/bot/send-events.ts'
import { acknowledged, sentIds, partialIds } from '../../src/core/bot/receipts.ts'
import { reallySent } from '../../src/core/message/receipt.ts'
import { Session } from '../../src/core/pipeline/session.ts'
import { QQOfficialBot } from '../../packages/adapters/qq/qq-official/src/bot.ts'
import { TelegramBot } from '../../packages/adapters/telegram/src/bot.ts'
import { MessagingBot } from '../../packages/adapters/messaging.ts'

const log = { info() {}, debug() {}, warn() {} }

test('#807 各平台统一构造会话，主动发送回执与触发消息 ID 各自独立', async () => {
  for (const platform of ['qq', 'telegram', 'bilibili', 'iirose', 'yunhu', 'satori', 'sandbox', 'custom']) {
    const events = []
    const bot = wrapAdapterBot({
      id:'adapter', platform, status:'online', selfId:'self', supports: () => true,
      async sendMessage() { return ['out-1','out-2'] },
      async sendPrivateMessage() { return ['out-3'] },
    }, {
      allowed: () => true, log() {},
      events: createSendEvents(async () => false, (_, event) => events.push(event)),
    })
    const incoming = bot.session({channel:{id:'room',type:0},guild:{id:'guild'},user:{id:'member'},
      message:{id:'in-1',content:'hello'},authority:5})
    assert.equal(incoming.sourceMessageId,'in-1')
    assert.equal(incoming.isProactive,false)
    assert.notEqual(incoming.authority,5)
    assert.equal(events.length,0)
    await incoming.send('one')
    await bot.sendPrivateMessage('user','two',{replyTo:'quoted'})
    assert.deepEqual(events.map(e => [e.messageId,e.sourceMessageId,e.isProactive]),[
      ['out-1','in-1',false],['out-2','in-1',false],['out-3',undefined,true],
    ])
    for (const event of events) {
      assert.equal(event.event.message.id,event.messageId)
      assert.equal(bot.session(event.toJSON()).isProactive,true)
      assert.equal(typeof event.execute,'function')
    }
    const saved = JSON.parse(JSON.stringify(incoming))
    assert.equal(saved.guildId,'guild')
    assert.equal(saved.channelId,'room')
    assert.equal(saved.messageId,undefined)
    assert.equal(saved.content,undefined)
    assert.throws(() => bot.session({...saved,platform:'other'}),/不匹配/)
  }
})

const missing = [null, undefined, false, true, {}, [], [''], { ok: true }, { message_id: '' },
  { id: '  ' }, { id: true }, { id: {} }, { message_id: NaN }, { id: 'sim-1' },
  ...['cancelled', 'skipped', 'queued', 'simulated', 'failed', 'uncertain'].map(k => ({ [k]: true, id: '1' })),
  { ok: false, id: '2' }, [null, {}, { message_id: null }]]

test('#844 只有有效消息编号构成发送回执，兼容旧适配器，不重复计算同一编号', () => {
  for (const r of missing) {
    assert.equal(acknowledged(r), false)
    assert.equal(reallySent(r), false)
    assert.deepEqual(sentIds(r), [])
  }
  const ids = sentIds([[{ id: 'a:b' }, 'a:b'], {}, { message_id: -42 }, { id: '云湖/频道:2' }])
  assert.deepEqual(ids, ['a:b', '-42', '云湖/频道:2'])
  assert.equal(isSendReceipt(ids), true)
  assert.equal(isSendReceipt(['声称成功']), false)
})

test('#844 插件、事件、Satori 私聊频道和实际会话的 ID 一致，拦截与空回执不写发送记录', async () => {
  let result = [{ id: 'A', channel: { id: 'DM' } }, { id: 'B', channel: { id: 'DM' } }, {}, { id: 'B' }]
  let blocked = false
  const events = []
  const bot = wrapAdapterBot({
    id: 'adapter', platform: 'custom', status: 'online', selfId: 'bot', supports: () => true,
    async sendMessage() { return result },
    async sendPrivateMessage() { return sentIds(result) },
  }, {
    allowed: () => !blocked, log() {},
    events: createSendEvents(async () => false, (name, e) => events.push([name, e.channelId, e.messageId])),
  })
  const session = new Session({ bot, type: 'private', userId: 'user', channelId: 'DM', content: '问好' })
  assert.deepEqual(await session.send('第一句'), ['A', 'B'])
  assert.equal(session.sentCount, 2)
  assert.deepEqual(events, [['send', 'DM', 'A'], ['send', 'DM', 'B']])
  result = { message_id: 35 }
  assert.deepEqual(await session.sendMessage('room', '第二句'), ['35'])
  assert.deepEqual(await session.sendPrivateMessage('user', '第三句'), ['35'])
  blocked = true
  assert.deepEqual(await session.send('已拦截'), [])
  blocked = false
  for (result of missing) assert.deepEqual(await session.send('没有回执'), [])
  assert.equal(events.length, 4)
  assert.equal(session.sentCount, 4)
  assert.equal(session.sentLog.length, 3)
})

test('#844 分段发送保留每个 ID，后段失败仍报告部分送达，不能自动重发整条', async () => {
  const bot = new MessagingBot('demo', 'instance', 'self', 'name', [], async (_, __, ___, opts, record) => {
    record('one')
    record({ message_id: 2 })
    if (opts?.replyTo) throw Error('附件失败')
    return [{ id: 'three' }]
  })
  assert.deepEqual(await bot.sendMessage('group', '测试'), ['one', '2', 'three'])
  const session = new Session({ bot, type: 'private', userId: 'member', channelId: 'dm', content: 'hello' })
  await assert.rejects(session.send('测试', { replyTo: 'old' }), e => {
    assert.equal(e.outcome, 'unknown')
    assert.deepEqual(partialIds(e), ['one', '2'])
    return true
  })
  assert.equal(session.sentCount, 2)
})

test('#844 切换登录后不能替旧账号发消息，分段期间换号也不能算整条成功', async () => {
  for (const during of ['review', 'send', 'direct']) {
    let calls = 0
    const emitted = []
    const adapter = {
      id: 'adapter', platform: 'demo', selfId: 'first', supports: () => true,
      async sendMessage() {
        if (++calls === 2) this.selfId = 'second'
        return ['id-' + calls]
      },
    }
    const bot = wrapAdapterBot(adapter, {
      allowed: () => true, log() {},
      events: during === 'direct' ? undefined : createSendEvents(async () => {
        if (during === 'review') adapter.selfId = 'second'
        return false
      }, (_, event) => emitted.push(event.messageId)),
    })
    if (during === 'review') {
      assert.deepEqual(await bot.sendMessage('room', '仅第一个账号可见'), [])
      assert.equal(calls, 0)
    } else {
      const chunks = '<voice url="one"/><voice url="two"/><voice url="three"/>'
      await assert.rejects(bot.sendMessage('room', chunks), error => {
        assert.deepEqual(partialIds(error), ['id-1'])
        return true
      })
      assert.equal(calls, 2)
    }
    assert.deepEqual(emitted, during === 'send' ? ['id-1'] : [])
  }
})

test('#844 OneBot V11 私聊和群聊的文字、语音均校验消息编号，不确认时不排队、不回退重发', async t => {
  let reply
  const calls = [], bumps = [], delivered = [], queued = []
  const original = globalThis.WebSocket
  let socket
  globalThis.WebSocket = class {
    readyState = 0
    constructor() { socket = this }
    close() { this.readyState = 3 }
    send(json) {
      const { action, params, echo } = JSON.parse(json)
      const data = action === 'get_login_info' ? { user_id: 1234 }
        : action === 'get_supported_actions' ? ['send_private_msg', 'send_group_msg'] : undefined
      if (!data) calls.push({ action, params })
      this.onmessage({ data: JSON.stringify({ status: 'ok', retcode: 0, echo, ...(data ? { data } : reply) }) })
    }
  }
  const dir = tempV2Dir(join(tmpdir(), 'aurabot-receipt-'))
  const file = join(dir, 'mock-voice')
  writeFileSync(file, Buffer.alloc(32))
  const conn = createOneBotConnection({
    id: 'adapter-onebot', heartbeatSeconds: 30, endpoint: () => ({ wsUrl: 'ws://localhost' }),
    expectedAccount: () => '1234', enabled: () => true, log,
    onOnline() {}, onState() {}, onOffline() {}, onEvent() {},
  })
  t.after(() => { conn.client.stop(); globalThis.WebSocket = original; cleanupDir(dir) })
  conn.client.start()
  socket.readyState = 1
  socket.onopen()
  await new Promise(setImmediate)
  assert.ok(conn.verified)
  const outputScope = new AsyncLocalStorage()
  const groupInterjects = new Map()
  const out = createOutbound({
    groupInterjects,
    getConfig: () => ({ enabled: true, chat: {}, voice: {} }), bot: () => conn.bot,
    tts: { speak: async () => ({ engine: 'stub', file }) }, outputScope, cleaningFor: () => ({}),
    wantsOutbound: () => false, groupChatAllowed: () => true, isDisposed: () => false,
    pnow: () => '', sentIds: new Set(), settleOutbound() {}, pause: async () => {}, bump: k => bumps.push(k),
    hooks: { deliveryScope: () => ({}), delivery: (_, id) => delivered.push(id) },
    outbox: { add: row => queued.push(row) }, log,
  })
  for (const kind of ['private', 'group']) for (const voice of [true, false]) {
    const room = kind + ':2222#qq/adapter-onebot'
    for (reply of [
      ...[[], {}, null, { ok: true }, { ok: false }, { message_id: '' }, { id: 'request-id' }, { message_id: null, id: 'echo' }, 'ok', 5].map(data => ({ data })),
      { retcode: 1, data: { message_id: 5 } }, { status: 'failed', data: { message_id: 6 } },
      { data: { message_id: 1234 } },
    ]) {
      const ok = reply.data?.message_id === 1234
      const scope = { chatId: room, sent: 0, messageIds: [], receipts: [], bubbles: [] }
      const r = await outputScope.run(scope, () =>
        voice ? out.sendVoice(room, '测试') : out.sendText(room, '测试'))
      if (voice) assert.equal(r, ok)
      else assert.deepEqual(r, ok ? ['1234'] : null)
      assert.equal(calls.length, 1)
      const wire = calls.pop()
      assert.equal(wire.action, 'send_' + kind + '_msg')
      assert.equal(wire.params.message[0].type, voice ? 'record' : 'text')
      assert.deepEqual(delivered.splice(0), ok ? ['1234'] : [])
      assert.deepEqual(bumps.splice(0).filter(k => k !== 'errors'), ok ? voice ? ['sent', 'voice'] : ['sent'] : [])
      assert.equal(scope.sent, Number(ok))
      assert.deepEqual(scope.messageIds, ok ? ['1234'] : [])
      assert.equal(queued.length, 0)
    }
  }

  // #779 同一轮的中间回复和最终回复共享发送标记。空回执不启动冷却。
  const room = 'group:2222#qq/adapter-onebot'
  const token = { sceneMode: 'interject' }
  const { replySnapshot } = await import('../../packages/modules/chat/turn/reply-snapshot.ts')
  const send = (turn) => outputScope.run({
    chatId: room, sent: 0, incomingReply: true, replyToken: replySnapshot(turn, {}),
  }, () => out.sendText(room, '测试'))
  reply = { data: {} }
  await send(token)
  assert.equal(groupInterjects.has(room), false)
  reply = { data: { message_id: 4321 } }
  await send({ sceneMode: 'must' })
  assert.equal(groupInterjects.has(room), false)
  await send(token)
  assert.equal(groupInterjects.get(room).length, 1)
  reply = { data: { message_id: 4322 } }
  await send(token)
  assert.equal(groupInterjects.get(room).length, 1)
})

test('#844 官方 QQ 私聊分段遇到空回执会停止，保留前面的确认，不把上传票据当消息', async () => {
  const replies = []
  const bot = new QQOfficialBot({ api: { async request() { return replies.shift() } } })
  bot.markOnline()
  const parts = '<message>前<qq:markdown>中</qq:markdown>后</message>'
  replies.push({}, { id: 'not-sent' })
  assert.deepEqual(await bot.sendPrivateMessage('one', parts), [])
  assert.equal(replies.shift().id, 'not-sent')
  replies.push({ id: 'first' }, { file_info: 'ticket' }, { id: 'not-sent' })
  await assert.rejects(bot.sendPrivateMessage('one', parts), error => {
    assert.deepEqual(partialIds(error), ['first'])
    return true
  })
  assert.equal(replies.shift().id, 'not-sent')
  replies.push({ id: 'A' }, { id: 'B' }, { id: 'C' })
  assert.deepEqual(await bot.sendMessage('room', parts), ['A', 'B', 'C'])
})

test('#844 Telegram 排程返回的 0 不是立即送达的消息编号', async () => {
  const methods = []
  const bot = new TelegramBot('test', { id: 1, first_name: 'bot' }, async method => {
    methods.push(method)
    return { message_id: 0, chat: { id: -2 } }
  })
  assert.deepEqual(await bot.sendMessage('-2', '一条文字'), [])
  assert.deepEqual(await bot.sendMessage('-2', '<video src="https://example.org/a"/>'), [])
  assert.deepEqual(methods, ['sendMessage', 'sendVideo'])
})

test('#844 Telegram 相册漏掉一条回执时仅报告已确认的图片，不重复发送后续文字', async () => {
  const methods = []
  const bot = new TelegramBot('test', { id: 1, first_name: 'bot' }, async (method) => {
    methods.push(method)
    return [{ message_id: 101, chat: { id: -2 } }, {}]
  })
  await assert.rejects(bot.sendMessage('-2', '<img src="https://example.org/a"/><img src="https://example.org/b"/>后续'), error => {
    assert.deepEqual(partialIds(error), ['101'])
    return true
  })
  assert.deepEqual(methods, ['sendMediaGroup'])
})

test('#844 广播按目标计数，不跨频道合并同名 ID，某个机器人失败时仍能核对其他投递', async () => {
  const bot = { async sendMessage(channel) {
    if (channel === 'failed') throw Error('未确认')
    return channel === 'empty' ? [] : ['1', '2']
  } }
  const ids = await broadcastMessages(bot, ['first', 'empty', 'second'], 'hi')
  assert.deepEqual(ids, ['1', '2', '1', '2'])
  assert.ok(isSendReceipt(ids))
  assert.deepEqual(sentIds(ids), ['1', '2', '1', '2'])
  const bots = ['a', 'b'].map(id => ({
    id, platform: 'test', selfId: id, broadcast: channels => broadcastMessages(bot, channels, 'hi'),
  }))
  const database = { get: async () => ['first', 'second', 'failed'].map((id, i) => ({
    id, platform: 'test', botId: i ? 'b' : 'a', assignee: i ? 'b' : 'a', kind: 'group',
  })) }
  await assert.rejects(assignedBroadcast(bots, database, undefined, 'hi'), error => {
    assert.deepEqual(partialIds(error), ['1', '2', '1', '2'])
    return true
  })
})

test('#844 前两个机器人各自只发出部分广播，按原目标顺序保留所有已确认编号', async () => {
  const bots = ['a', 'b', 'c'].map(id => ({
    id, platform: 'test', selfId: id,
    broadcast: channels => broadcastMessages({ async sendMessage(channel) {
      if (channel === 'fail') throw Error('未确认')
      return [id, 'common']
    } }, channels, 'hi'),
  }))
  const database = { get: async () => bots.flatMap(({ id: botId }) => (
    (botId === 'c' ? ['first'] : ['first', 'fail']).map(id => ({
      id, platform: 'test', botId, assignee: botId, kind: 'group',
    }))
  )) }
  await assert.rejects(assignedBroadcast(bots, database, undefined, 'hi'), error => {
    assert.deepEqual(partialIds(error), ['a', 'common', 'b', 'common', 'c', 'common'])
    assert.equal(error.message.match(/部分消息已发送/g).length, 1)
    return true
  })
})
