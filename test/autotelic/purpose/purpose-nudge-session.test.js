import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createFakeDsh } from '../../helpers/fake-dsh.js'
import { createHub } from '../../helpers/hub.js'
import { createPlanningEngine } from '../../../packages/modules/autotelic/planning-engine.ts'
import { openOwnerChannel } from '../../../packages/modules/purpose/owners.ts'
import { createNudge } from '../../../packages/modules/purpose/impl/module/nudge.ts'
import { purposeConfig } from '../../../packages/modules/purpose/impl/module/config.ts'
import { normalize } from '../../../src/core/config/index.ts'
import { cleanupDir } from '../../helpers/cleanup.js'

const OWNER = '10000001'
const CHAT = `private:${OWNER}#qq/adapter-onebot`
const settle = async () => {
  for (let i = 0; i < 30; i++) await new Promise(setImmediate)
}

function setup(t, { brain, review } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'aurabot-nudge-session-'))
  const old = process.env.AURABOT_DATA_DIR
  process.env.AURABOT_DATA_DIR = dir
  process.env.AURABOT_WORKSPACE = join(dir, 'workspace')
  const sent = []
  const cfg = normalize({
    enabled: true,
    owners: [{ platform: 'qq', userId: String(OWNER) }],
    ownerName: '主人',
    workspaceDir: dir,
    voice: { enabled: false },
    stickers: { enabled: false },
  })
  const fake = createFakeDsh({ brain })
  const hub = createHub({
    dsh: fake.ctx,
    getConfig: () => cfg,
    log: Object.fromEntries(['info', 'warn', 'debug', 'error'].map((k) => [k, () => {}])),
    onebot: {
      async call() {
        return { message_id: 1 }
      },
    },

    buildTools: () => [{ name: 'aura-tool-local_probe', execute: async () => ({ ok: true }) }],
    hooks: {
      send: async (segments) => {
        sent.push(segments)
        return segments
      },
    },
  })

  fake.ctx.on('session/event', (session, event) => hub.onSessionEvent(session, event))
  t.after(() => {
    hub.dispose()
    fake.dispose()
    if (old === undefined) delete process.env.AURABOT_DATA_DIR
    else process.env.AURABOT_DATA_DIR = old

    try {
      cleanupDir(dir)
    } catch {}
  })
  return { hub, fake, sent, cfg }
}

test('真实追问路径复用 Harness 私聊，只允许本轮生成的完整消息按顺序投递一次', async t => {
  let answer = '<message>还好吗？</message>'
  const { hub, fake, cfg, sent } = setup(t, { brain: async () => answer })
  const target = { platform: 'qq', botId: 'adapter-onebot', type: 'private', id: OWNER }
  cfg.owners = [{ platform: 'qq', botId: target.botId, userId: OWNER }]
  cfg.speakUp = { ...cfg.speakUp, enabled: true, nudge: true, awakeFrom: 0, awakeTo: 0 }
  const delivered = []
  const bot = {
    platform: 'qq', id: target.botId, selfId: '123456', status: 'online',
    async sendPrivateMessage(id, el) {
      assert.equal(id, OWNER)
      delivered.push(el.attrs.content)
      return [String(delivered.length)]
    },
  }
  const rows = [{ role: 'assistant', text: '还好吗？', at: Date.now() - 20 * 60000 }]
  const timeline = {
    enabled: () => true,
    read: () => ({ messages: [...rows], busy: hub.turnRunning(CHAT), revision: rows.length }),
    record: (_target, _self, _persona, row) => rows.push(row),
  }
  const channel = openOwnerChannel({
    root: { config: cfg }, bots: { list: () => [bot], get: () => bot },
    chat: { muted: () => false, runTurnInChat: hub.runTurnInChat },
    get: name => name === 'room-timeline' ? timeline : undefined,
    require: () => timeline,
    llm: { generate: assert.fail },
  }, target, bot, () => true)
  const first = await hub.runTurnInChat(CHAT, '今天有点忙', { suppressDelivery: true })
  assert.equal(first.raw, answer)
  const sid = fake.turns.at(-1).sessionId
  assert.ok(sid)
  const nudge = createNudge({
    channel, getConfig: () => cfg, recentInbound: () => [], log: { warn: assert.fail },
    nudgeFile: () => join(process.env.AURABOT_DATA_DIR, 'nudge-test.json'),
  })
  const state = { countToday: 0 }
  for (const text of ['未包裹的文字', '安静结束。', '/', '<message>没闭合',
    '<message><b>缺闭合</message>', '<think><message>内部说明</message></think>',
    '<message>外层<message>内层</message></message>', '`<message>代码</message>`']) {
    answer = text
    const turn = {}
    assert.equal(await channel.generate('追问测试', turn), text)
    assert.equal(await channel.send(text, 'purpose-nudge', turn), false)
  }
  const turn = {}
  answer = '<message>原文</message>'
  await channel.generate('只能发送会话原稿', turn)
  assert.equal(await channel.send('<message>伪造内容</message>', 'purpose-nudge', turn), false)
  assert.equal(await channel.send(answer, 'purpose-nudge', turn), false)
  answer = '块外说明<message>安静结束。</message><message>第二条</message>备注'
  assert.equal(await nudge.maybeNudge(cfg, purposeConfig(cfg), state), true)
  assert.equal(state.countToday, 1)
  assert.deepEqual(delivered, ['安静结束。', '第二条'])
  assert.deepEqual(sent, [], 'Harness 生成阶段不能重复发出消息')
  assert.ok(fake.turns.every(turn => turn.sessionId === sid))
  assert.equal(fake.turns.at(-1).reply, answer)
  assert.match(fake.turns.at(-1).userText, /值得打扰/)
  assert.equal(hub.sessions()[CHAT].sessionId, sid)

  const gate = Promise.withResolvers()
  const delayed = {}
  answer = gate.promise
  const draft = channel.generate('生成中收到用户答复', delayed)
  await settle()
  rows.push({ role: 'user', text: '我刚回来了', at: Date.now() })
  gate.resolve('<message>不用再追问了</message>')
  assert.equal(await draft, '')
  assert.equal(await channel.send(await answer, 'purpose-nudge', delayed), false)
  assert.deepEqual(delivered, ['安静结束。', '第二条'])
})

test('自主计划在原主人私聊生成并自查原文，静默或撤权不投递，不占用发言冷却', async t => {
  let reply = '<message>你好</message>'
  let checks = 0
  let verdict = '{"loss":"错过约定"}'
  let current = true
  const { hub, cfg, fake, sent } = setup(t, { brain: async ({ text }) => {
    if (text.includes('删掉这条消息')) {
      checks++
      if (text.includes('撤权测试')) current = false
      return verdict
    }
    return reply
  } })
  cfg.owners = [{ platform: 'qq', botId: 'adapter-onebot', userId: OWNER }]
  await hub.runTurnInChat(CHAT, '普通聊天', { suppressDelivery: true })
  const sid = fake.turns.at(-1).sessionId
  const own = (...args) => join(process.env.AURABOT_DATA_DIR, 'plans', ...args)
  let auto = false
  const { exec } = createPlanningEngine({
    ctx: { root: { config: cfg }, scope: { isActive: true }, dataDir: own },
    own, hub, settings: () => ({ autoConfirmOwner: auto, budgetActionsPerHour: 30 }), log: {},
    note() {}, constraintFile: () => own('rules'),
  }).ctxOf()
  let id = 0
  const run = () => exec.run({
    id: 't' + ++id, intent: '试试问候', tag: '问候', ownerSide: true,
    steps: [{ desc: '约定的问候', level: 'touch-owner' }],
  }, { plan: { resolveEvidence: () => current } })
  assert.equal((await run()).status, 'queued')
  assert.equal(fake.turns.length, 1)
  auto = true
  for (reply of ['/', '安静结束。', '[沉默]', '{"done":true,"content":"安静结束。"}',
    '<message>不完整', '<message><img src="a"/></message>']) {
    assert.equal((await run()).status, 'aborted')
    assert.equal(fake.turns.at(-1).sessionId, sid)
    assert.match(fake.turns.at(-1).userText, /【自主计划】/)
  }
  assert.equal(checks, 0)
  reply = '<message>撤权测试</message>'
  assert.equal((await run()).status, 'blocked')
  assert.equal(current, false)
  current = true
  reply = '<message>安静结束。</message>'
  for (verdict of ['{"loss":""}', '{"loss":"   "}', '{"loss":true}', '/', '<message>错误的自查</message>']) {
    const blocked = await run()
    assert.equal(blocked.status, 'blocked')
    assert.match(blocked.why, /未通过自查/)
  }
  assert.deepEqual(sent, [])
  verdict = '{"loss":"错过约定"}'
  const approved = await run()
  assert.equal(approved.status, 'done', approved.why)
  assert.equal(checks, 7)
  assert.equal(fake.turns.at(-2).sessionId, sid)
  assert.match(fake.turns.at(-1).userText, /安静结束。/)
  assert.equal(sent.length, 1)
  assert.match(JSON.stringify(sent), /安静结束。/)
})

test('Harness 拒绝草稿提交时静默释放，下一轮仍能正常使用工具并回复', async t => {
  const { fake, hub, sent } = setup(t, { brain: async () => '<message>在呢</message>' })
  await hub.runTurnInChat(CHAT, '准备会话', { suppressDelivery: true })
  const agent = fake.agents.get(fake.turns.at(-1).sessionId)
  const followup = agent.followup
  assert.ok(agent.tools.has('aura-tool-local_probe'))
  agent.followup = async () => { throw new Error('提交失败') }
  const result = await hub.runTurnInChat(CHAT, '追问', { noTools: true })
  assert.equal(result.reason, 'generation-failed')
  assert.equal(hub.busy(), false)
  assert.ok(agent.tools.has('aura-tool-local_probe'))
  assert.deepEqual(sent, [])
  agent.followup = followup
  assert.equal((await hub.runTurnInChat(CHAT, '你好')).ok, true)
  assert.equal(sent.length, 1)
})

test('runTurnInChat：主动发言经原私聊 Harness 会话生成并仅投递一次', async (t) => {
  const s = setup(t, {
    brain: async ({ text }) =>
      String(text).includes('追一句') ? '<message>在呢在呢</message>' : '',
  })
  const r = await s.hub.runTurnInChat(
    CHAT,
    '【系统提醒】她刚才问你几点下班，20 分钟没回了，轻轻追一句。',
    { noTools: true, userText: '【系统提醒，不是主人说的话】（她主动找你）' },
  )
  assert.equal(r.ok, true, '这一轮正常结束')
  assert.match(r.sent, /在呢在呢/, '真发出去的正文要如实报给调用方')
  const turn = s.fake.turns.at(-1)
  assert.match(turn.userText, /追一句/, '提示词进入私聊会话')

  assert.equal(s.sent.length, 1)
  assert.ok(s.fake.agents.has(turn.sessionId))
  assert.match(JSON.stringify(s.sent), /在呢在呢/)
})

test('runTurnInChat：无 XML 的草稿留在会话，不自动补上消息标签', async (t) => {
  const s = setup(t, { brain: async () => '在呢' })
  await s.hub.runTurnInChat(CHAT, '【系统提醒】追一句', { noTools: true })
  assert.equal(s.fake.agents.size, 1)
  assert.equal(s.fake.turns[0].reply, '在呢')
  assert.equal(s.sent.length, 0)
})

test('runTurnInChat：主人正在说话（busy）时让位，并且绝不收工具', { timeout: 10000 }, async (t) => {
  const started = Promise.withResolvers()
  const { promise: gate, resolve: release } = Promise.withResolvers()
  t.after(() => release())
  const s = setup(t, {
    brain: async () => {
      started.resolve()
      await gate
      return '她的回答'
    },
  })

  const busyPromise = s.hub.pushToSession(
    { kind: 'private', chatId: CHAT, userId: OWNER, groupId: '', nickname: '主人' },
    [{ type: 'text', text: '在吗' }],
    OWNER,
    { queryText: '在吗' },
  )

  await started.promise
  assert.equal(s.hub.busy(), true, '主人那一轮应当已经被占住')
  const agent = [...s.fake.agents.values()].pop()
  const lockedBefore = agent.guestLocked
  const r = await s.hub.runTurnInChat(CHAT, '【系统提醒】追一句', { noTools: true })
  assert.equal(r.ok, false)
  assert.equal(r.reason, 'busy', '主人那一轮还没结束，追问必须让位')
  assert.equal(agent.guestLocked, lockedBefore, '让位时不能动主人的工具（这是不能带进线上的事故）')
  release()
  await busyPromise
  await settle()
})

test('runTurnInChat：不支持的目标（群聊/非法 chatId）直接拒绝', async (t) => {
  const s = setup(t, { brain: async () => 'x' })
  assert.equal(
    (await s.hub.runTurnInChat('group:123#qq/adapter-onebot', 'x')).reason,
    'unsupported-chat',
  )
  assert.equal((await s.hub.runTurnInChat('nonsense', 'x')).reason, 'unsupported-chat')
  assert.equal((await s.hub.runTurnInChat('', 'x')).reason, 'unsupported-chat')
})

test('runTurnInChat：她选择沉默时 ok:true 但 sent 为空', async (t) => {
  const s = setup(t, { brain: async () => '[沉默]' })
  const r = await s.hub.runTurnInChat(CHAT, '【系统提醒】追一句', { noTools: true })
  assert.equal(r.ok, true, '这一轮是正常结束的')
  assert.equal(r.sent, '', '没发出去就不能算发过')
})

test('runTurnInChat：suppressDelivery 时不往 QQ 发，把原文交回调用方（内部备忘不外泄）', async (t) => {
  const memo = '今天的大米布丁我做好了，你要不要尝尝？\n\n【目的】说说布丁\n【状态】完成'
  const s = setup(t, { brain: async () => memo })
  const r = await s.hub.runTurnInChat(CHAT, '【主动找主人】做布丁去了', {
    noTools: true,
    suppressDelivery: true,
  })
  assert.equal(r.ok, true)
  assert.match(r.raw, /大米布丁/, '原文要原样交回调用方（含内部备忘）')
  assert.match(r.raw, /【目的】/, 'suppress 模式必须把备忘一起还回来，让调用方自己清洗')
  assert.equal(s.sent.length, 0, 'suppressDelivery 时一条都不许往 QQ 发（否则备忘直接泄到聊天里）')

  assert.equal(s.hub.busy(), false, 'suppress 之后轮次必须放开')
})

test('suppressDelivery 的那一轮不能被当成「她在私聊里说过话」（不落 saidElsewhere）', async (t) => {
  const s = setup(t, { brain: async () => '正文\n\n【目的】x\n【状态】完成' })
  await s.hub.runTurnInChat(CHAT, '【主动找主人】x', { noTools: true, suppressDelivery: true })
  assert.deepEqual(s.hub.saidElsewhereOf(CHAT), [], '还没真发出去的话不能算说过')
})

test('runTurnInChat：suppressDelivery 状态用完即清，不残留给下一轮', { timeout: 10000 }, async (t) => {
  const s = setup(t, {
    brain: async ({ text }) =>
      String(text).includes('主动找主人')
        ? '她主动说的话\n\n【目的】x'
        : '<message>主人的正常回复</message>',
  })
  const r1 = await s.hub.runTurnInChat(CHAT, '【主动找主人】一', {
    noTools: true,
    suppressDelivery: true,
  })
  assert.equal(r1.ok, true)
  const r2 = await s.hub.runTurnInChat(CHAT, '【主动找主人】二', {
    noTools: true,
    suppressDelivery: true,
  })
  assert.equal(r2.ok, true)
  assert.equal(s.sent.length, 0, '两轮 suppress 都不许往 QQ 发')
  const initial = [...s.fake.agents.keys()]
  assert.equal(initial.length, 1)

  const chat = { kind: 'private', chatId: CHAT, userId: OWNER, groupId: '', nickname: '主人' }
  const ended = Promise.withResolvers()
  await s.hub.pushToSession(chat, [{ type: 'text', text: '你在干嘛' }], OWNER, {
    queryText: '你在干嘛',
    onTurnEnd: ended.resolve,
  })
  const receipt = await ended.promise
  assert.equal(receipt.ok, true, receipt.error)
  assert.ok(
    s.sent.length >= 1,
    '主人的正常消息必须照旧投递（suppressDelivery 不能泄漏到别人的轮次）',
  )
  assert.match(JSON.stringify(s.sent), /主人的正常回复/)
  assert.equal(s.fake.agents.size, 1, '主动和普通私聊共用会话')
  await s.hub.runTurnInChat(CHAT, '主动找主人', { noTools: true, suppressDelivery: true })
  assert.equal(s.fake.agents.size, 1, '重复主动生成不新增会话')
  const foreground = [...s.fake.agents.keys()][0]
  assert.equal(s.fake.agents.get(foreground).guestLocked, 1, '主会话仅保留自身的委派限制')
})

test('生成时禁用工具，迟到的模型回复不能投递', { timeout: 3000 }, async (t) => {
  const started = Promise.withResolvers()
  const model = Promise.withResolvers()
  const { hub, fake, sent } = setup(t, {
    brain: async () => {
      started.resolve()
      return model.promise
    },
  })
  t.after(() => model.resolve('[沉默]'))
  const turn = hub.runTurnInChat(CHAT, '等一下', { noTools: true })
  await started.promise
  assert.equal(fake.agents.size, 1)
  hub.dispose()
  assert.deepEqual(await turn, { ok: false, reason: 'disposed' })
  assert.equal(fake.agents.size, 1)
  model.resolve('迟到的回复')
  await settle()
  assert.equal(sent.length, 0)
})

test('前台 → 主动草稿 → 前台保留同一会话和工具列表', async (t) => {
  const offered = []
  const { hub, fake } = setup(t, {
    brain: async ({ offeredTools }) => {
      offered.push(await offeredTools())
      return '<message>在呢</message>'
    },
  })
  for (const noTools of [false, true, false]) {
    const r = await hub.runTurnInChat(CHAT, noTools ? '后台草稿' : '正常聊天', {
      noTools,
      suppressDelivery: true,
    })
    assert.ok(r.ok, r.error || r.reason)
    await settle()
  }
  const [before, draft, after] = fake.turns
  assert.ok(before.sessionId)
  assert.equal(draft.sessionId, before.sessionId)
  assert.match(draft.userText, /后台草稿/)
  assert.equal(after.sessionId, before.sessionId)
  assert.ok(offered[0].includes('aura-tool-local_probe'))
  assert.ok(!offered[0].includes('aura-tool-task'))
  assert.deepEqual(offered[1], [])
  assert.deepEqual(offered[2], offered[0])
})
