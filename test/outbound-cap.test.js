import { test } from 'node:test'
import assert from 'node:assert/strict'
import { MAX_OUTBOUND_CHARS, MAX_BUBBLE_CHARS, capOutboundSegments, parseReply } from '../src/chat/reply.js'
import { normalize } from '../src/core/config.js'
import { botSentGroupEntry } from '../src/chat/hub.js'

const text = (value) => ({ type: 'text', data: { text: value } })
const quote = { type: 'reply', data: { id: '42' } }
const image = { type: 'image', data: { file: 'base64://AAAA' } }

test('短消息原样放行', () => {
  const message = [text('在吗')]
  const out = capOutboundSegments(message)
  assert.equal(out.trimmed, false)
  assert.equal(out.total, 2)
  assert.equal(out.message, message)
})

test('正好等于上限不截断', () => {
  const out = capOutboundSegments([text('鱼'.repeat(MAX_OUTBOUND_CHARS))])
  assert.equal(out.trimmed, false)
  assert.equal(out.total, MAX_OUTBOUND_CHARS)
  assert.equal(out.message[0].data.text.length, MAX_OUTBOUND_CHARS)
})

test('超过上限截到 3500 字，保留开头', () => {
  const out = capOutboundSegments([text('在吗'.repeat(27000))])
  assert.equal(out.trimmed, true)
  assert.equal(out.total, 54000)
  assert.equal(out.message.length, 1)
  assert.equal(out.message[0].data.text, '在吗'.repeat(MAX_OUTBOUND_CHARS / 2))
})

test('多段文字按顺序吃掉额度', () => {
  const out = capOutboundSegments([text('a'.repeat(3000)), text('b'.repeat(1000))])
  assert.equal(out.message.length, 2)
  assert.equal(out.message[0].data.text.length, 3000)
  assert.equal(out.message[1].data.text.length, 500)
})

test('额度用完后不留下空文字段', () => {
  const out = capOutboundSegments([text('a'.repeat(MAX_OUTBOUND_CHARS)), text('b')])
  assert.equal(out.message.length, 1)
  assert.equal(out.message[0].data.text.length, MAX_OUTBOUND_CHARS)
})

test('引用与图片段原样保留', () => {
  const out = capOutboundSegments([quote, text('x'.repeat(4000)), image])
  assert.equal(out.message.length, 3)
  assert.equal(out.message[0], quote)
  assert.equal(out.message[1].data.text.length, MAX_OUTBOUND_CHARS)
  assert.equal(out.message[2], image)
})

test('上限可覆盖，默认 3500', () => {
  assert.equal(MAX_OUTBOUND_CHARS, 3500)
  const out = capOutboundSegments([text('很长的一段话')], 3)
  assert.equal(out.trimmed, true)
  assert.equal(out.message[0].data.text, '很长的')
})

test('超 1000 字分段清单通过 parseReply 自动拆成多条 <= 1000 字气泡且不丢内容', () => {
  const para = (label, n) => `${label}：${'测'.repeat(n)}`
  const longList = [para('1. 第一大类', 450), para('2. 第二大类', 450), para('3. 第三大类', 920)].join('\n\n')
  assert.ok(longList.length > 1800)
  const parsed = parseReply(longList)
  assert.equal(parsed.silent, false)
  assert.equal(parsed.items.length, 2)
  for (const it of parsed.items) assert.ok(it.value.length <= MAX_BUBBLE_CHARS)
  const joined = parsed.items.map((it) => it.value).join('')
  assert.ok(joined.includes('第一大类') && joined.includes('第二大类') && joined.includes('第三大类'))
  assert.equal(parsed.items.reduce((sum, it) => sum + it.value.length, 0) + 2, longList.length)
})

test('2800+ 字连续多段拆成多条 <= 1000 字气泡且不被 capBubbles 粘回巨型单条', () => {
  const blocks = Array.from({ length: 6 }, (_, i) => `段${i + 1}：${'字'.repeat(480)}`).join('\n\n')
  assert.ok(blocks.length > 2800)
  const parsed = parseReply(blocks)
  assert.equal(parsed.silent, false)
  assert.ok(parsed.items.length >= 3)
  for (const it of parsed.items) assert.ok(it.value.length <= MAX_BUBBLE_CHARS, `bubble length ${it.value.length} > ${MAX_BUBBLE_CHARS}`)
})

test('config.normalize 提供三项字数上限默认值并执行上下界夹取', () => {
  const def = normalize({}).chat
  assert.equal(def.maxOutboundChars, 3500)
  assert.equal(def.maxBubbleChars, 1000)
  assert.equal(def.chatlogMaxChars, 3500)

  const empty = normalize({ chat: { maxOutboundChars: '', maxBubbleChars: null } }).chat
  assert.equal(empty.maxOutboundChars, 3500)
  assert.equal(empty.maxBubbleChars, 1000)

  const clamped = normalize({ chat: { maxOutboundChars: 99999, maxBubbleChars: 50, chatlogMaxChars: 5000 } }).chat
  assert.equal(clamped.maxOutboundChars, 20000)
  assert.equal(clamped.maxBubbleChars, 200)
  assert.equal(clamped.chatlogMaxChars, 5000)
})

test('parseReply 支持通过 maxBubbleChars 自定义单条气泡拆分与合并上限', () => {
  const text = Array.from({ length: 6 }, (_, i) => `段${i + 1}：${'测'.repeat(210)}`).join('\n\n')
  const parsed = parseReply(text, { maxBubbleChars: 400 })
  assert.equal(parsed.silent, false)
  assert.ok(parsed.items.length >= 4)
  for (const it of parsed.items) assert.ok(it.value.length <= 400, `bubble length ${it.value.length} > 400`)
})

test('botSentGroupEntry 支持自定义 maxChars（对齐 chatlogMaxChars）', () => {
  const long = botSentGroupEntry([{ type: 'text', data: { text: '字'.repeat(4000) } }], { maxChars: 3500 })
  assert.equal(long.text.length, 3500)
})
