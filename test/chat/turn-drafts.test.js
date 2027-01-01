import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createTurnEvents } from '../../packages/modules/chat/turn/events.ts'

function setup(chat = {}, overrides = {}) {
  const sent = [],
    rewrites = []
  const noop = () => {}
  const session = { id: 'sample' }
  const { onSessionEvent } = createTurnEvents({
    isDisposed: () => false,
    sessionToChat: new Map([['sample', 'private:1#qq/adapter-onebot']]),
    store: { sessionPersona: new Map(), pnow: () => ({ id: 'test' }) },
    turnState: new Map(),
    getConfig: () => ({ chat }),
    log: { info: noop, debug: noop, warn: noop },
    turnGuard: { markRunning: noop, clearRunning: noop },
    slowNoticeSent: new Set(),
    clearSlowNotices: noop,
    stopTyping: noop,
    release: noop,
    sendChain: new Map(),
    chainSend: (_, send) => send(),
    deliver: async (_, text) => {
      sent.push(text)
      return { sent: text }
    },
    ...overrides,
    mounted: new Map([['sample', { agent: { followup: async (msg) => rewrites.push(msg) } }]]),
  })
  return {
    sent,
    rewrites,
    step: (turn, content, step = 1) =>
      onSessionEvent(session, {
        type: 'assistant/message',
        data: { turn, step, message: { content } },
      }),
    end: (turn) =>
      onSessionEvent(session, { type: 'turn/end', data: { turn, reason: { kind: 'completed' } } }),
  }
}
const reasoning = { type: 'reasoning', text: '定稿：<message>绝不发送</message>' }
const text = (text) => ({ type: 'text', text })
const call = { type: 'tool-call', id: 'a', name: 'browser_open' }
test('只有思考不重试，旧开关不能把思考转成正文', () => {
  const s = setup({ rescueFromThinking: true, retryEmptyReply: true })
  for (const n of [1, 2]) {
    s.step(n, [reasoning])
    s.end(n)
  }
  assert.equal(s.rewrites.length, 0)
  assert.ok(!JSON.stringify(s.rewrites).includes('绝不发送'))
  assert.deepEqual(s.sent, [])
})
test('只有思考后下一轮正常发送新正文', () => {
  const s = setup()
  s.step(1, [reasoning])
  s.end(1)
  s.step(2, [text('<message>正式回复</message>')])
  s.end(2)
  assert.deepEqual(s.sent, ['<message>正式回复</message>'])
})
test('工具前言和最终的三条重复均保留，忽略非正文内容', () => {
  const s = setup()
  const visible = '<message>我去查一下</message>'
  const triple = '<message>今天如果是疯狂星期四就好了</message>'.repeat(3)
  s.step(1, [reasoning, text(visible), call])
  s.step(1, [text('考虑回复' + visible.repeat(2)), call], 2)
  s.step(1, [text(triple)], 3)
  s.end(1)
  assert.deepEqual(s.sent, [visible, visible.repeat(2), triple])
})
test('块外文字不截断消息，明确沉默和工具后无正文不重试', () => {
  const s = setup()
  const final = '<message>没缓过来呢</message>'
  s.step(1, [text('开头<message>第一条</message>中间备注。' + final.repeat(2))])
  s.end(1)
  s.step(2, [reasoning, text('/')])
  s.end(2)
  s.step(3, [reasoning, call])
  s.step(3, [reasoning], 2)
  s.end(3)
  assert.deepEqual(s.sent, ['<message>第一条</message>' + final.repeat(2)])
  assert.equal(s.rewrites.length, 0)
})

test('保留同一轮相邻的重复正文、不同数值、引用和下一轮相同回复', () => {
  const s = setup()
  const one = '<message>还有 10 分钟</message>'
  const two = '<message>还有 11 分钟</message>'
  const quote = '<message><quote id="1"/>好</message>'
  s.step(1, [text(one + '<message><text>还有 10 分钟</text></message>' + two + quote + quote)])
  s.end(1)
  s.step(2, [text(one + one)])
  s.end(2)
  assert.deepEqual(s.sent, [one + '<message><text>还有 10 分钟</text></message>' + two + quote + quote, one + one])
})

for (const everyStep of [true, false, 'auto']) {
  test('相同或近似正文按步骤保留，同一事件回放只发一次 ' + everyStep, () => {
    const s = setup({ everyStep, dupSimilarity: 0.1 })
    const one = '<message>还有 10 分钟</message>'
    const two = '<message>还有 11 分钟</message>'
    s.step(1, [text(one)], 1)
    s.step(1, [text(one)], 1)
    s.step(1, [text(one)], 2)
    s.step(1, [text(two)], 3)
    s.end(1)
    assert.deepEqual(s.sent, everyStep ? [one, one, two] : [one + one + two])
  })
}

test('无令牌的延迟结束回执使用原会话键和旧轮身份，不借用排队轮次的时间', async () => {
  const releases = []
  let source
  const room = 'private:1#qq/adapter-onebot'
  const sendChain = new Map([[room, Promise.resolve()]])
  const state = {
    lastTurn: -1, text: '', senders: new Set(['u']), archiveSelf: 'one',
    archivePersona: { id: 'fish' }, archiveContextAt: 15,
    pendingArchiveNamespace: 'other', pendingArchiveSelf: 'two',
    pendingArchivePersona: { id: 'bird' }, pendingArchiveContextAt: 88,
  }
  const s = setup({}, {
    turnState: new Map([['sample', state]]),
    release: (...args) => releases.push(args),
    sendChain,
    deliver: async (_, text, opts) => { source = opts.impressionSource; return { sent: text } },
  })
  s.step(1, [text('<message>第一轮</message>')])
  s.end(1)
  assert.equal(state.archiveContextAt, 88)
  await sendChain.get(room)
  assert.deepEqual(source, { selfId: 'one', persona: 'fish', speakers: ['u'], contextAt: 15 })
  assert.deepEqual(releases, [['private:1#qq/adapter-onebot', 'sample']])
})
