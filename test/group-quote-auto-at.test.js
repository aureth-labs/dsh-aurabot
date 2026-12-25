// QQ 引用回复自动附带指向被引用人的 @，群聊提示词渲染时应剥离该重复 @，保留引用标注与其他 @ 对象。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { normalize } from '../src/core/config.js'
import { createHub, stripQuoteAutoAt } from '../src/chat/hub.js'
import { createFakeDsh } from './helpers/fake-dsh.js'

const OWNER = '10000001'
const BOT = '20000002'
const ALICE = '444444'
const BOB = '555555'
const GROUP = '777'
const settle = async () => { for (let i = 0; i < 30; i++) await new Promise(setImmediate) }

function setup(t) {
  t.mock.timers.enable({ apis: ['Date'], now: new Date(2026, 11, 25, 12, 16).getTime() })
  const root = mkdtempSync(join(tmpdir(), 'aurabot-quote-auto-at-'))
  const oldDir = process.env.AURABOT_DATA_DIR
  process.env.AURABOT_DATA_DIR = join(root, 'data')
  const captured = []
  const fake = createFakeDsh({ brain: async () => '[沉默]' })
  const origAtt = fake.ctx.attachments || fake.ctx.get?.('attachments')
  const captureAdmit = origAtt?.admitPromptContent?.bind(origAtt)
  fake.ctx.attachments = {
    ...(origAtt || {}),
    async admitPromptContent(content) {
      captured.push(content)
      return captureAdmit ? captureAdmit(content) : content
    },
  }
  const cfg = normalize({
    enabled: true, dryRun: true, setupDone: true, ownerQQ: OWNER, botQQ: BOT,
    workspaceDir: join(root, 'workspace'),
    merge: { enabled: false },
    voice: { enabled: false },
    stickers: { autoChance: 0, reactChance: 0 },
    allow: { groups: [GROUP] },
    group: { interjectChance: 0, cooldownSec: 0, maxPerHour: 100, wakeWords: ['鱼'] },
    model: { vision: 'on' },
    speakUp: { awakeFrom: 0, awakeTo: 24, nudge: false },
  })
  const hub = createHub({
    dsh: fake.ctx,
    getConfig: () => cfg,
    log: { info() {}, warn() {}, error() {}, debug() {} },
    onebot: {
      async call(action, params) {
        if (action === 'get_msg' && Number(params?.message_id) === 9001) {
          return {
            message_id: 9001,
            time: Math.floor(new Date(2026, 11, 25, 12, 2).getTime() / 1000),
            sender: { user_id: Number(ALICE), nickname: '伊涅芙' },
            message: [{ type: 'text', data: { text: '绝区零发布了新动态' } }],
          }
        }
        return { message_id: 1 }
      },
    },
  })
  fake.ctx.effect(() => fake.ctx.on('session/event', hub.onSessionEvent))
  t.after(() => {
    hub.dispose()
    fake.dispose()
    if (oldDir === undefined) delete process.env.AURABOT_DATA_DIR
    else process.env.AURABOT_DATA_DIR = oldDir
    rmSync(root, { recursive: true, force: true })
  })
  return { hub, captured }
}

function groupMsg(id, uid, nick, message) {
  return {
    post_type: 'message',
    message_type: 'group',
    sub_type: 'normal',
    self_id: Number(BOT),
    group_id: Number(GROUP),
    user_id: Number(uid),
    message_id: id,
    sender: { user_id: Number(uid), nickname: nick },
    message,
  }
}

test('stripQuoteAutoAt: 仅剥离指向被引用人的自动 @，保留其他 @ 对象与纯 @ 正文', () => {
  const onlyQuote = stripQuoteAutoAt({
    text: '@444444 鱼查一下',
    atTargets: [{ qq: ALICE, name: ALICE }],
    quote: { ok: true, uid: ALICE },
  })
  assert.equal(onlyQuote.text, '鱼查一下')
  assert.deepEqual(onlyQuote.atTargets, [])

  const withOther = stripQuoteAutoAt({
    text: '@444444 @555555 帮看下',
    atTargets: [{ qq: ALICE, name: ALICE }, { qq: BOB, name: BOB }],
    quote: { ok: true, uid: ALICE },
  })
  assert.equal(withOther.text, '@555555 帮看下')
  assert.deepEqual(withOther.atTargets, [{ qq: BOB, name: BOB }])

  const emptyAfterStrip = stripQuoteAutoAt({
    text: '@444444',
    atTargets: [{ qq: ALICE, name: ALICE }],
    quote: { ok: true, uid: ALICE },
  })
  assert.equal(emptyAfterStrip.text, '@444444')
})

test('群聊引用回复自带被引用人 @ 时，提示词移除重复 @ 了某人 但保留引用标注', async (t) => {
  const s = setup(t)
  await s.hub.onMessage(groupMsg(1001, OWNER, '主人', [
    { type: 'reply', data: { id: '9001' } },
    { type: 'at', data: { qq: ALICE } },
    { type: 'text', data: { text: ' 鱼查一下' } },
  ]))
  await settle()

  assert.equal(s.captured.length, 1)
  const text = s.captured[0].map((b) => b.text || '').join('\n')
  assert.doesNotMatch(text, /@了444444\(444444\)/)
  assert.doesNotMatch(text, /：@444444\s/)
  assert.match(text, /：鱼查一下 （引用 伊涅芙\(444444\)/)
})

test('群聊引用某人同时 @ 其他群友或机器人时，保留对应 @ 标注', async (t) => {
  const s = setup(t)
  await s.hub.onMessage(groupMsg(1002, OWNER, '主人', [
    { type: 'reply', data: { id: '9001' } },
    { type: 'at', data: { qq: ALICE } },
    { type: 'at', data: { qq: BOB } },
    { type: 'text', data: { text: ' 鱼查一下' } },
  ]))
  await settle()
  await s.hub.onMessage(groupMsg(1003, OWNER, '主人', [
    { type: 'reply', data: { id: '9001' } },
    { type: 'at', data: { qq: ALICE } },
    { type: 'at', data: { qq: BOT } },
    { type: 'text', data: { text: ' 查一下' } },
  ]))
  await settle()

  assert.equal(s.captured.length, 2)
  const t1 = s.captured[0].map((b) => b.text || '').join('\n')
  assert.doesNotMatch(t1, /444444\(444444\)/)
  assert.match(t1, /@了555555\(555555\)/)
  const t2 = s.captured[1].map((b) => b.text || '').join('\n')
  assert.match(t2, /@了你/)
  assert.doesNotMatch(t2, /@了444444\(444444\)/)
})
