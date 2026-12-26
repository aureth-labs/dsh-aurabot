// 正文污染闸：真实泄露样本 + 正常话不能误伤。
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { guardOutgoing, stripThinkingPrefix, isDegenerate } from '../src/chat/guard.js'
import { normalize } from '../src/core/config.js'
import { createHub } from '../src/chat/hub.js'

const previousDataDir = process.env.AURABOT_DATA_DIR
const testDataDir = mkdtempSync(join(tmpdir(), 'aurabot-thinking-guard-'))
process.env.AURABOT_DATA_DIR = testDataDir
after(() => {
  if (previousDataDir === undefined) delete process.env.AURABOT_DATA_DIR
  else process.env.AURABOT_DATA_DIR = previousDataDir
  try { rmSync(testDataDir, { recursive: true, force: true }) } catch {}
})

// 这两条是从万事屋群（group:941644689，2026-11-11）chatlog 里原样抄来的真实泄露。
const LEAK_1 = 'NSFW image + 筹集 joke. Not addressed to me. Silence.[沉默]'
const LEAK_2 = "Godot's story about 美服 印度人互喷 + 老白男娇喘 is funny. I could react with a laugh line. One line.美服这局也太热闹了 打着打着变现场喜剧 [sticker]"

test('真实泄露样本 1：整条都是内心判断，不发', () => {
  const r = guardOutgoing(LEAK_1)
  assert.equal(r.ok, false)
  assert.equal(r.reason, 'thinking-only')
})

test('真实泄露样本 2：切掉思考前缀，正好留下她想说的那句', () => {
  const r = guardOutgoing(LEAK_2)
  assert.equal(r.ok, true)
  assert.equal(r.text, '美服这局也太热闹了 打着打着变现场喜剧 [sticker]')
})

test('思考塌缩：做。重复 200 次被判退化', () => {
  const r = guardOutgoing('做。'.repeat(200))
  assert.equal(r.ok, false)
  assert.equal(r.reason, 'degenerate')
})

test('正常重复不误伤：好耶好耶好耶 / 哈哈哈哈哈哈', () => {
  assert.equal(isDegenerate('好耶好耶好耶'), false)
  assert.equal(isDegenerate('哈哈哈哈哈哈'), false)
  assert.equal(guardOutgoing('好耶好耶好耶').ok, true)
})

test('正常说话原样放行', () => {
  const ok = [
    '这画里的人又不是我，别拿张图就往我头上按',
    '没玩过也正常，那角色得靠酒精熬，你都拿去酿酒了',
    '刚吃完白米饭，幸福',
    'emmm 我想想',
    '好',
  ]
  for (const text of ok) {
    const r = guardOutgoing(text)
    assert.equal(r.ok, true, `不该拦：${text}`)
    assert.equal(r.text, text)
  }
})

test('空白 / 纯标点 / 只有沉默标记：不发', () => {
  for (const text of ['', '   ', '。。。', '！？', '[沉默]', '[沉默] [沉默]']) {
    const r = guardOutgoing(text)
    assert.equal(r.ok, false, `应该拦：${JSON.stringify(text)}`)
  }
})

test('草稿标记：整条不发', () => {
  const r = guardOutgoing('Reply: 今天有点累，先睡')
  assert.equal(r.ok, false)
  assert.equal(r.reason, 'draft')
})

test('草稿标记分档：强标记直接拦，弱标记交给复核', () => {
  for (const mark of ['Reply', 'Draft', 'Final', 'Plan', '自检', '思考', '内心']) {
    const r = guardOutgoing(`${mark}：用户现在想要一句回复`)
    assert.equal(r.ok, false, `${mark} 应该直接拦`)
    assert.equal(r.reason, 'draft', `${mark} 应该是 draft`)
  }
  for (const mark of ['Note', 'Careful', 'Watch', '注意', '定稿', '草稿']) {
    const text = `${mark}：同一段正常正文`
    const r = guardOutgoing(text)
    assert.equal(r.ok, false, `${mark} 不应在 guard 里直接放行`)
    assert.equal(r.reason, 'draft-suspect', `${mark} 应该进入复核`)
    assert.equal(r.candidate, text)
  }
})

test('正文行首的“注意：”进入弱标记复核，不直接吞掉', () => {
  const text = '一般分两种：\n\n注意：**同一个数据目录不要给两个进程同时写**'
  const r = guardOutgoing(text)
  assert.equal(r.ok, false)
  assert.equal(r.reason, 'draft-suspect')
  assert.equal(r.candidate, text)
})

test('弱标记只在正文来源复核：reasoning / interim 继续直接拦', () => {
  const text = '注意：用户在等回复'
  assert.equal(guardOutgoing(text, { source: 'reasoning' }).reason, 'draft')
  assert.equal(guardOutgoing(text, { source: 'interim' }).reason, 'draft')
  assert.equal(guardOutgoing(text, { source: 'message' }).reason, 'draft-suspect')
})

test('纯英文思考（切完没中文）：不发', () => {
  const r = stripThinkingPrefix('Let me think. The user wants me to react. Silence.')
  assert.equal(r, '')
})

test('中文元话语开头：当思考处理', () => {
  const r = stripThinkingPrefix('这条不是对我说的，先不接。')
  assert.equal(r, '')
})

test('英文整句但后面紧跟中文正文：保留正文', () => {
  const r = stripThinkingPrefix('One line.今天好累啊')
  assert.equal(r, '今天好累啊')
})

test('超长文本直接拦（防止整段思考倾倒）', () => {
  const r = guardOutgoing('啊'.repeat(3000))
  assert.equal(r.ok, false)
  assert.equal(r.reason, 'too-long')
})

// ---- 干活时贴代码 / 命令行：不能误伤 ----

const fence = '```'

test('干活时贴的代码块：整段放行', () => {
  const code = '给你改好了：\n' + fence + 'js\nfunction foo() {\n  return 1\n}\n' + fence
  const r = guardOutgoing(code)
  assert.equal(r.ok, true)
  assert.ok(r.text.includes('function foo'))
})

test('代码里的英文注释不能被当成思考前缀切掉', () => {
  const code = '看这里：\n' + fence + 'js\n// I should handle this.\nconst a = 1\n' + fence
  const r = guardOutgoing(code)
  assert.equal(r.ok, true)
  assert.ok(r.text.includes('I should handle this'), '注释要保留')
  assert.ok(r.text.includes('const a = 1'))
})

test('超过 2000 字的代码块：放行（上限 20k）', () => {
  const code = fence + '\n' + 'x'.repeat(3000) + '\n' + fence
  const r = guardOutgoing(code)
  assert.equal(r.ok, true)
})

test('超过 2000 字的普通文字：仍然拦', () => {
  const r = guardOutgoing('啊'.repeat(3000))
  assert.equal(r.ok, false)
  assert.equal(r.reason, 'too-long')
})

test('base64 / 哈希长串：不按复读拦', () => {
  const r = guardOutgoing('这是结果：' + 'A'.repeat(80))
  assert.equal(r.ok, true)
})

test('代码块外的思考前缀照样切，围栏内一个字不动', () => {
  const text = 'I could react. ' + fence + '\nconst a = 1\n' + fence
  const r = guardOutgoing(text)
  assert.equal(r.ok, true)
  assert.ok(r.text.startsWith(fence), '围栏内容保留')
  assert.ok(!r.text.includes('I could'), '思考前缀被切掉')
})

test('命令行多行：放行', () => {
  const r = guardOutgoing('先跑这两个：\necho %USERPROFILE%\ncd D:\\work\\qq\nnode --test')
  assert.equal(r.ok, true)
})

// ---- 强/弱标记分档 + 模型二次复核 ----

test('thinkingGuard 配置：默认开启弱标记模型复核，可关闭，超时钳制', () => {
  const cfg = normalize({})
  assert.deepEqual(cfg.chat.thinkingGuard, { enabled: true, modelReview: true, modelTimeoutMs: 4000 })
  const off = normalize({ chat: { thinkingGuard: { modelReview: false, modelTimeoutMs: 0 } } })
  assert.equal(off.chat.thinkingGuard.modelReview, false)
  assert.equal(off.chat.thinkingGuard.modelTimeoutMs, 500)
})

/** 造一个最小可用的 hub；返回 { hub, calls(), logs() }。 */
function makeHub (askImpl, patch) {
  const base = normalize({ enabled: true, dryRun: false, ...(patch || {}) })
  const logs = []
  let calls = 0
  const hub = createHub({
    dsh: {},
    getConfig: () => base,
    log: {
      info: (...a) => logs.push(a.join(' ')),
      warn: (...a) => logs.push(a.join(' ')),
      debug: (...a) => logs.push(a.join(' ')),
      error: () => {},
      child () { return this },
    },
    onebot: { call: async () => ({ message_id: 'm1' }) },
    outbox: null,
    stickers: { pickForReply: () => null, match: () => null, enabled: false, autoChance: 0, limitTagged: false, keywordExemption: false },
    tts: { speak: async () => ({ file: '', engine: 'x' }), enabled: false },
    buildTools: () => [],
    contextProviders: [],
    onActivity: () => {},
    hooks: {},
    capabilitiesOf: () => [],
    ...(askImpl ? { askModel: (o) => { calls++; return askImpl(o) } } : {}),
  })
  return { hub, calls: () => calls, logs }
}

const SUSPECT_NOTE = '一般分两种：\n\n注意：**同一个数据目录不要给两个进程同时写**'

test('弱标记复核：模型判 REPLY 后正常发出', async () => {
  const s = makeHub(async (o) => {
    assert.match(o.system, /出站消息审核器/)
    return 'REPLY'
  })
  const r = await s.hub.deliver('private:1', SUSPECT_NOTE, { userText: 'x' })
  assert.equal(s.calls(), 1)
  assert.match(String(r.sent), /注意：同一个数据目录不要给两个进程同时写/)
})

test('弱标记复核：模型判 DRAFT 时保持沉默，日志能看出原因', async () => {
  const s = makeHub(async () => 'DRAFT')
  const r = await s.hub.deliver('private:1', SUSPECT_NOTE, { userText: 'x' })
  assert.equal(s.calls(), 1)
  assert.ok(!r || !r.sent)
  assert.ok(s.logs.some((l) => l.includes('这条没发出去') && l.includes('draft-suspect')))
})

test('弱标记复核：超时、抛错、输出不合规都按草稿拦下，不卡住', async () => {
  for (const ask of [
    () => new Promise(() => {}),
    async () => { throw new Error('boom') },
    async () => 'REPLY 但还有一些解释',
  ]) {
    const s = makeHub(ask, { chat: { thinkingGuard: { modelTimeoutMs: 500 } } })
    const t0 = Date.now()
    const r = await s.hub.deliver('private:1', SUSPECT_NOTE, { userText: 'x' })
    assert.ok(Date.now() - t0 < 4000, '复核不能卡住回复')
    assert.equal(s.calls(), 1)
    assert.ok(!r || !r.sent)
  }
})

test('弱标记复核：没有 askModel / 关掉 modelReview 时退回严格拦下', async () => {
  const noHost = makeHub(null)
  assert.ok(!(await noHost.hub.deliver('private:1', SUSPECT_NOTE, { userText: 'x' }))?.sent)
  const off = makeHub(async () => 'REPLY', { chat: { thinkingGuard: { modelReview: false } } })
  const r = await off.hub.deliver('private:1', SUSPECT_NOTE, { userText: 'x' })
  assert.equal(off.calls(), 0)
  assert.ok(!r || !r.sent)
  assert.ok(off.logs.some((l) => l.includes('draft-suspect')))
})

test('强标记和正常正文不触发复核', async () => {
  const s = makeHub(async () => 'REPLY')
  await s.hub.deliver('private:1', 'Reply: 今天有点累，先睡', { userText: 'x' })
  await s.hub.deliver('private:1', '好耶，今天也辛苦啦', { userText: 'x' })
  assert.equal(s.calls(), 0)
})

test('弱标记复核结果短缓存：同一段文本不重复问模型', async () => {
  const s = makeHub(async () => 'REPLY')
  await s.hub.deliver('private:1', SUSPECT_NOTE, { userText: 'x' })
  await s.hub.deliver('private:1', SUSPECT_NOTE, { userText: 'x' })
  assert.equal(s.calls(), 1)
})
