import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { tempV2Dir } from '../helpers/v2-data.js'
import { cleanupDir } from '../helpers/cleanup.js'
import { tempRoot } from '../../src/core/store/temp.ts'
import { hasMapleCN, registerFontRoute } from '../../packages/app/panel/platform/font.ts'

test('字体探测只接受带中文的常规字重，可识别用户目录和 NF CN', async () => {
  const dir = tempV2Dir(join(tmpdir(), 'font-scan-'))
  writeFileSync(join(dir, 'MapleMono-Regular.ttf'), '')
  writeFileSync(join(dir, 'MapleMono-CN-Bold.ttf'), '')
  assert.equal(await hasMapleCN([dir]), false)
  const folder = join(dir, 'Maple Mono')
  mkdirSync(folder)
  writeFileSync(join(folder, 'MapleMono-NF-CN-Regular.ttf'), '')
  assert.equal(await hasMapleCN([join(dir, 'none'), dir]), true)
  writeFileSync(join(dir, 'MapleMono-CN-Regular.otf'), '')
  assert.equal(await hasMapleCN([dir]), true)
})

test('字体预热优先本机，未安装时与浏览器共用下载，失败不阻止运行', async t => {
  const original = process.env.AURABOT_DATA_DIR
  process.env.AURABOT_DATA_DIR = tempV2Dir(join(tmpdir(), 'font-cache-'))
  const cache = tempRoot()
  t.after(() => {
    if (original === undefined) delete process.env.AURABOT_DATA_DIR
    else process.env.AURABOT_DATA_DIR = original
    cleanupDir(cache)
  })
  const controller = new AbortController()
  const calls = []
  let installed = true
  let route
  const warm = registerFontRoute({
    http: {
      route(path, handle) {
        assert.equal(path, '/fonts/maple-cn-v7.9.ttf')
        route = handle
      },
      send(res, status) { res.status = status },
    },
    log: { debug() {} },
    getClient: async () => ({
      async apifox(url, options) {
        calls.push(['apifox', url, options.headers.Range])
        return new Response('', { status: 502 })
      },
      async fetch(url) {
        calls.push(['direct', url])
        return new Response('truncated')
      },
    }),
    lifetime: () => controller.signal,
    installed: async () => installed,
  })
  await warm(controller.signal)
  assert.deepEqual(calls, [])
  installed = false
  const res = {}
  await Promise.all([warm(controller.signal), warm(controller.signal), route({}, res)])
  assert.equal(res.status, 503)
  const target = 'https://github.com/subframe7536/maple-font/releases/download/v7.9/MapleMono-CN.zip'
  assert.deepEqual(calls, [['apifox', target, 'bytes=0-8516776'], ['direct', target]])
  await route({}, {})
  assert.equal(calls.length, 4, '失败会释放加载锁，下次请求可以重试')
  controller.abort()
  await warm(controller.signal)
  assert.equal(calls.length, 4)
})

test('下载过程中作用域撤销时不启动后备下载，不把中断当作成功', async t => {
  const original = process.env.AURABOT_DATA_DIR
  process.env.AURABOT_DATA_DIR = tempV2Dir(join(tmpdir(), 'font-abort-'))
  const cache = tempRoot()
  t.after(() => {
    if (original === undefined) delete process.env.AURABOT_DATA_DIR
    else process.env.AURABOT_DATA_DIR = original
    cleanupDir(cache)
  })
  const controller = new AbortController()
  const calls = []
  const warm = registerFontRoute({
    http: { route() {} },
    log: { debug() {} },
    installed: async () => false,
    lifetime: () => controller.signal,
    getClient: async () => ({
      async apifox(url, { signal }) {
        calls.push('apifox')
        controller.abort()
        signal.throwIfAborted()
      },
      async fetch() { calls.push('fetch') },
    }),
  })
  await warm(controller.signal)
  assert.deepEqual(calls, ['apifox'])
})
