// 群聊斜杠命令的执行结果、报错与未识别提示不应写入 groupBuf，避免混入后续群聊模型上下文。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { normalize } from '../src/core/config.js'
import { createHub } from '../src/chat/hub.js'
import { createFakeDsh } from './helpers/fake-dsh.js'
import { makeTestIdentity } from './helpers/identity.js'

const OWNER = '10000001'
const BOT = '20000002'
const GROUP = '777'
const settle = async () => { for (let i = 0; i < 30; i++) await new Promise(setImmediate) }

function setup(t, { onCommand } = {}) {
  t.mock.timers.enable({ apis: ['Date'], now: new Date(2026, 11, 25, 16, 47).getTime() })
  const root = mkdtempSync(join(tmpdir(), 'aurabot-cmd-skip-gbuf-'))
  const oldDir = process.env.AURABOT_DATA_DIR
  process.env.AURABOT_DATA_DIR = join(root, 'data')
  const captured = []
  const sent = []
  let nextMsgId = 5000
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
    enabled: true, dryRun: false, setupDone: true, ownerQQ: OWNER, botQQ: BOT,
    workspaceDir: join(root, 'workspace'),
    merge: { enabled: false },
    voice: { enabled: false },
    stickers: { autoChance: 0, reactChance: 0 },
    allow: { groups: [GROUP] },
    group: { interjectChance: 0, cooldownSec: 0, maxPerHour: 100, wakeWords: ['鱼'] },
    speakUp: { awakeFrom: 0, awakeTo: 24, nudge: false },
  })
  const hub = createHub({
    dsh: fake.ctx,
    getConfig: () => cfg,
    identity: makeTestIdentity(OWNER),
    log: { info() {}, warn() {}, error() {}, debug() {} },
    onCommand,
    onebot: {
      connected: true,
      async call(action, params) {
        if (action === 'send_group_msg') {
          const messageId = ++nextMsgId
          const text = (params.message || []).filter((s) => s.type === 'text').map((s) => String(s.data?.text || '')).join('')
          sent.push({ messageId, text })
          return { message_id: messageId }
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
  return { hub, captured, sent }
}

function groupMsg(id, uid, nick, message, postType = 'message') {
  return {
    post_type: postType,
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

test('非敏感群斜杠命令回复及其 message_sent 回声都不进入群聊上下文', async (t) => {
  const s = setup(t, {
    onCommand: async (msg) => msg.text.trim() === '/effort'
      ? '当前模型 gpt-6-luna\n思考强度 max（跟随面板）'
      : null,
  })
  await s.hub.onMessage(groupMsg(1001, OWNER, '主人', [{ type: 'text', data: { text: '/effort' } }]))
  await settle()
  assert.equal(s.sent.length, 1)
  assert.match(s.sent[0].text, /当前模型 gpt-6-luna/)

  // 模拟 NapCat reportSelfMessage 回声
  await s.hub.onMessage(groupMsg(s.sent[0].messageId, BOT, '你', [{ type: 'text', data: { text: s.sent[0].text } }], 'message_sent'))
  await settle()

  await s.hub.onMessage(groupMsg(1002, OWNER, '主人', [
    { type: 'at', data: { qq: BOT } },
    { type: 'text', data: { text: ' 怎么回事' } },
  ]))
  await settle()

  assert.equal(s.captured.length, 1)
  const promptText = s.captured[0].map((b) => b.text || '').join('\n')
  assert.doesNotMatch(promptText, /\/effort/)
  assert.doesNotMatch(promptText, /当前模型 gpt-6-luna/)
  assert.doesNotMatch(promptText, /思考强度 max/)
})

test('未识别的 @机器人 /命令 提示及其回声不进入群聊上下文', async (t) => {
  const s = setup(t, { onCommand: async () => null })
  await s.hub.onMessage(groupMsg(2001, OWNER, '主人', [
    { type: 'at', data: { qq: BOT } },
    { type: 'text', data: { text: ' /unknowncmd' } },
  ]))
  await settle()
  assert.equal(s.sent.length, 1)
  assert.match(s.sent[0].text, /没有识别到这个聊天命令/)

  await s.hub.onMessage(groupMsg(s.sent[0].messageId, BOT, '你', [{ type: 'text', data: { text: s.sent[0].text } }], 'message_sent'))
  await settle()

  await s.hub.onMessage(groupMsg(2002, OWNER, '主人', [
    { type: 'at', data: { qq: BOT } },
    { type: 'text', data: { text: ' 在吗' } },
  ]))
  await settle()

  assert.equal(s.captured.length, 1)
  const promptText = s.captured[0].map((b) => b.text || '').join('\n')
  assert.doesNotMatch(promptText, /没有识别到这个聊天命令/)
  assert.doesNotMatch(promptText, /\/unknowncmd/)
})

test('群聊命令执行出错提示及其回声不进入群聊上下文', async (t) => {
  const s = setup(t, {
    onCommand: async () => { throw new Error('boom') },
  })
  await s.hub.onMessage(groupMsg(3001, OWNER, '主人', [{ type: 'text', data: { text: '/boom' } }]))
  await settle()
  assert.equal(s.sent.length, 1)
  assert.match(s.sent[0].text, /命令没执行成功/)

  await s.hub.onMessage(groupMsg(s.sent[0].messageId, BOT, '你', [{ type: 'text', data: { text: s.sent[0].text } }], 'message_sent'))
  await settle()

  await s.hub.onMessage(groupMsg(3002, OWNER, '主人', [
    { type: 'at', data: { qq: BOT } },
    { type: 'text', data: { text: ' 怎么了' } },
  ]))
  await settle()

  assert.equal(s.captured.length, 1)
  const promptText = s.captured[0].map((b) => b.text || '').join('\n')
  assert.doesNotMatch(promptText, /命令没执行成功/)
  assert.doesNotMatch(promptText, /\/boom/)
})
