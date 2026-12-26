// 群聊多图必须按消息正序交付模型，并明确标注每张图对应的消息编号，避免 <reply:编号> 张冠李戴。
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
const ALICE = '30000003'
const BOB = '40000004'
const CAROL = '50000005'
const GROUP = '777'
const settle = async () => { for (let i = 0; i < 30; i++) await new Promise(setImmediate) }

// 合法 1x1 PNG（末尾附带标签字节以便区分返回给模型的具体是哪一张图）
const BASE_PNG = Buffer.from(
  '89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c63000100000500010d0a2db40000000049454e44ae426082',
  'hex',
)

function makePng(root, tag) {
  const file = join(root, `${tag}.png`)
  const buf = Buffer.concat([BASE_PNG, Buffer.from(tag, 'utf8')])
  writeFileSync(file, buf)
  return { file, base64: buf.toString('base64') }
}

function setup(t) {
  t.mock.timers.enable({ apis: ['Date'], now: new Date(2026, 5, 10, 12).getTime() })
  const root = mkdtempSync(join(tmpdir(), 'aurabot-group-img-order-'))
  const oldDir = process.env.AURABOT_DATA_DIR
  process.env.AURABOT_DATA_DIR = join(root, 'data')
  const captured = []
  const fake = createFakeDsh({
    brain: async () => '[沉默]',
  })
  // 在 admitPromptContent 处捕获交给 DSH 之前的原始 content（保留 { type: 'image', data, ... } 与交错顺序）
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
    group: { interjectChance: 0, cooldownSec: 0, maxPerHour: 100 },
    model: { vision: 'on' },
    speakUp: { awakeFrom: 0, awakeTo: 24, nudge: false },
  })
  const log = { info() {}, warn() {}, error() {}, debug() {} }
  const hub = createHub({
    dsh: fake.ctx,
    getConfig: () => cfg,
    log,
    onebot: { async call() { return { message_id: 1 } } },
  })
  fake.ctx.effect(() => fake.ctx.on('session/event', hub.onSessionEvent))
  t.after(() => {
    hub.dispose()
    fake.dispose()
    if (oldDir === undefined) delete process.env.AURABOT_DATA_DIR
    else process.env.AURABOT_DATA_DIR = oldDir
    rmSync(root, { recursive: true, force: true })
  })
  return { hub, fake, captured, root }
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

function mediaBlocks(content) {
  return content.slice(1).filter((b) => b.type === 'image' || (b.type === 'text' && b.text.startsWith('[附图：')))
}

function makeFakeWithCapture() {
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
  return { fake, captured }
}

test('群聊两条不同群友发图时按正序交付模型，且标注对应消息编号', async (t) => {
  const s = setup(t)
  const img1 = makePng(s.root, 'msg1-alice')
  const img3 = makePng(s.root, 'msg3-bob')

  await s.hub.onMessage(groupMsg(101, ALICE, '不赴', [{ type: 'image', data: { path: img1.file } }]))
  t.mock.timers.tick(1000)
  await s.hub.onMessage(groupMsg(102, ALICE, '不赴', [{ type: 'text', data: { text: '爆了' } }]))
  t.mock.timers.tick(1000)
  await s.hub.onMessage(groupMsg(103, BOB, '伊涅芙', [{ type: 'image', data: { path: img3.file } }]))
  t.mock.timers.tick(1000)
  await s.hub.onMessage(groupMsg(104, OWNER, '主人', [
    { type: 'at', data: { qq: BOT } },
    { type: 'text', data: { text: '怎么看' } },
  ]))
  await settle()

  assert.equal(s.captured.length, 1)
  const tail = mediaBlocks(s.captured[0])
  assert.deepEqual(tail.map((b) => (b.type === 'text' ? b.text : b.data)), [
    '[附图：消息 [1] 不赴 发出的图片]',
    img1.base64,
    '[附图：消息 [3] 伊涅芙 发出的图片]',
    img3.base64,
  ])
})

test('超过 GROUP_IMAGE_MAX=2 张时优先保留最新两张且按正序交付', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'aurabot-group-img-cap-'))
  const oldDir = process.env.AURABOT_DATA_DIR
  process.env.AURABOT_DATA_DIR = join(root, 'data')
  t.mock.timers.enable({ apis: ['Date'], now: new Date(2026, 5, 10, 12).getTime() })
  const { fake, captured } = makeFakeWithCapture()
  const cfg = normalize({
    enabled: true, dryRun: true, setupDone: true, ownerQQ: OWNER, botQQ: BOT,
    workspaceDir: join(root, 'workspace'),
    merge: { enabled: false },
    voice: { enabled: false },
    stickers: { autoChance: 0, reactChance: 0 },
    allow: { groups: [GROUP] },
    group: { interjectChance: 0, cooldownSec: 0, maxPerHour: 100 },
    model: { vision: 'on' },
    speakUp: { awakeFrom: 0, awakeTo: 24, nudge: false },
  })
  const hub = createHub({
    dsh: fake.ctx,
    getConfig: () => cfg,
    log: { info() {}, warn() {}, error() {}, debug() {} },
    onebot: { async call() { return { message_id: 1 } } },
  })
  fake.ctx.effect(() => fake.ctx.on('session/event', hub.onSessionEvent))
  t.after(() => {
    hub.dispose()
    fake.dispose()
    if (oldDir === undefined) delete process.env.AURABOT_DATA_DIR
    else process.env.AURABOT_DATA_DIR = oldDir
    rmSync(root, { recursive: true, force: true })
  })

  const img1 = makePng(root, 'pic-1')
  const img2 = makePng(root, 'pic-2')
  const img3 = makePng(root, 'pic-3')

  await hub.onMessage(groupMsg(201, ALICE, '甲', [{ type: 'image', data: { path: img1.file } }]))
  t.mock.timers.tick(1000)
  await hub.onMessage(groupMsg(202, BOB, '乙', [{ type: 'image', data: { path: img2.file } }]))
  t.mock.timers.tick(1000)
  await hub.onMessage(groupMsg(203, CAROL, '丙', [{ type: 'image', data: { path: img3.file } }]))
  t.mock.timers.tick(1000)
  await hub.onMessage(groupMsg(204, OWNER, '主人', [
    { type: 'at', data: { qq: BOT } },
    { type: 'text', data: { text: '看看这几张' } },
  ]))
  await settle()

  assert.equal(captured.length, 1)
  const tail = mediaBlocks(captured[0])
  assert.deepEqual(tail.map((b) => (b.type === 'text' ? b.text : b.data)), [
    '[附图：消息 [2] 乙 发出的图片]',
    img2.base64,
    '[附图：消息 [3] 丙 发出的图片]',
    img3.base64,
  ])
})

test('文本归属标注块不占用 pending.images 的 imageRoom 配额', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'aurabot-group-img-quota-'))
  const oldDir = process.env.AURABOT_DATA_DIR
  process.env.AURABOT_DATA_DIR = join(root, 'data')
  t.mock.timers.enable({ apis: ['Date'], now: new Date(2026, 5, 10, 12).getTime() })
  const { fake, captured } = makeFakeWithCapture()
  const cfg = normalize({
    enabled: true, dryRun: true, setupDone: true, ownerQQ: OWNER, botQQ: BOT,
    workspaceDir: join(root, 'workspace'),
    merge: { enabled: true, groupWaitSec: 1, groupMaxSec: 5 },
    voice: { enabled: false },
    stickers: { autoChance: 0, reactChance: 0 },
    allow: { groups: [GROUP] },
    group: { interjectChance: 0, cooldownSec: 0, maxPerHour: 100 },
    model: { vision: 'on' },
    speakUp: { awakeFrom: 0, awakeTo: 24, nudge: false },
  })
  const hub = createHub({
    dsh: fake.ctx,
    getConfig: () => cfg,
    log: { info() {}, warn() {}, error() {}, debug() {} },
    onebot: { async call() { return { message_id: 1 } } },
  })
  fake.ctx.effect(() => fake.ctx.on('session/event', hub.onSessionEvent))
  t.after(() => {
    hub.dispose()
    fake.dispose()
    if (oldDir === undefined) delete process.env.AURABOT_DATA_DIR
    else process.env.AURABOT_DATA_DIR = oldDir
    rmSync(root, { recursive: true, force: true })
  })

  const img1 = makePng(root, 'fresh-1')
  const img2 = makePng(root, 'fresh-2')
  const img3 = makePng(root, 'pending-3')
  const img4 = makePng(root, 'pending-4')

  await hub.onMessage(groupMsg(301, ALICE, '甲', [{ type: 'image', data: { path: img1.file } }]))
  await hub.onMessage(groupMsg(302, BOB, '乙', [{ type: 'image', data: { path: img2.file } }]))
  // 触发消息带 1 张图进 pending.images，随后紧接 1 条非触发消息带图走 addGroupImages（会产生标注文本块 + 图片块 = 2 个元素）
  await hub.onMessage(groupMsg(303, OWNER, '主人', [
    { type: 'at', data: { qq: BOT } },
    { type: 'image', data: { path: img3.file } },
  ]))
  await hub.onMessage(groupMsg(304, CAROL, '丙', [{ type: 'image', data: { path: img4.file } }]))
  await settle()
  await new Promise((r) => setTimeout(r, 1200))
  await settle()

  assert.equal(captured.length, 1)
  const tail = mediaBlocks(captured[0])
  const imgs = tail.filter((b) => b.type === 'image')
  // pending 里有 img3 + img4 共 2 张图（外加 1 条标注文本块 = 数组长度 3）；
  // 若文本标注误占 imageRoom，则 4 - 3 = 1，导致 freshGroupImages 只能再取 1 张而不是 2 张。
  assert.equal(imgs.length, 4, `预期共带 4 张图，实际 ${imgs.length} 张`)
  const freshPart = tail.slice(-4)
  assert.deepEqual(freshPart.map((b) => (b.type === 'text' ? b.text : b.data)), [
    '[附图：消息 [1] 甲 发出的图片]',
    img1.base64,
    '[附图：消息 [2] 乙 发出的图片]',
    img2.base64,
  ])
})
