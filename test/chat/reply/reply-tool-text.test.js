import { test } from 'node:test'
import assert from 'node:assert/strict'
import { parseReply, stripToolText } from '../../../src/chat/reply/index.ts'
import { normalize } from '../../../src/core/config/index.ts'
import { rulesText } from '../../../src/persona/personas.ts'

const texts = (r) => r.items.filter((i) => i.kind === 'text').map((i) => i.value)

test('写成文字的工具调用不发到 QQ，前面的话留着', () => {
  const r = parseReply(
    '来啦来啦，最后一张了哦\n<draw_image">\n<prompt>可爱动画风少女自拍：\n笑得眼睛弯弯</prompt>',
  )
  const all = texts(r).join('\n')
  assert.match(all, /来啦来啦/)
  assert.doesNotMatch(all, /draw_image|prompt|自拍/)
})

test('整段都是工具文字时什么也不发', () => {
  assert.deepEqual(texts(parseReply('<draw_image">\n<prompt>画一只猫</prompt>')), [])
})

test('正常的标签和文字不受影响', () => {
  assert.equal(stripToolText('我喜欢 snake_case 和 <3'), '我喜欢 snake_case 和 <3')
  assert.ok(parseReply('<voice>你好</voice>').items.some((i) => i.kind === 'voice'))
  assert.ok(parseReply('<sticker:开心>').items.some((i) => i.kind === 'sticker'))
})

test('社交规则：不能操作电脑，但画画这类工具照用', () => {
  const rules = rulesText(
    'social',
    normalize({ imageGen: { enabled: true, baseUrl: 'x', model: 'y' } }),
  )
  assert.match(rules, /draw_image/)
  assert.match(rules, /不能跑命令、不能读写电脑上的文件/)
  assert.match(rules, /只按本轮工具和任务策略处理请求/)
  assert.doesNotMatch(rules, /没有任何电脑操作能力/)
})

test('直接交办优先回应，主动联系和追问可以选择静默', () => {
  const rules = rulesText('social', normalize({ ownerName: '哥哥' }))
  assert.match(rules, /不接话时只输出 \//)
  assert.match(rules, /被 @ 或提到名字不代表必须插话/)
  assert.doesNotMatch(rules, /哥哥/)
  assert.match(rules, /即使对象是管理者也可以不发言/)
  const direct = rulesText('private', normalize({ ownerName: '哥哥' }))
  assert.doesNotMatch(direct, /哥哥/)
  assert.match(direct, /印象卡里的昵称/)
  assert.match(direct, /主人当面提出问题或交办任务时优先正面回应/)
  assert.match(direct, /即使对象是主人也可以不发言/)
  assert.equal(parseReply('[沉默]').silent, true)
})

test('模型写成 [表情: 描述] 时按表情标签处理，不把描述当正文', () => {
  const r = parseReply('她说[表情: 无语死鱼脸]')
  assert.deepEqual(texts(r), ['她说'])
  assert.equal(
    r.items.some((i) => i.kind === 'sticker' && i.value === '无语死鱼脸'),
    true,
  )
})

test('模型漏出的 output/results 信封结束标签不单独发成气泡', () => {
  assert.deepEqual(texts(parseReply('嗯 早上球场估计空着 下午人齐了再去 </output> </results>')), [
    '嗯 早上球场估计空着 下午人齐了再去',
  ])
  assert.deepEqual(texts(parseReply('你好|||</output>|||</results>')), ['你好'])
})

test('协议尾巴带调用编号时保留正文，单独的闭标签不成为气泡', () => {
  const tail = '</arg_value:6124c78e> </tool_call:6124c78e> </tool_calls:6124c78e>'
  assert.equal(stripToolText('下午好' + tail).trim(), '下午好')
  assert.deepEqual(texts(parseReply('下午好|||' + tail)), ['下午好'])
  assert.equal(stripToolText('前</arg_key:A-37_d>中</arg_value:A-37_d>后'), '前中后')
})

test('成对的带编号调用连同参数一起清理，兼容独立的参数标签和全角符号', () => {
  const block =
    '<tool_calls:a2e><tool_call:a2e name="f"><arg_key:a2e>键</arg_key:a2e>' +
    '<arg_value:a2e>参数</arg_value:a2e></tool_call:a2e></tool_calls:a2e>'
  assert.equal(stripToolText('前' + block + '后'), '前后')
  assert.deepEqual(texts(parseReply(block)), [])
  assert.equal(stripToolText('<arg_key>键</arg_key>＜arg_value：ａｂｃ＞值＜/arg_value：ａｂｃ＞'), '')
})

test('调用编号的判断不会吞掉时间、聊天控制、普通文字或不合法编号', () => {
  for (const s of [
    '<12:30> <face:微笑> <voice>你好</voice> <sticker:开心> <at:12345> <reply:99> <3',
    '<prompt: 这是啥>', '<prompt: hello world>', '<prompt:ab>', '<prompt:' + 'a'.repeat(65) + '>',
  ]) assert.equal(stripToolText(s), s)
})
