import { test } from 'node:test'
import assert from 'node:assert/strict'

export function registerQueueTests({ deferred, setup, event, at, until, watchTurn, settle }) {
  test('新问题不清除待补发的回复，明确更正时才撤销', async t => {
    t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: Date.now() })
    const discarded = []
    const s = setup(t, { outbox: { discardReplies: (...args) => discarded.push(args) } })
    await s.hub.onMessage(event('private', '还有一个问题'))
    assert.equal(discarded.length, 0)
    await s.hub.onMessage(event('private', '更正，上一条请忽略'))
    assert.equal(discarded.length, 1)
  })

  for (const [kind, gap, immediate, finishEarly] of [
    ['private', 12000, false, false],
    ['group', 12000, false, false],
    ['private', 6000, false, true],
    ['group', 6000, false, true],
    ['private', 100, true, false],
  ]) {
    test(kind + ' 连发间隔 ' + gap + 'ms，后续提问不会丢掉已经生成的答复', async t => {
      t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: Date.now() })
      const hold = deferred()
      t.after(hold.resolve)
      const inputs = []
      const s = setup(t, {
        patch: immediate ? { chat: { inputWait: { mode: 'off' } } } : {},
        brain: async ({ inputText }) => {
          if (inputs.push(inputText) === 1) {
            await hold.promise
            return '<message>第一份答复</message>'
          }
          return immediate ? '/' : '<message>第二份答复</message>'
        },
      })
      const say = text => s.hub.onMessage(event(kind, text, kind === 'group' ? [at] : []))
      await say('为什么会吞消息？')
      const initial = immediate ? 1 : 5001
      t.mock.timers.tick(initial)
      await until(() => inputs.length === 1)
      const { agent } = watchTurn(s)
      t.mock.timers.tick(gap - initial)
      await say('每次回复等待的时间咋调')
      if (!finishEarly) {
        t.mock.timers.tick(20001)
        await settle()
      }
      hold.resolve()
      for (let i = 0; i < 3; i++) {
        await settle()
        t.mock.timers.tick(20001)
      }
      assert.equal(agent.steered.length, 0)
      assert.equal(inputs.length, 2)
      assert.match(inputs[1], /等待的时间/)
      assert.equal(s.sent().length, immediate ? 1 : 2)
      assert.match(JSON.stringify(s.sent()[0]), /第一份答复/)
      if (!immediate) assert.match(JSON.stringify(s.sent()[1]), /第二份答复/)
    })
  }

  test('群里最后单独 @ 时，优先关注同一人连发的未答问题，排除其他人和过期内容', async t => {
    t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: Date.now() })
    const s = setup(t)
    await s.hub.onMessage(event('group', '之前的无关话题'))
    t.mock.timers.tick(60000)
    const entries = ['为啥现在会吞消息啊？', '连续发两条消息，只能回复后一条', '每次回复等待的时间咋调']
      .map(text => event('group', text))
    const mention = event('group', '', [at])
    for (const [index, delay] of [6000, 12000, 11000].entries()) {
      await s.hub.onMessage(entries[index])
      t.mock.timers.tick(delay)
    }
    const other = event('group', '另外一个人的发言')
    other.user_id = other.sender.user_id = 90001
    await s.hub.onMessage(other)
    await s.hub.onMessage(mention)
    t.mock.timers.tick(20001)
    await settle()
    assert.equal(s.fake.turns.length, 1)
    const prompt = s.fake.turns[0].inputText
    assert.equal(prompt.match(/本轮关注 ([^：]+)/)?.[1], [...entries, mention].map(e => e.message_id).join('、'))
    assert.match(prompt, /吞消息[\s\S]*连续发两条[\s\S]*等待的时间/)
    assert.doesNotMatch(prompt, /可能相关的旁观发言：/)
  })

  test('连续两问合批时，提醒一起回答且不改写用户原文', async t => {
    t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: Date.now() })
    const s = setup(t)
    await s.hub.onMessage(event('private', '为什么会吞消息？'))
    t.mock.timers.tick(1000)
    await s.hub.onMessage(event('private', '每次回复等待的时间咋调？'))
    t.mock.timers.tick(20001)
    await settle()
    assert.equal(s.fake.turns.length, 1)
    const turn = s.fake.turns[0]
    assert.match(turn.inputText, /吞消息[\s\S]*等待的时间/)
    assert.match(turn.userText, /兼顾本轮尚未回答/)
    assert.doesNotMatch(turn.inputText, /兼顾本轮尚未回答/)
  })

  test('多人同时 @，其他人的独立提问排队，不抢占或重复回答', async (t) => {
    t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: Date.now() })
    const first = deferred()
    t.after(first.resolve)
    const inputs = []
    const s = setup(t, {
      brain: async ({ inputText }) => {
        inputs.push(inputText)
        const n = inputs.length
        if (n === 1) await first.promise
        return '<message>回答第' + n + '批</message>'
      },
    })
    await s.hub.onMessage(event('group', '推荐小说', [at]))
    t.mock.timers.tick(20001)
    await until(() => inputs.length === 1)
    const { agent, cancelled } = watchTurn(s)
    const incoming = ['推荐电影', '明天天气', '附近美食'].map((text, i) => {
      const ev = event('group', text, [at])
      ev.user_id = ev.sender.user_id = 90001 + i
      ev.sender.nickname = '同学' + i
      return ev
    })
    await Promise.all(incoming.map((ev) => s.hub.onMessage(ev)))
    await s.hub.onMessage(incoming[0])
    t.mock.timers.tick(20001)
    await settle()
    assert.equal(inputs.length, 1)
    first.resolve()
    for (let n = 0; n < 6; n++) {
      await settle()
      t.mock.timers.tick(20001)
    }
    assert.equal(cancelled(), 0)
    assert.equal(agent.steered.length, 0)
    assert.ok(inputs.length >= 2 && inputs.length <= 4)
    for (const text of ['推荐电影', '明天天气', '附近美食'])
      assert.equal(inputs.slice(1).join('').split(text).length - 1, 1, text)
    assert.equal(s.sent().length, inputs.length)
    assert.match(JSON.stringify(s.sent()[0]), /回答第1批/)
  })
}
