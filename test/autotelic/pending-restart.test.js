import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { cleanupDir } from '../helpers/cleanup.js'
import { createExecV5 } from '../../packages/modules/autotelic/impl/exec/index.ts'
import { schemaDefaults } from '../../src/core/config/shape/schema.ts'
import { observationScope } from '../../packages/modules/autotelic/impl/observe/evidence.ts'
import { apply, config } from '../../packages/modules/autotelic/index.ts'

function temp(t) {
  const root = mkdtempSync(join(tmpdir(), 'aura-pending-'))
  t.after(() => cleanupDir(root))
  return root
}

test('#696 重启不代表同意，确认只执行一次，拒绝、过期均不恢复', async t => {
  const dataDir = temp(t)
  let count = 0, now = Date.now()
  const create = () => createExecV5({ dataDir, now: () => now,
    settings: () => ({ confirmWindowMinutes: 5 }),
    hooks: { selfCheck: () => ({ pass: true, loss: '错过提醒' }),
      execStep: async () => { count++; return { ok: true, observation: '已执行' } } } })
  const ticket = id => ({ id, intent: '问候', tag: '问候', steps: [{ desc: '联系主人', level: 'touch-owner' }] })
  const old = create()
  assert.equal((await old.run(ticket('send'))).status, 'queued')
  assert.equal((await old.run(ticket('send'))).status, 'rejected')
  const fresh = create()
  assert.deepEqual(fresh.pendingList(), old.pendingList())
  assert.equal(count, 0)
  const both = await Promise.all([fresh.confirm('send'), old.confirm('send')])
  assert.deepEqual(both.map(r => r.status), ['done', 'unknown'])
  assert.equal(count, 1)
  assert.equal((await create().confirm('send')).status, 'unknown')
  await fresh.run(ticket('cancel'))
  assert.equal(create().cancel('cancel').status, 'aborted')
  assert.equal((await old.confirm('cancel')).status, 'unknown')
  await fresh.run(ticket('expire'))
  now += 300000
  assert.deepEqual(create().pendingList(), [])
  assert.equal((await fresh.confirm('expire')).status, 'unknown')
  assert.equal(count, 1)
})

async function planned(t) {
  const dir = temp(t)
  const routes = {}
  const sent = []
  const scope = { platform: 'qq', botId: 'one' }
  const chatId = 'private:12#qq/one'
  const root = { config: { enabled: true, owners: [{ ...scope, userId: '12', role: 5 }],
    inboundAccess: { allBots: [scope], blockedUsers: [] } } }
  const record = (path, handler) => { routes[path] = handler }
  const api = {
    scope: { isActive: true }, bots: { list: () => [{ platform: 'qq', id: 'one' }] },
    root, dataDir: (...parts) => join(dir, ...parts), config: schemaDefaults(config),
    get() {}, provide() {}, server: { get: record, post: record, body: async req => req },
    setInterval() {}, tool() {}, logger: { debug() {}, info() {}, warn() {} },
    chat: {
      async runSystemTurn(name) {
        if (name === 'autotelic-intent') return JSON.stringify([{
          title: '跟进之前约好的问候', tag: '问候', reason: '两次提及', want: '提醒时间', evidence: ['a', 'b'],
        }])
        if (name === 'autotelic-gate') return JSON.stringify([{ i: 1, verdict: 'pass', why: '可以' }])
        if (name === 'autotelic-selfcheck') return '{"loss":"错过时间"}'
        return JSON.stringify({ done: true, content: '时间到了', observation: '已准备提醒' })
      },
      async runTurnInChat(room, prompt, opts) {
        assert.equal(opts.kind, 'autotelic-owner')
        assert.equal(opts.noTools, true)
        assert.match(prompt, /自主计划/)
        if (!await opts.beforeDelivery('时间到了')) return { ok: false, reason: 'not-approved' }
        sent.push([room, '<message>时间到了</message>'])
        return { ok: true, sent: '时间到了' }
      },
    },
  }
  const signature = observationScope(root.config, chatId)
  assert.ok(signature)
  const observations = ['a', 'b'].map((id, i) => JSON.stringify({
    id, chatId, ts: Date.now() - 2000 + i * 1000, source: 'chat', tag: '问候',
    text: '不可复制的私聊观察' + i, scopeId: signature, salience: 0.4,
  })).join('\n') + '\n'
  const input = join(dir, 'observations.jsonl')
  writeFileSync(input, observations)
  const original = apply(api, api.config)
  const started = await original.runRound('手动')
  assert.equal(started.results?.[0]?.status, 'queued', JSON.stringify(started))
  const ticketId = original.exec.pendingList()[0].ticketId
  assert.doesNotMatch(readFileSync(join(dir, 'pending-confirms.json'), 'utf8'), /不可复制的私聊观察/)
  const current = apply(api, api.config)
  const confirm = (action = 'confirm') => routes['/autotelic/confirm']({ ticketId, action })
  return { api, original, current, confirm, input, sent, routes, chatId, dir }
}

test('#696 重建插件后面板能列出和确认，沿用原观察及私聊，送达只记一次', async t => {
  const { current, original, confirm, sent, chatId, routes } = await planned(t)
  const feedback = current.ctxOf().feedback
  let deliveries = 0
  feedback.recordDelivery = () => { deliveries++ }
  assert.equal((await routes['/autotelic/confirm']({ list: true })).pending.length, 1)
  assert.equal((await confirm('invalid')).ok, false)
  assert.equal(sent.length, 0)
  const result = await confirm()
  assert.equal(result.ok, true, JSON.stringify(result))
  assert.equal(deliveries, 1)
  assert.deepEqual(sent, [[chatId, '<message>时间到了</message>']])
  assert.equal((await confirm()).ok, false)
  assert.deepEqual(original.exec.pendingList(), [])
})

test('#696 已删除观察不可恢复，执行失败不会被面板记为成功', async t => {
  const { confirm, input, sent } = await planned(t)
  writeFileSync(input, '')
  assert.equal((await confirm()).ok, false)
  assert.deepEqual(sent, [])
})

test('#696 无发送回执时反馈失败，不能写成功记录', async t => {
  const { api, current, confirm } = await planned(t)
  api.chat.runTurnInChat = async () => ({ ok: true, sent: '' })
  let deliveries = 0
  current.ctxOf().feedback.recordDelivery = () => { deliveries++ }
  assert.equal((await confirm()).ok, false)
  assert.equal(deliveries, 0)
})

test('#696 恢复时核对当前主人、约束和原始观察，保留编号也不可改写证据', async t => {
  for (const change of ['owner', 'constraint', 'observation', 'inactive']) {
    const { api, confirm, sent, input } = await planned(t)
    if (change === 'owner') api.root.config.owners[0].userId = '99'
    if (change === 'constraint') api.config.constraintRules = '禁止问候'
    if (change === 'observation')
      writeFileSync(input, readFileSync(input, 'utf8').replaceAll('不可复制', '已被修改'))
    if (change === 'inactive') api.scope.isActive = false
    const result = await confirm()
    assert.equal(result.ok, false, change)
    assert.equal(sent.length, 0, change)
  }
})

test('#696 文件损坏不能拖垮面板或覆盖原文件，恢复文件后可以取消', async t => {
  const { dir, confirm, sent, routes } = await planned(t)
  const file = join(dir, 'pending-confirms.json')
  const source = readFileSync(file, 'utf8')
  for (const bad of ['{', '{"version":1,"items":[{}]}', '{"version":50,"items":[]}']) {
    writeFileSync(file, bad)
    const status = await routes['/autotelic/status']()
    assert.equal(status.ok, true)
    assert.match(status.pendingError, /无法读取/)
    assert.equal((await routes['/autotelic/confirm']({ list: true })).ok, false)
    assert.equal((await confirm()).ok, false)
    assert.equal(readFileSync(file, 'utf8'), bad)
  }
  writeFileSync(file, source)
  assert.equal((await confirm('cancel')).ok, true)
  assert.deepEqual(sent, [])
})
