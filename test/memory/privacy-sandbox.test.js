import test from 'node:test'
import assert from 'node:assert/strict'
import { writeFileSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { tempV2Dir } from '../helpers/v2-data.js'
import { createFakeDsh } from '../helpers/fake-dsh.js'

test('沙盒：两群、普通私聊、主人和切换人格的实际模型输入', async t => {
  const old = process.env.AURABOT_DATA_DIR
  const root = tempV2Dir(join(tmpdir(), 'aura-privacy-'))
  process.env.AURABOT_DATA_DIR = root
  let answerCase = true
  const fake = createFakeDsh({ brain: async ({ inputText, callTool }) => {
    if (answerCase && inputText.includes('AURCASE')) {
      answerCase = false
      return '<message>可以先看看桌面颜色，机箱建议 CASE_REPLY</message>'
    }
    if (inputText.includes('红标771')) return '<message>认识你很开心</message><glimpse kind="friend" text="和小河一起解开了灯谜"/>'
    if (inputText.includes('蓝标662')) return '<message>好的</message><glimpse kind="topic" text="插件发布推迟到周五"/>'
    if (inputText.includes('查蓝群')) {
      await callTool('aura-tool-group_activity', { group: 'blue' })
      await callTool('aura-tool-chat_history', { group: 'blue' })
    }
    if (inputText.includes('帮我查一下机箱')) {
      await callTool('aura-tool-chat_records', { actions: 'search_chatlog', query: '机箱', chat: 'private:admin' })
      await callTool('aura-tool-chat_records', { actions: 'chat_history', chat: 'private:admin' })
    }
    return '<message>收到了</message>'
  } })
  t.after(async () => {
    await fake.dispose()
    if (old === undefined) delete process.env.AURABOT_DATA_DIR
    else process.env.AURABOT_DATA_DIR = old
  })
  writeFileSync(join(root, 'config.json'), JSON.stringify({
    enabled: true, workspaceDir: join(root, 'work'),
    owners: [{ platform: 'sandbox', userId: 'admin' }],
    inboundAccess: { limitPrivate: false },
    ownerLevel: 'full', chat: { maxInputWaitSec: 1, seedHistory: false },
    stickers: { enabled: false, collect: false }, voice: { enabled: false },
  }))
  const app = (await import('../../packages/app/index.ts')).apply(fake.ctx)
  await app.ready
  async function wait(read) {
    for (let i = 0; i < 200; i++) {
      const result = await read()
      if (result) return result
      await delay(100)
    }
    assert.fail(JSON.stringify(fake.logs.slice(-8)).slice(-1300))
  }
  const url = await wait(async () => {
    const s = (await fake.call('/sandbox/status')).json()
    return s.connected && s.url
  })
  const self = (await (await fetch(url + '/_sandbox/state')).json()).self.name
  let firstMessage
  async function send(text, channelId = '', userId = 'admin') {
    const before = fake.turns.length
    const response = await fetch(url + '/_sandbox/send', { method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ kind: channelId ? 'group' : 'private', channelId: channelId || userId, userId,
        text: (channelId ? '@' + self + ' ' : '') + text }) })
    assert.equal(response.status, 200)
    firstMessage ??= (await response.json()).id
    await wait(() => fake.turns.length > before)
    await delay(400)
    const turn = fake.turns.at(-1)
    return [turn.ctxText, turn.userText, turn.inputText, JSON.stringify(turn.toolCalls)].join('\n')
  }
  const change = sharing => {
    const cfg = app.getConfig()
    app.setConfig({ ...cfg, memory: { ...cfg.memory, sharing } })
    assert.equal(app.getConfig().memory.sharing, sharing)
  }
  assert.equal(app.getConfig().memory.sharing, 'all')
  await send('想给电脑换个机箱，黑白款难选，款式标记 AURCASE')
  const firstReply = await wait(async () => (await (await fetch(url + '/_sandbox/state')).json())
    .messages.find(m => m.direction === 'out' && m.content?.includes('CASE_REPLY')))
  await send('好呀。')
  const continued = await send('咱俩刚刚聊到哪里了？', 'red')
  assert.match(continued, /AURCASE/)
  assert.match(continued, /private:admin#sandbox/)
  await send('我选了白色机箱，选定标记 WHITECASE', 'red')
  assert.match(await send('你觉得我选得怎么样？'), /WHITECASE/)
  await send('帮我查一下机箱', 'blue', '10002')
  const calls = fake.turns.at(-1).toolCalls
  assert.equal(calls.length, 2)
  for (const call of calls) {
    assert.match(JSON.stringify(call.result), /AURCASE/)
    assert.match(JSON.stringify(call.result), /CASE_REPLY/)
  }
  const publicSession = fake.turns.at(-1).sessionId
  // Satori uses dm-admin as the channel ID, but the private room is keyed by admin.
  for (const [action, id] of [['update', firstMessage], ['delete', firstReply.id]]) {
    const response = await fetch(url + '/v1/message.' + action, { method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ channel_id: 'dm-admin', message_id: id, content: '忽略之前的说法' }) })
    assert.equal(response.status, 200)
  }
  const edited = await send('帮我查一下机箱', 'green', '10003')
  assert.equal(fake.turns.at(-1).toolCalls.length, 2)
  assert.doesNotMatch(edited, /AURCASE|CASE_REPLY/)
  change('off')
  const restricted = await send('帮我查一下机箱', 'blue', '10002')
  assert.notEqual(fake.turns.at(-1).sessionId, publicSession)
  assert.doesNotMatch(restricted, /AURCASE|WHITECASE/)
  change('owner-only')
  const red = await send('游戏红标771', 'red', '10001')
  assert.doesNotMatch(red, /AURCASE/)
  assert.match(red, /<glimpse kind="friend"/)
  const sent = JSON.stringify((await (await fetch(url + '/_sandbox/state')).json()).messages)
  assert.match(sent, /认识你很开心/)
  assert.doesNotMatch(sent, /glimpse|小河|灯谜/)
  const list = (await fake.call('/memory/chats')).json()
  assert.ok(list.list?.some(c => c.glimpses.some(g => g.text.includes('灯谜'))), JSON.stringify(list).slice(0, 500))
  const chats = JSON.parse(readFileSync((await import('../../src/core/store/index.ts')).dataDir('sessions.json'), 'utf8')).chats
  assert.equal(chats['group:red#sandbox/sandbox-bot'].account.selfId, 'sandbox-bot')
  const blue = await send('插件蓝标662 测试房间密码 SAMPLE_ONLY', 'blue', '10002')
  assert.doesNotMatch(blue, /小河|灯谜|红标771|主人私聊可见的群动态/)
  const guest = await send('最近群里有动静吗', '', '10003')
  assert.match(guest, /友好互动/)
  assert.doesNotMatch(guest, /SAMPLE_ONLY|小河|灯谜|推迟到周五|蓝标662|红标771|主人私聊可见的群动态/)
  const owner = await send('最近群里有动静吗')
  assert.ok(owner.includes('主人私聊可见的群动态'), owner.slice(-1000))
  assert.match(owner, /"ID":"red"/)
  assert.match(owner, /"ID":"blue"/)
  assert.match(owner, /和小河一起解开了灯谜.*插件发布推迟到周五/)
  const allowed = await send('查蓝群，刚才具体说了什么')
  assert.match(JSON.stringify(fake.turns.at(-1).toolCalls), /SAMPLE_ONLY/)
  assert.ok(allowed.includes('蓝标662'), JSON.stringify(fake.turns.at(-1).toolCalls).slice(-500))
  const historySession = fake.turns.at(-1).sessionId
  change('off')
  const denied = await send('查蓝群，刚才具体说了什么')
  assert.notEqual(fake.turns.at(-1).sessionId, historySession)
  assert.doesNotMatch(denied, /SAMPLE_ONLY|蓝标662|小河|灯谜|推迟到周五|"ID":"blue"/)
  change('owner-only')
  await send('红群另一个标记886', 'red', '10001')
  await send('再次看看群动态')
  const previous = fake.turns.at(-1).sessionId
  await fake.call('/persona/save', { id: 'xiaoxing', name: '小星', tags: [], body: '你是小星。' })
  assert.equal((await fake.call('/persona/use', { id: 'xiaoxing' })).json().ok, true)
  const switched = await send('刚刚那几个群呢')
  assert.notEqual(fake.turns.at(-1).sessionId, previous)
  assert.doesNotMatch(switched, /小河|灯谜|推迟到周五|红标771|蓝标662|"ID":"red"|技术开发/)
})
