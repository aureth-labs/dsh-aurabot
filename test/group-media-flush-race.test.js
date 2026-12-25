// 群聊图片下载慢于合并计时器时，flush 应等待在途媒体完成并一次性交付全部图片；
// 若等待超时，慢媒体最终返回时因消息已被上一轮消费（fed=true）不得再触发「刚才新说的（0 条）」重复轮次。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { normalize } from '../src/core/config.js'
import { createHub } from '../src/chat/hub.js'
import { createFakeDsh } from './helpers/fake-dsh.js'

const OWNER = '10000001'
const BOT = '20000002'
const GROUP = '777'
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

const BASE_PNG = Buffer.from(
  '89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c63000100000500010d0a2db40000000049454e44ae426082',
  'hex',
)

function makePng(root, tag) {
  const file = join(root, `${tag}.png`)
  const buf = Buffer.concat([BASE_PNG, Buffer.from(tag, 'utf8')])
  writeFileSync(file, buf)
  return file
}

function setup(t, { getImageDelayMs = 150, groupWaitSec = 0.05, groupMaxSec = 0.1, groupMediaWaitMaxMs = 2000 } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'aurabot-group-media-race-'))
  const oldDir = process.env.AURABOT_DATA_DIR
  process.env.AURABOT_DATA_DIR = join(root, 'data')
  const files = new Map([
    ['page1.png', makePng(root, 'page1')],
    ['page2.png', makePng(root, 'page2')],
    ['page3.png', makePng(root, 'page3')],
  ])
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
    merge: { enabled: true, waitSec: 0.05, maxSec: 0.1, groupWaitSec, groupMaxSec },
    voice: { enabled: false },
    stickers: { autoChance: 0, reactChance: 0 },
    allow: { groups: [GROUP] },
    group: { interjectChance: 0, cooldownSec: 0, maxPerHour: 100 },
    model: { vision: 'on' },
    speakUp: { awakeFrom: 0, awakeTo: 24, nudge: false },
  })
  const log = { info() {}, warn() {}, error() {}, debug() {} }
  const hub = createHub({
    dsh: fake.ctx,
    getConfig: () => cfg,
    log,
    onebot: {
      async call(action, params) {
        if (action === 'get_image') {
          await sleep(getImageDelayMs)
          return { file: files.get(params?.file) || files.get('page1.png') }
        }
        return { message_id: 1 }
      },
    },
    groupMediaWaitMaxMs,
  })
  fake.ctx.effect(() => fake.ctx.on('session/event', hub.onSessionEvent))
  t.after(() => {
    hub.dispose()
    fake.dispose()
    if (oldDir === undefined) delete process.env.AURABOT_DATA_DIR
    else process.env.AURABOT_DATA_DIR = oldDir
    rmSync(root, { recursive: true, force: true })
  })
  return { hub, fake, captured }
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

test('图片下载慢于合并计时器时，flush 等待在途图片并一次性交付全部 3 张图', async (t) => {
  const s = setup(t, { getImageDelayMs: 90, groupWaitSec: 0.05, groupMaxSec: 0.08, groupMediaWaitMaxMs: 2000 })

  const p1 = s.hub.onMessage(groupMsg(201, OWNER, '主人', [
    { type: 'at', data: { qq: BOT } },
    { type: 'text', data: { text: '来看这三页' } },
  ]))
  await sleep(10)
  const p2 = s.hub.onMessage(groupMsg(202, OWNER, '主人', [
    { type: 'at', data: { qq: BOT } },
    { type: 'image', data: { file: 'page1.png' } },
    { type: 'image', data: { file: 'page2.png' } },
    { type: 'image', data: { file: 'page3.png' } },
  ]))
  await Promise.all([p1, p2])
  await sleep(300)

  assert.equal(s.captured.length, 1, '应只触发 1 轮，不应出现「刚才新说的（0 条）」第 2 轮')
  const imgs = s.captured[0].filter((b) => b.type === 'image')
  assert.equal(imgs.length, 3, '应完整交付全部 3 张图，不被 GROUP_IMAGE_MAX=2 截断')
})

test('在途图片下载超过等待上限时，首轮不卡死且慢图完成后不触发重复空轮次', async (t) => {
  const s = setup(t, { getImageDelayMs: 140, groupWaitSec: 0.04, groupMaxSec: 0.06, groupMediaWaitMaxMs: 50 })

  const p1 = s.hub.onMessage(groupMsg(301, OWNER, '主人', [
    { type: 'at', data: { qq: BOT } },
    { type: 'text', data: { text: '发慢图测试' } },
  ]))
  await sleep(10)
  const p2 = s.hub.onMessage(groupMsg(302, OWNER, '主人', [
    { type: 'at', data: { qq: BOT } },
    { type: 'image', data: { file: 'page1.png' } },
    { type: 'image', data: { file: 'page2.png' } },
    { type: 'image', data: { file: 'page3.png' } },
  ]))
  await Promise.all([p1, p2])
  await sleep(500)

  assert.equal(s.captured.length, 1, '超时兜底后慢图片返回不得再触发第 2 轮重复空轮次')
  const firstText = s.captured[0].find((b) => b.type === 'text')?.text || ''
  assert.doesNotMatch(firstText, /刚才新说的（0 条）/)
})
