import { tempV2Dir } from '../helpers/v2-data.js'

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { cleanupDir } from '../helpers/cleanup.js'

const dir = tempV2Dir(join(tmpdir(), 'aurabot-stats-'))
process.env.AURABOT_DATA_DIR = dir

const { createHub } = await import('../helpers/hub.js')

const today = () => new Date().toDateString()
const STATS = join(dir, 'bots', 'qq-adapter-onebot', 'stats.json')
mkdirSync(join(dir, 'bots', 'qq-adapter-onebot'), { recursive: true })

function makeHub() {
  const hub = createHub({
    dsh: { sessions: async () => [], on: () => () => {}, off: () => {}, emit: () => {} },
    onebot: { call: async () => ({}), state: 'connected' },
    getConfig: () => ({
      owners: [{ platform: 'qq', userId: '10001' }],
      enabled: true,
      allow: { private: ['10001'], groups: [] },
      group: {},
      stickers: { enabled: false },
      voice: { enabled: false },
      chat: {},
    }),
    log: { info() {}, warn() {}, debug() {}, error() {} },
  })
  return hub
}

test('同一天重启后今日统计继续累计', () => {
  writeFileSync(
    STATS,
    JSON.stringify({ received: 7, sent: 5, voice: 2, stickers: 1, errors: 0, day: today() }),
  )
  const hub = makeHub()
  assert.deepEqual(hub.stats(), {
    received: 7,
    sent: 5,
    totalReceived: 7,
    totalSent: 5,
    voice: 2,
    stickers: 1,
    images: 0,
    videos: 0,
    errors: 0,
    day: today(),
  })
  hub.dispose()
})

test('旧档案跨天仅重置今日统计，保留最近一次保存的收发量作为累计起点', () => {
  writeFileSync(
    STATS,
    JSON.stringify({
      received: 9,
      sent: 9,
      voice: 9,
      stickers: 9,
      errors: 9,
      day: 'Thu Jan 01 1970',
    }),
  )
  const hub = makeHub()
  assert.deepEqual(hub.stats(), {
    received: 0,
    sent: 0,
    totalReceived: 9,
    totalSent: 9,
    voice: 0,
    stickers: 0,
    images: 0,
    videos: 0,
    errors: 0,
    day: today(),
  })
  hub.dispose()
})

test('统计文件损坏或非法值不影响启动', () => {
  writeFileSync(STATS, '{ 这不是 JSON')
  const broken = makeHub()
  assert.equal(broken.stats().received, 0)
  broken.dispose()
  writeFileSync(STATS, JSON.stringify({ received: -3, sent: 'x', day: today() }))
  const bad = makeHub()
  assert.deepEqual(bad.stats(), {
    received: 0,
    sent: 0,
    totalReceived: 0,
    totalSent: 0,
    voice: 0,
    stickers: 0,
    images: 0,
    videos: 0,
    errors: 0,
    day: today(),
  })
  bad.dispose()
})

test('计数变化后卸载会把最新值落盘（下次启动继续累计）', () => {
  writeFileSync(
    STATS,
    JSON.stringify({ received: 4, sent: 0, voice: 0, stickers: 0, errors: 0, day: today() }),
  )
  const hub = makeHub()
  assert.equal(hub.stats().received, 4)
  hub.dispose()
  const saved = JSON.parse(readFileSync(STATS, 'utf8'))
  assert.equal(saved.day, today())
  assert.equal(saved.received, 4)
  const again = makeHub()
  assert.equal(again.stats().received, 4, '重启后继续累计')
  again.dispose()
})

test('跨日后分别累计收发，重启后保留总量且不重复加当天数据', async (t) => {
  const { createStats } = await import('../../packages/modules/chat/store/stats.ts')
  const yesterday = new Date(2026, 0, 9, 23, 59, 59)
  t.mock.timers.enable({ apis: ['Date'], now: yesterday.getTime() })
  const file = join(dir, 'rollover.json')
  writeFileSync(file, JSON.stringify({
    received: 5, sent: 3, totalReceived: 100, totalSent: 42, day: today(),
  }))
  const stats = createStats({ file, log: console })
  stats.bump('sent')
  t.mock.timers.tick(2000)
  assert.equal(stats.value.sent, 0)
  assert.equal(stats.value.totalSent, 43)
  stats.bump('received')
  stats.bump('voice')
  stats.save(true)
  const restart = createStats({ file, log: console })
  assert.deepEqual(restart.value, {
    received: 1, sent: 0, totalReceived: 101, totalSent: 43, day: today(),
    voice: 1, stickers: 0, images: 0, videos: 0, errors: 0,
  })
})

test.after(() => cleanupDir(dir))
