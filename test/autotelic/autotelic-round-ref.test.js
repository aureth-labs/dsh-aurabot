import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { completionHistory, observationScope } from '../../packages/modules/autotelic/impl/observe/evidence.ts'
import { formatLocalDateTime } from '../../src/core/support/time/local-clock.ts'
import { schemaDefaults } from '../../src/core/config/shape/schema.ts'
import { apply, config } from '../../packages/modules/autotelic/index.ts'
import { cleanupDir } from '../helpers/cleanup.js'

function setupRound(t) {
  const root = mkdtempSync(join(tmpdir(), 'aurabot-autotelic-round-'))
  t.after(() => cleanupDir(root))
  let modelCalls = 0
  const bots = [{ platform: 'sandbox', id: 'test' }]
  let heartbeat
  const api = {
    scope: { isActive: true },
    bots: { list: () => bots },
    config: schemaDefaults(config),
    root: { config: { inboundAccess: { allBots: [{ platform: 'qq', botId: 'one' }], blockedUsers: [] } } },
    dataDir: (...parts) => join(root, 'modules-data', 'autotelic', ...parts),
    chat: {
      runSystemTurn: async () => {
        modelCalls++
        return '今天天气不错。'
      },
    },
    get() {},
    provide() {},
    server: { get() {}, post() {} },
    setInterval(fn, ms) {
      if (ms === 60_000) heartbeat = fn
    },
    tool() {},
    logger: { debug() {}, info() {}, warn() {} },
  }
  const exported = apply(api, api.config)

  const dataDir = api.dataDir('')
  mkdirSync(dataDir, { recursive: true })
  const chatId = 'group:8#qq/one'
  const scopeId = observationScope(api.root.config, chatId)
  assert.ok(scopeId)
  assert.equal(observationScope({ ...api.root.config, runtimeProfiles: [{
    id: 'unused', bindings: [{ platform: 'qq', botId: 'one', groupId: '8' }],
  }] }, chatId), scopeId)
  const ts = Date.now() - 150_000
  const lines = [
    { id: 'o1', ts, source: 'chat', tag: '生活', text: '第一次见一群之中', salience: 0.3 },
    {
      id: 'o2',
      ts: ts + 1000,
      source: 'chat',
      tag: '生活',
      text: '这好像不是奶茶就是奶龙',
      salience: 0.25,
    },
  ]
  writeFileSync(
    join(dataDir, 'observations.jsonl'),
    lines.map((l) => JSON.stringify({ ...l, chatId, scopeId })).join('\n') + '\n',
    'utf8',
  )

  return { api, exported, heartbeat, bots, modelCalls: () => modelCalls, chatId, scopeId, ts }
}

test('runRound 真实回路：观察窗口足够时走到决策环，不因 planner 未定义整轮 failed', async (t) => {
  const { api, exported, heartbeat, bots, modelCalls } = setupRound(t)
  await heartbeat()
  assert.equal((await exported.runRound('定时回味', { scheduled: true })).outcome, 'skipped-no-bot')
  assert.equal(modelCalls(), 0)
  bots.push({ platform: 'qq', id: 'one' })
  const r = await exported.runRound('测试一轮')

  assert.equal(
    r.outcome,
    'all-dead',
    `应走到决策环并按全灭收场（实际 ${r.outcome}${r.error ? '：' + r.error.message : ''}）`,
  )
  assert.ok(
    (r.deadReasons || []).some((d) => String(d).includes('JSON')),
    '全灭原因应来自回包解析，而非内部错误',
  )
  const calls = modelCalls()
  assert.ok(calls > 0)
  const unchanged = await exported.runRound('定时回味', { scheduled: true })
  assert.equal(unchanged.outcome, 'skipped-unchanged')
  assert.equal(modelCalls(), calls)

  const turns = []
  api.chat.runSystemTurn = async (name, title, input, options) => {
    turns.push({ name, input, options })
    if (name === 'autotelic-intent') return JSON.stringify([{
      title: '核实之前聊到的话题', tag: '生活', reason: '两次提及', want: '理清前因后果', evidence: ['o1', 'o2'],
    }])
    if (name === 'autotelic-gate') return JSON.stringify([{ i: 1, verdict: 'pass', why: '可以核实' }])
    return JSON.stringify({ done: false, waiting: true, observation: '资料不足' })
  }
  const attempt = await exported.runRound('手动')
  assert.equal(attempt.results?.[0]?.status, 'blocked', JSON.stringify(attempt))
  assert.deepEqual(turns.map(t => t.name), ['autotelic-intent', 'autotelic-gate', 'autotelic-act'])
  for (const turn of turns) {
    assert.equal(turn.options.noTools, true)
    assert.equal(turn.options.roomTarget.id, '8')
  }
  assert.match(turns[2].input, /第一次见一群之中.*奶龙/)
  const replay = await exported.runRound('手动')
  assert.equal(replay.results?.[0]?.status, 'blocked')
  assert.equal(turns.filter(t => t.name === 'autotelic-act').length, 1)
  assert.equal((await exported.runRound('定时回味', { scheduled: true })).outcome, 'skipped-unchanged')
})

test('#839 立项与行动使用同一本地时间，无关消息不重做已办任务，有新依据仍可执行', async (t) => {
  const { api, exported, bots, chatId, scopeId, ts } = setupRound(t)
  bots.push({ platform: 'qq', id: 'one' })
  const turns = []
  const evidence = ['o1', 'o2']
  api.chat.runSystemTurn = async (name, title, input) => {
    turns.push({ name, input })
    if (name === 'autotelic-intent') return JSON.stringify([{
      title: '核实之前聊到的话题', tag: '生活', reason: '两次提及', evidence,
    }])
    if (name === 'autotelic-gate') return JSON.stringify([{ i: 1, verdict: 'pass' }])
    return JSON.stringify({ done: true, content: '核实成功', observation: '已完成' })
  }
  const run = () => exported.runRound('定时', { scheduled: true })
  const append = (text) => exported.observe.append({
    source: 'chat', tag: '生活', chatId, scopeId, text, salience: 0.8, ts: Date.now() + 1,
  }).row.id
  assert.equal((await run()).results[0].status, 'done')
  for (const name of ['autotelic-intent', 'autotelic-act'])
    assert.ok(turns.find(t => t.name === name).input.includes(formatLocalDateTime(ts)))
  assert.equal((await run()).outcome, 'skipped-unchanged')
  turns.length = 0
  append('新聊天完全无关，今天是周四。')
  assert.equal((await run()).outcome, 'skipped-completed')
  assert.deepEqual(turns.map(t => t.name), ['autotelic-intent'])
  assert.match(turns[0].input, /本会话近期已办/)
  evidence.push(append('刚才话题又有新的线索了。'))
  assert.equal((await run()).results[0].status, 'done')
})

test('#839 已办记录限同一会话和人格，不挡其他任务、旧账本和失败重试', () => {
  const window = { room: 'a', scopeId: 'one', rows: [
    { id: '1', at: 1, key: 'a' }, { id: '2', at: 2, key: 'b' },
  ] }
  const task = { title: '核实话题', updatedAt: 3, status: 'done' }
  const book = { list: () => [task] }
  const check = (source = window, now = 4) => completionHistory(source, book, now)
  const repeat = history => history.includes('核实 话题。', ['2', '1'])
  assert.equal(repeat(check()), false)
  task.planScope = check().scope
  assert.equal(repeat(check()), true)
  assert.equal(check().includes('整理线索', ['1', '2']), false)
  assert.equal(repeat(check({ ...window, room: 'b' })), false)
  assert.equal(repeat(check({ ...window, scopeId: 'two' })), false)
  assert.equal(repeat(check(window, 86400_004)), false)
  task.status = 'failed'
  assert.equal(repeat(check()), false)
})

test('#792 只提交行动单的依据，缺资料时停在等待，不追加复盘或重试', async () => {
  const { createExecV5 } = await import('../../packages/modules/autotelic/impl/exec/index.ts')
  const requests = []
  const exec = createExecV5({ hub: { async runSystemTurn(...args) {
    requests.push(args)
    return JSON.stringify({ waiting: true, observation: '缺少后续' })
  } } })
  const ticket = { id: 't1', tag: '生活', evidence: ['1', '2'], steps: [{ desc: '核实话题', level: 'read-only' }] }
  let reviews = 0, blocked = 0
  const plan = { reviewRound: () => reviews++, onBlocked: () => blocked++ }
  assert.equal((await exec.run(ticket, { plan })).status, 'blocked')
  assert.equal(requests.length, 0)
  const target = { platform: 'qq', botId: 'one', type: 'group', id: '8' }
  const resolveEvidence = () => ({ target, rows: [{ text: '早上的观察' }, { text: '晚上的观察' }] })
  assert.equal((await exec.run(ticket, { plan: { ...plan, resolveEvidence } })).status, 'blocked')
  assert.equal(requests.length, 1)
  assert.match(requests[0][2], /早上的观察.*晚上的观察/)
  assert.equal(requests[0][3].noTools, true)
  assert.deepEqual(requests[0][3].roomTarget, target)
  assert.equal(reviews, 0)
  assert.equal(blocked, 2)
})
