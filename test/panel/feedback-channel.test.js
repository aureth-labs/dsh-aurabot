import test from 'node:test'
import assert from 'node:assert/strict'
import { createFeedback } from '../../client/core/ui/feedback-channel.ts'

test('同类反馈去重并延长展示时间，旧计时器无法移除更新的反馈', () => {
  const channel = createFeedback()
  channel.toast('已保存', 'ok')
  const previous = channel.read()[0]
  channel.toast('已保存', 'ok')
  assert.equal(channel.read().length, 1)
  const updated = channel.read()[0]
  assert.notEqual(previous.id, updated.id)
  channel.dismiss(previous.id)
  assert.equal(channel.read()[0], updated)
  channel.dismiss(updated.id)
  assert.deepEqual(channel.read(), [])
})

test('最多三条普通反馈，只在所属控制台展示，挂载和卸载不丢失累积队列', () => {
  const channel = createFeedback()
  const other = createFeedback()
  channel.toast('前一条')
  const events = []
  const off = channel.subscribe(rows => events.push(rows))
  assert.equal(events[0][0].text, '前一条')
  channel.toast('撤销失败')
  channel.toast('注意', 'warn')
  channel.toast('已经复制', 'ok')
  channel.toast('  ')
  assert.deepEqual(events.at(-1).map(item => item.kind), ['ok', 'warn', 'err'])
  assert.deepEqual(other.read(), [])
  off()
  channel.toast('下一个页面')
  assert.equal(events.length, 4)
  assert.equal(channel.read()[0].text, '下一个页面')
})
