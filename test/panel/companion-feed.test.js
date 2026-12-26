import test from 'node:test'
import assert from 'node:assert/strict'
import { appendReceipt, entranceDistance, mergePage, newBubbleIds, recoverDraft, settleBubble } from '../../client/tabs/overview/companion-feed.ts'

const page = (...numbers) => ({ messages: numbers.map(at => ({ id: String(at), at })), hasEarlier: numbers[0] > 1 })
const feed = (...numbers) => ({ rows: page(...numbers).messages, more: numbers[0] > 1 })

test('本地气泡在回执后保留 React 键，关联表与聊天记录同为 500 条上限', () => {
  const keys = new Map()
  for (let n = 0; n <= 500; n++) settleBubble(keys, 'outbox-' + n, { id: String(n) })
  assert.equal(keys.size, 500)
  assert.equal(keys.get('0'), undefined)
  assert.equal(keys.get('500'), 'outbox-500')
  assert.equal(entranceDistance(0, 40, true), 0)
  assert.equal(entranceDistance(500, 495, true), 64)
  assert.equal(entranceDistance(500, 495, false), 36)
  assert.equal(entranceDistance(500, 20, true), 460)
})

test('发送失败只恢复原草稿和附件，不会拼接或覆盖正在输入的下一条消息', () => {
  const failed = { key: 'outbox-1', at: 1, draft: 'inspect', files: [{ name: 'a.png' }] }
  assert.deepEqual(recoverDraft(failed, ''), { draft: 'inspect', files: failed.files, unsent: null })
  assert.deepEqual(recoverDraft(failed, '新的消息'), { draft: '新的消息', files: [], unsent: failed })
  assert.equal(recoverDraft(failed, ' ').draft, ' ')
})

test('首页从最旧气泡翻页，长轮询不重置已读完的历史页', () => {
  const loaded = mergePage(feed(3, 4), page(1, 2), '3')
  assert.deepEqual(loaded, feed(1, 2, 3, 4))
  assert.deepEqual(mergePage(loaded, page(4, 5)), feed(1, 2, 3, 4, 5))
  assert.equal(mergePage(loaded, page(1, 2), '3'), loaded)
})

test('发送回执与轮询乱序到达也不丢消息、不重复', () => {
  const initial = mergePage(feed(4), page(1, 2, 3))
  assert.deepEqual(initial, feed(1, 2, 3, 4))
  const next = mergePage(initial, page(3, 4, 5))
  assert.deepEqual(next, feed(1, 2, 3, 4, 5))
  assert.deepEqual(mergePage(next, page(3, 4)), next)
})

test('满 500 条后只保留最新消息', () => {
  const full = feed(...Array.from({ length: 500 }, (_, index) => index + 1))
  const next = mergePage(full, page(500, 501))
  assert.equal(next.rows.length, 500)
  assert.equal(next.rows[0].id, '2')
  assert.equal(next.rows.at(-1).id, '501')
  assert.equal(next.more, false)
})

test('历史记录按服务器顺序展示，发送和紧随的回复只各自入场一次', () => {
  const initial = mergePage(feed(), page(1, 2))
  assert.deepEqual(newBubbleIds(feed(), initial, true), [])
  const receipt = { at: 3, id: '3' }
  const reply = { at: 3, id: '4' }
  const sent = appendReceipt(initial, receipt)
  const delivered = mergePage(sent, { messages: [...initial.rows, receipt, reply], hasEarlier: false })
  assert.deepEqual(newBubbleIds(initial, sent, false), ['3'])
  assert.deepEqual(newBubbleIds(sent, delivered, true), ['4'])
  assert.deepEqual(delivered.rows.map(row => row.id), ['1', '2', '3', '4'])
  assert.equal(appendReceipt(delivered, receipt), delivered)
  assert.deepEqual(newBubbleIds(feed(3, 4), delivered, false), [])
  assert.deepEqual(newBubbleIds(feed(), feed(1), false), ['1'])
})
