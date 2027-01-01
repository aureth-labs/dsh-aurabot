import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { registerRevisits } from '../../packages/modules/autotelic/revisit.ts'
import { createDirectTurns, revisitHistory } from '../../packages/modules/chat/turn/direct.ts'
import { roomKey, roomOf, targetOfRoom } from '../../src/core/bot/room.ts'
import { defineTool } from '../../src/tools/index.ts'
import { toolFeature } from '../../src/core/config/permissions.ts'
import { defaultInboundAccess } from '../../src/chat/inbound/filter/global-access.ts'

function setup(t, options = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'aurabot-revisit-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const target = { type: 'group', platform: 'qq', botId: 'one', id: '100' }
  const room = roomKey(target)
  const where = { target, selfId: '99', session: { platformTurn: true, userId: '12' } }
  const cfg = {
    enabled: true,
    persona: { current: 'test' },
    inboundAccess: { ...defaultInboundAccess, groups: [{ platform: 'qq', id: '100' }] },
  }
  const state = {
    now: Date.now(),
    busy: false,
    muted: false,
    sent: [],
    calls: [],
    arrival: 0,
    sessionId: 'original',
    logs: [{ t: Date.now() - 100, uid: '12', who: '小学', text: '等一下，15分钟后他就回来了' }],
    reply: () => '<message>诶，人呢？</message>',
  }
  const chat = createDirectTurns({
    turnGuard: {
      isBusy: () => state.busy,
      running: new Map(),
      pending: new Map(),
      busy: new Map(), busySessions: new Map(), busyTurns: new Map(),
      turnSignature: () => '', clearRunning() {},
      groupChatAllowed: () => true,
    },
    sessions: { agentFor: async () => ({}) },
    store: { map: () => ({ chats: { 'private:12#qq/one': { sessionId: state.sessionId } } }) },
    outbound: { targetOf: roomOf },
    assertActive() {},
    getConfig: () => cfg,
    targetForRoom: targetOfRoom,
    arrival: () => state.arrival,
    recent: (id, revisit) => revisit ? revisitHistory(state.logs, revisit, '99', 'test') : [],
    async pushToSession(chat, input, _sender, opts) {
      state.calls.push({ chat, prompt: input[0].text, opts })
      opts.onTurnEnd({ ok: true, text: await state.reply() })
    },
    isDisposed: () => false,
    deliver: async (id, sent) => {
      state.sent.push({ id, sent })
      return { sent }
    },
  })
  function start() {
    registerRevisits(
      {
        scope: { isActive: true },
        root: { config: cfg },
        config: { awakeFrom: 0, awakeTo: 24 },
        logger: { debug() {}, warn: assert.fail },
        chat: { ...chat, muted: () => state.muted, backgroundScope: options.scopeFor },
        bots: { get: () => ({ selfId: state.login || '99' }) },
        defineTool,
        dataDir: (name) => join(dir, name),
        setInterval(fn) {
          state.tick = fn
        },
        tool(fn) {
          state.tool = fn(where)[0]
        },
      },
      () => state.now,
    )
  }
  start()
  return {
    state,
    chat,
    room,
    start,
    where,
    cfg,
    schedule: (extra) =>
      state.tool.execute({
        minutes: 15,
        reason: '等朋友回来',
        watchUserId: '33',
        ...extra,
      }),
  }
}

test('自主计划自查所有气泡，自查时收到新消息或切换会话就放弃旧草稿', async t => {
  const { state, chat, cfg } = setup(t)
  cfg.owners = [{ platform: 'qq', botId: 'one', userId: '12' }]
  state.reply = () => '<message>甲&amp;乙</message><message>第二条</message>'
  for (const mode of ['arrival', 'session']) {
    const result = await chat.runTurnInChat('private:12#qq/one', '提醒', {
      kind: 'autotelic-owner', noTools: true,
      async beforeDelivery(text) {
        assert.equal(text, '甲&乙\n第二条')
        if (mode === 'arrival') state.arrival++
        else state.sessionId = 'new'
        return true
      },
    })
    assert.equal(result.reason, 'stale', JSON.stringify(result))
    assert.deepEqual(state.sent, [])
  }
})

test('自主回看沿用计划权限，重启后按时核对最新记录，只说一次', async (t) => {
  const { state, room, start, schedule, cfg } = setup(t)
  assert.equal(toolFeature('autotelic_revisit'), 'planning')
  assert.equal((await schedule({ minutes: 0 })).ok, false)
  assert.equal((await schedule()).ok, true)
  assert.equal((await schedule()).ok, false)
  start()
  state.now += 899999
  state.logs.push({ t: state.now, uid: '77', who: '小王', text: '还没到呢' })
  await state.tick()
  assert.equal(state.calls.length, 0)
  state.now++
  state.busy = true
  await state.tick()
  assert.equal(state.calls.length, 0)
  state.busy = false
  cfg.debug = true
  await Promise.all([state.tick(), state.tick()])
  start()
  await state.tick()
  assert.equal(state.calls.length, 1)
  assert.match(state.calls[0].prompt, /小王.*还没到呢/)
  assert.equal(state.calls[0].opts.turnToken.toolsBlocked, true)
  assert.deepEqual(state.sent, [{ id: room, sent: '<message>诶，人呢？</message>' }])
})

test('等的人已经发言，即使后来刷了很多条也不再调用模型', async (t) => {
  const { state, schedule } = setup(t)
  assert.ok((await schedule()).ok)
  state.logs.push({ t: state.now + 1, uid: '33', who: '小李', text: '回来了' })
  for (let i = 0; i < 50; i++) state.logs.push({ t: state.now + i + 2, uid: '77', text: '…' })
  state.now += 900000
  await state.tick()
  assert.equal(state.calls.length, 0)
  assert.equal(state.sent.length, 0)
})

test('裸文本、沉默、思考时有人接话、禁言、切换人格及过期都不发送', async (t) => {
  const { state, schedule, cfg } = setup(t)
  for (const mode of ['plain', 'silent', 'arrival', 'muted', 'expired', 'changed']) {
    assert.ok((await schedule({ watchUserId: '' })).ok)
    state.now += mode === 'expired' ? 1200000 : 900000
    if (mode === 'changed') cfg.persona.current = 'other'
    state.muted = mode === 'muted'
    state.reply = () => {
      if (mode === 'plain') return '回来没？'
      if (mode === 'arrival') state.arrival++
      return mode === 'silent' ? '/' : '<message>回来没？</message>'
    }
    await state.tick()
    state.muted = false
  }
  assert.equal(state.calls.length, 3)
  assert.equal(state.sent.length, 0)
})

test('同群两份聊天分别安排回看，重启后跳过原实例已被替换或换号的计划', async t => {
  const uuids = new Map([['chat', 'one'], ['chat@work', 'two']])
  const { where, state, schedule, start } = setup(t, {
    scopeFor: (_target, { chat, senders }) => {
      assert.deepEqual(senders, ['12'])
      return { chat, persona: 'test', identity: uuids.get(chat) }
    },
  })
  where.chatInstance = 'chat'
  assert.ok((await schedule()).ok)
  where.chatInstance = 'chat@work'
  assert.ok((await schedule()).ok)
  assert.equal((await schedule()).ok, false)
  uuids.set('chat', 'replacement')
  start()
  state.now += 900000
  await state.tick()
  assert.equal(state.calls.length, 1)
  assert.equal(state.sent.length, 1)
  assert.ok((await schedule()).ok)
  state.login = 'other'
  state.now += 900000
  await state.tick()
  assert.equal(state.calls.length, 1)
})
