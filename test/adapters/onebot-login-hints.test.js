import assert from 'node:assert/strict'
import test from 'node:test'
import { setTimeout as wait } from 'node:timers/promises'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { cleanupDir } from '../helpers/cleanup.js'
import { BotRegistry } from '../../src/core/bot/instance/registry.ts'
import { AdapterRegistry } from '../../src/core/bot/adapter/registry.ts'
import { AdapterSetupError } from '../../src/core/bot/adapter/setup-error.ts'
import { buildSync } from 'esbuild'
import { applyOneBotAdapter } from '../../packages/adapters/qq/onebot-v11/src/runtime.ts'
import { processRows, provisionNotRainMeowOneBotWs } from '../../packages/adapters/qq/onebot-v11/src/notrainmeow-accounts.ts'
import { qqNotRunning } from '../../packages/adapters/qq/onebot-v11/src/login-hints.ts'
import { registerDiagnostics } from '../../packages/app/panel/platform/diagnostics.ts'
import { startMockOneBot } from '../helpers/mock-onebot.js'

function adapter(t, prepare, probeOffline) {
  const noop = () => {}
  const registry = new AdapterRegistry({ bots: new BotRegistry(), log: noop })
  const instance = 'adapter-onebot@second'
  const routes = {}
  const controller = new AbortController()
  const ctx = {
    instanceId: instance, root: { config: {} }, provide: noop, on: noop, emit: noop,
    logger: { debug: noop, info: noop, warn: noop }, setInterval: () => noop,
    adapter: (spec, cfg) => registry.start(spec, cfg, controller.signal, instance),
    server: { get: (path, fn) => routes[path] = fn, post: noop },
  }
  t.after(async () => { controller.abort(); await registry.stopAll() })
  const { ready } = applyOneBotAdapter(ctx, { selfId: '20000002' }, {
    adapterName: 'adapter-onebot', mode: 'notrainmeow', prepare, probeOffline,
  })
  const connections = () => registry.connections()
  registerDiagnostics({
    http: { route: (path, fn) => routes[path] = fn, readBody: async () => ({ instance }) },
    mods: { reload: async key => assert.equal(key, instance) },
    connections, getConfig: () => ({ enabled: true }),
  })
  return { ready, abort: () => controller.abort(), status: () => routes['/status'](), connection: () => connections()[0],
    retry: () => routes['/bots/reconnect']({ method: 'POST' }) }
}

test('#857 冷启动保留旧端口与令牌，第一次握手失败后无需重载即可登录', { timeout: 18000 }, async t => {
  const baseDir = mkdtempSync(join(tmpdir(), 'aurabot-bridge-'))
  t.after(() => cleanupDir(baseDir))
  let available = false
  let attempts = 0
  const ws = await startMockOneBot({ acceptUpgrade() { attempts++; return available } })
  t.after(() => ws.close())
  const config = { networks: { wsServers: [{ name: 'aurabot', port: ws.port, accessToken: ws.token }] } }
  const writes = []
  t.mock.method(globalThis, 'fetch', async (_url, init) => {
    if (init.method === 'GET') return Response.json({ config })
    writes.push(JSON.parse(init.body).networks.wsServers[0])
    return Response.json({ success: true, saved: true, applied: false, online: false, errors: [] })
  })
  const a = adapter(t, (_ctx, _cfg, signal) => provisionNotRainMeowOneBotWs(
    { url: 'http://localhost', token: 'test' }, '20000002', { baseDir, signal },
  ))
  for (let i = 0; i < 200 && !attempts; i++) await wait(10)
  assert.equal(attempts, 1)
  assert.equal(a.connection().status, 'connecting')
  assert.equal(a.connection().reason, '正在等待内置协议端就绪')
  assert.equal(a.status().problem, a.connection().reason)
  assert.equal(ws.calls.length, 0)
  available = true
  await a.ready
  assert.equal(writes.length, 1)
  assert.equal(writes[0].port, ws.port)
  assert.equal(writes[0].accessToken, ws.token)
  assert.ok(attempts >= 2)
  assert.equal(ws.calls.filter(c => c.action === 'get_login_info').length, 1)
  assert.equal(a.connection().status, 'online')
  assert.equal(a.connection().selfId, '20000002')
  assert.equal(a.status().problem, '')
})

test('#857 迟迟未就绪时说明原因，终止适配器后不再重连', { timeout: 12000 }, async t => {
  const ws = await startMockOneBot({ acceptUpgrade: () => false })
  t.after(() => ws.close())
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const a = adapter(t, async () => ({ wsUrl: ws.wsUrl, wsToken: ws.token, waiting: true }))
  for (let i = 0; i < 100 && !a.connection()?.reason?.includes('等待'); i++) await wait(10)
  assert.equal(a.status().problem, '正在等待内置协议端就绪')
  t.mock.timers.tick(30_001)
  assert.match(a.connection().reason, /超时.*WebSocket.*重试/)
  assert.equal(a.status().problem, a.connection().reason)
  a.abort()
  await a.ready
  t.mock.timers.tick(120_000)
  assert.equal(a.connection(), undefined)
})

test('#857 等到网关后仍核对真实登录账号，错误账号不能上线', async t => {
  const ws = await startMockOneBot({ selfId: '20000005' })
  t.after(() => ws.close())
  const a = adapter(t, async () => ({ wsUrl: ws.wsUrl, wsToken: ws.token, waiting: true }))
  await a.ready
  assert.equal(a.connection().status, 'error')
  assert.match(a.connection().reason, /账号.*不一致/)
})

test('只有成功读取空进程列表才等同于本机没有 QQ，异常响应不能误判', () => {
  assert.deepEqual(processRows({ list: [] }), [])
  for (const bad of [undefined, {}, { list: [null, { pid: 0 }] }, { list: [], success: false }, { list: [], ok: false }])
    assert.throws(() => processRows(bad), /QQ 进程/)
  assert.equal(processRows({ list: [null, { pid: 26, loggedIn: false }] }).length, 1)
})

test('内置 OneBot 缺少本机 QQ 时，首次连接、诊断和手动重连都返回明确提示', { timeout: 3000 }, async t => {
  const a = adapter(t, async () => { throw new AdapterSetupError(qqNotRunning) })
  await a.ready
  assert.equal(a.connection().status, 'error')
  assert.equal(a.connection().reason, '未找到 QQ 进程，请先启动 QQ')
  assert.equal(a.status().problem, qqNotRunning)
  assert.deepEqual(await a.retry(), { ok: false, message: qqNotRunning })
})

test('独立打包的 OneBot 适配器仍能把明确的启动提示传给宿主', async t => {
  const source = buildSync({
    entryPoints: ['src/core/bot/adapter/setup-error.ts'], write: false, bundle: true, format: 'esm',
  }).outputFiles[0].text
  const bundled = await import('data:text/javascript;base64,' + Buffer.from(source).toString('base64'))
  assert.notEqual(bundled.AdapterSetupError, AdapterSetupError)
  const a = adapter(t, async () => { throw new bundled.AdapterSetupError(qqNotRunning) })
  await a.ready
  assert.equal(a.connection().reason, qqNotRunning)
  assert.equal(a.status().problem, qqNotRunning)
})

test('内置 OneBot 不向面板转发原始异常和令牌，其他故障不误报 QQ 未启动', async t => {
  const a = adapter(t, async () => { throw new Error('token=private-credential 未找到 QQ 进程') })
  await a.ready
  assert.equal(a.connection().reason, '连接失败，请查看适配器日志')
  assert.doesNotMatch(a.status().problem, /private-credential|未找到 QQ 进程/)
})

test('内置 OneBot 在线后掉线可识别 QQ 退出，恢复后清除提示', {timeout: 15000}, async t => {
  const ws = await startMockOneBot({ selfId: '20000002' })
  t.after(() => ws.close())
  const a = adapter(t, async () => ({ wsUrl: ws.wsUrl, wsToken: ws.token }), async () => qqNotRunning)
  await a.ready
  assert.equal(a.connection().status, 'online')
  ws.push({ post_type: 'notice', notice_type: 'bot_offline' })
  const until = async condition => {
    for (let i = 0; i < 500 && !condition(); i++) await wait(20)
    assert.ok(condition(), JSON.stringify(a.connection()))
  }
  await until(() => a.connection()?.reason === qqNotRunning)
  assert.equal(a.status().problem, qqNotRunning)
  await until(() => a.connection()?.status === 'online')
  assert.equal(a.status().problem, '')
  assert.ok(!a.connection().reason)
})
