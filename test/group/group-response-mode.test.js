import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { normalize } from '../../src/core/config/index.ts'
import { createInboundFilter } from '../../src/chat/inbound/filter/global-access.ts'
import { groupResponseMode } from '../../src/chat/policy/rules/access.ts'
import {
  planGroupSettings,
  readSettings,
} from '../../packages/modules/chat-tools/group-settings.ts'
import { changeChatList } from '../../packages/modules/chat-tools/whitelist.ts'
import { createFakeDsh } from '../helpers/fake-dsh.js'
import { cleanupDir } from '../helpers/cleanup.js'
const root = mkdtempSync(join(tmpdir(), 'aurabot-group-mode-'))
process.env.AURABOT_WORKSPACE = join(root, 'workspace')
const { createHub } = await import('../helpers/hub.js')
after(() => cleanupDir(root))
const G = '30000003',
  H = '40000004',
  OWNER = '10000001',
  BOT = '20000002'
const deferred = () => {
  let resolve
  const promise = new Promise((r) => {
    resolve = r
  })
  return { promise, resolve }
}
const settle = async () => {
  for (let i = 0; i < 30; i++) await new Promise(setImmediate)
}
let messageId = 0
const event = (text, group = G, extra = []) => ({
  post_type: 'message',
  message_type: group ? 'group' : 'private',
  self_id: +BOT,
  user_id: +OWNER,
  ...(group ? { group_id: +group } : {}),
  message_id: ++messageId,
  sender: { user_id: +OWNER, nickname: '测试' },
  message: [{ type: 'text', data: { text } }, ...extra],
})
const at = { type: 'at', data: { qq: BOT } }
function setup(t, { patch = {}, brain = async () => '收到', hooks = {} } = {}) {
  process.env.AURABOT_DATA_DIR = mkdtempSync(join(root, 'case-'))
  const cfg = normalize({
    enabled: true,
    owners: [{ platform: 'qq', userId: String(OWNER) }],
    inboundAccess: {
      groups: [G, H].map((id) => ({ platform: 'qq', id })),
      privateUsers: [{ platform: 'qq', id: OWNER }],
    },
    group: { moduleOnlyGroups: [G] },
    merge: { enabled: false },
    voice: { enabled: false },
    chat: { bubbleMinMs: 0, bubbleMaxMs: 0 },
    stickers: { collect: false, autoChance: 0 },
    ...patch,
  })
  const fake = createFakeDsh({ brain }),
    calls = [],
    logs = []
  const hub = createHub({
    dsh: fake.ctx,
    getConfig: () => cfg,
    services: (name) => name === 'session-authority'
      ? { read: (_, event) => String(event.userId) === OWNER ? 5 : 1 }
      : null,
    hooks,
    log: Object.fromEntries(
      ['info', 'warn', 'error', 'debug'].map((k) => [k, (...args) => logs.push(args.join(' '))]),
    ),
    onebot: {
      connected: true,
      async call(action, params) {
        calls.push({ action, params })
        if (action === 'get_msg') return { sender: { user_id: +BOT }, message: [] }
        return { message_id: calls.length }
      },
    },
  })
  fake.ctx.effect(() => fake.ctx.on('session/event', hub.onSessionEvent))
  t.after(() => {
    hub.dispose()
    fake.dispose()
  })
  return { cfg, fake, hub, calls, logs }
}

test('根过滤器动态读取会话限制，旧模式不再干预入站或接话', () => {
  const bot = { platform: 'qq', botId: 'bot' }
  const cfg = normalize({ enabled: true, inboundAccess: { groups: [{ ...bot, id: H }] }, group: { disabledGroups: [H], moduleOnlyGroups: [G] } })
  const filter = createInboundFilter(() => cfg.inboundAccess)
  const session = { ...bot, type: 'group', channelId: G, userId: OWNER }
  assert.equal(groupResponseMode(cfg, H, bot), 'chat')
  assert.equal(groupResponseMode(cfg, G, bot), 'off')
  assert.equal(filter(session), false)
  cfg.inboundAccess = changeChatList(cfg.inboundAccess, bot, false, 'group', G, true)
  assert.equal(filter(session), true)
  assert.equal(filter({ ...session, authority: 0 }), false)
  assert.equal(groupResponseMode(cfg, G, bot), 'chat')
  assert.equal(readSettings(cfg, G, 'qq', undefined, 'bot').state.can_reply_by_settings, true)
  for (const mode of ['off', 'modules', 'chat', null, [], ['chat'], {}, true, 'constructor', 'auto'])
    assert.equal(planGroupSettings(cfg, { action: 'set', group_id: G, mode }, 'qq').ok, false)
})

test('旧模块名单不再拦截 @ 和戳一戳，模块也可独立处理命令', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const received = []
  const s = setup(t, {
    hooks: {
      message: async (msg) => {
        received.push(msg.text)
        if (msg.text === '#表情列表') {
          await s.hub.sendText(msg.chatId, '表情菜单')
          return true
        }
        if (msg.text === '模块失败') throw new Error('/private/host/internal.js secret')
        return false
      },
    },
  })
  for (const [text, extra] of [
    ['普通聊天', []],
    ['你好', [at]],
    ['引用', [{ type: 'reply', data: { id: '9' } }]],
    ['大肥鱼', []],
    ['模块失败', []],
    ['#表情列表', []],
  ]) {
    await s.hub.onMessage(event(text, G, extra))
  }
  await s.hub.onPoke({ self_id: +BOT, target_id: +BOT, group_id: +G, user_id: +OWNER })
  await settle()
  assert.ok(received.includes('普通聊天'))
  assert.ok(received.includes('#表情列表'))
  t.mock.timers.tick(10000)
  await settle()
  assert.ok(s.fake.turns.length > 0)
  const previous = s.fake.turns.length
  const sends = s.calls.filter((x) => x.action === 'send_group_msg')
  assert.ok(sends.length >= 1)
  assert.match(JSON.stringify(sends), /表情菜单/)
  assert.doesNotMatch(JSON.stringify(sends), /internal|secret|private\/host/)
  await s.hub.onMessage(event('第二个群的新消息', H, [at]))
  await settle()
  await s.hub.onMessage(event('私聊', ''))
  t.mock.timers.tick(10000)
  await settle()
  const later = s.fake.turns.slice(previous)
  for (const query of ['第二个群的新消息', '私聊']) {
    assert.equal(later.filter(turn => turn.userText?.includes(query)).length, 1, query)
  }
})

test('未加白群仍不调用消息模块；仅模块不会绕过白名单', async (t) => {
  let count = 0
  const s = setup(t, {
    patch: {
      inboundAccess: { limitGroups: true, groups: [{ platform: '*', id: H }] },
      allow: { groups: [H] },
    },
    hooks: {
      message: () => {
        count++
        return true
      },
    },
  })
  await s.hub.onMessage(event('#表情列表', G, [at]))
  assert.equal(count, 0)
  assert.equal(s.fake.turns.length, 0)
})

test('模块等待期间撤销会话放行，不会继续 AI；改回后新消息正常工作', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const entered = deferred(),
    gate = deferred()
  t.after(() => gate.resolve(false))
  const s = setup(t, {
    patch: { group: {} },
    hooks: {
      message: () => {
        entered.resolve()
        return gate.promise
      },
    },
  })
  const work = s.hub.onMessage(event('你好', G, [at]))
  await entered.promise
  const allowed = s.cfg.inboundAccess.groups
  s.cfg.inboundAccess.groups = []
  gate.resolve(false)
  await work
  assert.equal(s.fake.turns.length, 0)
  s.cfg.inboundAccess.groups = allowed
  await s.hub.onMessage(event('新消息', G, [at]))
  t.mock.timers.tick(10000)
  await settle()
  assert.equal(s.fake.turns.length, 1)
})

test('合并等待中的消息撤销放行后丢弃，不会迟到启动 AI', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const s = setup(t, {
    patch: { group: {}, merge: { enabled: true, groupWaitSec: 1, groupMaxSec: 3 } },
  })
  await s.hub.onMessage(event('等一会', G, [at]))
  const allowed = s.cfg.inboundAccess.groups
  s.cfg.inboundAccess.groups = []
  t.mock.timers.tick(10000)
  await settle()
  assert.equal(s.fake.turns.length, 0)
  s.cfg.inboundAccess.groups = allowed
  await s.hub.onMessage(event('新的一轮', G, [at]))
  t.mock.timers.tick(10000)
  await settle()
  assert.equal(s.fake.turns.length, 1)
})

for (const stage of ['prompt', 'brain', 'send'])
  test(`在 ${stage} 等待期间关闭 AI，不投递迟到回复，模块发送仍可用`, async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] })
    const entered = deferred(),
      gate = deferred()
    t.after(() => gate.resolve())
    const s = setup(t, {
      patch: { group: {} },
      brain: async () => {
        if (stage === 'brain') {
          entered.resolve()
          await gate.promise
        }
        return '<message>旧回复</message>'
      },
      hooks: {
        prompt: async (content) => {
          if (stage === 'prompt') {
            entered.resolve()
            await gate.promise
          }
          return content
        },
        send: async (segments) => {
          if (stage === 'send') {
            entered.resolve()
            await gate.promise
          }
          return segments
        },
      },
    })
    await s.hub.onMessage(event('开始', G, [at]))
    t.mock.timers.tick(15001)
    await entered.promise
    s.cfg.inboundAccess.groups = []
    gate.resolve()
    await settle()
    assert.equal(s.calls.filter((x) => x.action === 'send_group_msg').length, 0)
    if (stage === 'prompt') assert.equal(s.fake.turns.length, 0)
    await s.hub.sendText(`group:${G}#qq/adapter-onebot`, '模块结果')
    assert.equal(s.calls.filter((x) => x.action === 'send_group_msg').length, 1)
  })

test('单独 @ 仍唤醒，正文不伪称有图片；真实图片按原样呈现', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const s = setup(t)
  await s.hub.onMessage(event(' ', H, [at]))
  t.mock.timers.tick(10000)
  await settle()
  const turn = s.fake.turns[0]
  assert.match(turn.userText, /^<message seq="1"[^>]*>\s*<at id="20000002"\/>\s*<\/message>$/m)
  assert.equal(turn.images, 0)
  await s.hub.onMessage({
    ...event('', H, [
      at,
      {
        type: 'image',
        data: {
          sub_type: 0,
          file: 'base64://iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a5S8AAAAASUVORK5CYII=',
        },
      },
    ]),
    message_id: 2,
  })
  t.mock.timers.tick(10000)
  await settle()
  assert.match(
    s.fake.turns[1].userText,
    /^<message seq="1"[^>]*>.*<at id="20000002"\/>.*\[图片\].*<\/message>$/m,
  )
  await s.hub.onMessage({ ...event('（没有文字）', H, [at]), message_id: 3 })
  t.mock.timers.tick(10000)
  await settle()
  assert.match(
    s.fake.turns[2].userText,
    /^<message seq="1"[^>]*>.*（没有文字）.*<at id="20000002"\/>.*<\/message>$/m,
  )
})

test('会话触发来源独立，关掉群戳一戳后仍收到 @，其他群可单独放行戳一戳', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const s = setup(t, {
    patch: {
      group: { interjectChance: 0 },
      chat: { triggers: { private: false, name: false, mention: true, poke: false } },
      chatRooms: { [JSON.stringify(['qq', 'group', H])]: { chat: { triggers: { poke: true } } } },
      inboundAccess: {
        limitGroups: true,
        limitPrivate: true,
        groups: [G, H].map((id) => ({ platform: 'qq', id })),
        privateUsers: [{ platform: 'qq', id: OWNER }],
        blockedUsers: [],
      },
    },
  })
  const poke = (group_id) => s.hub.onPoke({ group_id, user_id: OWNER, target_id: BOT })
  const finish = async () => {
    t.mock.timers.tick(5000)
    await settle()
  }
  await s.hub.onMessage(event('请回复', ''))
  await poke(G)
  await finish()
  assert.equal(s.fake.turns.length, 0)
  await s.hub.onMessage(event('请回复', G, [at]))
  await finish()
  assert.equal(s.fake.turns.length, 1)
  await poke(H)
  await finish()
  assert.equal(s.fake.turns.length, 2)
  assert.match(s.fake.turns[1].userText, /戳了戳你/)
})
