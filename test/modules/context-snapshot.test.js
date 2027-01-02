import { test } from 'node:test'
import { decideGroupReply } from '../../src/chat/policy/rules/group.ts'
import assert from 'node:assert/strict'
import { sessionStreamProxy } from '../../src/core/llm/usage/proxy.ts'

test('只移除被后续运行时快照取代的提醒，保留真实消息、时间和工具结果', () => {
  const messages = Object.freeze(
    Array.from({ length: 20 }, (_, i) => [
      { role: 'user', source: { kind: 'runtime-context', form: 'snapshot' }, content: 'cwd ' + i },
      { role: 'user', content: 'cwd ' + i },
      { role: 'user', source: { kind: 'time-context' }, content: 'time ' + i },
      { role: 'tool', content: 'result' },
    ]).flat(),
  )
  let sent
  const proxy = sessionStreamProxy(
    (id) => (id === 'a' ? 'group:1' : ''),
    undefined,
    undefined,
    undefined,
    (req) => {
      sent = req
      return []
    },
  )
  const send = (sessionId, input) => {
    const req = Object.freeze({ sessionId, messages: input })
    proxy(req, () => {
      sent = req
      return []
    })
    return sent.messages
  }
  assert.equal(send('other', messages), messages)
  const compact = send('a', messages)
  assert.deepEqual(
    compact,
    messages.filter((_, i) => i % 4 !== 0 || i === 76),
  )
  assert.equal(send('a', compact), compact)
  assert.equal(messages.length, 80)
})

test('完整人格替换后，只向模型发送最后一份系统提示词，保留聊天、工具和其他来源的消息', () => {
  const persona = (text, name = 'deployment:persona-prefix') => ({
    role: 'system', content: [{ type: 'text', text }],
    source: {
      kind: 'system-prompt', reset: true, complete: true,
      sections: [{ name, state: 'active', order: 0, contentIndex: 0 }],
    },
  })
  const expired = persona('已删除的文件')
  const current = persona('新的提示词')
  const partial = persona('增量指令')
  partial.source.complete = false
  const other = persona('其他来源', 'other')
  const fake = { ...expired, role: 'user' }
  const tool = { role: 'tool', content: '已删除的文件' }
  const snapshot = { role: 'user', source: { kind: 'runtime-context', form: 'snapshot' } }
  const recent = { ...snapshot, content: '新状态' }
  const history = Object.freeze([snapshot, expired, fake, persona('过渡版'), tool, current, partial, other, recent])
  let sent
  const hook = sessionStreamProxy(id => id === 'main' ? 'private:1' : '', undefined, undefined, undefined,
    req => { sent = req.messages; return [] })
  const send = (sessionId, messages) => {
    hook(Object.freeze({ sessionId, messages }), () => { sent = messages; return [] })
    return sent
  }
  assert.equal(send('other', history), history)
  const outgoing = send('main', history)
  assert.deepEqual(outgoing, [current, fake, tool, partial, other, recent])
  assert.equal(send('main', outgoing), outgoing)
  assert.equal(history[1], expired)
  assert.equal(history.length, 9)
})

test('同一群聊，普通机器人的续聊或关键词唤醒降权，直接提及和引用不降权', () => {
  const p = {
    scene: { kind: 'continue' },
    continuing: true,
    hour: 12,
    now: Date.now(),
    rand: () => 0.5,
  }
  assert.ok(decideGroupReply(p).reply)
  assert.ok(!decideGroupReply({ ...p, botSender: true }).reply)
  assert.ok(decideGroupReply({ ...p, botSender: true, rand: () => 0.02 }).reply)
  const direct = { ...p, scene: { kind: 'direct' }, botSender: true }
  assert.ok(!decideGroupReply(direct).reply)
  assert.ok(decideGroupReply({ ...direct, addressed: true }).reply)
})
