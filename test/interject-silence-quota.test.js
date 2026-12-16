// 回归：群聊插话（mode: 'interject'）只有在她真的向 QQ 发出消息后才记入 groupInterjects；
// 选择 [沉默] 时既不消耗 maxPerHour 配额，也不触发 cooldownSec 冷却，更不能每次沉默扣两遍配额；
// 被 @/叫到 的 must 轮次同样不占用 interject 配额。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createHub } from '../src/chat/hub.js'
import { normalize } from '../src/core/config.js'
import { createFakeDsh } from './helpers/fake-dsh.js'

const G = '1034185861'
const U = '10000002'
const BOT = '20000002'

async function waitFor(fn, ms = 2000) {
  const until = Date.now() + ms
  while (Date.now() < until) {
    if (fn()) return true
    await new Promise((r) => setTimeout(r, 15))
  }
  return false
}

function setup(t, brainImpl, policyPatch = {}) {
  const root = mkdtempSync(join(tmpdir(), 'aurabot-interject-quota-'))
  const oldData = process.env.AURABOT_DATA_DIR
  process.env.AURABOT_DATA_DIR = join(root, 'data')
  const cfg = normalize({
    enabled: true,
    dryRun: false,
    setupDone: true,
    workspaceDir: join(root, 'workspace'),
    botQQ: BOT,
    ownerQQ: '10000001',
    allow: { private: ['10000001'], groups: [G] },
    titleFilter: { enabled: false },
    voice: { enabled: false },
    stickers: { enabled: false },
    chat: { everyStep: 'auto', replyMarker: { enabled: false } },
    merge: { waitSec: 0.02, maxSec: 0.05, groupWaitSec: 0.02, groupMaxSec: 0.05 },
    group: {
      interjectChance: 1,
      maxPerHour: 1,
      cooldownSec: 300,
      minRelevance: 0,
      minRecentMessages: 0,
      quietHours: [0, 0],
      burstMax: 50,
      engagedEnabled: false,
      ...policyPatch,
    },
  })
  const sent = []
  const logs = []
  let seq = 100
  const fake = createFakeDsh({ brain: brainImpl })
  const hub = createHub({
    dsh: fake.ctx,
    getConfig: () => cfg,
    stickers: { match: () => null, segmentFor: () => null, pickForReply: () => null, markUsed: () => {} },
    onebot: {
      connected: true,
      async call(action, params) {
        sent.push({ action, params })
        if (action === 'get_group_info') return { group_name: '测试群' }
        if (action === 'get_group_member_list') return []
        return { message_id: sent.length, status: 'ok' }
      },
    },
    log: Object.fromEntries(['info', 'warn', 'error', 'debug'].map((lvl) => [lvl, (...a) => logs.push(`${lvl}:${a.join(' ')}`)])),
  })
  const offSessionEvent = fake.ctx.on('session/event', (session, event) => hub.onSessionEvent(session, event))
  t.after(() => {
    offSessionEvent()
    hub.dispose()
    fake.dispose()
    if (oldData === undefined) delete process.env.AURABOT_DATA_DIR
    else process.env.AURABOT_DATA_DIR = oldData
    rmSync(root, { recursive: true, force: true })
  })
  const grpMsg = (text, extra = {}) => ({
    post_type: 'message',
    message_type: 'group',
    self_id: Number(BOT),
    group_id: Number(G),
    user_id: Number(U),
    message_id: ++seq,
    sender: { nickname: '群友', user_id: Number(U), role: 'member' },
    message: [{ type: 'text', data: { text } }],
    ...extra,
  })
  const groupSentTexts = () => sent
    .filter((c) => c.action === 'send_group_msg')
    .map((c) => (c.params?.message || []).map((s) => s.data?.text || '').join(''))
  return { hub, fake, grpMsg, groupSentTexts, logs }
}

test('[沉默] 既不扣 maxPerHour 也不触发 cooldownSec；只有真实插话开口才记账', async (t) => {
  let calls = 0
  const { hub, grpMsg, groupSentTexts, logs } = setup(t, async () => {
    calls++
    return '确实哈哈'
  })

  // 连续两次以 interject 身份选择 [沉默]：均不应消耗 maxPerHour: 1 或触发 cooldownSec: 300
  await hub.deliver(`group:${G}`, '[沉默]', { own: true, turnMode: 'interject' })
  await hub.deliver(`group:${G}`, '[沉默]', { own: true, turnMode: 'interject' })
  assert.deepEqual(groupSentTexts(), [])

  // 下一条非点名群消息仍应递交给模型
  await hub.onMessage(grpMsg('今天新版本更新了吗'))
  assert.ok(await waitFor(() => groupSentTexts().length === 1), '沉默后新话题仍应允许插话开口')
  assert.equal(calls, 1)
  assert.deepEqual(groupSentTexts(), ['确实哈哈'])

  // 一旦真正开口插话了，配额立即记 1 次，后续消息受 maxPerHour: 1 / cooldownSec: 300 拦截
  await hub.onMessage(grpMsg('下一句话题'))
  await new Promise((r) => setTimeout(r, 100))
  assert.equal(calls, 1, '实际开口后不应再把下一句递给模型')
  assert.ok(logs.some((l) => l.includes('这小时插话够多了')), '应触发每小时插话上限拦截')
})

test('端到端全链路：模型在第 1 轮选 [沉默] 后第 2 轮仍可接新话题，开口后才计入上限', async (t) => {
  let calls = 0
  const { hub, grpMsg, groupSentTexts, logs } = setup(t, async () => {
    calls++
    return calls === 1 ? '[沉默]' : '我也觉得'
  })

  // 第 1 轮：递交给模型，她选 [沉默]
  await hub.onMessage(grpMsg('路人随便唠两句'))
  assert.ok(await waitFor(() => calls === 1))
  await new Promise((r) => setTimeout(r, 80))
  assert.deepEqual(groupSentTexts(), [])

  // 第 2 轮：沉默不计配额与冷却，新消息马上能递给她并真实开口
  await hub.onMessage(grpMsg('那这个机制其实很坑'))
  assert.ok(await waitFor(() => groupSentTexts().length === 1), '第 1 轮沉默后第 2 轮仍应递交并允许开口')
  assert.equal(calls, 2)
  assert.deepEqual(groupSentTexts(), ['我也觉得'])

  // 第 3 轮：第 2 轮已真实开口（maxPerHour: 1 满额），本轮被拦截
  await hub.onMessage(grpMsg('继续聊聊'))
  await new Promise((r) => setTimeout(r, 100))
  assert.equal(calls, 2)
  assert.ok(logs.some((l) => l.includes('这小时插话够多了')))
})

test('turnMode 为 must 的必回轮次即使发言也不消耗 interject 配额', async (t) => {
  let calls = 0
  const { hub, grpMsg, groupSentTexts } = setup(t, async () => {
    calls++
    return '我也来插一句'
  })

  await hub.deliver(`group:${G}`, '收到', { own: true, turnMode: 'must' })
  assert.deepEqual(groupSentTexts(), ['收到'])

  await hub.onMessage(grpMsg('群里聊天中'))
  assert.ok(await waitFor(() => groupSentTexts().length === 2), 'must 轮发言不应占用 interject 配额')
  assert.equal(calls, 1)
})
